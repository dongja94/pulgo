// Begent 통합 로그인(SSO, sso.begentgroup.com) — OpenID Connect Authorization Code + PKCE
// SSO 는 "이 사람이 누구인가(sub)" 만 알려 준다. sub 로 로컬 사용자를 찾아 풀고가 원래 쓰던 세션 토큰을 발급한다.
// 처음 들어온 사람은 "예전 풀고 아이디 연결" 또는 "새로 시작" 을 고른다 (이메일·아이디가 같아도 자동 연결하지 않는다).
import crypto from 'node:crypto';
import { db, now, USERNAME_RE } from './db.js';
import { fail, clean, parseCookies, isHttps, clientIp, limiter, origin, readRaw } from './http.js';
import { SSO_ISSUER as ISSUER, SSO_ON, createSession, checkLogin, userOut } from './auth.js';

const CLIENT_ID = process.env.SSO_CLIENT_ID || '';
const CLIENT_SECRET = process.env.SSO_CLIENT_SECRET || '';
const WEBHOOK_SECRET = process.env.SSO_WEBHOOK_SECRET || '';
const TX_KEY = crypto.createHash('sha256').update('sso-tx:' + (CLIENT_SECRET || CLIENT_ID)).digest();
const TX_MS = 10 * 60_000;
const linkLimit = limiter(10, 10 * 60_000);

const q = {
  bySub: db.prepare('SELECT * FROM users WHERE sso_sub = ?'),
  byId: db.prepare('SELECT * FROM users WHERE id = ?'),
  byName: db.prepare('SELECT id FROM users WHERE username = ?'),
  setSub: db.prepare('UPDATE users SET sso_sub = ? WHERE id = ? AND sso_sub IS NULL'),
  setName: db.prepare('UPDATE users SET name = ? WHERE id = ?'),
  insert: db.prepare("INSERT INTO users (username, name, pw, role, is_admin, created_at, sso_sub) VALUES (?, ?, '!sso', ?, 0, ?, ?)"),
  dropTokens: db.prepare('DELETE FROM tokens WHERE user_id = ?'),
  disable: db.prepare("UPDATE users SET sso_sub = NULL, pw = '!deleted' WHERE id = ?"),
};

const b64u = (b) => Buffer.from(b).toString('base64url');
const rand = (n = 32) => b64u(crypto.randomBytes(n));
const hmac = (s) => crypto.createHmac('sha256', TX_KEY).update(s).digest('base64url');
const safePath = (p) => { const s = String(p || '/'); return s.startsWith('/') && !s.startsWith('//') && !s.includes('\\') ? s : '/'; };
const redirectUri = (req) => `${origin(req)}/auth/sso/callback`;

// 1회용 값 (서버 메모리): 콜백 → 화면으로 세션 토큰 넘기기, 처음 온 사람의 연결 대기
const once = new Map(); // code → { token, user, exp }
const pending = new Map(); // linkToken → { claims, returnTo, exp }
setInterval(() => { const t = Date.now(); for (const m of [once, pending]) for (const [k, v] of m) if (v.exp < t) m.delete(k); }, 60_000).unref();

function startLogin(req, returnTo, prompt) {
  const state = rand(16), nonce = rand(16), verifier = rand(32);
  const challenge = b64u(crypto.createHash('sha256').update(verifier).digest());
  const u = new URL(ISSUER + '/authorize');
  u.search = new URLSearchParams({
    client_id: CLIENT_ID, redirect_uri: redirectUri(req), response_type: 'code',
    scope: 'openid profile email', state, nonce, code_challenge: challenge, code_challenge_method: 'S256',
    ...(prompt ? { prompt } : {}),
  });
  const payload = b64u(JSON.stringify({ state, nonce, verifier, returnTo: safePath(returnTo), exp: Date.now() + TX_MS }));
  return { url: u.toString(), tx: `${payload}.${hmac(payload)}` };
}

async function exchangeCode(req, code, verifier) {
  const r = await fetch(ISSUER + '/token', {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      ...(CLIENT_SECRET ? { authorization: 'Basic ' + Buffer.from(`${encodeURIComponent(CLIENT_ID)}:${encodeURIComponent(CLIENT_SECRET)}`).toString('base64') } : {}),
    },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri(req), code_verifier: verifier, client_id: CLIENT_ID }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`토큰 교환 실패: ${j.error || r.status} ${j.error_description || ''}`);
  return j;
}

let jwks = { at: 0, keys: [] };
async function getKey(kid) {
  const find = () => jwks.keys.find((k) => k.kid === kid);
  if (!find() || Date.now() - jwks.at > 3600_000) {
    const r = await fetch(ISSUER + '/jwks.json');
    jwks = { at: Date.now(), keys: (await r.json()).keys || [] };
  }
  const jwk = find();
  if (!jwk) throw new Error('알 수 없는 서명 키');
  return crypto.createPublicKey({ key: jwk, format: 'jwk' });
}

