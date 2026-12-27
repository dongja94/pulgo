// HTTP 도우미
export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
export const fail = (status, message) => { throw new HttpError(status, message); };

export function json(res, status, obj, headers = {}) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    ...headers,
  });
  res.end(body);
}

export async function readRaw(req, limit) {
  const chunks = [];
  let n = 0;
  for await (const c of req) {
    n += c.length;
    if (n > limit) fail(413, '요청이 너무 큽니다');
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}

export async function readJson(req, limit = 2 * 1024 * 1024) {
  const raw = (await readRaw(req, limit)).toString('utf8');
  if (!raw) return {};
  try {
    const v = JSON.parse(raw);
    return v && typeof v === 'object' ? v : {};
  } catch { fail(400, 'JSON 형식이 아닙니다'); }
}

// 글자 정리: 제어문자 제거, 길이 제한
export const clean = (s, max = 200) => String(s ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, max);
export const int = (v, d = null) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? d : Math.trunc(Number(v)));

export function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export const isHttps = (req) => req.headers['x-forwarded-proto'] === 'https';
export const origin = (req) => process.env.PUBLIC_URL || `${isHttps(req) ? 'https' : 'http'}://${req.headers['x-forwarded-host'] || req.headers.host}`;
export const clientIp = (req) => String(req.headers['x-real-ip'] || req.socket.remoteAddress || '');

// IP 별 간단한 횟수 제한
export function limiter(max, windowMs) {
  const m = new Map();
  setInterval(() => { const t = Date.now(); for (const [k, v] of m) if (v.until < t) m.delete(k); }, windowMs).unref();
  return (key) => {
    const t = Date.now();
    const r = m.get(key);
    if (!r || r.until < t) { m.set(key, { n: 1, until: t + windowMs }); return; }
    if (++r.n > max) fail(429, '요청이 너무 많습니다. 잠시 뒤 다시 해 보세요');
  };
}
