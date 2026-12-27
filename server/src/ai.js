// 질문(AI·선생님·친구)과 설명. 설명이 저장되면 그 사람의 앱 화면에 바로 뜬다 (SSE 'explanation')
import fs from 'node:fs';
import path from 'node:path';
import { db, DATA, now, newCode } from './db.js';
import { fail, clean, int } from './http.js';
import { userByName, userById } from './auth.js';
import { live } from './live.js';
import { readableItem, saveDataUrlPng } from './workbooks.js';

const q = {
  insertQ: db.prepare('INSERT INTO questions (user_id, item_id, to_user_id, text, has_image, created_at) VALUES (?, ?, ?, ?, ?, ?)'),
  question: db.prepare(`SELECT qq.*, u.username, u.name, t.username AS to_username, t.name AS to_name, i.title AS item_title, n.workbook_id, w.title AS workbook_title
    FROM questions qq JOIN users u ON u.id = qq.user_id LEFT JOIN users t ON t.id = qq.to_user_id
    LEFT JOIN items i ON i.id = qq.item_id LEFT JOIN units n ON n.id = i.unit_id LEFT JOIN workbooks w ON w.id = n.workbook_id WHERE qq.id = ?`),
  mine: db.prepare(`SELECT qq.*, t.username AS to_username, t.name AS to_name, i.title AS item_title, n.workbook_id, w.title AS workbook_title
    FROM questions qq LEFT JOIN users t ON t.id = qq.to_user_id LEFT JOIN items i ON i.id = qq.item_id LEFT JOIN units n ON n.id = i.unit_id
    LEFT JOIN workbooks w ON w.id = n.workbook_id WHERE qq.user_id = ? ORDER BY qq.id DESC LIMIT 100`),
  inbox: db.prepare(`SELECT qq.*, u.username, u.name, i.title AS item_title, n.workbook_id, w.title AS workbook_title
    FROM questions qq JOIN users u ON u.id = qq.user_id LEFT JOIN items i ON i.id = qq.item_id LEFT JOIN units n ON n.id = i.unit_id
    LEFT JOIN workbooks w ON w.id = n.workbook_id WHERE qq.to_user_id = ? ORDER BY qq.status = 'answered', qq.id DESC LIMIT 100`),
  pendingAi: db.prepare(`SELECT * FROM questions WHERE user_id = ? AND to_user_id IS NULL AND status = 'open' ORDER BY id DESC LIMIT 10`),
  answered: db.prepare("UPDATE questions SET status = 'answered', answered_at = ? WHERE id = ?"),
  insertE: db.prepare('INSERT INTO explanations (user_id, item_id, question_id, question, text, source, author, created_at, solution) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'),
  itemRow: db.prepare('SELECT id, kind, title, body, data FROM items WHERE id = ?'),
  insertS: db.prepare('INSERT INTO solutions (code, user_id, item_id, item, strokes, text, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'),
  solution: db.prepare('SELECT s.*, u.username, u.name FROM solutions s JOIN users u ON u.id = s.user_id WHERE s.code = ?'),
  mySolutions: db.prepare('SELECT code, item, text, created_at FROM solutions WHERE user_id = ? ORDER BY created_at DESC LIMIT 100'),
  expl: db.prepare('SELECT * FROM explanations WHERE id = ?'),
  explOf: db.prepare('SELECT * FROM explanations WHERE user_id = ? AND item_id = ? ORDER BY id DESC LIMIT 30'),
  explRecent: db.prepare(`SELECT e.*, i.title AS item_title FROM explanations e LEFT JOIN items i ON i.id = e.item_id WHERE e.user_id = ? ORDER BY e.id DESC LIMIT 50`),
  explOfQ: db.prepare('SELECT * FROM explanations WHERE question_id = ? ORDER BY id'),
  deleteE: db.prepare('DELETE FROM explanations WHERE id = ? AND user_id = ?'),
};

