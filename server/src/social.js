// 친구, 대화(1:1·단체·스터디방), 음성·영상통화 (WebRTC mesh 시그널은 SSE 로 중계)
import crypto from 'node:crypto';
import { db, now, tx } from './db.js';
import { fail, clean, int } from './http.js';
import { userByName, userOut } from './auth.js';
import { live } from './live.js';
import { studentsOf, supervisorsOf } from './workbooks.js';

const TURN_SECRET = process.env.TURN_SECRET || '';
const TURN_HOST = process.env.TURN_HOST || '';
const TURN_PORT = Number(process.env.TURN_PORT) || 3478;
const MAX_CALL = 6;

const q = {
  friends: db.prepare(`SELECT u.id, u.username, u.name, u.role FROM friends f JOIN users u ON u.id = f.friend_id WHERE f.user_id = ? ORDER BY u.name, u.username`),
  addFriend: db.prepare('INSERT OR IGNORE INTO friends (user_id, friend_id, created_at) VALUES (?, ?, ?)'),
  dropFriend: db.prepare('DELETE FROM friends WHERE user_id = ? AND friend_id = ?'),
  followers: db.prepare('SELECT user_id FROM friends WHERE friend_id = ?'),

  chat: db.prepare('SELECT * FROM chats WHERE id = ?'),
  member: db.prepare('SELECT * FROM chat_members WHERE chat_id = ? AND user_id = ?'),
  members: db.prepare('SELECT u.id, u.username, u.name, u.role FROM chat_members m JOIN users u ON u.id = m.user_id WHERE m.chat_id = ? ORDER BY u.name'),
  memberIds: db.prepare('SELECT user_id FROM chat_members WHERE chat_id = ?'),
  myChats: db.prepare(`SELECT c.*, m.last_read,
      (SELECT COUNT(*) FROM messages x WHERE x.chat_id = c.id AND x.id > m.last_read AND (x.user_id IS NULL OR x.user_id != m.user_id)) AS unread,
      (SELECT id FROM messages x WHERE x.chat_id = c.id ORDER BY id DESC LIMIT 1) AS last_id
    FROM chats c JOIN chat_members m ON m.chat_id = c.id AND m.user_id = ? ORDER BY c.updated_at DESC`),
  findDm: db.prepare(`SELECT c.id FROM chats c WHERE c.kind = 'dm'
    AND EXISTS (SELECT 1 FROM chat_members a WHERE a.chat_id = c.id AND a.user_id = ?)
    AND EXISTS (SELECT 1 FROM chat_members b WHERE b.chat_id = c.id AND b.user_id = ?)`),
  insertChat: db.prepare('INSERT INTO chats (kind, name, created_at, updated_at) VALUES (?, ?, ?, ?)'),
  addMember: db.prepare('INSERT OR IGNORE INTO chat_members (chat_id, user_id, last_read) VALUES (?, ?, COALESCE((SELECT MAX(id) FROM messages WHERE chat_id = ?), 0))'),
  dropMember: db.prepare('DELETE FROM chat_members WHERE chat_id = ? AND user_id = ?'),
  touchChat: db.prepare('UPDATE chats SET updated_at = ? WHERE id = ?'),
  setRead: db.prepare('UPDATE chat_members SET last_read = MAX(last_read, ?) WHERE chat_id = ? AND user_id = ?'),
  insertMsg: db.prepare('INSERT INTO messages (chat_id, user_id, kind, text, data, created_at) VALUES (?, ?, ?, ?, ?, ?)'),
  msg: db.prepare('SELECT m.*, u.username, u.name FROM messages m LEFT JOIN users u ON u.id = m.user_id WHERE m.id = ?'),
  msgs: db.prepare(`SELECT m.*, u.username, u.name FROM messages m LEFT JOIN users u ON u.id = m.user_id
    WHERE m.chat_id = ? AND m.id < ? ORDER BY m.id DESC LIMIT ?`),
};

export const msgOut = (m) => ({
  id: m.id, chatId: m.chat_id, kind: m.kind, text: m.text, data: m.data ? JSON.parse(m.data) : null,
  user: m.user_id ? { id: m.user_id, username: m.username, name: m.name || m.username } : null, createdAt: m.created_at,
});