async function verifyIdToken(token, nonce) {
  const [h, p, s] = String(token).split('.');
  if (!h || !p || !s) throw new Error('id_token 형식 오류');
  const head = JSON.parse(Buffer.from(h, 'base64url'));
  if (head.alg !== 'RS256') throw new Error('지원하지 않는 alg');
  if (!crypto.verify('RSA-SHA256', Buffer.from(`${h}.${p}`), await getKey(head.kid), Buffer.from(s, 'base64url'))) throw new Error('id_token 서명 오류');
  const c = JSON.parse(Buffer.from(p, 'base64url'));
  if (c.iss !== ISSUER) throw new Error('iss 불일치');
  if (c.aud !== CLIENT_ID) throw new Error('aud 불일치');
  if (c.exp < Date.now() / 1000 - 60) throw new Error('토큰 만료');
  if (c.nonce !== nonce) throw new Error('nonce 불일치');
  if (!c.sub) throw new Error('sub 없음');
  return c;
}

function verifyWebhook(raw, header) {
  const m = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(String(header || ''));
  if (!m || !WEBHOOK_SECRET) throw new Error('서명 없음');
  if (Math.abs(Date.now() / 1000 - Number(m[1])) > 600) throw new Error('오래된 웹훅');
  const want = crypto.createHmac('sha256', WEBHOOK_SECRET).update(`${m[1]}.${raw}`).digest('hex');
  if (!crypto.timingSafeEqual(Buffer.from(want), Buffer.from(m[2]))) throw new Error('서명 불일치');
  return JSON.parse(raw);
}

const ssoName = (c) => clean(c.name, 40) || clean(c.preferred_username, 40);

// 로그인 성공: 세션 쿠키 + 화면이 토큰을 받아 갈 1회용 코드
function finish(req, res, user, returnTo) {
  const { token, cookie } = createSession(req, user.id, 'Begent 계정');
  res.setHeader('set-cookie', [cookie, txClear(req)]);
  // OAuth(AI 커넥터) 동의 화면으로 돌아가는 경우엔 쿠키만 있으면 된다
  if (returnTo.startsWith('/oauth/')) return redirect(res, returnTo);
  const code = rand(24);
  once.set(code, { token, user: userOut(user), exp: Date.now() + 2 * 60_000 });
  redirect(res, `/?sso=${code}`);
}

const txCookie = (req, v, age) => `sso_tx=${v}; Path=/auth/sso; HttpOnly; SameSite=Lax; Max-Age=${age}${isHttps(req) ? '; Secure' : ''}`;
const txClear = (req) => txCookie(req, '', 0);
function redirect(res, location) {
  res.writeHead(302, { location, 'cache-control': 'no-store' });
  res.end();
}
function errorPage(res, message) {
  const esc = (s) => String(s).replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
  res.writeHead(400, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  res.end(`<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>로그인 실패 · 풀고</title><link rel="stylesheet" href="/style.css"></head>
<body class="oauth-page"><main class="oauth-box"><div class="oauth-brand"><img src="/icon.png" alt=""><span>풀고</span></div>
<h1>로그인하지 못했어요</h1><p class="error">${esc(message)}</p><p><a class="btn primary" href="/auth/sso/start">다시 로그인</a> <a class="btn" href="/">처음으로</a></p></main></body></html>`);
}

// /auth/sso/* (API 가 아닌 브라우저 이동 경로). 처리했으면 true
export async function ssoHandle(req, res, url) {
  const p = url.pathname;
  if (!p.startsWith('/auth/sso/')) return false;
  if (!SSO_ON) { errorPage(res, 'Begent 계정 로그인이 아직 설정되지 않았습니다.'); return true; }

  if (p === '/auth/sso/start' && req.method === 'GET') {
    const { url: to, tx } = startLogin(req, url.searchParams.get('return') || '/', url.searchParams.get('prompt') === 'login' ? 'login' : '');
    res.setHeader('set-cookie', txCookie(req, tx, TX_MS / 1000));
    redirect(res, to);
    return true;
  }

  if (p === '/auth/sso/callback' && req.method === 'GET') {
    const sp = url.searchParams;
    try {
      if (sp.get('error')) throw new Error(sp.get('error') === 'access_denied' ? '로그인을 취소했어요.' : `SSO 오류: ${sp.get('error')} ${sp.get('error_description') || ''}`);
      const [payload, sig] = String(parseCookies(req.headers.cookie).sso_tx || '').split('.');
      if (!payload || !sig || hmac(payload) !== sig) throw new Error('로그인 요청 정보가 없습니다. 다시 시도하세요.');
      const tx = JSON.parse(Buffer.from(payload, 'base64url'));
      if (tx.exp < Date.now()) throw new Error('로그인 시간이 지났습니다. 다시 시도하세요.');
      if (sp.get('state') !== tx.state) throw new Error('state 불일치. 다시 시도하세요.');
      const tokens = await exchangeCode(req, String(sp.get('code') || ''), tx.verifier);
      const claims = await verifyIdToken(tokens.id_token, tx.nonce);
      const user = q.bySub.get(claims.sub);
      if (user) {
        const name = ssoName(claims);
        if (name && name !== user.name) q.setName.run(name, user.id);
        return finish(req, res, q.byId.get(user.id), tx.returnTo), true;
      }
      // 처음 온 사람: 연결 화면으로
      const linkToken = rand(24);
      pending.set(linkToken, {
        claims: { sub: claims.sub, name: ssoName(claims), username: String(claims.preferred_username || '').toLowerCase() },
        returnTo: tx.returnTo, exp: Date.now() + TX_MS,
      });
      res.setHeader('set-cookie', txClear(req));
      redirect(res, `/?link=${linkToken}`);
    } catch (e) {
      res.setHeader('set-cookie', txClear(req));
      errorPage(res, e.message);
    }
    return true;
  }

  if (p === '/auth/sso/webhook' && req.method === 'POST') {
    let ev;
    try { ev = verifyWebhook((await readRaw(req, 64 * 1024)).toString('utf8'), req.headers['x-sso-signature']); } catch {
      res.writeHead(401); res.end(); return true;
    }
    const user = ev?.data?.sub ? q.bySub.get(ev.data.sub) : null;
    if (user) {
      if (ev.type === 'user.deleted') {
        // Begent 계정 탈퇴: 세션·토큰·AI 연결을 모두 끊고 로그인할 수 없게 한다 (만든 문제집 등 데이터는 남긴다)
        q.dropTokens.run(user.id);
        db.prepare('DELETE FROM oauth_grants WHERE user_id = ?').run(user.id);
        q.disable.run(user.id);
      } else if (ev.type === 'user.updated') {
        const name = ssoName(ev.data);
        if (name) q.setName.run(name, user.id);
      }
      // user.logout 은 무시한다 (다른 기기에서 SSO 로그아웃해도 아이 태블릿 로그인은 유지)
    }
    res.writeHead(200); res.end();
    return true;
  }

  res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
  res.end('없는 페이지입니다');
  return true;
}

function uniqueName(base) {
  let b = String(base || '').toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 16);
  if (!USERNAME_RE.test(b)) b = `user${crypto.randomInt(1000, 9999)}`;
  if (!q.byName.get(b)) return b;
  for (let i = 2; i < 1000; i++) if (!q.byName.get(`${b}_${i}`)) return `${b}_${i}`;
  return `${b.slice(0, 10)}_${crypto.randomInt(100000, 999999)}`;
}

