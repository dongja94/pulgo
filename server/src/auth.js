// 계정·로그인·토큰
import { db, now, hashPassword, verifyPassword, newToken, hashToken, USERNAME_RE, MIN_PASSWORD } from './db.js';
import { fail, clean, parseCookies, isHttps, clientIp, limiter, origin } from './http.js';
import { live } from './live.js';

const SESSION_MS = 180 * 24 * 3600 * 1000;
// Begent 통합 로그인(SSO). SSO_CLIENT_ID 가 있으면 켜진다.
export const SSO_ISSUER = (process.env.SSO_ISSUER || 'https://sso.begentgroup.com').replace(/\/$/, '');
export const SSO_ON = !!process.env.SSO_CLIENT_ID;
// 아이디·비밀번호 로그인: on 누구나 | admin 관리자만(비상용) | off. SSO 를 켜면 기본 admin
const LOCAL_LOGIN = ['on', 'admin', 'off'].includes(process.env.LOCAL_LOGIN) ? process.env.LOCAL_LOGIN : (SSO_ON ? 'admin' : 'on');
export const LOCAL_FORM = LOCAL_LOGIN === 'on';
const SIGNUP = LOCAL_LOGIN === 'on' && !/^(off|0|false|no)$/i.test(process.env.SIGNUP || 'on');
const loginLimit = limiter(20, 10 * 60 * 1000);
const signupLimit = limiter(5, 3600 * 1000);

const q = {
  userByName: db.prepare('SELECT * FROM users WHERE username = ?'),
  userById: db.prepare('SELECT * FROM users WHERE id = ?'),
  insertUser: db.prepare('INSERT INTO users (username, name, pw, role, is_admin, created_at) VALUES (?, ?, ?, ?, ?, ?)'),
  userCount: db.prepare('SELECT COUNT(*) AS n FROM users'),
  adminUsers: db.prepare(`SELECT u.id, u.username, u.name, u.role, u.is_admin, u.created_at,
      (SELECT MAX(last_used) FROM tokens t WHERE t.user_id = u.id) AS last_active,
      (SELECT COUNT(*) FROM workbooks w WHERE w.owner_id = u.id) AS workbooks,
      (SELECT COUNT(*) FROM attempts a WHERE a.user_id = u.id) AS attempts
    FROM users u ORDER BY u.id DESC`),
  setName: db.prepare('UPDATE users SET name = ?, role = ? WHERE id = ?'),
  setPw: db.prepare('UPDATE users SET pw = ? WHERE id = ?'),
  connectorsOf: db.prepare("SELECT c.* FROM user_connectors x JOIN users c ON c.id = x.connector_id WHERE x.user_id = ? AND c.pw != '!deleted' ORDER BY x.created_at, c.username"),
  clearConnectors: db.prepare('DELETE FROM user_connectors WHERE user_id = ?'),
  addConnector: db.prepare('INSERT OR IGNORE INTO user_connectors (user_id, connector_id, created_at) VALUES (?, ?, ?)'),
  managedBy: db.prepare("SELECT u.* FROM user_connectors x JOIN users u ON u.id = x.user_id WHERE x.connector_id = ? AND u.pw != '!deleted' ORDER BY u.username"),
  dropManaged: db.prepare('DELETE FROM user_connectors WHERE user_id = ? AND connector_id = ?'),
  search: db.prepare("SELECT id, username, name, role FROM users WHERE username LIKE ? ESCAPE '\\' OR name LIKE ? ESCAPE '\\' ORDER BY username LIMIT 20"),
  tokenByHash: db.prepare(`SELECT t.id AS token_id, t.kind, t.expires_at, t.last_used, u.id, u.username, u.name, u.role, u.is_admin, u.sso_sub
    FROM tokens t JOIN users u ON u.id = t.user_id WHERE t.hash = ?`),
  insertToken: db.prepare('INSERT INTO tokens (hash, user_id, kind, name, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)'),
  touchToken: db.prepare('UPDATE tokens SET last_used = ? WHERE id = ?'),
  deleteToken: db.prepare('DELETE FROM tokens WHERE id = ?'),
  apiTokens: db.prepare("SELECT id, name, created_at, last_used FROM tokens WHERE user_id = ? AND kind = 'api' ORDER BY id DESC"),
  deleteApiToken: db.prepare("DELETE FROM tokens WHERE id = ? AND user_id = ? AND kind = 'api'"),
  deleteOtherSessions: db.prepare("DELETE FROM tokens WHERE user_id = ? AND kind = 'session' AND id != ?"),
  purge: db.prepare('DELETE FROM tokens WHERE expires_at IS NOT NULL AND expires_at < ?'),
};
setInterval(() => q.purge.run(now()), 3600 * 1000).unref();

