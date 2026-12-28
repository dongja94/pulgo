// 오답노트: 틀린 문제를 모아 다시 풀고, 왜 틀렸는지 메모한다.
// 틀린 문제는 풀이 기록(attempts)에서 저절로 모인다. wrongnotes 에는 메모·직접 넣기·빼기만 둔다.
// 마지막 제출이 정답이면 '해결한 문제', 아니면 '다시 풀 문제'.
import { db, now } from './db.js';
import { fail, clean } from './http.js';
import { canRead, itemOut, readableItem } from './workbooks.js';

const q = {
  list: db.prepare(`
    WITH st AS (
      SELECT item_id, COUNT(*) AS tries, SUM(correct = 0) AS wrongs, MAX(created_at) AS last_at,
        MAX(CASE WHEN correct = 0 THEN created_at END) AS last_wrong_at
      FROM attempts WHERE user_id = :u GROUP BY item_id)
    SELECT i.*, n.title AS unit_title, n.workbook_id,
      st.tries, st.wrongs, st.last_at, st.last_wrong_at,
      (SELECT correct FROM attempts b WHERE b.user_id = :u AND b.item_id = i.id ORDER BY b.id DESC LIMIT 1) AS last_correct,
      (SELECT id FROM attempts b WHERE b.user_id = :u AND b.item_id = i.id AND b.correct = 0 ORDER BY b.id DESC LIMIT 1) AS wrong_attempt_id,
      (SELECT answer FROM attempts b WHERE b.user_id = :u AND b.item_id = i.id AND b.correct = 0 ORDER BY b.id DESC LIMIT 1) AS wrong_answer,
      (SELECT length(strokes) > 2 FROM attempts b WHERE b.user_id = :u AND b.item_id = i.id AND b.correct = 0 ORDER BY b.id DESC LIMIT 1) AS wrong_has_strokes,
      wn.memo, wn.added, wn.hidden, wn.updated_at AS wn_at
    FROM items i JOIN units n ON n.id = i.unit_id
      LEFT JOIN st ON st.item_id = i.id
      LEFT JOIN wrongnotes wn ON wn.user_id = :u AND wn.item_id = i.id
    WHERE i.kind = 'problem' AND (i.personal_user_id IS NULL OR i.personal_user_id = :u)
      AND (st.wrongs > 0 OR wn.added = 1)`),
  wb: db.prepare('SELECT w.*, u.name AS owner_name FROM workbooks w JOIN users u ON u.id = w.owner_id WHERE w.id = ?'),
  get: db.prepare('SELECT * FROM wrongnotes WHERE user_id = ? AND item_id = ?'),
  lastWrong: db.prepare('SELECT MAX(created_at) AS t FROM attempts WHERE user_id = ? AND item_id = ? AND correct = 0'),
  upsert: db.prepare(`INSERT INTO wrongnotes (user_id, item_id, memo, added, hidden, updated_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (user_id, item_id) DO UPDATE SET memo = excluded.memo, added = excluded.added, hidden = excluded.hidden, updated_at = excluded.updated_at`),
};

// 뺀 문제라도 뺀 뒤에 또 틀리면 다시 보인다
const visible = (r) => !r.hidden || (r.last_wrong_at && r.last_wrong_at > r.wn_at);

export function wrongList(auth) {
  const uid = auth.user.id;
  const wbs = new Map();
  const out = [];
  for (const r of q.list.all({ u: uid })) {
    if (!visible(r)) continue;
    if (!wbs.has(r.workbook_id)) { const w = q.wb.get(r.workbook_id); wbs.set(r.workbook_id, w && canRead(auth, w) ? w : null); }
    const w = wbs.get(r.workbook_id);
    if (!w) continue;
    out.push({
      // 한 번이라도 제출한 문제는 정답·해설을 보여 준다 (제출하면 원래 받는 정보)
      item: itemOut(r, !!r.tries),
      workbook: { id: w.id, title: w.title, cover: w.cover, subject: w.subject, grade: w.grade },
      unitTitle: r.unit_title,
      tries: r.tries || 0, wrongs: r.wrongs || 0,
      resolved: r.last_correct === 1,
      lastAt: r.last_at || r.wn_at, lastWrongAt: r.last_wrong_at || null,
      wrongAnswer: r.wrong_answer ?? null, wrongAttemptId: r.wrong_attempt_id || null, wrongHasStrokes: !!r.wrong_has_strokes,
      memo: r.memo || '', added: !!r.added,
    });
  }
  out.sort((a, b) => (b.lastWrongAt || b.lastAt || 0) - (a.lastWrongAt || a.lastAt || 0));
  return out;
}

export function wrongnoteRoutes(r) {
  r.get('/api/wrongnote', (c) => ({ items: wrongList(c.auth) }));

  // memo: 왜 틀렸는지 / added: 직접 넣기·빼기 / hidden: 오답노트에서 빼기
  r.put('/api/wrongnote/:itemId', async (c) => {
    const { it } = readableItem(c.auth, c.p.itemId);
    if (it.kind !== 'problem') fail(400, '문제만 넣을 수 있습니다');
    const b = await c.body();
    const cur = q.get.get(c.auth.user.id, it.id) || { memo: '', added: 0, hidden: 0 };
    const memo = b.memo !== undefined ? clean(b.memo, 2000) : cur.memo;
    let added = b.added !== undefined ? (b.added ? 1 : 0) : cur.added;
    // 뺀 뒤에 또 틀려서 다시 보이는 중이면, 메모만 고쳐도 다시 빼지지 않게 한다
    const back = cur.hidden && (q.lastWrong.get(c.auth.user.id, it.id)?.t || 0) > cur.updated_at;
    let hidden = b.hidden !== undefined ? (b.hidden ? 1 : 0) : back ? 0 : cur.hidden;
    if (b.added) hidden = 0;
    if (b.hidden) added = 0;
    q.upsert.run(c.auth.user.id, it.id, memo, added, hidden, now());
    return { ok: true, memo, added: !!added, hidden: !!hidden };
  });
}