export function ssoRoutes(r) {
  // 콜백이 준 1회용 코드 → 세션 토큰 (화면은 토큰을 localStorage 에, 앱은 네이티브 저장소에 둔다)
  r.post('/api/auth/sso/session', async (c) => {
    const b = await c.body();
    const v = once.get(String(b.code || ''));
    once.delete(String(b.code || ''));
    if (!v || v.exp < Date.now()) fail(400, '로그인 정보가 지났습니다. 다시 로그인하세요');
    return { token: v.token, user: v.user };
  }, { public: true });

  // 처음 온 사람: 연결 화면에 보여 줄 정보
  r.get('/api/auth/sso/pending', (c) => {
    const v = pending.get(String(c.url.searchParams.get('t') || ''));
    if (!v || v.exp < Date.now()) fail(400, '시간이 지났습니다. 다시 로그인하세요');
    return { name: v.claims.name, username: v.claims.username, suggested: uniqueName(v.claims.username) };
  }, { public: true });

  // 예전 풀고 아이디 연결(existing) 또는 새로 시작(new)
  r.post('/api/auth/sso/link', async (c) => {
    const b = await c.body();
    const key = String(b.linkToken || '');
    const v = pending.get(key);
    if (!v || v.exp < Date.now()) fail(400, '시간이 지났습니다. 다시 로그인하세요');
    if (q.bySub.get(v.claims.sub)) fail(409, '이미 연결된 Begent 계정입니다. 다시 로그인하세요');
    let userId;
    if (b.mode === 'existing') {
      linkLimit(clientIp(c.req));
      const u = checkLogin(c.req, b.username, b.password);
      if (q.byId.get(u.id).sso_sub) fail(409, '이 풀고 아이디는 이미 다른 Begent 계정과 연결돼 있습니다');
      if (!q.setSub.run(v.claims.sub, u.id).changes) fail(409, '연결하지 못했습니다. 다시 시도하세요');
      if (v.claims.name) q.setName.run(v.claims.name, u.id);
      userId = u.id;
    } else if (b.mode === 'new') {
      const role = b.role === 'teacher' ? 'teacher' : 'student';
      const username = uniqueName(v.claims.username);
      userId = Number(q.insert.run(username, v.claims.name || username, role, now(), v.claims.sub).lastInsertRowid);
    } else fail(400, 'mode 는 existing 또는 new 입니다');
    pending.delete(key);
    const { token, cookie } = createSession(c.req, userId, clean(b.device, 60) || 'Begent 계정');
    c.res.setHeader('set-cookie', cookie);
    return { token, user: userOut(q.byId.get(userId)), returnTo: v.returnTo };
  }, { public: true });
}