// 내 AI 커넥터 계정들 (여러 개: 학원 계정, 부모님 계정 …). 이 중 어느 계정의 커넥터든 나 대신 처리한다
export function connectorsOut(userId) { return q.connectorsOf.all(userId).map((c) => ({ id: c.id, username: c.username, name: c.name || c.username })); }
export function connectorOut(userId) { return connectorsOut(userId)[0] || null; } // 예전 화면용: 첫 번째
export const userOut = (u) => ({ id: u.id, username: u.username, name: u.name || u.username, role: u.role || 'student', isAdmin: !!u.is_admin, ...(u.sso_sub ? { sso: true } : {}) });
export const userById = (id) => q.userById.get(id);
export const userByName = (name) => q.userByName.get(String(name || '').toLowerCase());

// Authorization: Bearer / 쿠키 pg_session / (SSE·파일) ?token=
export function getAuth(req, url) {
  let t = '';
  const h = req.headers.authorization;
  if (h && /^Bearer\s+/i.test(h)) t = h.replace(/^Bearer\s+/i, '').trim();
  else if (url?.searchParams.get('token')) t = url.searchParams.get('token');
  else t = parseCookies(req.headers.cookie).pg_session || '';
  if (!t) return null;
  const row = q.tokenByHash.get(hashToken(t));
  if (!row || !['session', 'api'].includes(row.kind)) return null;
  const n = now();
  if (row.expires_at && row.expires_at < n) { q.deleteToken.run(row.token_id); return null; }
  if (!row.last_used || n - row.last_used > 60_000) q.touchToken.run(n, row.token_id);
  return { user: userOut(row), tokenId: row.token_id, kind: row.kind };
}

// 로그인 확인 (OAuth 동의 화면에서도 쓴다)
export function checkLogin(req, username, password) {
  loginLimit(clientIp(req));
  const u = q.userByName.get(String(username || '').toLowerCase());
  if (!u || !verifyPassword(String(password || ''), u.pw)) fail(401, '아이디 또는 비밀번호가 틀렸습니다');
  return userOut(u);
}

// 앱 세션 토큰 발급 (아이디 로그인·SSO 콜백 공통). 쿠키 문자열도 같이 돌려준다
export function createSession(req, userId, device) {
  const token = newToken('pgs');
  q.insertToken.run(hashToken(token), userId, 'session', clean(device, 60), now(), now() + SESSION_MS);
  return { token, cookie: `pg_session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_MS / 1000}${isHttps(req) ? '; Secure' : ''}` };
}

function issueSession(res, req, user, device) {
  const { token, cookie } = createSession(req, user.id, device);
  res.setHeader('set-cookie', cookie);
  return { token, user };
}