export const questionImagePath = (id) => path.join(DATA, 'notes', `q${id}.png`);
export const aiq = q;

export const explOut = (e) => ({ id: e.id, itemId: e.item_id, questionId: e.question_id, question: e.question, text: e.text, source: e.source, author: e.author, createdAt: e.created_at, itemTitle: e.item_title, solution: e.solution || null });

// 문제 내용 요약 (정답·해설은 빼고)
function itemSnapshot(itemId) {
  const it = itemId ? q.itemRow.get(itemId) : null;
  if (!it) return null;
  let d = {};
  try { d = JSON.parse(it.data); } catch { /* 빈 값 */ }
  return { id: it.id, kind: it.kind, title: it.title, body: it.body, type: d.type, choices: d.choices || [] };
}
const qOut = (x) => ({
  id: x.id, itemId: x.item_id, itemTitle: x.item_title || '', workbookId: x.workbook_id, workbookTitle: x.workbook_title || '',
  text: x.text, hasImage: !!x.has_image, status: x.status, createdAt: x.created_at, answeredAt: x.answered_at,
  to: x.to_user_id ? { username: x.to_username, name: x.to_name || x.to_username } : null,
  from: x.username ? { username: x.username, name: x.name || x.username } : undefined,
});

// 설명 저장 + 그 사람의 모든 기기로 보내기 (MCP 도 이걸 쓴다)
export function addExplanation(userId, { itemId = null, questionId = null, question = '', text, source, author = '', solution = null }, exceptClient) {
  const t = clean(text, 60_000) || (solution ? '풀이 노트를 보내 드려요.' : '');
  if (!t) fail(400, '설명 내용이 없습니다');
  const id = Number(q.insertE.run(userId, itemId, questionId, clean(question, 4000), t, source, clean(author, 80), now(), solution).lastInsertRowid);
  if (questionId) q.answered.run(now(), questionId);
  const e = explOut(q.expl.get(id));
  live.toUser(userId, 'explanation', e, exceptClient);
  return e;
}

