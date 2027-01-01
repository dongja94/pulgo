// 풀고(pulgo) 서버 DB: node:sqlite (의존성 없음)
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

export const DATA = process.env.DATA_DIR || path.join(import.meta.dirname, '..', 'data');
for (const d of ['assets', 'notes']) fs.mkdirSync(path.join(DATA, d), { recursive: true });

export const db = new DatabaseSync(path.join(DATA, 'pulgo.sqlite'));
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;

  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name TEXT NOT NULL DEFAULT '',
    pw TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'student',     -- student | teacher
    is_admin INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS tokens (
    id INTEGER PRIMARY KEY,
    hash TEXT NOT NULL UNIQUE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,                       -- session | api | oauth
    name TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    last_used INTEGER,
    expires_at INTEGER,
    grant_id INTEGER
  );

  -- 문제집: 단원(units) → 항목(items: 개념 / 문제). 문제는 section 으로 본문(main)·종합테스트(test)·추가문제(extra) 를 나눈다
  CREATE TABLE IF NOT EXISTS workbooks (
    id INTEGER PRIMARY KEY,
    owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    subject TEXT NOT NULL DEFAULT '',
    grade TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    cover TEXT NOT NULL DEFAULT '📘',
    visibility TEXT NOT NULL DEFAULT 'private', -- private | users | public
    origin TEXT NOT NULL DEFAULT '',          -- '' | ai | copy:<id>
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS workbooks_owner ON workbooks(owner_id);
  CREATE TABLE IF NOT EXISTS workbook_shares (
    workbook_id INTEGER NOT NULL REFERENCES workbooks(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (workbook_id, user_id)
  );
  CREATE TABLE IF NOT EXISTS library (            -- 공개 문제집을 "내 서재에 담기"
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    workbook_id INTEGER NOT NULL REFERENCES workbooks(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, workbook_id)
  );
  CREATE TABLE IF NOT EXISTS units (
    id INTEGER PRIMARY KEY,
    workbook_id INTEGER NOT NULL REFERENCES workbooks(id) ON DELETE CASCADE,
    ord REAL NOT NULL,
    title TEXT NOT NULL,
    summary TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX IF NOT EXISTS units_wb ON units(workbook_id, ord);
  CREATE TABLE IF NOT EXISTS items (
    id INTEGER PRIMARY KEY,
    unit_id INTEGER NOT NULL REFERENCES units(id) ON DELETE CASCADE,
    ord REAL NOT NULL,
    kind TEXT NOT NULL,                       -- concept | problem
    section TEXT NOT NULL DEFAULT 'main',     -- main | test | extra
    title TEXT NOT NULL DEFAULT '',
    body TEXT NOT NULL DEFAULT '',            -- 마크다운 + 수식($...$)
    data TEXT NOT NULL DEFAULT '{}',          -- 문제: {type, choices, answer, explanation, hints}
    personal_user_id INTEGER REFERENCES users(id) ON DELETE CASCADE, -- 이 사람에게만 보이는 추가문제 (AI 가 만든 비슷한 문제 등)
    similar_to INTEGER REFERENCES items(id) ON DELETE SET NULL,
    author TEXT NOT NULL DEFAULT '',          -- '' | ai | 사람 아이디
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS items_unit ON items(unit_id, ord);

  -- 지금 위치 (사용자별 마지막 위치 + 문제집별 위치)
  CREATE TABLE IF NOT EXISTS positions (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    workbook_id INTEGER NOT NULL REFERENCES workbooks(id) ON DELETE CASCADE,
    item_id INTEGER NOT NULL,
    device TEXT NOT NULL DEFAULT '',
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, workbook_id)
  );
  CREATE INDEX IF NOT EXISTS positions_recent ON positions(user_id, updated_at);

  -- 풀이 노트 (지금 쓰고 있는 것) 와 제출 기록(풀이 과정 포함)
  CREATE TABLE IF NOT EXISTS notes (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    strokes TEXT NOT NULL DEFAULT '[]',
    typed TEXT NOT NULL DEFAULT '',
    has_image INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, item_id)
  );
  CREATE TABLE IF NOT EXISTS attempts (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    answer TEXT NOT NULL DEFAULT '',
    correct INTEGER,                          -- 1 | 0 | NULL(서술형)
    strokes TEXT NOT NULL DEFAULT '[]',
    duration_ms INTEGER NOT NULL DEFAULT 0,
    room_id INTEGER,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS attempts_user ON attempts(user_id, item_id, id);

  -- 질문 (AI / 선생님·친구) 과 설명 (앱 화면에 보이는 답)
  CREATE TABLE IF NOT EXISTS questions (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    item_id INTEGER REFERENCES items(id) ON DELETE CASCADE,
    to_user_id INTEGER REFERENCES users(id) ON DELETE CASCADE, -- NULL 이면 AI(Claude) 에게
    text TEXT NOT NULL,
    has_image INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'open',      -- open | answered
    created_at INTEGER NOT NULL,
    answered_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS questions_user ON questions(user_id, id);
  CREATE INDEX IF NOT EXISTS questions_to ON questions(to_user_id, status);
  CREATE TABLE IF NOT EXISTS explanations (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,   -- 누구에게 보여 주는 설명인가
    item_id INTEGER REFERENCES items(id) ON DELETE CASCADE,
    question_id INTEGER REFERENCES questions(id) ON DELETE SET NULL,
    question TEXT NOT NULL DEFAULT '',
    text TEXT NOT NULL,
    source TEXT NOT NULL,                     -- claude | api | person
    author TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS explanations_user ON explanations(user_id, item_id);

  -- 학습토론 (문제·개념·문제집에 다는 글)
  CREATE TABLE IF NOT EXISTS comments (
    id INTEGER PRIMARY KEY,
    workbook_id INTEGER NOT NULL REFERENCES workbooks(id) ON DELETE CASCADE,
    item_id INTEGER REFERENCES items(id) ON DELETE CASCADE,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    parent_id INTEGER REFERENCES comments(id) ON DELETE CASCADE,
    text TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS comments_wb ON comments(workbook_id, item_id);

  -- 친구·대화
  CREATE TABLE IF NOT EXISTS friends (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    friend_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, friend_id)
  );
  CREATE TABLE IF NOT EXISTS chats (
    id INTEGER PRIMARY KEY,
    kind TEXT NOT NULL,                       -- dm | group | room
    name TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS chat_members (
    chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    last_read INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (chat_id, user_id)
  );
  CREATE INDEX IF NOT EXISTS chat_members_user ON chat_members(user_id);
  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY,
    chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    kind TEXT NOT NULL DEFAULT 'text',        -- text | system | item
    text TEXT NOT NULL DEFAULT '',
    data TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS messages_chat ON messages(chat_id, id);

  -- 그룹스터디방: 문제집 하나로 만들고 초대 코드로 참가. 모일 때마다 세션이 기록된다
  CREATE TABLE IF NOT EXISTS rooms (
    id INTEGER PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    workbook_id INTEGER NOT NULL REFERENCES workbooks(id) ON DELETE CASCADE,
    chat_id INTEGER NOT NULL REFERENCES chats(id),
    title TEXT NOT NULL,
    item_id INTEGER,                          -- 지금 함께 보는 항목
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS room_members (
    room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (room_id, user_id)
  );
  CREATE TABLE IF NOT EXISTS sessions (
    id INTEGER PRIMARY KEY,
    room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    started_at INTEGER NOT NULL,
    ended_at INTEGER,
    participants TEXT NOT NULL DEFAULT '[]',
    summary TEXT NOT NULL DEFAULT '',
    summary_by TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX IF NOT EXISTS sessions_room ON sessions(room_id, id);
  CREATE TABLE IF NOT EXISTS session_events (
    id INTEGER PRIMARY KEY,
    session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    t INTEGER NOT NULL,                       -- 세션 시작부터 ms
    user_id INTEGER,
    type TEXT NOT NULL,                       -- nav | stroke | erase | clear | chat | answer | join | leave | call
    data TEXT NOT NULL DEFAULT '{}'
  );
  CREATE INDEX IF NOT EXISTS session_events_s ON session_events(session_id, id);

  -- 공유한 풀이 (손글씨 노트 + 메모). 문제 내용을 함께 담아, 문제집이 없는 친구도 볼 수 있다
  CREATE TABLE IF NOT EXISTS solutions (
    code TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    item_id INTEGER REFERENCES items(id) ON DELETE SET NULL,
    item TEXT NOT NULL DEFAULT '{}',          -- 문제 내용 (제목·본문·보기)
    strokes TEXT NOT NULL DEFAULT '[]',
    text TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS solutions_user ON solutions(user_id);

  CREATE TABLE IF NOT EXISTS assets (
    name TEXT PRIMARY KEY,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );
`);

// 오답노트: 틀린 문제는 풀이 기록(attempts)에서 저절로 모이고, 여기에는 메모·직접 넣기·빼기만 둔다
db.exec(`CREATE TABLE IF NOT EXISTS wrongnotes (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  memo TEXT NOT NULL DEFAULT '',
  added INTEGER NOT NULL DEFAULT 0,          -- 1: 직접 넣음 (안 틀렸어도 보임)
  hidden INTEGER NOT NULL DEFAULT 0,         -- 1: 뺌 (그 뒤에 또 틀리면 다시 보임)
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, item_id)
)`);

// 서재 v1: 이제 공유받은 문제집은 '받기' 를 해야 서재(받은 문제집)에 들어간다. 이미 공유받은 것은 받은 것으로 옮긴다
if (db.prepare('PRAGMA user_version').get().user_version < 1) {
  db.exec(`INSERT OR IGNORE INTO library (user_id, workbook_id, created_at)
    SELECT s.user_id, s.workbook_id, ${Date.now()} FROM workbook_shares s JOIN workbooks w ON w.id = s.workbook_id WHERE w.owner_id != s.user_id`);
  db.exec('PRAGMA user_version = 1');
}

// 그룹스터디 참가 방식 (ebookreader 독서토론과 같음): open 즉시 | password 비밀번호 | approval 방장 승인
const hasCol = (t, c) => db.prepare(`PRAGMA table_info(${t})`).all().some((x) => x.name === c);
if (!hasCol('rooms', 'join_mode')) {
  db.exec(`ALTER TABLE rooms ADD COLUMN join_mode TEXT NOT NULL DEFAULT 'open';
    ALTER TABLE rooms ADD COLUMN pw TEXT NOT NULL DEFAULT '';
    ALTER TABLE rooms ADD COLUMN description TEXT NOT NULL DEFAULT '';`);
}
// AI 커넥터 계정: 이 사람의 AI 요청을 다른 계정(예: 부모님)의 커넥터가 대신 처리해도 된다 (그 계정의 id)
if (!hasCol('users', 'connector_id')) db.exec('ALTER TABLE users ADD COLUMN connector_id INTEGER');
// AI 커넥터 계정 여러 개 (예: 학원 계정, 부모님 계정): 이 중 어느 계정의 커넥터든 이 사람 대신 처리할 수 있다
db.exec(`CREATE TABLE IF NOT EXISTS user_connectors (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    connector_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, connector_id)
  );
  CREATE INDEX IF NOT EXISTS user_connectors_by ON user_connectors(connector_id);`);
// 예전 한 개짜리(users.connector_id)를 옮긴다
db.exec(`INSERT OR IGNORE INTO user_connectors (user_id, connector_id, created_at)
    SELECT id, connector_id, ${Date.now()} FROM users WHERE connector_id IS NOT NULL AND connector_id != id;
  UPDATE users SET connector_id = NULL WHERE connector_id IS NOT NULL;`);
// 감독관(선생님·부모님): 학생이 등록하면 그 학생의 풀이 기록을 본다. grade·subject 가 비면 전체, 있으면 그 학년·과목 문제집만
db.exec(`CREATE TABLE IF NOT EXISTS supervisors (
    id INTEGER PRIMARY KEY,
    student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    supervisor_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    grade TEXT NOT NULL DEFAULT '',
    subject TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    UNIQUE (student_id, supervisor_id, grade, subject)
  );
  CREATE INDEX IF NOT EXISTS supervisors_by ON supervisors(supervisor_id);`);
if (!hasCol('room_members', 'status')) db.exec("ALTER TABLE room_members ADD COLUMN status TEXT NOT NULL DEFAULT 'active'"); // active | pending

// AI 채점 (받아쓰기·서술형/논술): 점수·피드백·문장별 결과. 채점 요청 시각, 제출한 답안 그림(받아쓰기 칸·노트)
if (!hasCol('attempts', 'score')) {
  db.exec(`ALTER TABLE attempts ADD COLUMN score REAL;
    ALTER TABLE attempts ADD COLUMN max_score REAL;
    ALTER TABLE attempts ADD COLUMN feedback TEXT NOT NULL DEFAULT '';
    ALTER TABLE attempts ADD COLUMN detail TEXT NOT NULL DEFAULT '';
    ALTER TABLE attempts ADD COLUMN graded_by TEXT NOT NULL DEFAULT '';
    ALTER TABLE attempts ADD COLUMN graded_at INTEGER;
    ALTER TABLE attempts ADD COLUMN grade_requested_at INTEGER;
    ALTER TABLE attempts ADD COLUMN has_image INTEGER NOT NULL DEFAULT 0;`);
}

// Begent 통합 로그인(SSO): OIDC sub 로 로컬 사용자에 연결한다. SSO 로 만든 사용자의 pw 는 '!sso' (로컬 로그인 불가)
if (!hasCol('users', 'sso_sub')) db.exec('ALTER TABLE users ADD COLUMN sso_sub TEXT');
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS users_sso_sub ON users(sso_sub) WHERE sso_sub IS NOT NULL');

// 설명에 풀이(solutions.code) 를 붙일 수 있게
if (!db.prepare('PRAGMA table_info(explanations)').all().some((c) => c.name === 'solution')) {
  db.exec('ALTER TABLE explanations ADD COLUMN solution TEXT');
}

export const now = () => Date.now();

export function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(pw, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('base64')}$${key.toString('base64')}`;
}

export function verifyPassword(pw, stored) {
  const [alg, salt, key] = String(stored).split('$');
  if (alg !== 'scrypt' || !salt || !key) return false;
  const want = Buffer.from(key, 'base64');
  const got = crypto.scryptSync(pw, Buffer.from(salt, 'base64'), want.length, { N: 16384, r: 8, p: 1 });
  return crypto.timingSafeEqual(want, got);
}

export const newToken = (prefix) => `${prefix}_${crypto.randomBytes(32).toString('base64url')}`;
export const hashToken = (t) => crypto.createHash('sha256').update(t).digest('hex');
export const newCode = (n = 8) => {
  const C = 'abcdefghijkmnpqrstuvwxyz23456789';
  return [...crypto.randomBytes(n)].map((x) => C[x % C.length]).join('');
};

export const USERNAME_RE = /^[a-z0-9_]{3,20}$/;
export const MIN_PASSWORD = 6;

let depth = 0;
export function tx(fn) {
  if (depth) return fn(); // 이미 트랜잭션 안
  db.exec('BEGIN');
  depth++;
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  } finally {
    depth--;
  }
}