export function authRoutes(r) {
  // 로그인 화면이 무엇을 보여 줄지
  r.get('/api/auth/config', () => ({
    sso: SSO_ON, localLogin: LOCAL_LOGIN, signup: SIGNUP,
    ...(SSO_ON ? { accountUrl: `${SSO_ISSUER}/account`, signupUrl: `${SSO_ISSUER}/signup` } : {}),
  }), { public: true });

  r.post('/api/signup', async (c) => {
    if (!SIGNUP) fail(403, '회원가입이 닫혀 있습니다');
    signupLimit(clientIp(c.req));
    const b = await c.body();
    const username = String(b.username || '').trim().toLowerCase();
    if (!USERNAME_RE.test(username)) fail(400, '아이디는 영문 소문자·숫자·_ 3~20자입니다');
    if (String(b.password || '').length < MIN_PASSWORD) fail(400, `비밀번호는 ${MIN_PASSWORD}자 이상입니다`);
    if (q.userByName.get(username)) fail(409, '이미 있는 아이디입니다');
    const first = q.userCount.get().n === 0;
    const role = b.role === 'teacher' ? 'teacher' : 'student';
    const id = Number(q.insertUser.run(username, clean(b.name, 40) || username, hashPassword(String(b.password)), role, first ? 1 : 0, now()).lastInsertRowid);
    return issueSession(c.res, c.req, userOut(q.userById.get(id)), b.device);
  }, { public: true });

  r.post('/api/login', async (c) => {
    const b = await c.body();
    if (LOCAL_LOGIN === 'off') fail(403, 'Begent 계정으로 로그인하세요');
    const user = checkLogin(c.req, b.username, b.password);
    if (LOCAL_LOGIN === 'admin' && !user.isAdmin) fail(403, 'Begent 계정으로 로그인하세요. 예전 아이디는 Begent 계정으로 처음 들어올 때 연결할 수 있어요');
    return issueSession(c.res, c.req, user, b.device);
  }, { public: true });

  r.post('/api/logout', (c) => {
    q.deleteToken.run(c.auth.tokenId);
    c.res.setHeader('set-cookie', 'pg_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
    // SSO 로 들어온 사람은 SSO 세션도 끊도록 주소를 준다 (화면이 그리로 이동)
    if (SSO_ON && c.auth.user.sso) {
      const u = new URL(`${SSO_ISSUER}/logout`);
      u.searchParams.set('client_id', process.env.SSO_CLIENT_ID);
      u.searchParams.set('post_logout_redirect_uri', `${origin(c.req)}/`);
      return { ok: true, redirect: u.toString() };
    }
    return { ok: true };
  });

  r.get('/api/me', (c) => { const cs = connectorsOut(c.auth.user.id); return { user: { ...c.auth.user, connectors: cs, connector: cs[0] || null } }; });

  // AI 커넥터 계정: 내 AI 요청을 이 계정으로 로그인한 커넥터가 대신 처리한다 (비우면 내 계정으로 로그인한 커넥터)
  const connOut = (id) => { const cs = connectorsOut(id); return { accounts: cs, account: cs[0] || null }; };
  r.get('/api/me/connector', (c) => ({ ...connOut(c.auth.user.id), managed: q.managedBy.all(c.auth.user.id).map(userOut) }));
  // usernames: 배열 또는 "학원계정, 부모님아이디" 처럼 쉼표로. 비우면 내 계정으로만
  r.put('/api/me/connector', async (c) => {
    const b = await c.body();
    const raw = Array.isArray(b.usernames) ? b.usernames.join(',') : String(b.usernames ?? b.username ?? '');
    const names = [...new Set(raw.split(/[,\s]+/).map((x) => clean(x, 40).replace(/^@/, '').toLowerCase()).filter(Boolean))].slice(0, 10);
    const users = names.map((name) => {
      const u = q.userByName.get(name);
      if (!u || u.pw === '!deleted') fail(404, `${name} 계정이 없습니다`);
      return u;
    }).filter((u) => u.id !== c.auth.user.id); // 내 계정은 따로 적지 않아도 된다
    q.clearConnectors.run(c.auth.user.id);
    users.forEach((u, i) => q.addConnector.run(c.auth.user.id, u.id, now() + i));
    return connOut(c.auth.user.id);
  });
  // 커넥터 계정 쪽에서: 나를 커넥터 계정으로 등록한 사람을 뺀다
  r.del('/api/me/connector/managed/:id', (c) => {
    q.dropManaged.run(Number(c.p.id) || 0, c.auth.user.id);
    return { ok: true };
  });

  r.patch('/api/me', async (c) => {
    const b = await c.body();
    const u = q.userById.get(c.auth.user.id);
    if (b.newPassword !== undefined) {
      if (u.sso_sub) fail(400, '비밀번호는 Begent 계정 관리에서 바꿉니다');
      if (!verifyPassword(String(b.currentPassword || ''), u.pw)) fail(400, '지금 비밀번호가 틀렸습니다');
      if (String(b.newPassword).length < MIN_PASSWORD) fail(400, `비밀번호는 ${MIN_PASSWORD}자 이상입니다`);
      q.setPw.run(hashPassword(String(b.newPassword)), u.id);
      q.deleteOtherSessions.run(u.id, c.auth.tokenId);
    }
    // SSO 사용자의 이름은 Begent 계정을 따른다 (로그인·웹훅 때 맞춤)
    const name = b.name !== undefined && !u.sso_sub ? clean(b.name, 40) || u.username : u.name;
    const role = b.role === 'teacher' || b.role === 'student' ? b.role : u.role;
    q.setName.run(name, role, u.id);
    return { user: userOut(q.userById.get(u.id)) };
  });

  r.get('/api/users/search', (c) => {
    const w = clean(c.url.searchParams.get('q'), 40).replace(/[\\%_]/g, (x) => `\\${x}`);
    if (!w) return { users: [] };
    return { users: q.search.all(`%${w}%`, `%${w}%`).filter((u) => u.id !== c.auth.user.id).map(userOut) };
  });

  // 관리자: 가입한 회원 목록 (비밀번호·토큰은 내보내지 않는다)
  r.get('/api/admin/users', (c) => {
    if (!c.auth.user.isAdmin) fail(403, '관리자만 볼 수 있습니다');
    const users = q.adminUsers.all().map((u) => ({
      ...userOut(u), createdAt: u.created_at, lastActive: u.last_active || null,
      online: live.online(u.id), workbooks: u.workbooks, attempts: u.attempts,
    }));
    return { users };
  });

  // API 토큰 (스크립트·Claude Code 에서 문제집 올리기, MCP 헤더 인증)
  r.get('/api/tokens', (c) => ({ tokens: q.apiTokens.all(c.auth.user.id) }));
  r.post('/api/tokens', async (c) => {
    const b = await c.body();
    const token = newToken('pgt');
    q.insertToken.run(hashToken(token), c.auth.user.id, 'api', clean(b.name, 60) || 'API 토큰', now(), null);
    return { token };
  });
  r.del('/api/tokens/:id', (c) => {
    if (!q.deleteApiToken.run(Number(c.p.id), c.auth.user.id).changes) fail(404, '토큰이 없습니다');
    return { ok: true };
  });
}