export function aiRoutes(r) {
  r.post('/api/questions', async (c) => {
    const b = await c.body(8 * 1024 * 1024);
    const text = clean(b.text, 4000) || '이 문제를 어떻게 푸는지 모르겠어요.';
    let itemId = null;
    if (b.itemId) itemId = readableItem(c.auth, b.itemId).it.id;
    let to = null;
    if (b.to && b.to !== 'ai') {
      const u = userByName(b.to);
      if (!u) fail(404, `${b.to} 사용자가 없습니다`);
      if (u.id === c.auth.user.id) fail(400, '자기 자신에게는 물을 수 없습니다');
      to = u.id;
    }
    const id = Number(q.insertQ.run(c.auth.user.id, itemId, to, text, 0, now()).lastInsertRowid);
    if (b.image && saveDataUrlPng(questionImagePath(id), b.image)) db.prepare('UPDATE questions SET has_image = 1 WHERE id = ?').run(id);
    const out = qOut(q.question.get(id));
    if (to) live.toUser(to, 'question', out);
    return { question: out };
  });

  r.get('/api/questions', (c) => {
    const box = c.url.searchParams.get('box');
    const list = box === 'inbox' ? q.inbox.all(c.auth.user.id) : q.mine.all(c.auth.user.id);
    return { questions: list.map((x) => ({ ...qOut(x), item: box === 'inbox' ? itemSnapshot(x.item_id) : undefined, answers: q.explOfQ.all(x.id).map(explOut) })) };
  });

  r.get('/api/questions/:id/image', (c) => {
    const x = q.question.get(int(c.p.id, -1));
    if (!x || (x.user_id !== c.auth.user.id && x.to_user_id !== c.auth.user.id)) fail(404, '질문이 없습니다');
    const f = questionImagePath(x.id);
    if (!fs.existsSync(f)) fail(404, '그림이 없습니다');
    c.res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'private, max-age=3600' });
    fs.createReadStream(f).pipe(c.res);
  });

  // 선생님·친구가 답하기
  r.post('/api/questions/:id/answer', async (c) => {
    const x = q.question.get(int(c.p.id, -1));
    if (!x || x.to_user_id !== c.auth.user.id) fail(404, '나에게 온 질문이 아닙니다');
    const b = await c.body();
    let solution = null;
    if (b.solution) {
      const so = q.solution.get(String(b.solution));
      if (!so || so.user_id !== c.auth.user.id) fail(400, '풀이를 찾을 수 없습니다');
      solution = so.code;
    }
    const e = addExplanation(x.user_id, { itemId: x.item_id, questionId: x.id, question: x.text, text: b.text, source: 'person', author: c.auth.user.name, solution });
    return { explanation: e };
  });

  // ----- 풀이 공유 -----
  // itemId(내가 볼 수 있는 항목) 또는 questionId(나에게 온 질문의 문제) 로 문제 내용을 함께 담는다
  r.post('/api/solutions', async (c) => {
    const b = await c.body(8 * 1024 * 1024);
    let itemId = null;
    if (b.questionId) {
      const x = q.question.get(int(b.questionId, -1));
      if (!x || (x.to_user_id !== c.auth.user.id && x.user_id !== c.auth.user.id)) fail(404, '질문이 없습니다');
      itemId = x.item_id;
    } else if (b.itemId) itemId = readableItem(c.auth, b.itemId).it.id;
    const strokes = JSON.stringify(Array.isArray(b.strokes) ? b.strokes.filter((s) => s && !s.e) : []);
    if (strokes.length > 4 * 1024 * 1024) fail(413, '풀이가 너무 큽니다');
    const text = clean(b.text, 10000);
    if (strokes === '[]' && !text) fail(400, '풀이 노트가 비어 있습니다');
    const code = newCode(12);
    q.insertS.run(code, c.auth.user.id, itemId, JSON.stringify(itemSnapshot(itemId) || {}), strokes, text, now());
    return { code };
  });
  r.get('/api/solutions', (c) => ({ solutions: q.mySolutions.all(c.auth.user.id).map((s) => ({ code: s.code, title: JSON.parse(s.item).title || '', text: s.text, createdAt: s.created_at })) }));
  // 코드(링크)를 받은 사람은 볼 수 있다
  r.get('/api/solutions/:code', (c) => {
    const s = q.solution.get(String(c.p.code));
    if (!s) fail(404, '풀이를 찾을 수 없습니다');
    return { solution: { code: s.code, author: { username: s.username, name: s.name || s.username }, itemId: s.item_id, item: JSON.parse(s.item), strokes: JSON.parse(s.strokes), text: s.text, createdAt: s.created_at, mine: s.user_id === c.auth.user.id } };
  });

  r.get('/api/explanations', (c) => {
    const itemId = int(c.url.searchParams.get('itemId'));
    const list = itemId ? q.explOf.all(c.auth.user.id, itemId) : q.explRecent.all(c.auth.user.id);
    return { explanations: list.map(explOut) };
  });

  // 앱이 내 API 키로 Claude 에게 받은 설명을 저장 (다른 기기에서도 보이게)
  r.post('/api/explanations', async (c) => {
    const b = await c.body();
    if (b.itemId) readableItem(c.auth, b.itemId);
    const e = addExplanation(c.auth.user.id, {
      itemId: int(b.itemId), questionId: int(b.questionId), question: b.question, text: b.text,
      source: b.source === 'person' ? 'person' : 'api', author: b.author || 'Claude',
    }, b.clientId);
    return { explanation: e };
  });

  r.del('/api/explanations/:id', (c) => {
    if (!q.deleteE.run(int(c.p.id, -1), c.auth.user.id).changes) fail(404, '설명이 없습니다');
    return { ok: true };
  });
}

export { userById };