// 통화 공간 권한: 'c12' → 대화방 12 의 멤버, 'r3' → 스터디방 3 의 멤버 (rooms.js 가 등록)
export const spaceCheck = {
  c: (auth, id) => !!q.member.get(id, auth.user.id),
  r: null,
};
function checkSpace(auth, space) {
  const m = /^([cr])(\d+)$/.exec(String(space || ''));
  if (!m || !spaceCheck[m[1]] || !spaceCheck[m[1]](auth, Number(m[2]))) fail(403, '이 통화에 참가할 수 없습니다');
  return { kind: m[1], id: Number(m[2]) };
}

export function chatOut(c, uid) {
  const members = q.members.all(c.id).map((u) => ({ ...userOut(u), online: live.online(u.id) }));
  const others = members.filter((m) => m.id !== uid);
  const last = c.last_id ? q.msg.get(c.last_id) : null;
  const inCall = live.spaceList(`c${c.id}`);
  return {
    id: c.id, kind: c.kind, name: c.name || others.map((m) => m.name).join(', ') || '나',
    members, unread: c.unread ?? 0, lastMessage: last ? msgOut(last) : null, updatedAt: c.updated_at,
    inCall: inCall.length ? { count: inCall.length, video: inCall.some((p) => p.video) } : null,
  };
}

export function postMessage(chatId, userId, kind, text, data = null) {
  const t = now();
  const id = Number(q.insertMsg.run(chatId, userId, kind, text, data ? JSON.stringify(data) : null, t).lastInsertRowid);
  q.touchChat.run(t, chatId);
  if (userId) q.setRead.run(id, chatId, userId);
  const m = msgOut(q.msg.get(id));
  for (const { user_id } of q.memberIds.all(chatId)) live.toUser(user_id, 'message', m);
  hooks.onMessage?.(chatId, m);
  return m;
}
export const hooks = { onMessage: null };

export function createChat(kind, name, userIds) {
  return tx(() => {
    const t = now();
    const id = Number(q.insertChat.run(kind, name, t, t).lastInsertRowid);
    for (const u of userIds) q.addMember.run(id, u, id);
    return id;
  });
}
export const addChatMember = (chatId, userId) => q.addMember.run(chatId, userId, chatId);
export const dropChatMember = (chatId, userId) => q.dropMember.run(chatId, userId);
export const chatById = (id) => q.chat.get(id);

function myChat(auth, id) {
  const c = q.chat.get(int(id, -1));
  if (!c || !q.member.get(c.id, auth.user.id)) fail(404, '대화방이 없습니다');
  return c;
}

export function iceServers(userId) {
  const list = [];
  if (TURN_HOST) {
    list.push({ urls: [`stun:${TURN_HOST}:${TURN_PORT}`] });
    if (TURN_SECRET) {
      const username = `${Math.floor(Date.now() / 1000) + 12 * 3600}:pulgo${userId}`;
      const credential = crypto.createHmac('sha1', TURN_SECRET).update(username).digest('base64');
      list.push({ urls: [`turn:${TURN_HOST}:${TURN_PORT}?transport=udp`, `turn:${TURN_HOST}:${TURN_PORT}?transport=tcp`], username, credential });
    }
  } else list.push({ urls: ['stun:stun.l.google.com:19302'] });
  return list;
}

const callStart = new Map(); // space → { t, video }
live.hooks.spaceChanged = (space, size) => {
  if (size) return;
  const st = callStart.get(space);
  callStart.delete(space);
  const m = /^c(\d+)$/.exec(space);
  if (m && st) {
    const sec = Math.round((Date.now() - st.t) / 1000);
    postMessage(Number(m[1]), null, 'system', `${st.video ? '영상' : '음성'}통화가 끝났습니다 (${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')})`);
    for (const { user_id } of q.memberIds.all(Number(m[1]))) live.toUser(user_id, 'call-ended', { space });
  }
  hooks.onCallEnd?.(space);
};
live.hooks.presence = (userId, online) => {
  for (const { user_id } of q.followers.all(userId)) live.toUser(user_id, 'presence', { userId, online });
};

