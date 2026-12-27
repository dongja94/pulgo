// 그룹스터디방: 문제집 하나를 같이 보며 화면(항목) 이동·판서·정답 제출·채팅·통화를 함께 한다.
// 모인 시간마다 세션으로 기록되어(session_events) 나중에 다시 보고 정리할 수 있다.
import { db, now, newCode, tx } from './db.js';
import { fail, clean, int } from './http.js';
import { live } from './live.js';
import { readableWb, setCommentHook, wbq } from './workbooks.js';
import { createChat, addChatMember, dropChatMember, postMessage, spaceCheck, hooks as socialHooks } from './social.js';

const q = {
  room: db.prepare(`SELECT r.*, w.title AS workbook_title, w.cover, u.username AS owner, u.name AS owner_name,
      (SELECT COUNT(*) FROM room_members m WHERE m.room_id = r.id) AS member_count
    FROM rooms r JOIN workbooks w ON w.id = r.workbook_id JOIN users u ON u.id = r.owner_id WHERE r.code = ?`),
  roomById: db.prepare('SELECT * FROM rooms WHERE id = ?'),
  roomByChat: db.prepare('SELECT * FROM rooms WHERE chat_id = ?'),
  myRooms: db.prepare(`SELECT r.*, w.title AS workbook_title, w.cover, u.username AS owner, u.name AS owner_name,
      (SELECT COUNT(*) FROM room_members m WHERE m.room_id = r.id) AS member_count,
      (SELECT COUNT(*) FROM sessions s WHERE s.room_id = r.id) AS session_count
    FROM rooms r JOIN room_members me ON me.room_id = r.id AND me.user_id = ? JOIN workbooks w ON w.id = r.workbook_id JOIN users u ON u.id = r.owner_id
    ORDER BY r.updated_at DESC`),
  insertRoom: db.prepare('INSERT INTO rooms (code, owner_id, workbook_id, chat_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'),
  deleteRoom: db.prepare('DELETE FROM rooms WHERE id = ?'),
  deleteChat: db.prepare('DELETE FROM chats WHERE id = ?'),
  setItem: db.prepare('UPDATE rooms SET item_id = ?, updated_at = ? WHERE id = ?'),
  touch: db.prepare('UPDATE rooms SET updated_at = ? WHERE id = ?'),
  member: db.prepare('SELECT 1 FROM room_members WHERE room_id = ? AND user_id = ?'),
  members: db.prepare('SELECT u.id, u.username, u.name FROM room_members m JOIN users u ON u.id = m.user_id WHERE m.room_id = ? ORDER BY m.created_at'),
  addMember: db.prepare('INSERT OR IGNORE INTO room_members (room_id, user_id, created_at) VALUES (?, ?, ?)'),
  dropMember: db.prepare('DELETE FROM room_members WHERE room_id = ? AND user_id = ?'),

  insertSession: db.prepare('INSERT INTO sessions (room_id, started_at) VALUES (?, ?)'),
  endSession: db.prepare('UPDATE sessions SET ended_at = ?, participants = ? WHERE id = ?'),
  deleteSession: db.prepare('DELETE FROM sessions WHERE id = ?'),
  session: db.prepare('SELECT s.*, r.code, r.title AS room_title, r.workbook_id FROM sessions s JOIN rooms r ON r.id = s.room_id WHERE s.id = ?'),
  sessionsOf: db.prepare(`SELECT s.*, (SELECT COUNT(*) FROM session_events e WHERE e.session_id = s.id) AS event_count
    FROM sessions s WHERE s.room_id = ? ORDER BY s.id DESC LIMIT 100`),
  openSessions: db.prepare('SELECT id FROM sessions WHERE ended_at IS NULL'),
  insertEvent: db.prepare('INSERT INTO session_events (session_id, t, user_id, type, data) VALUES (?, ?, ?, ?, ?)'),
  events: db.prepare('SELECT e.*, u.name, u.username FROM session_events e LEFT JOIN users u ON u.id = e.user_id WHERE e.session_id = ? ORDER BY e.id'),
  eventCount: db.prepare("SELECT COUNT(*) AS n FROM session_events WHERE session_id = ? AND type NOT IN ('join', 'leave')"),
  setSummary: db.prepare('UPDATE sessions SET summary = ?, summary_by = ? WHERE id = ?'),
};

