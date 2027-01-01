// 서버 API 와 실시간 이벤트(SSE)
import { platform } from './util.js';

const TOKEN_KEY = 'pulgo.token';
const USER_KEY = 'pulgo.user';

export const session = {
  token: localStorage.getItem(TOKEN_KEY) || '',
  user: JSON.parse(localStorage.getItem(USER_KEY) || 'null'),
  clientId: null,
  set(token, user) {
    this.token = token;
    this.user = user;
    if (token) localStorage.setItem(TOKEN_KEY, token); else localStorage.removeItem(TOKEN_KEY);
    if (user) localStorage.setItem(USER_KEY, JSON.stringify(user)); else localStorage.removeItem(USER_KEY);
  },
};

export class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export async function api(method, path, body, { raw = false, headers = {} } = {}) {
  const opts = { method, headers: { ...headers } };
  if (session.token) opts.headers.authorization = `Bearer ${session.token}`;
  if (body !== undefined) {
    if (body instanceof Blob || body instanceof ArrayBuffer) opts.body = body;
    else { opts.headers['content-type'] = 'application/json'; opts.body = JSON.stringify(body); }
  }
  let res;
  try { res = await fetch(path, opts); } catch { throw new ApiError(0, '서버에 연결할 수 없습니다. 인터넷 연결을 확인하세요'); }
  if (raw) return res;
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && session.token && path !== '/api/login') {
    session.set('', null);
    bus.emit('logout');
  }
  if (!res.ok) throw new ApiError(res.status, data.error || `오류 (${res.status})`);
  return data;
}
export const get = (p) => api('GET', p);
export const post = (p, b = {}) => api('POST', p, b);
export const put = (p, b = {}) => api('PUT', p, b);
export const patch = (p, b = {}) => api('PATCH', p, b);
export const del = (p) => api('DELETE', p);

// 간단한 이벤트 버스
export const bus = {
  map: new Map(),
  on(ev, fn) { if (!this.map.has(ev)) this.map.set(ev, new Set()); this.map.get(ev).add(fn); return () => this.map.get(ev).delete(fn); },
  emit(ev, d) { for (const fn of this.map.get(ev) || []) { try { fn(d); } catch (e) { console.error(ev, e); } } },
};

const EVENTS = ['hello', 'position', 'explanation', 'graded', 'question', 'items-added', 'workbook-added', 'workbook-shared', 'room-request', 'room-approved', 'room-removed', 'message', 'chat', 'presence', 'friend-added', 'student-added',
  'call-ring', 'call-cancel', 'call-ended', 'call-peer-joined', 'call-peer-left', 'call-peer-state', 'call-declined', 'rtc', 'room-event', 'pointer'];

let es = null;
let everConnected = false;
// 다시 연결되면(앱이 AI 앱에 갔다 돌아오는 등) 놓친 알림을 화면이 다시 확인하도록 'resync' 를 알린다
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || !session.token) return;
  if (!es || es.readyState === EventSource.CLOSED) connectLive();
  bus.emit('resync');
});
export function connectLive() {
  es?.close();
  if (!session.token) return;
  es = new EventSource(`/api/events?token=${encodeURIComponent(session.token)}&platform=${platform}`);
  for (const ev of EVENTS) {
    es.addEventListener(ev, (e) => {
      const d = JSON.parse(e.data);
      if (ev === 'hello') {
        session.clientId = d.clientId;
        bus.emit('connected', d);
        if (everConnected) bus.emit('resync');
        everConnected = true;
      }
      bus.emit(ev, d);
    });
  }
  es.onerror = () => {
    session.clientId = null;
    bus.emit('disconnected');
    if (es.readyState === EventSource.CLOSED) setTimeout(connectLive, 3000);
  };
}
export function disconnectLive() { es?.close(); es = null; session.clientId = null; }

// clientId 가 준비될 때까지 기다린다
export function whenConnected() {
  if (session.clientId) return Promise.resolve(session.clientId);
  return new Promise((resolve) => { const off = bus.on('connected', (d) => { off(); resolve(d.clientId); }); });
}
