// 문제집: 권한, 단원·항목 편집, 위치 동기화, 풀이 노트, 제출 기록, 학습토론, 가져오기·내보내기
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { db, DATA, now, tx } from './db.js';
import { fail, clean, int, readRaw } from './http.js';
import { userByName } from './auth.js';
import { live } from './live.js';
import { postMessage } from './social.js';
import { compare, DEFAULT_PASS } from '../public/js/score.js';

const VIS = ['private', 'users', 'public'];
const KINDS = ['concept', 'problem', 'passage']; // passage: 여러 문제가 함께 보는 지문 (뒤따르는 문제 중 passage:true 인 것이 이 지문을 본다)
const SECTIONS = ['main', 'test', 'extra'];
// speak: 소리 내어 읽기 (발음 확인) · dictation: 받아쓰기 (불러 주는 문장을 칸에 손으로 쓰고 AI 가 채점) · essay: 서술형·논술 (AI 채점)
const TYPES = ['choice', 'short', 'essay', 'speak', 'dictation'];
const AI_GRADED = ['essay', 'dictation'];
export const MAX_DICTATION = 10;
const MAX_BODY = 30_000;

const WB_COLS = 'w.*, u.username AS owner, u.name AS owner_name';
const q = {
  wb: db.prepare(`SELECT ${WB_COLS} FROM workbooks w JOIN users u ON u.id = w.owner_id WHERE w.id = ?`),
  mine: db.prepare(`SELECT ${WB_COLS} FROM workbooks w JOIN users u ON u.id = w.owner_id WHERE w.owner_id = ? ORDER BY w.updated_at DESC`),
  shared: db.prepare(`SELECT ${WB_COLS} FROM workbooks w JOIN users u ON u.id = w.owner_id
    WHERE w.owner_id != :u AND (
      (w.visibility = 'users' AND EXISTS (SELECT 1 FROM workbook_shares s WHERE s.workbook_id = w.id AND s.user_id = :u))
      OR EXISTS (SELECT 1 FROM rooms r JOIN room_members m ON m.room_id = r.id WHERE r.workbook_id = w.id AND m.user_id = :u AND m.status = 'active'))
    ORDER BY w.updated_at DESC`),
  // 받은 문제집: 받기(library) 한 것 중 아직 볼 수 있는 것. 최근에 푼 순
  library: db.prepare(`SELECT ${WB_COLS} FROM library l JOIN workbooks w ON w.id = l.workbook_id JOIN users u ON u.id = w.owner_id
    WHERE l.user_id = :u AND w.owner_id != :u AND (w.visibility = 'public'
      OR (w.visibility = 'users' AND EXISTS (SELECT 1 FROM workbook_shares s WHERE s.workbook_id = w.id AND s.user_id = :u))
      OR EXISTS (SELECT 1 FROM rooms r JOIN room_members m ON m.room_id = r.id WHERE r.workbook_id = w.id AND m.user_id = :u AND m.status = 'active'))
    ORDER BY COALESCE((SELECT p.updated_at FROM positions p WHERE p.user_id = :u AND p.workbook_id = w.id), l.created_at) DESC`),
  progress: db.prepare(`SELECT COUNT(DISTINCT a.item_id) AS tried, COUNT(DISTINCT CASE WHEN a.correct = 1 THEN a.item_id END) AS solved
    FROM attempts a JOIN items i ON i.id = a.item_id JOIN units n ON n.id = i.unit_id WHERE a.user_id = ? AND n.workbook_id = ?`),
  // 스토어에 올린 내 문제집 (공유 또는 공개)
  listed: db.prepare(`SELECT ${WB_COLS} FROM workbooks w JOIN users u ON u.id = w.owner_id WHERE w.owner_id = ? AND w.visibility != 'private' ORDER BY w.updated_at DESC`),
  lastUsed: db.prepare('SELECT updated_at FROM positions WHERE user_id = ? AND workbook_id = ?'),
  publicList: db.prepare(`SELECT ${WB_COLS} FROM workbooks w JOIN users u ON u.id = w.owner_id WHERE w.visibility = 'public' ORDER BY w.updated_at DESC`),
  isShared: db.prepare('SELECT 1 FROM workbook_shares WHERE workbook_id = ? AND user_id = ?'),
  inRoom: db.prepare('SELECT 1 FROM rooms r JOIN room_members m ON m.room_id = r.id WHERE r.workbook_id = ? AND m.user_id = ? AND m.status = \'active\' LIMIT 1'),
  sharesOf: db.prepare('SELECT u.username, u.name, u.role FROM workbook_shares s JOIN users u ON u.id = s.user_id WHERE s.workbook_id = ? ORDER BY u.username'),
  clearShares: db.prepare('DELETE FROM workbook_shares WHERE workbook_id = ?'),
  addShare: db.prepare('INSERT OR IGNORE INTO workbook_shares (workbook_id, user_id) VALUES (?, ?)'),
  inLibrary: db.prepare('SELECT 1 FROM library WHERE user_id = ? AND workbook_id = ?'),
  addLibrary: db.prepare('INSERT OR IGNORE INTO library (user_id, workbook_id, created_at) VALUES (?, ?, ?)'),
  dropLibrary: db.prepare('DELETE FROM library WHERE user_id = ? AND workbook_id = ?'),
  insertWb: db.prepare(`INSERT INTO workbooks (owner_id, title, subject, grade, description, cover, visibility, origin, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 'private', ?, ?, ?)`),
  updateWb: db.prepare('UPDATE workbooks SET title = ?, subject = ?, grade = ?, description = ?, cover = ?, updated_at = ? WHERE id = ?'),
  setVis: db.prepare('UPDATE workbooks SET visibility = ?, updated_at = ? WHERE id = ?'),
  touchWb: db.prepare('UPDATE workbooks SET updated_at = ? WHERE id = ?'),
  deleteWb: db.prepare('DELETE FROM workbooks WHERE id = ?'),
  counts: db.prepare(`SELECT
      (SELECT COUNT(*) FROM units WHERE workbook_id = :w) AS units,
      (SELECT COUNT(*) FROM items i JOIN units n ON n.id = i.unit_id WHERE n.workbook_id = :w AND i.kind = 'problem' AND i.personal_user_id IS NULL) AS problems,
      (SELECT COUNT(*) FROM items i JOIN units n ON n.id = i.unit_id WHERE n.workbook_id = :w AND i.kind = 'concept' AND i.personal_user_id IS NULL) AS concepts`),

  units: db.prepare('SELECT * FROM units WHERE workbook_id = ? ORDER BY ord, id'),
  unit: db.prepare('SELECT * FROM units WHERE id = ?'),
  insertUnit: db.prepare('INSERT INTO units (workbook_id, ord, title, summary) VALUES (?, ?, ?, ?)'),
  updateUnit: db.prepare('UPDATE units SET title = ?, summary = ? WHERE id = ?'),
  setUnitOrd: db.prepare('UPDATE units SET ord = ? WHERE id = ?'),
  deleteUnit: db.prepare('DELETE FROM units WHERE id = ?'),
  maxUnitOrd: db.prepare('SELECT COALESCE(MAX(ord), 0) AS m FROM units WHERE workbook_id = ?'),

  itemsOfWb: db.prepare(`SELECT i.* FROM items i JOIN units n ON n.id = i.unit_id WHERE n.workbook_id = ?
    AND (i.personal_user_id IS NULL OR i.personal_user_id = ?) ORDER BY n.ord, n.id, i.ord, i.id`),
  itemsOfUnit: db.prepare('SELECT * FROM items WHERE unit_id = ? AND (personal_user_id IS NULL OR personal_user_id = ?) ORDER BY ord, id'),
  item: db.prepare('SELECT i.*, n.workbook_id, n.title AS unit_title FROM items i JOIN units n ON n.id = i.unit_id WHERE i.id = ?'),
  // 지문 문제가 보는 지문: 같은 단원·같은 구분에서 바로 앞에 있는 가장 가까운 지문
  passageBefore: db.prepare(`SELECT * FROM items WHERE unit_id = :u AND section = :s AND kind = 'passage' AND (ord < :o OR (ord = :o AND id < :id))
    AND (personal_user_id IS NULL OR personal_user_id = :p) ORDER BY ord DESC, id DESC LIMIT 1`),
  itemAfter: db.prepare('SELECT ord FROM items WHERE unit_id = ? AND (ord > ? OR (ord = ? AND id > ?)) ORDER BY ord, id LIMIT 1'),
  insertItem: db.prepare(`INSERT INTO items (unit_id, ord, kind, section, title, body, data, personal_user_id, similar_to, author, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  updateItem: db.prepare('UPDATE items SET kind = ?, section = ?, title = ?, body = ?, data = ?, updated_at = ? WHERE id = ?'),
  setItemOrd: db.prepare('UPDATE items SET ord = ?, unit_id = ? WHERE id = ?'),
  deleteItem: db.prepare('DELETE FROM items WHERE id = ?'),
  maxItemOrd: db.prepare('SELECT COALESCE(MAX(ord), 0) AS m FROM items WHERE unit_id = ?'),

  pos: db.prepare('SELECT * FROM positions WHERE user_id = ? AND workbook_id = ?'),
  recentPos: db.prepare('SELECT * FROM positions WHERE user_id = ? ORDER BY updated_at DESC LIMIT 20'),
  upsertPos: db.prepare(`INSERT INTO positions (user_id, workbook_id, item_id, device, updated_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (user_id, workbook_id) DO UPDATE SET item_id = excluded.item_id, device = excluded.device, updated_at = excluded.updated_at`),

  note: db.prepare('SELECT * FROM notes WHERE user_id = ? AND item_id = ?'),
  upsertNote: db.prepare(`INSERT INTO notes (user_id, item_id, strokes, typed, has_image, updated_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (user_id, item_id) DO UPDATE SET strokes = excluded.strokes, typed = excluded.typed, has_image = excluded.has_image, updated_at = excluded.updated_at`),

  insertAttempt: db.prepare('INSERT INTO attempts (user_id, item_id, answer, correct, strokes, duration_ms, room_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'),
  attempt: db.prepare(`SELECT a.*, i.title AS item_title, i.kind, n.workbook_id, n.title AS unit_title, w.title AS workbook_title
    FROM attempts a JOIN items i ON i.id = a.item_id JOIN units n ON n.id = i.unit_id JOIN workbooks w ON w.id = n.workbook_id WHERE a.id = ?`),
  // 감독관: 학생이 등록한 범위(전체·학년·과목·학년+과목) 안의 문제집 기록만. 학년 "초/중/고" 한 글자면 그 학교급 전체
  studentAttempts: db.prepare(`SELECT a.id, a.item_id, a.answer, a.correct, a.duration_ms, a.room_id, a.created_at, length(a.strokes) > 2 AS has_strokes,
      a.score, a.max_score, a.graded_by, a.graded_at, a.grade_requested_at, a.has_image,
      i.title AS item_title, i.section, n.workbook_id, n.title AS unit_title, w.title AS workbook_title, w.grade AS workbook_grade, w.subject AS workbook_subject
    FROM attempts a JOIN items i ON i.id = a.item_id JOIN units n ON n.id = i.unit_id JOIN workbooks w ON w.id = n.workbook_id
    WHERE a.user_id = :u AND EXISTS (SELECT 1 FROM supervisors s WHERE s.student_id = a.user_id AND s.supervisor_id = :sup
      AND (s.grade = '' OR w.grade = s.grade OR (length(s.grade) = 1 AND w.grade LIKE s.grade || '%'))
      AND (s.subject = '' OR w.subject LIKE '%' || s.subject || '%'))
    ORDER BY a.id DESC LIMIT 300`),
  canSuperviseAttempt: db.prepare(`SELECT 1 FROM attempts a JOIN items i ON i.id = a.item_id JOIN units n ON n.id = i.unit_id JOIN workbooks w ON w.id = n.workbook_id
    WHERE a.id = :a AND EXISTS (SELECT 1 FROM supervisors s WHERE s.student_id = a.user_id AND s.supervisor_id = :sup
      AND (s.grade = '' OR w.grade = s.grade OR (length(s.grade) = 1 AND w.grade LIKE s.grade || '%'))
      AND (s.subject = '' OR w.subject LIKE '%' || s.subject || '%'))`),
  supervisorsOf: db.prepare(`SELECT s.id, s.grade, s.subject, s.created_at, u.id AS uid, u.username, u.name, u.role FROM supervisors s JOIN users u ON u.id = s.supervisor_id
    WHERE s.student_id = ? AND u.pw != '!deleted' ORDER BY u.username, s.grade, s.subject`),
  studentsOf: db.prepare(`SELECT s.grade, s.subject, u.id AS uid, u.username, u.name, u.role FROM supervisors s JOIN users u ON u.id = s.student_id
    WHERE s.supervisor_id = ? AND u.pw != '!deleted' ORDER BY u.name, u.username, s.grade, s.subject`),
  insertSupervisor: db.prepare('INSERT OR IGNORE INTO supervisors (student_id, supervisor_id, grade, subject, created_at) VALUES (?, ?, ?, ?, ?)'),
  deleteSupervisor: db.prepare('DELETE FROM supervisors WHERE id = ? AND student_id = ?'),
  leaveStudent: db.prepare('DELETE FROM supervisors WHERE student_id = ? AND supervisor_id = ?'),
  isSupervisor: db.prepare('SELECT 1 FROM supervisors WHERE student_id = ? AND supervisor_id = ?'),
  attemptsOf: db.prepare(`SELECT a.id, a.item_id, a.answer, a.correct, a.duration_ms, a.room_id, a.created_at, length(a.strokes) > 2 AS has_strokes,
      a.score, a.max_score, a.graded_by, a.graded_at, a.grade_requested_at, a.has_image,
      i.title AS item_title, i.section, n.workbook_id, n.title AS unit_title, w.title AS workbook_title
    FROM attempts a JOIN items i ON i.id = a.item_id JOIN units n ON n.id = i.unit_id JOIN workbooks w ON w.id = n.workbook_id
    WHERE a.user_id = :u AND (:w IS NULL OR n.workbook_id = :w) AND (:i IS NULL OR a.item_id = :i)
    ORDER BY a.id DESC LIMIT 300`),
  setAttemptImage: db.prepare('UPDATE attempts SET has_image = 1 WHERE id = ?'),
  requestGrade: db.prepare('UPDATE attempts SET grade_requested_at = ? WHERE id = ?'),
  saveGrade: db.prepare(`UPDATE attempts SET score = ?, max_score = ?, feedback = ?, detail = ?, graded_by = ?, graded_at = ?, correct = ?, grade_requested_at = NULL WHERE id = ?`),
  pendingGrades: db.prepare(`SELECT a.*, i.title AS item_title FROM attempts a JOIN items i ON i.id = a.item_id
    WHERE a.user_id = ? AND a.grade_requested_at IS NOT NULL AND a.graded_at IS NULL ORDER BY a.grade_requested_at DESC LIMIT 10`),
  statsOf: db.prepare(`SELECT a.item_id, COUNT(*) AS tries, MAX(a.correct) AS ever,
      (SELECT correct FROM attempts b WHERE b.user_id = a.user_id AND b.item_id = a.item_id ORDER BY b.id DESC LIMIT 1) AS last
    FROM attempts a JOIN items i ON i.id = a.item_id JOIN units n ON n.id = i.unit_id
    WHERE a.user_id = ? AND n.workbook_id = ? GROUP BY a.item_id`),

  comments: db.prepare(`SELECT c.*, u.username, u.name FROM comments c LEFT JOIN users u ON u.id = c.user_id
    WHERE c.workbook_id = :w AND (:all = 1 OR (:i IS NULL AND c.item_id IS NULL) OR c.item_id = :i) ORDER BY c.id`),
  commentCounts: db.prepare('SELECT item_id, COUNT(*) AS n FROM comments WHERE workbook_id = ? AND item_id IS NOT NULL GROUP BY item_id'),
  comment: db.prepare('SELECT * FROM comments WHERE id = ?'),
  insertComment: db.prepare('INSERT INTO comments (workbook_id, item_id, user_id, parent_id, text, created_at) VALUES (?, ?, ?, ?, ?, ?)'),
  deleteComment: db.prepare('DELETE FROM comments WHERE id = ?'),

  insertAsset: db.prepare('INSERT INTO assets (name, user_id, mime, size, created_at) VALUES (?, ?, ?, ?, ?)'),
  asset: db.prepare('SELECT * FROM assets WHERE name = ?'),

  chatMember: db.prepare('SELECT 1 FROM chat_members WHERE chat_id = ? AND user_id = ?'),
  chatMembers: db.prepare('SELECT u.id, u.username FROM chat_members m JOIN users u ON u.id = m.user_id WHERE m.chat_id = ?'),
};

// ---------- 권한 ----------
export function canRead(auth, w) {
  if (!w) return false;
  if (w.visibility === 'public') return true;
  if (!auth) return false;
  const uid = auth.user.id;
  return w.owner_id === uid || auth.user.isAdmin
    || (w.visibility === 'users' && !!q.isShared.get(w.id, uid))
    || !!q.inRoom.get(w.id, uid);
}
export const canEdit = (auth, w) => !!auth && !!w && (w.owner_id === auth.user.id || auth.user.isAdmin);

export function readableWb(auth, id) {
  const w = q.wb.get(int(id, -1));
  if (!w || !canRead(auth, w)) fail(404, '문제집을 찾을 수 없습니다');
  return w;
}
export function editableWb(auth, id) {
  const w = readableWb(auth, id);
  if (!canEdit(auth, w)) fail(403, '문제집 주인만 고칠 수 있습니다');
  return w;
}
export function readableItem(auth, id) {
  const it = q.item.get(int(id, -1));
  if (!it || (it.personal_user_id && it.personal_user_id !== auth?.user.id)) fail(404, '항목을 찾을 수 없습니다');
  const w = readableWb(auth, it.workbook_id);
  return { it, w };
}
function unitOf(auth, id, edit) {
  const u = q.unit.get(int(id, -1));
  if (!u) fail(404, '단원을 찾을 수 없습니다');
  const w = edit ? editableWb(auth, u.workbook_id) : readableWb(auth, u.workbook_id);
  return { u, w };
}

// ---------- 항목 정리 ----------
const parse = (s, d) => { try { return JSON.parse(s); } catch { return d; } };

const LANGS = ['en', 'ko'];
// 듣기: 대본을 TTS 로 읽어 준다 (audio 가 있으면 그 파일). "A: …" 처럼 말하는 사람을 적으면 목소리를 바꾼다
function normListen(x) {
  if (!x) return null;
  const v = typeof x === 'string' ? { script: x } : x;
  const script = String(v.script ?? v.text ?? '').slice(0, 8000).trim();
  const audio = typeof v.audio === 'string' && /^(\/assets\/|https:\/\/)/.test(v.audio) ? v.audio.slice(0, 500) : '';
  if (!script && !audio) return null;
  const plays = Number.isFinite(Number(v.plays)) ? Math.max(0, Math.min(9, Math.trunc(Number(v.plays)))) : 2;
  return { lang: LANGS.includes(v.lang) ? v.lang : (/[가-힣]/.test(script) && !/[a-z]{3,}/i.test(script.replace(/^[A-Z가-힣]{1,4}\s*:/gm, '')) ? 'ko' : 'en'), script, audio, plays };
}
// 읽기(말하기): text 를 소리 내어 읽으면 음성 인식으로 맞춘 비율을 본다. hide 면 글을 숨기고 듣고 따라 말하기
function normSpeak(x, fallback) {
  const v = x && typeof x === 'object' ? x : { text: typeof x === 'string' ? x : fallback };
  const text = String(v.text ?? fallback ?? '').slice(0, 2000).trim();
  if (!text) return null;
  const pass = Number(v.pass);
  return { lang: LANGS.includes(v.lang) ? v.lang : (/[가-힣]/.test(text) ? 'ko' : 'en'), text, hide: !!v.hide, pass: pass > 0 && pass <= 1 ? pass : DEFAULT_PASS };
}

// 받아쓰기: 한 회차에 문장 10개까지. 문장마다 repeat 번 읽어 주고(사이에 gap 초 쉼), 다 쓰고 '다음' 을 눌러야 다음 문장
function normDictation(x, fallback) {
  const v = x && typeof x === 'object' && !Array.isArray(x) ? x : { sentences: x ?? fallback };
  let list = v.sentences ?? v.items ?? v.text ?? fallback ?? [];
  if (typeof list === 'string') list = list.split('\n');
  if (!Array.isArray(list)) list = [];
  const sentences = list.map((s) => String(s ?? '').replace(/^\s*\d+[.)]\s*/, '').replace(/\s+/g, ' ').trim().slice(0, 120)).filter(Boolean).slice(0, MAX_DICTATION);
  const num = (n, lo, hi, d) => (Number.isFinite(Number(n)) ? Math.max(lo, Math.min(hi, Math.trunc(Number(n)))) : d);
  return {
    lang: LANGS.includes(v.lang) ? v.lang : (sentences.some((s) => /[가-힣]/.test(s)) || !sentences.length ? 'ko' : 'en'),
    sentences, repeat: num(v.repeat, 1, 10, 5), gap: num(v.gap, 1, 20, 3),
  };
}
const normScore = (n, d) => (Number.isFinite(Number(n)) && Number(n) > 0 ? Math.min(1000, Math.round(Number(n) * 10) / 10) : d);

// AI·가져오기 입력을 저장 형식으로. 문제 필드는 item.data 안이나 item 바로 아래 둘 다 받는다
// 지문 하나에 문제 여러 개: {kind:"passage", title, body, problems:[문제…]} 를 지문 + passage:true 문제들로 편다
export function expandItems(list) {
  return (Array.isArray(list) ? list : []).flatMap((x) => {
    if (!x || typeof x !== 'object') return [];
    const kids = x.kind === 'passage' ? (Array.isArray(x.problems) ? x.problems : Array.isArray(x.items) ? x.items : null) : null;
    if (!kids) return [x];
    const { problems, items, ...passage } = x;
    return [passage, ...kids.filter((k) => k && typeof k === 'object').map((k) => ({ ...k, kind: 'problem', passage: true, section: k.section || x.section }))];
  });
}
// 지문 문제마다 볼 지문 id 를 붙인다. rows: 단원·ord 순서의 항목들 (itemOut 한 것, unitId·section 필요)
export function linkPassages(rows) {
  const last = new Map();
  for (const it of rows) {
    const k = `${it.unitId}:${it.section}`;
    if (it.kind === 'passage') last.set(k, it.id);
    else if (it.passage && last.has(k)) it.passageId = last.get(k);
  }
  return rows;
}
// DB 항목 하나의 지문 (없으면 null)
export function passageOf(it) {
  if (it.kind !== 'problem' || !parse(it.data, {}).passage) return null;
  return q.passageBefore.get({ u: it.unit_id, s: it.section, o: it.ord, id: it.id, p: it.personal_user_id ?? 0 }) || null;
}

export function normalizeItem(x = {}) {
  const kind = KINDS.includes(x.kind) ? x.kind : (x.choices || x.answer !== undefined || x.type ? 'problem' : 'concept');
  let section = SECTIONS.includes(x.section) ? x.section : 'main';
  if (kind === 'concept' && section === 'test') section = 'main';
  const src = { ...(x.data && typeof x.data === 'object' ? x.data : {}), ...x };
  const out = { kind, section, title: clean(x.title, 200), body: String(x.body ?? x.content ?? x.question ?? '').slice(0, MAX_BODY), data: {} };
  const listen = normListen(src.listen);
  if (listen) out.data.listen = listen;
  if (kind === 'problem') {
    const choices = Array.isArray(src.choices) ? src.choices.map((c) => String(c).slice(0, 2000)).slice(0, 10) : [];
    const type = TYPES.includes(src.type) ? src.type : src.speak ? 'speak' : src.dictation ? 'dictation' : (choices.length ? 'choice' : 'short');
    const speak = type === 'speak' ? normSpeak(src.speak, src.answer) : null;
    const dictation = type === 'dictation' ? normDictation(src.dictation, src.answer) : null;
    let answer = src.answer;
    if (Array.isArray(answer)) answer = answer.join('|');
    answer = String(answer ?? '').slice(0, 5000);
    if (type === 'choice') {
      // 정답은 1부터 세는 번호. 보기 글이나 ①②로 와도 번호로 바꾼다
      const circled = '①②③④⑤⑥⑦⑧⑨⑩'.indexOf(answer.trim());
      if (circled >= 0) answer = String(circled + 1);
      else if (!/^\d+$/.test(answer.trim())) {
        const k = choices.findIndex((c) => c.trim() === answer.trim());
        if (k >= 0) answer = String(k + 1);
      }
      answer = answer.trim();
    }
    if (speak) answer = speak.text;
    if (dictation) answer = dictation.sentences.join('\n');
    out.data = {
      ...out.data,
      ...(speak ? { speak } : {}),
      ...(dictation ? { dictation, maxScore: 100 } : {}),
      // 서술형·논술: 채점 기준과 배점 (AI 가 이걸 보고 점수를 매긴다)
      ...(type === 'essay' ? { rubric: String(src.rubric ?? '').slice(0, 4000).trim(), maxScore: normScore(src.maxScore ?? src.max_score, 10) } : {}),
      type: type === 'speak' && !speak ? 'short' : type, choices: type === 'choice' ? choices : [], answer,
      explanation: String(src.explanation ?? src.solution ?? '').slice(0, MAX_BODY),
      hints: Array.isArray(src.hints) ? src.hints.map((h) => String(h).slice(0, 2000)).slice(0, 5) : [],
      // 바로 앞 지문을 보고 푸는 문제
      ...(src.passage === true || src.passage === 1 || src.passage === 'true' ? { passage: true } : {}),
    };
  }
  if (!out.title) out.title = kind === 'concept' ? '개념' : kind === 'passage' ? '지문' : '';
  return out;
}

const normAns = (s) => String(s ?? '').toLowerCase().replace(/\s+/g, '').replace(/[.。,]+$/, '').replace(/^\$|\$$/g, '');
export function grade(data, answer) {
  if (AI_GRADED.includes(data.type)) return null; // AI 가 채점 (채점하면 점수가 붙는다)
  const a = String(answer ?? '').trim();
  if (!a) return 0;
  if (data.type === 'speak') return compare(data.speak?.text || data.answer, a).score >= (data.speak?.pass || DEFAULT_PASS) ? 1 : 0;
  if (data.type === 'choice') return Number(a) === Number(data.answer) ? 1 : 0;
  const ok = String(data.answer || '').split('|').some((x) => {
    const want = normAns(x);
    const got = normAns(a);
    if (want === got) return true;
    const n1 = Number(want);
    const n2 = Number(got);
    return want !== '' && Number.isFinite(n1) && Number.isFinite(n2) && Math.abs(n1 - n2) < 1e-9;
  });
  return ok ? 1 : 0;
}

// 학생에게 보낼 때는 정답·해설을 뺀다 (제출하거나 '정답 보기' 를 누르면 따로 받는다)
export function itemOut(it, full) {
  const data = parse(it.data, {});
  const o = {
    id: it.id, unitId: it.unit_id, kind: it.kind, section: it.section, title: it.title, body: it.body,
    personal: !!it.personal_user_id, similarTo: it.similar_to, author: it.author, updatedAt: it.updated_at,
  };
  if (data.listen) o.listen = data.listen; // 대본은 TTS 로 읽어야 해서 보낸다 (화면에는 제출한 뒤에 보여 준다)
  if (it.kind === 'problem') {
    o.type = data.type;
    if (data.speak) o.speak = data.speak;
    // 받아쓰기 문장은 TTS 로 불러 줘야 해서 보낸다 (화면에는 채점한 뒤에 보여 준다)
    if (data.dictation) o.dictation = data.dictation;
    if (data.type === 'essay') o.rubric = data.rubric || '';
    if (data.maxScore) o.maxScore = data.maxScore;
    o.choices = data.choices || [];
    o.hintCount = (data.hints || []).length;
    if (data.passage) o.passage = true;
    if (full) { o.answer = data.answer; o.explanation = data.explanation; o.hints = data.hints || []; }
  }
  return o;
}

export function wbOut(w, auth) {
  const uid = auth?.user.id;
  const edit = canEdit(auth, w);
  return {
    id: w.id, title: w.title, subject: w.subject, grade: w.grade, description: w.description, cover: w.cover,
    visibility: w.visibility, origin: w.origin, owner: w.owner, ownerName: w.owner_name || w.owner,
    mine: w.owner_id === uid, canEdit: edit, createdAt: w.created_at, updatedAt: w.updated_at,
    sharedWith: edit ? q.sharesOf.all(w.id).map((r) => r.username) : undefined,
    sharedUsers: edit ? q.sharesOf.all(w.id).map((r) => ({ username: r.username, name: r.name || r.username, role: r.role })) : undefined,
    inLibrary: uid ? !!q.inLibrary.get(uid, w.id) : false,
    progress: uid ? q.progress.get(uid, w.id) : null,
    counts: q.counts.get({ w: w.id }),
    position: uid ? posOut(q.pos.get(uid, w.id)) : null,
  };
}
const posOut = (p) => (p ? { itemId: p.item_id, device: p.device, updatedAt: p.updated_at } : null);

export function wbFull(w, auth) {
  const uid = auth?.user.id ?? 0;
  const edit = canEdit(auth, w);
  const items = q.itemsOfWb.all(w.id, uid);
  const byUnit = new Map();
  for (const it of items) {
    if (!byUnit.has(it.unit_id)) byUnit.set(it.unit_id, []);
    byUnit.get(it.unit_id).push(itemOut(it, edit && !it.personal_user_id ? true : false));
  }
  for (const list of byUnit.values()) linkPassages(list);
  const stats = {};
  if (uid) for (const s of q.statsOf.all(uid, w.id)) stats[s.item_id] = { tries: s.tries, ever: s.ever, last: s.last };
  const comments = {};
  for (const r of q.commentCounts.all(w.id)) comments[r.item_id] = r.n;
  return {
    ...wbOut(w, auth),
    units: q.units.all(w.id).map((u) => ({ id: u.id, title: u.title, summary: u.summary, items: byUnit.get(u.id) || [] })),
    stats, comments,
  };
}

// ---------- 만들기 (REST·MCP·가져오기 공용) ----------
export function createWorkbook(userId, spec, origin = '') {
  const id = createWorkbookRaw(userId, spec, origin);
  // 다른 화면·기기(그리고 AI 커넥터로 만든 경우 앱)의 "내 문제집" 이 바로 다시 그려지게
  live.toUser(userId, 'workbook-added', { workbookId: id, title: clean(spec.title, 120) || '새 문제집', origin });
  return id;
}
function createWorkbookRaw(userId, spec, origin) {
  return tx(() => {
    const t = now();
    const id = Number(q.insertWb.run(userId, clean(spec.title, 120) || '새 문제집', clean(spec.subject, 40), clean(spec.grade, 40),
      clean(spec.description, 2000), clean(spec.cover, 8) || '📘', origin, t, t).lastInsertRowid);
    for (const u of (Array.isArray(spec.units) ? spec.units : []).slice(0, 200)) addUnitRaw(id, u, origin === 'ai' ? 'ai' : '');
    return id;
  });
}
function addUnitRaw(wbId, u, author) {
  const ord = q.maxUnitOrd.get(wbId).m + 1;
  const uid = Number(q.insertUnit.run(wbId, ord, clean(u.title, 200) || '새 단원', clean(u.summary, 2000)).lastInsertRowid);
  for (const x of expandItems(u.items).slice(0, 500)) addItemRaw(uid, x, { author });
  return uid;
}
export function addItemRaw(unitId, x, { personalUserId = null, similarTo = null, author = '', after = null } = {}) {
  const n = normalizeItem(x);
  const t = now();
  let ord = q.maxItemOrd.get(unitId).m + 1;
  // after: 이 항목 바로 뒤에 넣는다 (지문 문제 추가)
  if (after && after.unit_id === unitId) {
    const nx = q.itemAfter.get(unitId, after.ord, after.ord, after.id);
    ord = nx ? (after.ord + nx.ord) / 2 : after.ord + 1;
  }
  return Number(q.insertItem.run(unitId, ord, n.kind, n.section, n.title, n.body, JSON.stringify(n.data), personalUserId, similarTo, author, t, t).lastInsertRowid);
}

// AI·사용자가 만든 문제 여러 개 넣기. 고칠 수 없는 문제집이면 이 사람에게만 보이는 추가문제로.
// 비슷한 문제(similarTo)는 내 문제집이어도 항상 나만 보는 추가문제다: 문제집 자체는 그대로 둔다
export function addItems(auth, unitId, list, { similarTo = null, author = '', personal = null } = {}) {
  const { u, w } = unitOf(auth, unitId, false);
  const edit = canEdit(auth, w);
  const asPersonal = similarTo ? true : personal === null ? !edit : (personal || !edit);
  const ids = tx(() => expandItems(list).slice(0, 60).map((x) => {
    const spec = { ...x };
    if (asPersonal || similarTo) spec.section = spec.section === 'test' && edit && !asPersonal ? 'test' : 'extra';
    return addItemRaw(u.id, spec, { personalUserId: asPersonal ? auth.user.id : null, similarTo, author });
  }));
  if (!asPersonal) q.touchWb.run(now(), w.id);
  live.toUser(auth.user.id, 'items-added', { workbookId: w.id, unitId: u.id, itemIds: ids });
  return { workbook: w, unit: u, ids, personal: asPersonal };
}

export function exportWb(w, auth) {
  const full = canEdit(auth, w);
  return {
    format: 'pulgo-workbook/1', title: w.title, subject: w.subject, grade: w.grade, description: w.description, cover: w.cover,
    units: q.units.all(w.id).map((u) => ({
      title: u.title, summary: u.summary,
      items: q.itemsOfUnit.all(u.id, 0).map((it) => {
        const d = parse(it.data, {});
        const o = { kind: it.kind, section: it.section, title: it.title, body: it.body };
        if (d.listen) o.listen = d.listen;
        if (d.speak) o.speak = d.speak;
        if (it.kind === 'problem') Object.assign(o, { type: d.type, choices: d.choices, hints: d.hints }, full || w.visibility === 'public' ? { answer: d.answer, explanation: d.explanation } : {});
        if (d.passage) o.passage = true;
        return o;
      }),
    })),
  };
}

// 지금 위치와 그 항목 (MCP·REST)
export function currentOf(auth, workbookId) {
  const rows = workbookId ? [q.pos.get(auth.user.id, workbookId)].filter(Boolean) : q.recentPos.all(auth.user.id);
  for (const p of rows) {
    const w = q.wb.get(p.workbook_id);
    if (!w || !canRead(auth, w)) continue;
    const it = q.item.get(p.item_id);
    return { w, it: it && (!it.personal_user_id || it.personal_user_id === auth.user.id) ? it : null, pos: p };
  }
  return null;
}

export const noteImagePath = (uid, itemId) => path.join(DATA, 'notes', `u${uid}_i${itemId}.png`);
// 제출한 답안 그림 (받아쓰기 칸·서술형 노트) — AI 채점에 쓴다
export const attemptImagePath = (attemptId) => path.join(DATA, 'notes', `a${attemptId}.png`);

// ---------- AI 채점 (받아쓰기·서술형/논술) ----------
// 받아쓰기 문장별 결과: [{ n, ok, written, answer, note }]. 받아쓰기는 다 맞으면 정답(1), 하나라도 틀리면 오답(0) → 오답노트
export function gradeOut(a) {
  if (!a) return null;
  let detail = [];
  try { detail = a.detail ? JSON.parse(a.detail) : []; } catch { /* 빈 값 */ }
  return {
    attemptId: a.id, itemId: a.item_id, score: a.score, maxScore: a.max_score, feedback: a.feedback || '', results: detail,
    gradedBy: a.graded_by || '', gradedAt: a.graded_at, requestedAt: a.grade_requested_at, correct: a.correct,
  };
}
export function saveGrade(userId, attemptId, g, author) {
  const a = q.attempt.get(int(attemptId, -1));
  if (!a || a.user_id !== userId) fail(404, `제출 기록 ${attemptId} 이(가) 없습니다`);
  const it = q.item.get(a.item_id);
  const d = parse(it?.data, {});
  if (!AI_GRADED.includes(d.type)) fail(400, '받아쓰기·서술형 문제만 채점을 저장합니다');
  const max = normScore(g.maxScore ?? g.max_score, d.maxScore || (d.type === 'dictation' ? 100 : 10));
  let score = Math.max(0, Math.min(max, Number(g.score)));
  if (!Number.isFinite(score)) fail(400, '점수(score)가 숫자가 아닙니다');
  const results = (Array.isArray(g.results) ? g.results : []).slice(0, 20).map((r, i) => ({
    n: int(r.n, i + 1), ok: !!r.ok, written: clean(r.written, 300), answer: clean(r.answer ?? r.correct, 300), note: clean(r.note, 500),
  }));
  // 받아쓰기는 맞은 문장 수로 점수를 다시 센다 (AI 가 셈을 틀려도 일정하게)
  const total = d.dictation?.sentences?.length || results.length;
  if (d.type === 'dictation' && results.length && total) score = Math.round((results.filter((r) => r.ok).length / total) * max * 10) / 10;
  let correct = null;
  if (d.type === 'dictation') correct = results.length ? (results.every((r) => r.ok) ? 1 : 0) : (score >= max ? 1 : 0);
  q.saveGrade.run(score, max, clean(g.feedback, 20000), JSON.stringify(results), clean(author, 80) || 'AI', now(), correct, a.id);
  const out = gradeOut(q.attempt.get(a.id));
  live.toUser(userId, 'graded', out);
  return out;
}
export const pendingGrades = (userId) => q.pendingGrades.all(userId);
export const wbq = q;

function saveDataUrlPng(file, dataUrl) {
  const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  if (!m) return false;
  const buf = Buffer.from(m[1], 'base64');
  if (buf.length > 6 * 1024 * 1024) fail(413, '노트 그림이 너무 큽니다');
  fs.writeFileSync(file, buf);
  return true;
}
export { saveDataUrlPng };

// 내 문제집 = 내가 만든 문제집 + 스토어에서 받은 문제집. 최근에 푼 순
function shelfOf(auth) {
  const uid = auth.user.id;
  const list = [...q.mine.all(uid), ...q.library.all({ u: uid })];
  const t = (w) => q.lastUsed.get(uid, w.id)?.updated_at || w.updated_at;
  return list.map((w) => [t(w), w]).sort((a, b) => b[0] - a[0]).map(([, w]) => wbOut(w, auth));
}
// 문제집 스토어 = 내가 올린 것 + 나에게 공유된 것(그룹스터디 포함) + 전체 공개
function storeOf(auth) {
  const uid = auth.user.id;
  const seen = new Map();
  const add = (list, via) => { for (const w of list) if (!seen.has(w.id)) seen.set(w.id, { ...wbOut(w, auth), via }); };
  add(q.listed.all(uid), 'mine');
  for (const w of q.shared.all({ u: uid })) {
    if (seen.has(w.id)) continue;
    seen.set(w.id, { ...wbOut(w, auth), via: w.visibility === 'users' && q.isShared.get(w.id, uid) ? 'shared' : 'room' });
  }
  add(q.publicList.all(), 'public');
  return [...seen.values()];
}

// ---------- REST ----------
// ----- 감독관 도우미 -----
export const scopeLabel = (grade, subject) => (grade || subject ? [grade ? ({ 초: '초등 전체', 중: '중등 전체', 고: '고등 전체' }[grade] || grade) : '', subject].filter(Boolean).join(' ') : '전체');
const supOut = (x) => ({ id: x.id, grade: x.grade, subject: x.subject, scope: scopeLabel(x.grade, x.subject), user: { id: x.uid, username: x.username, name: x.name || x.username, role: x.role || 'student' } });
// 관리학생: 학생마다 범위를 모은다
export function studentsOf(supId) {
  const m = new Map();
  for (const x of q.studentsOf.all(supId)) {
    if (!m.has(x.uid)) m.set(x.uid, { id: x.uid, username: x.username, name: x.name || x.username, role: x.role || 'student', scopes: [] });
    m.get(x.uid).scopes.push(scopeLabel(x.grade, x.subject));
  }
  return [...m.values()];
}
export const supervisorsOf = (studentId) => q.supervisorsOf.all(studentId).map(supOut);
const canSupervise = (auth, attemptId) => !!q.canSuperviseAttempt.get({ a: attemptId, sup: auth.user.id });

export function workbookRoutes(r) {
  r.get('/api/workbooks', (c) => {
    const scope = c.url.searchParams.get('scope') || 'mine';
    const uid = c.auth?.user.id;
    let list;
    if (scope === 'public') list = q.publicList.all();
    else if (!c.auth) fail(401, '로그인이 필요합니다');
    else if (scope === 'shared') list = q.shared.all({ u: uid });
    else if (scope === 'library') list = q.library.all({ u: uid });
    else if (scope === 'shelf') return { workbooks: shelfOf(c.auth) };
    else if (scope === 'store') return { workbooks: storeOf(c.auth) };
    else list = q.mine.all(uid);
    return { workbooks: list.map((w) => wbOut(w, c.auth)) };
  }, { optional: true });

  r.post('/api/workbooks', async (c) => {
    const b = await c.body();
    const id = createWorkbook(c.auth.user.id, b, b.origin === 'ai' ? 'ai' : '');
    return { workbook: wbFull(q.wb.get(id), c.auth) };
  });

  r.get('/api/workbooks/:id', (c) => ({ workbook: wbFull(readableWb(c.auth, c.p.id), c.auth) }), { optional: true });

  r.patch('/api/workbooks/:id', async (c) => {
    const w = editableWb(c.auth, c.p.id);
    const b = await c.body();
    q.updateWb.run(b.title !== undefined ? clean(b.title, 120) || w.title : w.title, b.subject !== undefined ? clean(b.subject, 40) : w.subject,
      b.grade !== undefined ? clean(b.grade, 40) : w.grade, b.description !== undefined ? clean(b.description, 2000) : w.description,
      b.cover !== undefined ? clean(b.cover, 8) || '📘' : w.cover, now(), w.id);
    return { workbook: wbOut(q.wb.get(w.id), c.auth) };
  });

  r.del('/api/workbooks/:id', (c) => {
    const w = editableWb(c.auth, c.p.id);
    q.deleteWb.run(w.id);
    return { ok: true };
  });

  r.put('/api/workbooks/:id/sharing', async (c) => {
    const w = editableWb(c.auth, c.p.id);
    const b = await c.body();
    const vis = VIS.includes(b.visibility) ? b.visibility : 'private';
    const names = (Array.isArray(b.users) ? b.users : String(b.users || '').split(/[,\s]+/)).map((s) => String(s).trim()).filter(Boolean);
    const missing = [];
    tx(() => {
      q.setVis.run(vis, now(), w.id);
      q.clearShares.run(w.id);
      for (const n of names.slice(0, 200)) {
        const u = userByName(n);
        if (u) { if (u.id !== w.owner_id) q.addShare.run(w.id, u.id); } else missing.push(n);
      }
    });
    if (vis === 'users') for (const n of names) { const u = userByName(n); if (u) live.toUser(u.id, 'workbook-shared', { workbookId: w.id, title: w.title, by: c.auth.user.name }); }
    return { workbook: wbOut(q.wb.get(w.id), c.auth), missing };
  });

  r.post('/api/workbooks/:id/library', (c) => {
    const w = readableWb(c.auth, c.p.id);
    if (w.owner_id === c.auth.user.id) fail(400, '내가 만든 문제집은 이미 내 문제집에 있어요');
    q.addLibrary.run(c.auth.user.id, w.id, now());
    return { ok: true };
  });
  r.del('/api/workbooks/:id/library', (c) => { q.dropLibrary.run(c.auth.user.id, int(c.p.id)); return { ok: true }; });

  r.post('/api/workbooks/:id/copy', (c) => {
    const w = readableWb(c.auth, c.p.id);
    const spec = exportWb(w, { user: { id: w.owner_id, isAdmin: false } }); // 복사본에는 정답·해설도 담는다
    spec.title = `${w.title} (사본)`;
    const id = createWorkbook(c.auth.user.id, spec, `copy:${w.id}`);
    return { workbook: wbOut(q.wb.get(id), c.auth) };
  });

  r.get('/api/workbooks/:id/export', (c) => {
    const w = readableWb(c.auth, c.p.id);
    const body = JSON.stringify(exportWb(w, c.auth), null, 2);
    c.res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(w.title)}.pulgo.json`,
    });
    c.res.end(body);
  });

  r.post('/api/workbooks/import', async (c) => {
    const b = await c.body();
    const spec = b.workbook || b;
    if (!spec.title && !Array.isArray(spec.units)) fail(400, '문제집 JSON 이 아닙니다 (title, units 필요)');
    const id = createWorkbook(c.auth.user.id, spec, spec.origin === 'ai' ? 'ai' : '');
    return { workbook: wbOut(q.wb.get(id), c.auth) };
  });

  // ----- 단원 -----
  r.post('/api/workbooks/:id/units', async (c) => {
    const w = editableWb(c.auth, c.p.id);
    const b = await c.body();
    const id = tx(() => addUnitRaw(w.id, b, ''));
    q.touchWb.run(now(), w.id);
    return { unit: { ...q.unit.get(id), items: q.itemsOfUnit.all(id, c.auth.user.id).map((it) => itemOut(it, true)) } };
  });
  r.patch('/api/units/:id', async (c) => {
    const { u, w } = unitOf(c.auth, c.p.id, true);
    const b = await c.body();
    q.updateUnit.run(b.title !== undefined ? clean(b.title, 200) || u.title : u.title, b.summary !== undefined ? clean(b.summary, 2000) : u.summary, u.id);
    q.touchWb.run(now(), w.id);
    return { unit: q.unit.get(u.id) };
  });
  r.del('/api/units/:id', (c) => {
    const { u, w } = unitOf(c.auth, c.p.id, true);
    q.deleteUnit.run(u.id);
    q.touchWb.run(now(), w.id);
    return { ok: true };
  });
  r.post('/api/units/:id/move', async (c) => {
    const { u, w } = unitOf(c.auth, c.p.id, true);
    const { dir } = await c.body();
    const list = q.units.all(w.id);
    const k = list.findIndex((x) => x.id === u.id);
    const j = dir === 'up' ? k - 1 : k + 1;
    if (j >= 0 && j < list.length) tx(() => { q.setUnitOrd.run(list[j].ord, u.id); q.setUnitOrd.run(list[k].ord, list[j].id); });
    return { ok: true };
  });

  // ----- 항목 -----
  r.post('/api/units/:id/items', async (c) => {
    const { u, w } = unitOf(c.auth, c.p.id, true);
    const b = await c.body();
    const after = b.afterId ? q.item.get(int(b.afterId)) : null;
    const id = addItemRaw(u.id, b, { author: c.auth.user.username, after: after?.unit_id === u.id ? after : null });
    q.touchWb.run(now(), w.id);
    return { item: itemOut(q.item.get(id), true) };
  });
  // 여러 개 (API 키로 Claude 가 만든 비슷한 문제 등)
  r.post('/api/units/:id/items/bulk', async (c) => {
    const b = await c.body();
    const out = addItems(c.auth, c.p.id, b.items, { similarTo: int(b.similarTo), author: b.author === 'ai' ? 'ai' : c.auth.user.username, personal: b.personal ?? null });
    return { ids: out.ids, personal: out.personal };
  });
  r.get('/api/items/:id', (c) => {
    const { it, w } = readableItem(c.auth, c.p.id);
    const pa = passageOf(it);
    return { item: { ...itemOut(it, canEdit(c.auth, w) || it.personal_user_id === c.auth?.user.id), ...(pa ? { passageId: pa.id } : {}) }, workbookId: w.id };
  }, { optional: true });
  r.patch('/api/items/:id', async (c) => {
    const { it, w } = readableItem(c.auth, c.p.id);
    if (!canEdit(c.auth, w) && it.personal_user_id !== c.auth.user.id) fail(403, '고칠 수 없습니다');
    const b = await c.body();
    const cur = { ...itemOut(it, true), ...b };
    const n = normalizeItem({ ...cur, data: undefined });
    q.updateItem.run(n.kind, it.personal_user_id ? 'extra' : n.section, n.title, n.body, JSON.stringify(n.data), now(), it.id);
    q.touchWb.run(now(), w.id);
    return { item: itemOut(q.item.get(it.id), true) };
  });
  r.del('/api/items/:id', (c) => {
    const { it, w } = readableItem(c.auth, c.p.id);
    if (!canEdit(c.auth, w) && it.personal_user_id !== c.auth.user.id) fail(403, '지울 수 없습니다');
    q.deleteItem.run(it.id);
    return { ok: true };
  });
  r.post('/api/items/:id/move', async (c) => {
    const { it, w } = readableItem(c.auth, c.p.id);
    if (!canEdit(c.auth, w)) fail(403, '고칠 수 없습니다');
    const { dir } = await c.body();
    const list = q.itemsOfUnit.all(it.unit_id, 0);
    const k = list.findIndex((x) => x.id === it.id);
    const j = dir === 'up' ? k - 1 : k + 1;
    if (j >= 0 && j < list.length) tx(() => { q.setItemOrd.run(list[j].ord, it.unit_id, it.id); q.setItemOrd.run(list[k].ord, it.unit_id, list[j].id); });
    return { ok: true };
  });

  // 문제 하나 공유: 공유 단위는 문제집이라, 그 문제 하나만 담은 새 문제집을 만들어 고른 사람(·대화방 사람들)에게 공유한다
  r.post('/api/items/:id/share', async (c) => {
    const { it, w } = readableItem(c.auth, c.p.id);
    if (it.kind !== 'problem') fail(400, '문제만 공유할 수 있습니다');
    const b = await c.body();
    const me = c.auth.user;
    const ids = new Map(); // user id → username
    const missing = [];
    const names = (Array.isArray(b.users) ? b.users : String(b.users || '').split(/[,\s]+/)).map((s) => String(s).trim()).filter(Boolean);
    for (const n of names.slice(0, 200)) { const u = userByName(n); if (u) ids.set(u.id, u.username); else missing.push(n); }
    let chatId = int(b.chatId);
    if (chatId) {
      if (!q.chatMember.get(chatId, me.id)) fail(404, '대화방이 없습니다');
      for (const m of q.chatMembers.all(chatId)) ids.set(m.id, m.username);
    }
    ids.delete(me.id);
    if (!ids.size) fail(400, missing.length ? `없는 아이디: ${missing.join(', ')}` : '공유할 사람을 고르세요');
    const d = parse(it.data, {});
    const title = clean(b.title, 120) || `${it.title || '문제'} · ${w.title}`.slice(0, 120);
    const spec = {
      title, subject: w.subject, grade: w.grade, cover: w.cover,
      description: `${me.name} 님이 「${w.title}」에서 공유한 문제`,
      units: [{ title: it.unit_title || '문제', items: [{ kind: 'problem', section: 'main', title: it.title, body: it.body, ...d }] }],
    };
    const wbId = createWorkbook(me.id, spec, `share:${w.id}:${it.id}`);
    tx(() => {
      q.setVis.run('users', now(), wbId);
      for (const uid of ids.keys()) q.addShare.run(wbId, uid);
    });
    const newItem = q.itemsOfWb.all(wbId, 0)[0];
    for (const uid of ids.keys()) live.toUser(uid, 'workbook-shared', { workbookId: wbId, title, by: me.name });
    if (chatId) postMessage(chatId, me.id, 'item', clean(b.text, 4000), { workbookId: wbId, itemId: newItem.id, title: it.title || title });
    return { workbook: wbOut(q.wb.get(wbId), c.auth), itemId: newItem.id, sharedWith: [...ids.values()], missing };
  });

  // 정답·해설 보기 (제출하지 않고)
  r.get('/api/items/:id/solution', (c) => {
    const { it } = readableItem(c.auth, c.p.id);
    if (it.kind !== 'problem') fail(400, '문제가 아닙니다');
    const d = parse(it.data, {});
    return { answer: d.answer, explanation: d.explanation, type: d.type, choices: d.choices };
  });
  r.get('/api/items/:id/hint', (c) => {
    const { it } = readableItem(c.auth, c.p.id);
    const d = parse(it.data, {});
    const k = int(c.url.searchParams.get('n'), 0);
    return { hint: (d.hints || [])[k] ?? null, count: (d.hints || []).length };
  });

  // ----- 지금 위치 -----
  r.put('/api/position', async (c) => {
    const b = await c.body();
    const { it, w } = readableItem(c.auth, b.itemId);
    const t = now();
    q.upsertPos.run(c.auth.user.id, w.id, it.id, clean(b.device, 40), t);
    live.toUser(c.auth.user.id, 'position', { workbookId: w.id, itemId: it.id, device: clean(b.device, 40), updatedAt: t }, b.clientId);
    return { ok: true, updatedAt: t };
  });
  r.get('/api/position', (c) => {
    const cur = currentOf(c.auth, int(c.url.searchParams.get('workbookId')));
    return cur ? { workbookId: cur.w.id, title: cur.w.title, itemId: cur.it?.id ?? null, itemTitle: cur.it?.title ?? '', unitTitle: cur.it?.unit_title ?? '', updatedAt: cur.pos.updated_at, device: cur.pos.device } : { workbookId: null };
  });
  r.get('/api/recent', (c) => {
    const out = [];
    for (const p of q.recentPos.all(c.auth.user.id)) {
      const w = q.wb.get(p.workbook_id);
      if (w && canRead(c.auth, w)) out.push({ ...wbOut(w, c.auth) });
    }
    return { workbooks: out.slice(0, 8) };
  });

  // ----- 풀이 노트 -----
  r.get('/api/items/:id/note', (c) => {
    const { it } = readableItem(c.auth, c.p.id);
    const n = q.note.get(c.auth.user.id, it.id);
    return { strokes: n ? parse(n.strokes, []) : [], typed: n?.typed || '', updatedAt: n?.updated_at || null };
  });
  r.put('/api/items/:id/note', async (c) => {
    const { it } = readableItem(c.auth, c.p.id);
    const b = await c.body();
    const strokes = JSON.stringify(Array.isArray(b.strokes) ? b.strokes : []);
    if (strokes.length > 4 * 1024 * 1024) fail(413, '노트가 너무 큽니다');
    let img = q.note.get(c.auth.user.id, it.id)?.has_image || 0;
    if (b.image) img = saveDataUrlPng(noteImagePath(c.auth.user.id, it.id), b.image) ? 1 : img;
    if (Array.isArray(b.strokes) && !b.strokes.length && !b.typed) { fs.rmSync(noteImagePath(c.auth.user.id, it.id), { force: true }); img = 0; }
    q.upsertNote.run(c.auth.user.id, it.id, strokes, clean(b.typed, 20000), img, now());
    return { ok: true };
  });
  r.get('/api/items/:id/note.png', (c) => {
    const { it } = readableItem(c.auth, c.p.id);
    const f = noteImagePath(c.auth.user.id, it.id);
    if (!fs.existsSync(f)) fail(404, '노트 그림이 없습니다');
    c.res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store' });
    fs.createReadStream(f).pipe(c.res);
  });

  // ----- 제출 (풀이 과정 저장) -----
  r.post('/api/items/:id/attempts', async (c) => {
    const { it } = readableItem(c.auth, c.p.id);
    if (it.kind !== 'problem') fail(400, '문제가 아닙니다');
    const b = await c.body(8 * 1024 * 1024);
    const d = parse(it.data, {});
    const answer = clean(b.answer, 5000);
    const correct = grade(d, answer);
    const strokes = JSON.stringify(Array.isArray(b.strokes) ? b.strokes : []);
    // 종이에 쓴 답을 사진으로 낸 경우(photo)는 글씨 대신 사진이 답안이다
    const photo = !!b.photo && typeof b.image === 'string' && b.image.startsWith('data:image/png');
    if (AI_GRADED.includes(d.type) && !answer && !photo && !(Array.isArray(b.strokes) && b.strokes.length)) fail(400, d.type === 'dictation' ? '칸에 받아쓴 글씨가 없습니다' : '답을 쓰세요 (타자나 노트에 손글씨로)');
    const id = Number(q.insertAttempt.run(c.auth.user.id, it.id, answer, correct, strokes, Math.max(0, int(b.durationMs, 0)), int(b.roomId), now()).lastInsertRowid);
    if (AI_GRADED.includes(d.type) && b.image && saveDataUrlPng(attemptImagePath(id), b.image)) q.setAttemptImage.run(id);
    const score = d.type === 'speak' ? compare(d.speak?.text || d.answer, answer).score : undefined;
    return { attemptId: id, correct, score, answer: d.answer, explanation: d.explanation, type: d.type };
  });
  r.get('/api/attempts', (c) => {
    const s = c.url.searchParams;
    return { attempts: q.attemptsOf.all({ u: c.auth.user.id, w: int(s.get('workbookId')), i: int(s.get('itemId')) }) };
  });
  // ----- 감독관 (선생님·부모님) -----
  // 학생 쪽: 내 기록을 볼 감독관 등록. grade·subject 가 비면 전체
  r.get('/api/me/supervisors', (c) => ({ supervisors: q.supervisorsOf.all(c.auth.user.id).map(supOut) }));
  r.post('/api/me/supervisors', async (c) => {
    const b = await c.body();
    const u = userByName(clean(b.username, 40).replace(/^@/, ''));
    if (!u || u.pw === '!deleted') fail(404, '그런 아이디가 없습니다');
    if (u.id === c.auth.user.id) fail(400, '나 자신은 감독관으로 등록할 수 없습니다');
    const grade = clean(b.grade, 20);
    const subject = clean(b.subject, 40);
    q.insertSupervisor.run(c.auth.user.id, u.id, grade, subject, now());
    // 친구가 나오는 곳에 서로 보이게 친구로도 맺는다
    db.prepare('INSERT OR IGNORE INTO friends (user_id, friend_id, created_at) VALUES (?, ?, ?), (?, ?, ?)').run(c.auth.user.id, u.id, now(), u.id, c.auth.user.id, now());
    live.toUser(u.id, 'student-added', { user: { id: c.auth.user.id, username: c.auth.user.username, name: c.auth.user.name || c.auth.user.username }, scope: scopeLabel(grade, subject) });
    return { supervisors: q.supervisorsOf.all(c.auth.user.id).map(supOut) };
  });
  r.del('/api/me/supervisors/:id', (c) => {
    q.deleteSupervisor.run(int(c.p.id, -1), c.auth.user.id);
    return { supervisors: q.supervisorsOf.all(c.auth.user.id).map(supOut) };
  });
  // 감독관 쪽: 관리학생 목록, 그 학생의 풀이 기록(범위 안만), 관리 그만두기
  r.get('/api/students', (c) => ({ students: studentsOf(c.auth.user.id) }));
  r.del('/api/students/:id', (c) => { q.leaveStudent.run(int(c.p.id, -1), c.auth.user.id); return { ok: true }; });
  r.get('/api/students/:id/attempts', (c) => {
    const sid = int(c.p.id, -1);
    if (!q.isSupervisor.get(sid, c.auth.user.id)) fail(404, '관리학생이 아닙니다');
    const st = studentsOf(c.auth.user.id).find((x) => x.id === sid);
    return { student: st, attempts: q.studentAttempts.all({ u: sid, sup: c.auth.user.id }) };
  });

  r.get('/api/attempts/:id', (c) => {
    const a = q.attempt.get(int(c.p.id, -1));
    if (!a || (a.user_id !== c.auth.user.id && !canSupervise(c.auth, a.id))) fail(404, '기록이 없습니다');
    // 감독관은 학생의 문제집을 못 열 수도 있다(나만 보기): 기록에 딸린 문제는 그대로 보여 준다
    const it = a.user_id === c.auth.user.id ? readableItem(c.auth, a.item_id).it : q.item.get(a.item_id);
    return { attempt: { ...a, strokes: parse(a.strokes, []) }, item: itemOut(it, true), grade: a.graded_at ? gradeOut(a) : null };
  });
  r.get('/api/attempts/:id/image.png', (c) => {
    const a = q.attempt.get(int(c.p.id, -1));
    if (!a || (a.user_id !== c.auth.user.id && !canSupervise(c.auth, a.id)) || !a.has_image) fail(404, '답안 그림이 없습니다');
    c.res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store' });
    fs.createReadStream(attemptImagePath(a.id)).pipe(c.res);
  });
  // AI 채점 결과 저장 (앱에서 내 API 키로 채점한 경우). 커넥터 AI 는 MCP submit_grade 로 저장한다
  r.post('/api/attempts/:id/grade', async (c) => {
    const b = await c.body();
    return { grade: saveGrade(c.auth.user.id, c.p.id, b, b.author) };
  });
  // 커넥터 AI 에게 채점 부탁: 표시만 해 두면 AI 가 get_grading_requests 로 읽어 간다
  r.post('/api/attempts/:id/grade-request', (c) => {
    const a = q.attempt.get(int(c.p.id, -1));
    if (!a || a.user_id !== c.auth.user.id) fail(404, '기록이 없습니다');
    q.requestGrade.run(now(), a.id);
    return { ok: true, attemptId: a.id };
  });

  // ----- 학습토론 (댓글) -----
  r.get('/api/workbooks/:id/comments', (c) => {
    const w = readableWb(c.auth, c.p.id);
    const s = c.url.searchParams;
    const all = s.get('all') === '1' ? 1 : 0;
    return { comments: q.comments.all({ w: w.id, i: int(s.get('itemId')), all }).map(commentOut) };
  }, { optional: true });
  r.post('/api/workbooks/:id/comments', async (c) => {
    const w = readableWb(c.auth, c.p.id);
    const b = await c.body();
    const text = clean(b.text, 4000);
    if (!text) fail(400, '내용을 쓰세요');
    let itemId = int(b.itemId);
    if (itemId) { const { it } = readableItem(c.auth, itemId); if (it.workbook_id !== w.id) fail(400, '다른 문제집의 항목입니다'); }
    const parent = int(b.parentId) ? q.comment.get(int(b.parentId)) : null;
    if (parent && parent.workbook_id !== w.id) fail(400, '잘못된 답글입니다');
    if (parent) itemId = parent.item_id;
    const id = Number(q.insertComment.run(w.id, itemId, c.auth.user.id, parent?.id ?? null, text, now()).lastInsertRowid);
    const out = commentOut(db.prepare('SELECT c.*, u.username, u.name FROM comments c LEFT JOIN users u ON u.id = c.user_id WHERE c.id = ?').get(id));
    // 같은 문제집으로 만든 스터디방 사람들에게 알린다
    hooksComment?.(w, out);
    return { comment: out };
  });
  r.del('/api/comments/:id', (c) => {
    const cm = q.comment.get(int(c.p.id, -1));
    if (!cm) fail(404, '글이 없습니다');
    const w = q.wb.get(cm.workbook_id);
    if (cm.user_id !== c.auth.user.id && !canEdit(c.auth, w)) fail(403, '지울 수 없습니다');
    q.deleteComment.run(cm.id);
    return { ok: true };
  });

  // ----- 그림 올리기 (개념·문제에 넣는 그림) -----
  r.post('/api/assets', async (c) => {
    const mime = String(c.req.headers['content-type'] || '').split(';')[0];
    const ext = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/svg+xml': 'svg' }[mime];
    if (!ext) fail(415, '그림 파일(png, jpg, gif, webp, svg)만 올릴 수 있습니다');
    const buf = await readRaw(c.req, 15 * 1024 * 1024);
    const name = `${crypto.createHash('sha256').update(buf).digest('hex').slice(0, 24)}.${ext}`;
    if (!q.asset.get(name)) {
      fs.writeFileSync(path.join(DATA, 'assets', name), buf);
      q.insertAsset.run(name, c.auth.user.id, mime, buf.length, now());
    }
    return { url: `/assets/${name}` };
  });
}

let hooksComment = null;
export const setCommentHook = (f) => { hooksComment = f; };
const commentOut = (cm) => ({ id: cm.id, workbookId: cm.workbook_id, itemId: cm.item_id, parentId: cm.parent_id, text: cm.text, username: cm.username, name: cm.name || cm.username, userId: cm.user_id, createdAt: cm.created_at });

export function serveAsset(req, res, name) {
  const a = q.asset.get(name);
  if (!a) return false;
  const headers = { 'content-type': a.mime, 'content-length': a.size, 'cache-control': 'public, max-age=31536000, immutable' };
  if (a.mime === 'image/svg+xml') headers['content-security-policy'] = "default-src 'none'; style-src 'unsafe-inline'";
  res.writeHead(200, headers);
  fs.createReadStream(path.join(DATA, 'assets', name)).pipe(res);
  return true;
}