// 서버가 다시 켜지면 열린 세션은 닫는다
for (const s of q.openSessions.all()) q.endSession.run(now(), '[]', s.id);

const RE_TYPES = ['nav', 'stroke', 'erase', 'clear', 'answer', 'leader', 'pointer', 'follow'];
const lives = new Map(); // roomId → { clients: Map(clientId → {userId, name}), sessionId, t0, boards: Map(itemId → strokes[]), leader, users:Set, itemId }

const roomOut = (r, uid) => {
  const l = lives.get(r.id);
  return {
    id: r.id, code: r.code, title: r.title, workbookId: r.workbook_id, workbookTitle: r.workbook_title, cover: r.cover,
    owner: r.owner, ownerName: r.owner_name || r.owner, isOwner: r.owner_id === uid, chatId: r.chat_id, itemId: r.item_id,
    memberCount: r.member_count, sessionCount: r.session_count, updatedAt: r.updated_at,
    online: l ? [...new Set([...l.clients.values()].map((c) => c.name))] : [],
    live: !!l,
  };
};

function memberRoom(auth, code) {
  const r = q.room.get(String(code || ''));
  if (!r) fail(404, '스터디방이 없습니다');
  if (!q.member.get(r.id, auth.user.id)) fail(403, '스터디방 멤버가 아닙니다. 초대 링크로 참가하세요');
  return r;
}

function record(l, userId, type, data) {
  if (!l.sessionId) return;
  q.insertEvent.run(l.sessionId, Date.now() - l.t0, userId, type, JSON.stringify(data ?? {}));
}

function broadcast(roomId, type, data, from, except) {
  const l = lives.get(roomId);
  if (!l) return;
  live.toClients([...l.clients.keys()], 'room-event', { roomId, type, data, from, t: l.sessionId ? Date.now() - l.t0 : 0 }, except);
}

function onlineList(l) {
  return [...l.clients.entries()].map(([clientId, c]) => ({ clientId, userId: c.userId, name: c.name }));
}

function exitRoom(roomId, clientId) {
  const l = lives.get(roomId);
  if (!l || !l.clients.has(clientId)) return;
  const c = l.clients.get(clientId);
  l.clients.delete(clientId);
  live.client(clientId)?.rooms.delete(roomId);
  if (l.leader === clientId) l.leader = null;
  if (![...l.clients.values()].some((x) => x.userId === c.userId)) record(l, c.userId, 'leave', { name: c.name });
  if (!l.clients.size) {
    lives.delete(roomId);
    if (l.sessionId) {
      const dur = Date.now() - l.t0;
      if (q.eventCount.get(l.sessionId).n < 2 && dur < 60_000) q.deleteSession.run(l.sessionId); // 잠깐 들어왔다 나간 것은 남기지 않는다
      else q.endSession.run(now(), JSON.stringify([...l.users]), l.sessionId);
    }
    return;
  }
  broadcast(roomId, 'presence', { online: onlineList(l), leader: l.leader });
}
live.hooks.leaveRoom = (roomId, clientId) => exitRoom(roomId, clientId);

spaceCheck.r = (auth, id) => !!q.member.get(id, auth.user.id);

// 방 대화·통화도 세션에 기록
socialHooks.onMessage = (chatId, m) => {
  const r = q.roomByChat.get(chatId);
  const l = r && lives.get(r.id);
  if (l) record(l, m.user?.id ?? null, 'chat', { text: m.text, kind: m.kind, data: m.data, name: m.user?.name || '' });
};
socialHooks.onCallStart = (space, user, video) => {
  const m = /^r(\d+)$/.exec(space);
  const l = m && lives.get(Number(m[1]));
  if (l) record(l, user.id, 'call', { video, name: user.name });
};
setCommentHook((w, cm) => {
  for (const [roomId, l] of lives) {
    const r = q.roomById.get(roomId);
    if (r?.workbook_id === w.id) {
      live.toClients([...l.clients.keys()], 'room-event', { roomId, type: 'comment', data: cm, from: null, t: 0 });
      record(l, cm.userId, 'comment', { text: cm.text, itemId: cm.itemId, name: cm.name });
    }
  }
});

