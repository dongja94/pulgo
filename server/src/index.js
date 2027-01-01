// 풀고(pulgo) 서버: 문제집 + 풀이 노트 + 그룹스터디 + 채팅·통화 + Claude 커넥터(MCP)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { HttpError, json, readJson, clean, origin, clientIp } from './http.js';
import { getAuth, checkLogin, authRoutes, connectorsOut, SSO_ON, LOCAL_FORM } from './auth.js';
import { ssoHandle, ssoRoutes } from './sso.js';
import { live } from './live.js';
import { workbookRoutes, serveAsset } from './workbooks.js';
import { wrongnoteRoutes } from './wrongnote.js';
import { langRoutes } from './lang.js';
import { aiRoutes } from './ai.js';
import { socialRoutes } from './social.js';
import { roomRoutes } from './rooms.js';
import { oauthRoutes } from './oauth.js';
import { mcpRoutes } from './mcp.js';

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC = path.join(import.meta.dirname, '..', 'public');
const VERSION = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'package.json'), 'utf8')).version;
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8',
};

// ---------- 라우터 ----------
const routes = [];
const toRe = (p) => new RegExp(`^${p.replace(/:(\w+)/g, '(?<$1>[^/]+)')}$`);
const add = (method) => (p, handler, opts = {}) => routes.push({ method, re: toRe(p), handler, opts });
const r = { get: add('GET'), post: add('POST'), put: add('PUT'), patch: add('PATCH'), del: add('DELETE') };

authRoutes(r);
ssoRoutes(r);
workbookRoutes(r);
wrongnoteRoutes(r);
langRoutes(r);
aiRoutes(r);
socialRoutes(r);
roomRoutes(r);

const oauth = oauthRoutes({ json, fail: (s, m) => { throw new HttpError(s, m); }, clean, clientIp, origin, getAuth: (req) => getAuth(req), checkLogin, sso: SSO_ON, localForm: LOCAL_FORM });
const mcp = mcpRoutes({ oauth });

// Claude 연결(OAuth) 관리
r.get('/api/ai/grants', (c) => ({ grants: oauth.listGrants(c.auth), connected: oauth.connectedAis(c.auth.user.id, connectorsOut(c.auth.user.id).map((x) => x.id)) }));
r.del('/api/ai/grants/:id', (c) => { oauth.dropGrant(c.auth, c.p.id); return { ok: true }; });

// 실시간 스트림
r.get('/api/events', (c) => {
  live.open(c.req, c.res, c.auth.user, clean(c.url.searchParams.get('platform'), 20) || 'web');
});

r.get('/health', () => ({ ok: true, version: VERSION, turn: !!process.env.TURN_SECRET }), { public: true });

// ---------- 정적 파일 ----------
function setSecurityHeaders(res) {
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('referrer-policy', 'same-origin');
  res.setHeader('content-security-policy',
    "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; " +
    "script-src 'self'; connect-src 'self' https://api.anthropic.com https://api.openai.com https://generativelanguage.googleapis.com; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  res.setHeader('permissions-policy', 'camera=(self), microphone=(self), display-capture=(self), clipboard-write=(self)');
}

function serveStatic(req, res, rel) {
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC)) return false;
  let st;
  try { st = fs.statSync(file); } catch { return false; }
  if (!st.isFile()) return false;
  const ext = path.extname(file);
  const isHtml = ext === '.html';
  const etag = `"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
  if (req.headers['if-none-match'] === etag) { res.writeHead(304); res.end(); return true; }
  res.writeHead(200, {
    'content-type': MIME[ext] || 'application/octet-stream',
    'content-length': st.size,
    etag,
    'cache-control': rel.startsWith('/vendor/') ? 'public, max-age=604800' : 'no-cache',
  });
  if (req.method === 'HEAD') res.end();
  else fs.createReadStream(file).pipe(res);
  return isHtml || true;
}

// 앱 화면(SPA): 이 경로들은 index.html
const SPA = /^\/(?:$|r\/[a-z0-9]{4,16}$|w\/\d+$|app$)/;

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  try {
    // OAuth·MCP (CORS 는 각자 처리)
    if (p === '/mcp') return await mcp.handle(req, res);
    if (await oauth.handle(req, res, url)) return;
    if (await ssoHandle(req, res, url)) return;

    setSecurityHeaders(res);
    if (p.startsWith('/api/') || p === '/health') {
      if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
      for (const rt of routes) {
        if (rt.method !== req.method) continue;
        const m = rt.re.exec(p);
        if (!m) continue;
        const auth = getAuth(req, url);
        if (!auth && !rt.opts.public && !rt.opts.optional) return json(res, 401, { error: '로그인이 필요합니다' });
        const c = { req, res, url, p: m.groups || {}, auth, body: (limit) => readJson(req, limit) };
        const out = await rt.handler(c);
        if (out !== undefined && !res.headersSent) json(res, 200, out);
        return;
      }
      return json(res, 404, { error: '없는 주소입니다' });
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'GET 만 됩니다' });
    if (p.startsWith('/assets/')) {
      const name = p.slice(8);
      if (/^[a-f0-9]{24}\.(png|jpg|gif|webp|svg)$/.test(name) && serveAsset(req, res, name)) return;
      return json(res, 404, { error: '그림이 없습니다' });
    }
    if (p === '/.well-known/assetlinks.json' && serveStatic(req, res, '/assetlinks.json')) return;
    if (SPA.test(p)) return serveStatic(req, res, '/index.html');
    if (!p.includes('..') && serveStatic(req, res, p)) return;
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('없는 페이지입니다');
  } catch (e) {
    if (e instanceof HttpError) {
      if (!res.headersSent) json(res, e.status, { error: e.message });
      else res.end();
      return;
    }
    console.error(new Date().toISOString(), req.method, p, e);
    if (!res.headersSent) json(res, 500, { error: '서버 오류가 났습니다' });
    else res.end();
  }
});

server.requestTimeout = 0;
server.headersTimeout = 60_000;
server.listen(PORT, () => console.log(`pulgo ${VERSION} listening on :${PORT}`));