export function socialRoutes(r) {
  // ----- 친구 -----
  // 친구 + 관리학생(내가 감독관) + 감독관(나를 관리). 관리 관계는 친구를 지워도 계속 보인다
  r.get('/api/friends', (c) => {
    const me = c.auth.user.id;
    const m = new Map();
    const put = (u, extra) => { const cur = m.get(u.id) || { ...userOut(u), online: live.online(u.id) }; m.set(u.id, { ...cur, ...extra }); };
    for (const u of q.friends.all(me)) put(u, { friend: true });
    for (const st of studentsOf(me)) put(st, { student: true, scopes: st.scopes });
    for (const sp of supervisorsOf(me)) { const cur = m.get(sp.user.id); put(sp.user, { supervisor: true, supScopes: [...(cur?.supScopes || []), sp.scope] }); }
    return { friends: [...m.values()].sort((a, b) => (b.student || 0) - (a.student || 0) || (b.supervisor || 0) - (a.supervisor || 0) || a.name.localeCompare(b.name, 'ko')) };
  });
  r.post('/api/friends', async (c) => {
    const b = await c.body();
    const u = userByName(b.username);
    if (!u) fail(404, '그런 아이디가 없습니다');
    if (u.id === c.auth.user.id) fail(400, '나 자신은 친구로 추가할 수 없습니다');
    q.addFriend.run(c.auth.user.id, u.id, now());
    q.addFriend.run(u.id, c.auth.user.id, now()); // 서로 친구
    live.toUser(u.id, 'friend-added', { user: c.auth.user });
    return { friend: { ...userOut(u), online: live.online(u.id) } };
  });
  r.del('/api/friends/:id', (c) => { q.dropFriend.run(c.auth.user.id, int(c.p.id)); return { ok: true }; });

  // ----- 대화방 -----
  r.get('/api/chats', (c) => ({ chats: q.myChats.all(c.auth.user.id).map((x) => chatOut(x, c.auth.user.id)) }));
  r.post('/api/chats', async (c) => {
    const b = await c.body();
    const ids = new Set();
    for (const n of Array.isArray(b.usernames) ? b.usernames : []) {
      const u = userByName(n);
      if (!u) fail(404, `${n} 사용자가 없습니다`);
      ids.add(u.id);
    }
    for (const id of Array.isArray(b.userIds) ? b.userIds : []) ids.add(int(id));
    ids.delete(c.auth.user.id);
    if (!ids.size) fail(400, '대화할 사람을 고르세요');
    let id;
    if (ids.size === 1 && !b.group) {
      const other = [...ids][0];
      id = q.findDm.get(c.auth.user.id, other)?.id ?? createChat('dm', '', [c.auth.user.id, other]);
    } else id = createChat('group', clean(b.name, 60), [c.auth.user.id, ...ids]);
    const chat = q.myChats.all(c.auth.user.id).find((x) => x.id === id);
    const out = chatOut(chat, c.auth.user.id);
    for (const m of out.members) if (m.id !== c.auth.user.id) live.toUser(m.id, 'chat', { chatId: id });
    return { chat: out };
  });
  r.get('/api/chats/:id', (c) => {
    myChat(c.auth, c.p.id);
    return { chat: chatOut(q.myChats.all(c.auth.user.id).find((x) => x.id === int(c.p.id)), c.auth.user.id) };
  });
  r.get('/api/chats/:id/messages', (c) => {
    const ch = myChat(c.auth, c.p.id);
    const before = int(c.url.searchParams.get('before'), Number.MAX_SAFE_INTEGER);
    const list = q.msgs.all(ch.id, before, Math.min(100, int(c.url.searchParams.get('limit'), 50))).reverse().map(msgOut);
    if (list.length) q.setRead.run(list[list.length - 1].id, ch.id, c.auth.user.id);
    return { messages: list };
  });
  r.post('/api/chats/:id/messages', async (c) => {
    const ch = myChat(c.auth, c.p.id);
    const b = await c.body();
    const text = clean(b.text, 4000);
    let kind = 'text';
    let data = null;
    if (b.kind === 'item' && b.data) {
      kind = 'item';
      data = { workbookId: int(b.data.workbookId), itemId: int(b.data.itemId), title: clean(b.data.title, 200) };
    } else if (b.kind === 'solution' && b.data) {
      const so = db.prepare('SELECT code, item FROM solutions WHERE code = ? AND user_id = ?').get(String(b.data.code), c.auth.user.id);
      if (!so) fail(400, '풀이를 찾을 수 없습니다');
      kind = 'solution';
      data = { code: so.code, title: JSON.parse(so.item).title || '풀이' };
    }
    if (!text && !data) fail(400, '내용을 쓰세요');
    return { message: postMessage(ch.id, c.auth.user.id, kind, text, data) };
  });
  r.post('/api/chats/:id/read', async (c) => {
    const ch = myChat(c.auth, c.p.id);
    const b = await c.body();
    q.setRead.run(int(b.messageId, 0), ch.id, c.auth.user.id);
    return { ok: true };
  });
  r.post('/api/chats/:id/invite', async (c) => {
    const ch = myChat(c.auth, c.p.id);
    if (ch.kind !== 'group') fail(400, '단체방에서만 초대할 수 있습니다');
    const b = await c.body();
    const names = [];
    for (const n of Array.isArray(b.usernames) ? b.usernames : []) {
      const u = userByName(n);
      if (u && !q.member.get(ch.id, u.id)) { addChatMember(ch.id, u.id); names.push(u.name || u.username); live.toUser(u.id, 'chat', { chatId: ch.id }); }
    }
    if (names.length) postMessage(ch.id, null, 'system', `${c.auth.user.name} 님이 ${names.join(', ')} 님을 초대했습니다`);
    return { ok: true };
  });
  r.post('/api/chats/:id/leave', (c) => {
    const ch = myChat(c.auth, c.p.id);
    if (ch.kind === 'room') fail(400, '스터디방 대화는 방에서 나가면 함께 나가집니다');
    q.dropMember.run(ch.id, c.auth.user.id);
    if (ch.kind === 'group') postMessage(ch.id, null, 'system', `${c.auth.user.name} 님이 나갔습니다`);
    return { ok: true };
  });

  // ----- 통화 -----
  r.get('/api/ice', (c) => ({ iceServers: iceServers(c.auth.user.id) }));
  r.post('/api/calls/join', async (c) => {
    const b = await c.body();
    const sp = checkSpace(c.auth, b.space);
    const cl = live.client(b.clientId);
    if (!cl || cl.userId !== c.auth.user.id) fail(409, '실시간 연결이 끊겼습니다. 새로 고치세요');
    const cur = live.spaceList(b.space).filter((p) => p.userId !== c.auth.user.id);
    if (cur.length >= MAX_CALL) fail(409, `통화는 ${MAX_CALL}명까지 할 수 있습니다`);
    const first = !live.space(b.space);
    live.joinSpace(b.space, b.clientId, { video: !!b.video });
    if (first) {
      callStart.set(b.space, { t: Date.now(), video: !!b.video });
      if (sp.kind === 'c') {
        const ch = q.chat.get(sp.id);
        postMessage(sp.id, null, 'system', `${c.auth.user.name} 님이 ${b.video ? '영상' : '음성'}통화를 시작했습니다`);
        // 스터디방 대화가 아니면 다른 사람에게 벨을 울린다
        if (ch.kind !== 'room') {
          for (const { user_id } of q.memberIds.all(sp.id)) {
            if (user_id !== c.auth.user.id) live.toUser(user_id, 'call-ring', { space: b.space, chatId: sp.id, chatName: chatOut({ ...ch }, user_id).name, from: c.auth.user, video: !!b.video });
          }
        }
      }
      hooks.onCallStart?.(b.space, c.auth.user, !!b.video);
    }
    return { participants: live.spaceList(b.space).filter((p) => p.clientId !== b.clientId), iceServers: iceServers(c.auth.user.id) };
  });
  r.post('/api/calls/leave', async (c) => {
    const b = await c.body();
    const cl = live.client(b.clientId);
    if (cl && cl.userId === c.auth.user.id) live.leaveSpace(String(b.space), b.clientId);
    return { ok: true };
  });
  r.post('/api/calls/state', async (c) => {
    const b = await c.body();
    const cl = live.client(b.clientId);
    if (cl && cl.userId === c.auth.user.id) live.updateSpace(String(b.space), b.clientId, { mic: !!b.mic, cam: !!b.cam, screen: !!b.screen });
    return { ok: true };
  });
  r.post('/api/calls/decline', async (c) => {
    const b = await c.body();
    const sp = checkSpace(c.auth, b.space);
    live.toUser(c.auth.user.id, 'call-cancel', { space: b.space });
    for (const p of live.spaceList(b.space)) live.toClient(p.clientId, 'call-declined', { space: b.space, user: c.auth.user });
    return { ok: true, sp };
  });
  r.get('/api/calls', (c) => {
    const s = String(c.url.searchParams.get('space') || '');
    checkSpace(c.auth, s);
    return { participants: live.spaceList(s) };
  });
  r.post('/api/rtc', async (c) => {
    const b = await c.body(512 * 1024);
    const m = live.space(String(b.space));
    const me = m?.get(String(b.clientId));
    if (!me || me.userId !== c.auth.user.id || !m.has(String(b.to))) fail(409, '통화 상대가 없습니다');
    live.toClient(String(b.to), 'rtc', { space: b.space, from: b.clientId, signal: b.signal });
    return { ok: true };
  });
}