// 세션을 글로 (MCP·요약용)
export function sessionTranscript(sessionId) {
  const s = q.session.get(sessionId);
  if (!s) return null;
  const items = new Map();
  const title = (id) => {
    if (!id) return '';
    if (!items.has(id)) items.set(id, db.prepare('SELECT title, kind FROM items WHERE id = ?').get(id));
    const it = items.get(id);
    return it ? `${it.kind === 'concept' ? '개념' : '문제'} "${it.title}" [${id}]` : `[${id}]`;
  };
  const mm = (t) => `${String(Math.floor(t / 60000)).padStart(2, '0')}:${String(Math.floor(t / 1000) % 60).padStart(2, '0')}`;
  const lines = [];
  let strokes = 0;
  for (const e of q.events.all(sessionId)) {
    const d = JSON.parse(e.data);
    const who = e.name || e.username || d.name || '';
    if (e.type === 'stroke') { strokes++; continue; }
    if (strokes) { lines.push(`        (판서 ${strokes}획)`); strokes = 0; }
    const t = mm(e.t);
    if (e.type === 'join') lines.push(`${t} ${who} 들어옴`);
    else if (e.type === 'leave') lines.push(`${t} ${who} 나감`);
    else if (e.type === 'nav') lines.push(`${t} ${who}: ${title(d.itemId)} 로 이동`);
    else if (e.type === 'chat') lines.push(`${t} ${who}: ${d.text}${d.data?.title ? ` (공유: ${d.data.title})` : ''}`);
    else if (e.type === 'answer') lines.push(`${t} ${who}: ${title(d.itemId)} 답 "${d.answer}" 제출 → ${d.correct === 1 ? '정답' : d.correct === 0 ? '오답' : '서술형'}`);
    else if (e.type === 'clear') lines.push(`${t} ${who}: 판서 지움`);
    else if (e.type === 'call') lines.push(`${t} ${who}: ${d.video ? '영상' : '음성'}통화 시작`);
    else if (e.type === 'comment') lines.push(`${t} ${who}: (토론 글) ${d.text}`);
  }
  if (strokes) lines.push(`        (판서 ${strokes}획)`);
  return { session: s, text: lines.join('\n') };
}
export const roomq = q;
export function saveSummary(sessionId, text, by) {
  q.setSummary.run(clean(text, 30000), clean(by, 60), sessionId);
}
export function canSeeSession(auth, s) { return !!q.member.get(s.room_id, auth.user.id); }

