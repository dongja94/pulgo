// 실시간 이벤트 허브 (SSE). 기기(클라이언트) 하나가 /api/events 로 스트림 하나를 연다.
// - 사용자에게: 대화 메시지, 전화, Claude 설명, 질문 알림
// - 스터디방에 들어간 클라이언트에게: 방 이벤트 (화면 이동, 판서, 정답 제출 …)
// - 통화(space) 참가자끼리: WebRTC 시그널
import crypto from 'node:crypto';

const clients = new Map();        // clientId → { res, userId, name, username, platform, rooms:Set, spaces:Set, at }
const byUser = new Map();         // userId → Set(clientId)
const spaces = new Map();         // space('c12' 대화방, 'r3' 스터디방) → Map(clientId → { userId, name, video, mic, cam })
const hooks = { leaveRoom: null, presence: null };

export const live = {
  hooks,

  open(req, res, user, platform) {
    const id = crypto.randomBytes(9).toString('base64url');
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      'x-accel-buffering': 'no',
      connection: 'keep-alive',
    });
    res.write('retry: 3000\n\n');
    const c = { res, userId: user.id, name: user.name || user.username, username: user.username, platform, rooms: new Set(), spaces: new Set(), at: Date.now() };
    clients.set(id, c);
    const wasOnline = byUser.has(user.id);
    if (!byUser.has(user.id)) byUser.set(user.id, new Set());
    byUser.get(user.id).add(id);
    write(res, 'hello', { clientId: id });
    if (!wasOnline) hooks.presence?.(user.id, true);
    const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
    req.on('close', () => {
      clearInterval(ping);
      live.close(id);
    });
    return id;
  },

  close(id) {
    const c = clients.get(id);
    if (!c) return;
    clients.delete(id);
    for (const s of [...c.spaces]) live.leaveSpace(s, id);
    for (const r of [...c.rooms]) hooks.leaveRoom?.(r, id, c);
    const set = byUser.get(c.userId);
    set?.delete(id);
    if (set && !set.size) {
      byUser.delete(c.userId);
      hooks.presence?.(c.userId, false);
    }
  },

  client: (id) => clients.get(String(id || '')),
  online: (userId) => byUser.has(userId),

  toUser(userId, event, data, exceptClient) {
    for (const id of byUser.get(userId) || []) if (id !== exceptClient) write(clients.get(id).res, event, data);
  },
  toClient(id, event, data) {
    const c = clients.get(id);
    if (c) write(c.res, event, data);
  },
  toClients(ids, event, data, except) {
    for (const id of ids) if (id !== except) live.toClient(id, event, data);
  },

  // ----- 통화 공간 -----
  space: (s) => spaces.get(s),
  spaceList(s) {
    const m = spaces.get(s);
    return m ? [...m.entries()].map(([clientId, p]) => ({ clientId, ...p })) : [];
  },
  joinSpace(s, clientId, info) {
    const c = clients.get(clientId);
    if (!c) return null;
    let m = spaces.get(s);
    if (!m) { m = new Map(); spaces.set(s, m); }
    // 같은 사용자의 다른 기기는 통화에서 뺀다 (기기 하나만 참가)
    for (const [cid, p] of [...m]) if (p.userId === c.userId && cid !== clientId) live.leaveSpace(s, cid);
    const others = [...m.keys()];
    m.set(clientId, { userId: c.userId, name: c.name, video: !!info.video, mic: true, cam: !!info.video });
    c.spaces.add(s);
    live.toClients(others, 'call-peer-joined', { space: s, clientId, userId: c.userId, name: c.name, video: !!info.video });
    return others;
  },
  leaveSpace(s, clientId) {
    const m = spaces.get(s);
    if (!m || !m.has(clientId)) return false;
    m.delete(clientId);
    clients.get(clientId)?.spaces.delete(s);
    live.toClients([...m.keys()], 'call-peer-left', { space: s, clientId });
    if (!m.size) spaces.delete(s);
    hooks.spaceChanged?.(s, m.size);
    return true;
  },
  updateSpace(s, clientId, patch) {
    const p = spaces.get(s)?.get(clientId);
    if (!p) return;
    Object.assign(p, patch);
    live.toClients([...spaces.get(s).keys()], 'call-peer-state', { space: s, clientId, ...patch }, clientId);
  },
};

function write(res, event, data) {
  try { res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); } catch { /* 끊긴 연결 */ }
}