export function roomRoutes(r) {
  r.get('/api/rooms', (c) => ({ rooms: q.myRooms.all(c.auth.user.id).map((x) => roomOut(x, c.auth.user.id)) }));

  r.post('/api/rooms', async (c) => {
    const b = await c.body();
    const w = readableWb(c.auth, b.workbookId);
    const title = clean(b.title, 80) || `${w.title} 스터디`;
    const code = newCode(8);
    const id = tx(() => {
      const chatId = createChat('room', title, [c.auth.user.id]);
      const rid = Number(q.insertRoom.run(code, c.auth.user.id, w.id, chatId, title, now(), now()).lastInsertRowid);
      q.addMember.run(rid, c.auth.user.id, now());
      return rid;
    });
    return { room: roomOut(q.room.get(code), c.auth.user.id), id };
  });

  r.get('/api/rooms/:code', (c) => {
    const x = q.room.get(String(c.p.code));
    if (!x) fail(404, '스터디방이 없습니다');
    const member = !!q.member.get(x.id, c.auth.user.id);
    return { room: { ...roomOut(x, c.auth.user.id), isMember: member, members: member ? q.members.all(x.id) : undefined } };
  });

  // 초대 링크(코드)를 아는 사람은 참가할 수 있다
  r.post('/api/rooms/:code/join', (c) => {
    const x = q.room.get(String(c.p.code));
    if (!x) fail(404, '스터디방이 없습니다');
    if (!q.member.get(x.id, c.auth.user.id)) {
      q.addMember.run(x.id, c.auth.user.id, now());
      addChatMember(x.chat_id, c.auth.user.id);
      postMessage(x.chat_id, null, 'system', `${c.auth.user.name} 님이 스터디방에 들어왔습니다`);
    }
    return { room: roomOut(q.room.get(x.code), c.auth.user.id) };
  });

  r.post('/api/rooms/:code/leave', (c) => {
    const x = memberRoom(c.auth, c.p.code);
    if (x.owner_id === c.auth.user.id) fail(400, '방장은 나갈 수 없습니다. 방을 지우세요');
    q.dropMember.run(x.id, c.auth.user.id);
    dropChatMember(x.chat_id, c.auth.user.id);
    postMessage(x.chat_id, null, 'system', `${c.auth.user.name} 님이 스터디방에서 나갔습니다`);
    return { ok: true };
  });

  r.del('/api/rooms/:code', (c) => {
    const x = memberRoom(c.auth, c.p.code);
    if (x.owner_id !== c.auth.user.id) fail(403, '방장만 지울 수 있습니다');
    const l = lives.get(x.id);
    if (l) for (const id of [...l.clients.keys()]) { live.toClient(id, 'room-event', { roomId: x.id, type: 'closed', data: {} }); exitRoom(x.id, id); }
    tx(() => { q.deleteRoom.run(x.id); q.deleteChat.run(x.chat_id); });
    return { ok: true };
  });

  // 방 화면에 들어가기: 실시간 참가 + 세션 시작
  r.post('/api/rooms/:code/enter', async (c) => {
    const x = memberRoom(c.auth, c.p.code);
    const b = await c.body();
    const cl = live.client(b.clientId);
    if (!cl || cl.userId !== c.auth.user.id) fail(409, '실시간 연결이 끊겼습니다. 새로 고치세요');
    let l = lives.get(x.id);
    if (!l) {
      l = { clients: new Map(), sessionId: null, t0: Date.now(), boards: new Map(), leader: null, users: new Set(), itemId: x.item_id };
      l.sessionId = Number(q.insertSession.run(x.id, now()).lastInsertRowid);
      lives.set(x.id, l);
      if (l.itemId) record(l, null, 'nav', { itemId: l.itemId });
    }
    const already = [...l.clients.values()].some((v) => v.userId === c.auth.user.id);
    l.clients.set(b.clientId, { userId: c.auth.user.id, name: c.auth.user.name });
    l.users.add(c.auth.user.name);
    cl.rooms.add(x.id);
    if (!already) record(l, c.auth.user.id, 'join', { name: c.auth.user.name });
    if (!l.leader) l.leader = b.clientId;
    broadcast(x.id, 'presence', { online: onlineList(l), leader: l.leader });
    q.touch.run(now(), x.id);
    return {
      room: { ...roomOut(q.room.get(x.code), c.auth.user.id), members: q.members.all(x.id) },
      sessionId: l.sessionId, t: Date.now() - l.t0, itemId: l.itemId, leader: l.leader, online: onlineList(l),
      boards: Object.fromEntries(l.boards),
    };
  });

  r.post('/api/rooms/:code/exit', async (c) => {
    const x = memberRoom(c.auth, c.p.code);
    const b = await c.body();
    const cl = live.client(b.clientId);
    if (cl && cl.userId === c.auth.user.id) exitRoom(x.id, b.clientId);
    return { ok: true };
  });

  r.post('/api/rooms/:code/event', async (c) => {
    const x = memberRoom(c.auth, c.p.code);
    const b = await c.body(1024 * 1024);
    const l = lives.get(x.id);
    if (!l || !l.clients.has(b.clientId) || l.clients.get(b.clientId).userId !== c.auth.user.id) fail(409, '방에 다시 들어오세요');
    const type = String(b.type);
    if (!RE_TYPES.includes(type)) fail(400, '알 수 없는 이벤트');
    const d = b.data && typeof b.data === 'object' ? b.data : {};
    const from = { clientId: b.clientId, userId: c.auth.user.id, name: c.auth.user.name };
    const itemId = int(d.itemId);
    let data = {};
    switch (type) {
      case 'nav':
        if (!itemId) fail(400, 'itemId 가 필요합니다');
        l.itemId = itemId;
        q.setItem.run(itemId, now(), x.id);
        data = { itemId };
        break;
      case 'stroke': {
        const s = d.stroke;
        if (!s || !Array.isArray(s.p) || s.p.length > 5000) fail(400, '잘못된 획');
        const stroke = { id: clean(s.id, 40), c: clean(s.c, 20), w: Number(s.w) || 2, h: !!s.h, p: s.p, u: c.auth.user.id };
        if (!l.boards.has(itemId)) l.boards.set(itemId, []);
        l.boards.get(itemId).push(stroke);
        data = { itemId, stroke };
        break;
      }
      case 'erase': {
        const ids = new Set((Array.isArray(d.ids) ? d.ids : []).map(String));
        l.boards.set(itemId, (l.boards.get(itemId) || []).filter((s) => !ids.has(s.id)));
        data = { itemId, ids: [...ids] };
        break;
      }
      case 'clear':
        l.boards.set(itemId, []);
        data = { itemId };
        break;
      case 'answer':
        data = { itemId, answer: clean(d.answer, 500), correct: d.correct === 1 || d.correct === 0 ? d.correct : null, name: c.auth.user.name };
        break;
      case 'leader':
        l.leader = b.clientId;
        broadcast(x.id, 'presence', { online: onlineList(l), leader: l.leader });
        return { ok: true };
      case 'pointer':
        broadcast(x.id, 'pointer', { itemId, x: Number(d.x), y: Number(d.y) }, from, b.clientId);
        return { ok: true };
      default:
        return { ok: true };
    }
    record(l, c.auth.user.id, type, data);
    broadcast(x.id, type, data, from, b.clientId);
    return { ok: true };
  });

  // ----- 기록 다시 보기 -----
  r.get('/api/rooms/:code/sessions', (c) => {
    const x = memberRoom(c.auth, c.p.code);
    return {
      sessions: q.sessionsOf.all(x.id).map((s) => ({
        id: s.id, startedAt: s.started_at, endedAt: s.ended_at, participants: JSON.parse(s.participants || '[]'),
        summary: s.summary, summaryBy: s.summary_by, eventCount: s.event_count, live: !s.ended_at,
      })),
    };
  });
  r.get('/api/sessions/:id', (c) => {
    const s = q.session.get(int(c.p.id, -1));
    if (!s || !canSeeSession(c.auth, s)) fail(404, '기록이 없습니다');
    return {
      session: { id: s.id, roomCode: s.code, roomTitle: s.room_title, workbookId: s.workbook_id, startedAt: s.started_at, endedAt: s.ended_at, participants: JSON.parse(s.participants || '[]'), summary: s.summary, summaryBy: s.summary_by },
      events: q.events.all(s.id).map((e) => ({ t: e.t, type: e.type, userId: e.user_id, name: e.name || e.username || '', data: JSON.parse(e.data) })),
    };
  });
  r.get('/api/sessions/:id/transcript', (c) => {
    const s = q.session.get(int(c.p.id, -1));
    if (!s || !canSeeSession(c.auth, s)) fail(404, '기록이 없습니다');
    return { text: sessionTranscript(s.id).text };
  });
  r.put('/api/sessions/:id/summary', async (c) => {
    const s = q.session.get(int(c.p.id, -1));
    if (!s || !canSeeSession(c.auth, s)) fail(404, '기록이 없습니다');
    const b = await c.body();
    saveSummary(s.id, b.text, b.by || c.auth.user.name);
    return { ok: true };
  });
}

export { wbq };
