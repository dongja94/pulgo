// 원격 MCP 서버 (Streamable HTTP, JSON 응답). claude.ai·Claude 앱의 커스텀 커넥터로 쓴다.
// Claude 가 지금 풀고 있는 문제·노트를 읽고, 설명을 앱 화면으로 보내고, 비슷한 문제·문제집을 만들어 올린다.
import fs from 'node:fs';
import { db } from './db.js';
import { live } from './live.js';
import { clean, int, json } from './http.js';
import {
  wbq, canEdit, readableWb, readableItem, currentOf, passageOf, itemOut, createWorkbook, addItems, noteImagePath, exportWb, normalizeItem,
  attemptImagePath, saveGrade, pendingGrades,
} from './workbooks.js';
import { addExplanation, aiq, questionImagePath } from './ai.js';
import { wrongList } from './wrongnote.js';
import { roomq, sessionTranscript, saveSummary, canSeeSession } from './rooms.js';

const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const VERSION = '1.0.0';

const INSTRUCTIONS = `풀고(pulgo) 문제집 앱의 서버입니다. 사용자는 주로 초·중·고 학생이고, 갤럭시탭에서 S펜으로 문제를 풉니다.
- 여러 학생이 한 AI 계정을 함께 쓸 수 있습니다 (예: 부모님 계정으로 커넥터에 로그인하고 아이들이 함께 씀). 요청 글에 "[풀고 ID: 아이디]" 가 있으면 그 학생의 요청이니 모든 풀고 도구에 user:"아이디" 를 넣으세요. 그 학생이 앱 설정에서 지금 로그인한 계정을 커넥터 계정으로 등록해 두었으면(학원·부모님 등 여러 계정 중 하나로) 그 학생 대신 처리됩니다. ID 가 없으면 user 를 비우세요 (로그인한 계정 본인). 누가 요청했는지 모르겠으면 list_my_students 로 함께 쓰는 학생을 보고 물어보세요.
- "이 문제/이 개념 모르겠어", "지금 푸는 거" 라고 하면 get_current_study 로 지금 보고 있는 항목(개념/문제), 학생의 풀이 노트(그림), 제출 기록을 먼저 보세요.
- 앱에서 "Claude 에게 묻기" 로 보낸 질문은 get_pending_questions 로 확인할 수 있습니다.
- 설명은 대화에도 쓰고, send_explanation 으로 앱 화면에도 보내세요 (question_id 가 있으면 함께). 앱에는 마크다운과 $수식$(KaTeX) 이 그대로 보입니다.
- 학생에게 정답을 바로 알려 주기보다 개념을 짚고 단계별로 스스로 풀도록 이끄세요. 학생이 정답을 원하거나 이미 제출했으면 알려 주어도 됩니다. 학생의 노트에서 틀린 부분을 짚어 주세요.
- "비슷한 문제 내줘"·복습 문제는 add_similar_problems (문제 하나와 비슷하게, 또는 단원 전체 수준에 맞게). 학생에게만 보이는 개인 추가문제로 들어가고 문제집 자체는 바뀌지 않습니다. 앱에 바로 나타납니다. (add_items 는 문제집을 고치는 것이라 비슷한 문제에는 쓰지 마세요.)
- 문제집·단원을 새로 만들 때는 create_workbook, add_unit, add_items. 문제 하나는 {kind:"problem", section, title, body, type:"choice"|"short"|"essay", choices, answer, explanation, hints} 이고 개념 설명은 {kind:"concept", title, body} 입니다. 객관식 answer 는 1부터 세는 보기 번호("2"), 단답형은 정답 글자(여러 개 허용이면 "3|셋"), 서술형은 모범 답안입니다.
- 단원 구성은 보통 개념 → 관련 문제 → (단원 끝) 종합테스트(section:"test") 순서입니다.
- 지문 하나에 문제 여러 개 (국어·영어 독해, "[1~3] 다음 글을 읽고 물음에 답하시오"): {kind:"passage", title:"[1~3] 다음 글을 읽고 물음에 답하시오.", body:"지문 전체", problems:[문제, 문제, …]} 로 넣으면 앱이 지문을 한 번 보여 주고, 문제마다 위에 지문을 함께 보여 줍니다. 문제 body 에는 지문을 다시 쓰지 말고 물음만 쓰세요. (따로 넣을 때는 지문 항목 바로 뒤의 문제에 passage:true 를 붙입니다.) 듣기 지문이면 passage 에 listen 을 넣으세요.
- 듣기 문제(국어·영어 듣기평가): 문제·개념에 listen:{lang:"en"|"ko", script, plays} 를 넣으면 앱이 대본을 TTS 로 읽어 줍니다. 대본 줄마다 "M: …", "W: …"(또는 "남: …", "여: …", "A: …") 처럼 말하는 사람을 붙이면 목소리가 바뀝니다. 대본은 학생이 답을 낸 뒤에 보입니다. 본문에는 "대화를 듣고, 두 사람이 만날 장소로 알맞은 것은?" 처럼 지시문만 쓰세요. plays 는 들을 수 있는 횟수(기본 2, 0=제한 없음).
- 읽기(발음) 문제: type:"speak", speak:{text:"읽을 문장", lang:"en", hide:false, pass:0.8}. 학생이 소리 내어 읽으면 음성 인식으로 맞힌 낱말 비율을 보고 pass 이상이면 정답입니다. hide:true 면 글을 숨기고 들려준 뒤 따라 말하게 합니다. 본문에는 "다음 문장을 소리 내어 읽어 보세요." 같은 지시문을 쓰세요.
- 받아쓰기(초등 국어·영어): type:"dictation", dictation:{sentences:["문장1", …(최대 10개)], lang:"ko", repeat:5, gap:3}. 앱이 문장을 하나씩 번호와 함께 repeat 번(사이에 gap 초 쉬고) 불러 주고, 학생이 다 쓰고 '다음' 을 누르면 다음 문장을 부릅니다. 학생은 칸 공책에 손글씨로 씁니다. 학년 수준에 맞는 받침·띄어쓰기·문장부호 연습 문장을 쓰세요. 본문에는 "잘 듣고 칸에 바르게 쓰세요." 같은 지시문만. 한 회차를 문제 하나로, 1회·2회… 처럼 여러 문제로 만드세요.
- 서술형·논술: type:"essay", answer 에 모범 답안, rubric 에 채점 기준(항목별 배점), maxScore 에 배점(기본 10). 학생 답(타자·손글씨 노트)은 AI 가 채점합니다.
- 채점 요청: 학생이 앱에서 받아쓰기·서술형을 제출하고 "AI 채점" 을 부탁하면 get_grading_requests 로 답안 그림(받아쓰기 칸 공책·노트, 또는 종이 공책에 쓴 것을 찍은 사진)과 정답·채점 기준을 보고, submit_grade 로 점수·문장별 결과·피드백을 앱에 보내세요. 받아쓰기는 문장마다 맞춤법·띄어쓰기·받침·문장부호까지 정확히 같으면 맞음이고, 글씨를 알아볼 수 없으면 틀림으로 보고 note 에 적으세요. 점수는 (맞은 문장 수 / 문장 수) × 100 입니다. 피드백은 초등학생에게 다정하게, 틀린 낱말은 바른 글자로 알려 주세요.
- 영어·국어 문제집에서는 학생이 단어를 눌러 뜻을 보고(영어는 해석·읽어 주기도) 할 수 있으니, 지문은 평범한 문장으로 쓰면 됩니다.
- 그룹스터디 기록은 list_study_sessions → get_study_session 으로 읽고 save_session_summary 로 정리를 남깁니다.`;

const SEC = { main: '본문', test: '종합테스트', extra: '추가문제' };
const TYPE = { choice: '객관식', short: '단답형', essay: '서술형·논술(AI 채점)', speak: '소리 내어 읽기', dictation: '받아쓰기(AI 채점)' };
const fmtTime = (ms) => (ms ? new Date(ms + 9 * 3600 * 1000).toISOString().slice(0, 16).replace('T', ' ') : '');
const parse = (s, d) => { try { return JSON.parse(s); } catch { return d; } };

const ITEM_SCHEMA = {
  type: 'object',
  properties: {
    kind: { type: 'string', enum: ['concept', 'problem', 'passage'], description: 'passage=여러 문제가 함께 보는 지문 (problems 에 그 문제들)' },
    section: { type: 'string', enum: ['main', 'test', 'extra'], description: 'main=본문(개념·관련문제), test=단원 종합테스트, extra=추가문제' },
    title: { type: 'string' },
    body: { type: 'string', description: '마크다운. 수식은 $...$ / $$...$$' },
    type: { type: 'string', enum: ['choice', 'short', 'essay', 'speak', 'dictation'], description: 'speak=소리 내어 읽기(speak 필드), dictation=받아쓰기(dictation 필드), essay=서술형·논술(rubric·maxScore, AI 채점)' },
    choices: { type: 'array', items: { type: 'string' }, description: '객관식 보기 (번호 없이)' },
    answer: { type: 'string', description: '객관식: 1부터 세는 번호, 단답형: 정답(여러 개는 |로), 서술형: 모범 답안' },
    explanation: { type: 'string', description: '해설 (마크다운)' },
    hints: { type: 'array', items: { type: 'string' } },
    listen: {
      type: 'object', description: '듣기: 앱이 대본을 TTS 로 읽어 준다. 줄마다 "M: …", "W: …" 처럼 말하는 사람을 붙이면 목소리가 바뀐다',
      properties: { lang: { type: 'string', enum: ['en', 'ko'] }, script: { type: 'string' }, plays: { type: 'integer', description: '들을 수 있는 횟수 (기본 2, 0=제한 없음)' } },
      required: ['script'],
    },
    dictation: {
      type: 'object', description: 'type 이 dictation 일 때: 불러 줄 문장 (한 회차에 최대 10개). 학생이 칸 공책에 손글씨로 받아쓰면 AI 가 채점',
      properties: { sentences: { type: 'array', items: { type: 'string' }, description: '문장들 (최대 10개)' }, lang: { type: 'string', enum: ['ko', 'en'] }, repeat: { type: 'integer', description: '문장마다 읽어 주는 횟수 (1~10, 기본 5)' }, gap: { type: 'integer', description: '다시 읽기 사이에 쉬는 시간(초, 1~20, 기본 3)' } },
      required: ['sentences'],
    },
    rubric: { type: 'string', description: '서술형·논술 채점 기준 (항목별 배점)' },
    maxScore: { type: 'number', description: '서술형·논술 배점 (기본 10)' },
    passage: { type: 'boolean', description: '문제: 바로 앞 지문(kind passage)을 보고 푸는 문제. problems 안에 넣으면 저절로 붙는다' },
    problems: { type: 'array', items: { type: 'object' }, description: 'kind 가 passage 일 때: 이 지문을 보고 푸는 문제들 (문제 항목 형식, body 에는 물음만)' },
    speak: {
      type: 'object', description: 'type 이 speak 일 때: 소리 내어 읽을 글. 음성 인식으로 맞힌 낱말 비율이 pass 이상이면 정답',
      properties: { text: { type: 'string' }, lang: { type: 'string', enum: ['en', 'ko'] }, hide: { type: 'boolean', description: 'true 면 글을 숨기고 듣고 따라 말하기' }, pass: { type: 'number', description: '0~1, 기본 0.8' } },
      required: ['text'],
    },
  },
  required: ['kind', 'title', 'body'],
};

const KIND = { concept: '개념', problem: '문제', passage: '지문' };
function passageText(pa) {
  const pd = parse(pa.data, {});
  return `[지문 ${pa.id}] ${pa.title || ''}\n${pa.body}${pd.listen?.script ? `\n지문 듣기 대본: ${pd.listen.script}` : ''}\n\n`;
}
export function itemText(it, { withAnswer = true } = {}) {
  const d = parse(it.data, {});
  const pa = passageOf(it);
  const head = `${pa ? passageText(pa) : ''}[${KIND[it.kind] || '문제'} ${it.id}]${pa ? ' (위 지문을 보고 푸는 문제)' : ''} ${it.title || ''}${it.unit_title ? ` — 단원 "${it.unit_title}"` : ''}${it.section !== 'main' ? ` (${SEC[it.section]})` : ''}${it.personal_user_id ? ' · 이 학생의 개인 추가문제' : ''}`;
  const lines = [head, it.body];
  if (d.listen?.script) lines.push(`듣기 대본 (${d.listen.lang === 'ko' ? '한국어' : '영어'}, 학생은 듣기만 함):\n${d.listen.script}`);
  if (d.speak) lines.push(`소리 내어 읽을 글${d.speak.hide ? ' (숨기고 듣고 따라 말하기)' : ''}: ${d.speak.text}`);
  if (d.dictation) lines.push(`받아쓰기 문장 (${d.dictation.sentences.length}개, 학생은 듣고 칸 공책에 손글씨로 씀):\n${d.dictation.sentences.map((x, i) => `  ${i + 1}. ${x}`).join('\n')}`);
  if (d.type === 'essay') lines.push(`배점: ${d.maxScore || 10}점${d.rubric ? `\n채점 기준:\n${d.rubric}` : ''}`);
  if (it.kind === 'problem') {
    lines.push(`유형: ${TYPE[d.type] || d.type}`);
    if (d.choices?.length) lines.push(d.choices.map((c, i) => `  ${i + 1}) ${c}`).join('\n'));
    if (withAnswer) {
      lines.push(`정답: ${d.answer || '(없음)'}`);
      if (d.explanation) lines.push(`해설: ${d.explanation}`);
      if (d.hints?.length) lines.push(`힌트: ${d.hints.join(' / ')}`);
    }
  }
  return lines.filter((x) => x !== '').join('\n');
}

export function mcpRoutes({ oauth }) {
  class ToolError extends Error {}
  const err = (m) => { throw new ToolError(m); };
  const guard = (f) => { try { return f(); } catch (e) { if (e.status) err(e.message); throw e; } };

  const imageBlock = (file) => {
    if (!fs.existsSync(file)) return null;
    const buf = fs.readFileSync(file);
    if (buf.length > 4 * 1024 * 1024) return null;
    return { type: 'image', data: buf.toString('base64'), mimeType: 'image/png' };
  };

  const attemptsText = (uid, itemId) => {
    const list = wbq.attemptsOf.all({ u: uid, w: null, i: itemId }).slice(0, 5);
    if (!list.length) return '제출 기록: 없음';
    return `제출 기록 (최근 ${list.length}개):\n${list.map((a) => `- ${fmtTime(a.created_at)} 답 "${a.answer}" → ${a.correct === 1 ? '정답' : a.correct === 0 ? '오답' : '서술형'}${a.duration_ms ? ` (${Math.round(a.duration_ms / 1000)}초)` : ''}`).join('\n')}`;
  };

  const outline = (w, auth) => {
    const items = wbq.itemsOfWb.all(w.id, auth.user.id);
    const lines = [`문제집 "${w.title}" [${w.id}] ${w.subject} ${w.grade} · ${w.owner_id === auth.user.id ? '내 문제집' : `${w.owner_name || w.owner} 님의 문제집`}${canEdit(auth, w) ? ' (고칠 수 있음)' : ''}`];
    if (w.description) lines.push(w.description);
    for (const u of wbq.units.all(w.id)) {
      lines.push(`\n## 단원 [${u.id}] ${u.title}`);
      for (const it of items.filter((x) => x.unit_id === u.id)) {
        const d = it.kind === 'problem' ? parse(it.data, {}) : {};
        lines.push(`${d.passage ? '  ' : ''}- [${it.id}] ${it.kind === 'problem' ? `문제(${TYPE[d.type] || ''})${d.passage ? ' · 위 지문' : ''}` : KIND[it.kind]} ${it.title}${it.section !== 'main' ? ` · ${SEC[it.section]}` : ''}${it.personal_user_id ? ' · 개인' : ''}`);
      }
    }
    return lines.join('\n');
  };

  const tools = {
    list_my_students: {
      description: '이 커넥터(로그인한 계정)를 함께 쓰는 학생들: 앱 설정에서 이 계정을 AI 커넥터 계정으로 등록한 사람. 이 학생들의 요청은 도구에 user:"아이디" 를 넣어 대신 처리할 수 있다.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { title: '함께 쓰는 학생', readOnlyHint: true },
      noUser: true,
      run(auth) {
        const me = auth.via || auth.user;
        const list = db.prepare("SELECT u.username, u.name FROM user_connectors x JOIN users u ON u.id = x.user_id WHERE x.connector_id = ? AND u.pw != '!deleted' ORDER BY u.username").all(me.id);
        const head = `로그인한 계정: ${me.username}${me.name ? ` (${me.name})` : ''}`;
        if (!list.length) return `${head}\n이 계정을 커넥터 계정으로 등록한 학생이 없습니다. 학생이 풀고 앱의 설정 → AI 연결 → "AI 커넥터 계정" 에 ${me.username} 을 적으면 함께 쓸 수 있습니다.`;
        return `${head}\n함께 쓰는 학생 (도구에 user:"아이디" 로 넣으세요):\n${list.map((u) => `- ${u.username}${u.name && u.name !== u.username ? ` (${u.name})` : ''}`).join('\n')}`;
      },
    },

    get_current_study: {
      description: '학생이 지금 앱에서 보고 있는 항목(개념 설명 또는 문제)의 전체 내용, 정답·해설, 학생의 풀이 노트(손글씨 그림)와 제출 기록, 아직 답하지 않은 질문. "이거 모르겠어" 같은 질문에 먼저 부르세요.',
      inputSchema: { type: 'object', properties: { workbook_id: { type: 'integer', description: '특정 문제집의 위치 (선택)' } } },
      annotations: { title: '지금 공부하는 곳', readOnlyHint: true },
      run(auth, a) {
        const cur = currentOf(auth, int(a.workbook_id));
        if (!cur) return '아직 문제집을 연 기록이 없습니다. list_workbooks 로 문제집을 찾으세요.';
        const { w, it, pos } = cur;
        const out = [`문제집 "${w.title}" [${w.id}] · 위치 갱신 ${fmtTime(pos.updated_at)}${pos.device ? ` (${pos.device})` : ''}`];
        if (!it) return `${out[0]}\n지금 항목을 찾을 수 없습니다. get_workbook 으로 목차를 보세요.`;
        out.push('', itemText(it), '');
        if (it.kind === 'problem') out.push(attemptsText(auth.user.id, it.id));
        const gp = pendingGrades(auth.user.id).filter((x) => x.item_id === it.id);
        if (gp.length) out.push(`\n채점 요청이 있습니다 (attempt_id ${gp[0].id}): get_grading_requests 로 답안을 보고 submit_grade 로 점수를 보내세요.`);
        const note = wbq.note.get(auth.user.id, it.id);
        if (note?.typed) out.push(`학생이 타자로 쓴 메모: ${note.typed}`);
        const pend = aiq.pendingAi.all(auth.user.id).filter((x) => x.item_id === it.id);
        if (pend.length) out.push(`\n앱에서 보낸 질문 (question_id ${pend[0].id}): "${pend[0].text}" — 답은 send_explanation(question_id=${pend[0].id}) 로 보내세요.`);
        const content = [{ type: 'text', text: out.join('\n') }];
        const img = note?.has_image ? imageBlock(noteImagePath(auth.user.id, it.id)) : null;
        if (img) content.push({ type: 'text', text: '아래는 학생의 풀이 노트(S펜 손글씨)입니다.' }, img);
        return { content };
      },
    },

    get_grading_requests: {
      description: '학생이 앱에서 "AI 채점" 을 부탁한 받아쓰기·서술형(논술) 답안: 문제·정답(받아쓰기 문장)·채점 기준, 학생이 타자로 쓴 답, 답안 그림(받아쓰기 칸 공책 또는 손글씨 노트, 종이에 써서 찍은 사진일 수도 있음). 채점한 뒤 submit_grade 로 보내세요.',
      inputSchema: { type: 'object', properties: { attempt_id: { type: 'integer', description: '특정 제출 기록 (없으면 채점을 기다리는 것들)' } } },
      annotations: { title: '채점 요청', readOnlyHint: true },
      run(auth, a) {
        let list = pendingGrades(auth.user.id);
        const want = int(a.attempt_id);
        if (want) {
          const one = wbq.attempt.get(want);
          if (!one || one.user_id !== auth.user.id) err(`제출 기록 ${want} 이(가) 없습니다.`);
          list = [one];
        }
        if (!list.length) return '채점을 기다리는 답안이 없습니다. 학생이 앱에서 받아쓰기·서술형을 제출하고 "AI 채점" 을 눌러야 합니다.';
        const content = [];
        for (const x of list.slice(0, 3)) {
          const it = wbq.item.get(x.item_id);
          const d = parse(it?.data, {});
          const how = d.type === 'dictation'
            ? `채점 방법: 그림(앱의 칸 공책, 또는 종이 공책 사진)의 번호 줄마다 학생이 쓴 글을 읽고 정답 문장과 비교하세요 (맞춤법·띄어쓰기·받침·문장부호). submit_grade(attempt_id=${x.id}, score=맞은 문장 수/${d.dictation?.sentences.length || 0}×100, max_score=100, results=[{n, ok, written, answer, note}…], feedback)`
            : `채점 방법: 채점 기준에 따라 ${d.maxScore || 10}점 만점으로 매기고, 잘한 점·고칠 점을 feedback 에 쓰세요. submit_grade(attempt_id=${x.id}, score, max_score=${d.maxScore || 10}, feedback)`;
          content.push({ type: 'text', text: `제출 기록 ${x.id} (${fmtTime(x.created_at)})\n${it ? itemText(it) : '(문제 정보 없음)'}${x.answer ? `\n학생이 타자로 쓴 답:\n${x.answer}` : ''}\n${how}` });
          const img = x.has_image ? imageBlock(attemptImagePath(x.id)) : null;
          if (img) content.push({ type: 'text', text: `제출 기록 ${x.id} 의 답안 그림 (${d.type === 'dictation' ? '받아쓰기 칸 공책 또는 종이 공책 사진, 줄 앞 숫자가 문장 번호, 번호가 없으면 위에서부터 차례대로' : '손글씨 노트'}):` }, img);
          else if (d.type === 'dictation') content.push({ type: 'text', text: '(답안 그림이 없습니다)' });
        }
        if (list.length > 3) content.push({ type: 'text', text: `그 밖에 ${list.length - 3}개가 더 있습니다.` });
        return { content };
      },
    },

    submit_grade: {
      description: '받아쓰기·서술형(논술) 채점 결과를 학생의 앱으로 보낸다 (점수, 문장별 결과, 피드백). 받아쓰기는 다 맞으면 정답, 하나라도 틀리면 오답노트에 담긴다.',
      inputSchema: {
        type: 'object',
        properties: {
          attempt_id: { type: 'integer', description: 'get_grading_requests 의 제출 기록 번호' },
          score: { type: 'number' },
          max_score: { type: 'number', description: '만점 (받아쓰기 100, 서술형은 문제의 배점)' },
          feedback: { type: 'string', description: '학생에게 보여 줄 피드백 (마크다운). 잘한 점과 고칠 점' },
          results: {
            type: 'array', description: '받아쓰기: 문장마다 하나',
            items: { type: 'object', properties: { n: { type: 'integer', description: '문장 번호 (1부터)' }, ok: { type: 'boolean' }, written: { type: 'string', description: '학생이 쓴 글 (읽은 그대로)' }, answer: { type: 'string', description: '정답 문장' }, note: { type: 'string', description: '틀린 곳 설명 (예: "읽어요 → 일거요" 받침)' } }, required: ['n', 'ok'] },
          },
        },
        required: ['attempt_id', 'score'],
      },
      annotations: { title: '채점 결과 보내기', readOnlyHint: false, destructiveHint: false },
      run(auth, a) {
        const g = guard(() => saveGrade(auth.user.id, a.attempt_id, { score: a.score, maxScore: a.max_score, feedback: a.feedback, results: a.results }, auth.client || 'Claude'));
        return `앱으로 채점 결과를 보냈습니다: ${g.score} / ${g.maxScore}점.`;
      },
    },

    get_pending_questions: {
      description: '학생이 앱의 "Claude 에게 묻기" 로 보낸, 아직 답하지 않은 질문들과 그 문제 내용·노트 그림.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { title: '답하지 않은 질문', readOnlyHint: true },
      run(auth) {
        const list = aiq.pendingAi.all(auth.user.id);
        if (!list.length) return '답하지 않은 질문이 없습니다. get_current_study 로 지금 보는 문제를 확인할 수 있습니다.';
        const content = [];
        for (const x of list.slice(0, 3)) {
          const it = x.item_id ? wbq.item.get(x.item_id) : null;
          content.push({ type: 'text', text: `질문 ${x.id} (${fmtTime(x.created_at)}): "${x.text}"\n${it ? itemText(it) : '(문제 정보 없음)'}${it ? `\n${attemptsText(auth.user.id, it.id)}` : ''}` });
          const img = x.has_image ? imageBlock(questionImagePath(x.id)) : null;
          if (img) content.push({ type: 'text', text: `질문 ${x.id} 를 보낼 때의 풀이 노트:` }, img);
        }
        if (list.length > 3) content.push({ type: 'text', text: `그 밖에 ${list.length - 3}개가 더 있습니다.` });
        return { content };
      },
    },

    send_explanation: {
      description: '설명을 학생의 앱 화면으로 보낸다 (지금 보고 있는 문제 옆에 바로 뜬다). 마크다운과 $수식$ 을 쓸 수 있다.',
      inputSchema: {
        type: 'object',
        properties: {
          text: { type: 'string', description: '설명 (마크다운, 수식 $...$)' },
          item_id: { type: 'integer', description: '어느 항목에 대한 설명인지 (모르면 비움: 지금 위치)' },
          question_id: { type: 'integer', description: '앱에서 보낸 질문 번호 (있으면)' },
          question: { type: 'string', description: '학생의 질문 요약 (선택)' },
        },
        required: ['text'],
      },
      annotations: { title: '앱으로 설명 보내기', readOnlyHint: false, destructiveHint: false },
      run(auth, a) {
        let itemId = int(a.item_id);
        let question = clean(a.question, 2000);
        const qid = int(a.question_id);
        if (qid) {
          const x = aiq.question.get(qid);
          if (!x || x.user_id !== auth.user.id) err(`질문 ${qid} 이(가) 없습니다.`);
          itemId = itemId || x.item_id;
          question = question || x.text;
        }
        if (itemId) guard(() => readableItem(auth, itemId));
        else itemId = currentOf(auth)?.it?.id ?? null;
        const e = guard(() => addExplanation(auth.user.id, { itemId, questionId: qid, question, text: a.text, source: 'claude', author: auth.client || 'Claude' }));
        return `앱 화면으로 설명을 보냈습니다 (설명 번호 ${e.id}${itemId ? `, 항목 ${itemId}` : ''}).`;
      },
    },

    list_workbooks: {
      description: '학생이 볼 수 있는 문제집 목록 (내 문제집, 공유받은 문제집, 스터디방 문제집). 최근에 푼 순서.',
      inputSchema: { type: 'object', properties: { query: { type: 'string' }, include_public: { type: 'boolean', description: '공개 문제집도 포함' } } },
      annotations: { title: '문제집 목록', readOnlyHint: true },
      run(auth, a) {
        const seen = new Map();
        for (const w of [...wbq.mine.all(auth.user.id), ...wbq.shared.all({ u: auth.user.id }), ...(a.include_public ? wbq.publicList.all() : [])]) if (!seen.has(w.id)) seen.set(w.id, w);
        const word = clean(a.query, 80).toLowerCase();
        const recent = new Map(wbq.recentPos.all(auth.user.id).map((p) => [p.workbook_id, p.updated_at]));
        const list = [...seen.values()].filter((w) => !word || `${w.title} ${w.subject} ${w.grade}`.toLowerCase().includes(word))
          .sort((x, y) => (recent.get(y.id) || 0) - (recent.get(x.id) || 0) || y.updated_at - x.updated_at).slice(0, 100);
        if (!list.length) return '문제집이 없습니다. create_workbook 으로 만들 수 있습니다.';
        return list.map((w) => {
          const c = wbq.counts.get({ w: w.id });
          return `- [${w.id}] ${w.title} · ${w.subject || '과목 없음'} ${w.grade} · 단원 ${c.units}, 개념 ${c.concepts}, 문제 ${c.problems} · ${w.owner_id === auth.user.id ? '내 것' : `${w.owner_name || w.owner} 님`}${recent.has(w.id) ? ` · 최근 ${fmtTime(recent.get(w.id))}` : ''}`;
        }).join('\n');
      },
    },

    get_workbook: {
      description: '문제집의 목차: 단원과 항목(개념·문제) 번호·제목.',
      inputSchema: { type: 'object', properties: { workbook_id: { type: 'integer' } }, required: ['workbook_id'] },
      annotations: { title: '문제집 목차', readOnlyHint: true },
      run(auth, a) { return outline(guard(() => readableWb(auth, a.workbook_id)), auth); },
    },

    get_items: {
      description: '항목(개념·문제)의 전체 내용과 정답·해설. item_ids 또는 unit_id(단원 전체) 중 하나.',
      inputSchema: { type: 'object', properties: { item_ids: { type: 'array', items: { type: 'integer' } }, unit_id: { type: 'integer' } } },
      annotations: { title: '항목 내용', readOnlyHint: true },
      run(auth, a) {
        let list = [];
        if (a.unit_id) {
          const u = wbq.unit.get(int(a.unit_id, -1));
          if (!u) err('단원이 없습니다.');
          guard(() => readableWb(auth, u.workbook_id));
          list = wbq.itemsOfUnit.all(u.id, auth.user.id).map((it) => ({ ...it, unit_title: u.title }));
        } else {
          for (const id of (a.item_ids || []).slice(0, 40)) list.push(guard(() => readableItem(auth, id)).it);
        }
        if (!list.length) return '항목이 없습니다.';
        return list.map((it) => itemText(it)).join('\n\n---\n\n');
      },
    },

    get_attempts: {
      description: '학생의 풀이(제출) 기록과 정답률. 약한 부분을 찾거나 복습 문제를 낼 때.',
      inputSchema: { type: 'object', properties: { workbook_id: { type: 'integer' }, item_id: { type: 'integer' } } },
      annotations: { title: '풀이 기록', readOnlyHint: true },
      run(auth, a) {
        const list = wbq.attemptsOf.all({ u: auth.user.id, w: int(a.workbook_id), i: int(a.item_id) });
        if (!list.length) return '제출 기록이 없습니다.';
        const graded = list.filter((x) => x.correct !== null);
        const ok = graded.filter((x) => x.correct === 1).length;
        const wrong = new Map();
        for (const x of list) if (x.correct === 0) wrong.set(x.item_id, x);
        return [
          `제출 ${list.length}번, 채점된 것 중 정답 ${ok}/${graded.length}`,
          wrong.size ? `틀린 적 있는 문제: ${[...wrong.values()].map((x) => `[${x.item_id}] ${x.item_title} (${x.unit_title})`).join(', ')}` : '',
          '',
          ...list.slice(0, 60).map((x) => `- ${fmtTime(x.created_at)} [${x.item_id}] ${x.item_title} · "${x.answer}" → ${x.correct === 1 ? '정답' : x.correct === 0 ? '오답' : '서술형'} · ${x.workbook_title}`),
        ].filter((s, i) => s !== '' || i === 2).join('\n');
      },
    },

    get_wrong_notes: {
      description: '학생의 오답노트: 틀린 문제(아직 못 푼 것·다시 풀어 맞힌 것), 낸 오답, 학생이 적은 "왜 틀렸는지" 메모. 약점을 짚어 주거나 복습 문제를 낼 때.',
      inputSchema: { type: 'object', properties: { include_resolved: { type: 'boolean', description: '다시 풀어 맞힌 문제도 포함 (기본 false)' } } },
      annotations: { title: '오답노트', readOnlyHint: true },
      run(auth, a) {
        const list = wrongList(auth).filter((x) => a.include_resolved || !x.resolved);
        if (!list.length) return '오답노트가 비어 있습니다.';
        return list.slice(0, 40).map((x) => [
          `[${x.item.id}] ${x.item.title} · ${x.workbook.title} › ${x.unitTitle} · ${x.resolved ? '해결함' : '아직 못 품'} · 틀림 ${x.wrongs}/${x.tries}`,
          x.item.body ? x.item.body.slice(0, 400) : '',
          x.wrongAnswer !== null ? `학생 오답: "${x.wrongAnswer}"${x.item.answer !== undefined ? ` / 정답: ${x.item.answer}` : ''}` : '',
          x.memo ? `학생 메모: ${x.memo}` : '',
        ].filter(Boolean).join('\n')).join('\n\n---\n\n');
      },
    },

    add_similar_problems: {
      description: '비슷한 문제를 만들어 앱에 넣는다. item_id 를 주면 그 문제와 비슷한 문제로, unit_id 만 주면 그 단원의 추가문제로. 누구의 문제집이든 이 학생에게만 보이는 개인 추가문제가 되고, 문제집 자체는 바뀌지 않는다. 앱에 바로 나타난다. 문제마다 그 문제만 보고 풀 수 있게 하고, 지문(시·글·자료)이 필요하면 body 에 직접 넣는다 ("앞의 시" 처럼 다른 문제를 가리키지 않는다).',
      inputSchema: {
        type: 'object',
        properties: {
          item_id: { type: 'integer', description: '비슷하게 만들 원래 문제' },
          unit_id: { type: 'integer', description: '넣을 단원 (item_id 가 있으면 생략 가능)' },
          problems: { type: 'array', items: ITEM_SCHEMA, description: '만든 문제들 (kind 는 problem)' },
        },
        required: ['problems'],
      },
      annotations: { title: '비슷한 문제 추가', readOnlyHint: false, destructiveHint: false },
      run(auth, a) {
        let unitId = int(a.unit_id);
        const similar = int(a.item_id);
        if (similar) unitId = unitId || guard(() => readableItem(auth, similar)).it.unit_id;
        if (!unitId) err('item_id 나 unit_id 가 필요합니다.');
        const probs = (a.problems || []).map((p) => ({ ...p, kind: 'problem' }));
        if (!probs.length) err('문제가 없습니다.');
        const r = guard(() => addItems(auth, unitId, probs, { similarTo: similar, author: 'ai', personal: true }));
        return `문제 ${r.ids.length}개를 "${r.workbook.title}" 의 단원 "${r.unit.title}" 에 ${r.personal ? '이 학생의 개인 추가문제로' : '추가문제로'} 넣었습니다 (번호 ${r.ids.join(', ')}). 앱에 바로 보입니다.`;
      },
    },

    create_workbook: {
      description: '새 문제집을 만든다 (사용자의 문제집, 처음에는 비공개). 단원마다 개념 설명 → 관련 문제 → 종합테스트(section "test") 로 구성한다.',
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string' }, subject: { type: 'string' }, grade: { type: 'string', description: '예: 중1, 초5' },
          description: { type: 'string' }, cover: { type: 'string', description: '표지 이모지 하나' },
          units: { type: 'array', items: { type: 'object', properties: { title: { type: 'string' }, summary: { type: 'string' }, items: { type: 'array', items: ITEM_SCHEMA } }, required: ['title'] } },
        },
        required: ['title', 'units'],
      },
      annotations: { title: '문제집 만들기', readOnlyHint: false, destructiveHint: false },
      run(auth, a) {
        const id = createWorkbook(auth.user.id, a, 'ai');
        const c = wbq.counts.get({ w: id });
        return `문제집 "${clean(a.title, 120)}" [${id}] 을 만들었습니다 (단원 ${c.units}, 개념 ${c.concepts}, 문제 ${c.problems}). 앱의 "내 문제집" 에 보입니다. 공개·공유는 앱에서 정합니다.`;
      },
    },

    add_unit: {
      description: '내 문제집에 단원을 더한다 (항목 포함 가능).',
      inputSchema: { type: 'object', properties: { workbook_id: { type: 'integer' }, title: { type: 'string' }, summary: { type: 'string' }, items: { type: 'array', items: ITEM_SCHEMA } }, required: ['workbook_id', 'title'] },
      annotations: { title: '단원 추가', readOnlyHint: false, destructiveHint: false },
      run(auth, a) {
        const w = guard(() => readableWb(auth, a.workbook_id));
        if (!canEdit(auth, w)) err('이 문제집의 주인만 단원을 더할 수 있습니다. 비슷한 문제는 add_similar_problems 를 쓰세요.');
        const unitId = Number(db.prepare('INSERT INTO units (workbook_id, ord, title, summary) VALUES (?, ?, ?, ?)').run(w.id, wbq.maxUnitOrd.get(w.id).m + 1, clean(a.title, 200), clean(a.summary, 2000)).lastInsertRowid);
        const r = a.items?.length ? guard(() => addItems(auth, unitId, a.items, { author: 'ai', personal: false })) : { ids: [] };
        if (!r.ids.length) live.toUser(auth.user.id, 'items-added', { workbookId: w.id, unitId, itemIds: [] });
        return `단원 "${clean(a.title, 200)}" [${unitId}] 을 만들고 항목 ${r.ids.length}개를 넣었습니다.`;
      },
    },

    add_items: {
      description: '단원에 개념·문제를 더한다. 내 문제집이면 그대로, 남의 문제집이면 나만 보는 추가문제로 들어간다.',
      inputSchema: { type: 'object', properties: { unit_id: { type: 'integer' }, items: { type: 'array', items: ITEM_SCHEMA } }, required: ['unit_id', 'items'] },
      annotations: { title: '항목 추가', readOnlyHint: false, destructiveHint: false },
      run(auth, a) {
        const r = guard(() => addItems(auth, a.unit_id, a.items, { author: 'ai', personal: null }));
        return `항목 ${r.ids.length}개를 단원 "${r.unit.title}" 에 넣었습니다${r.personal ? ' (개인 추가문제)' : ''}. 번호 ${r.ids.join(', ')}`;
      },
    },

    update_item: {
      description: '내 문제집의 항목을 고친다 (주어진 필드만 바뀜).',
      inputSchema: { type: 'object', properties: { item_id: { type: 'integer' }, ...ITEM_SCHEMA.properties }, required: ['item_id'] },
      annotations: { title: '항목 고치기', readOnlyHint: false, destructiveHint: false },
      run(auth, a) {
        const { it, w } = guard(() => readableItem(auth, a.item_id));
        if (!canEdit(auth, w) && it.personal_user_id !== auth.user.id) err('고칠 수 없는 항목입니다.');
        const cur = itemOut(it, true);
        const merged = { ...cur, ...Object.fromEntries(Object.entries(a).filter(([k, v]) => k !== 'item_id' && v !== undefined)) };
        const n = normalizeItem({ ...merged, data: undefined });
        db.prepare('UPDATE items SET kind = ?, section = ?, title = ?, body = ?, data = ?, updated_at = ? WHERE id = ?')
          .run(n.kind, it.personal_user_id ? 'extra' : n.section, n.title, n.body, JSON.stringify(n.data), Date.now(), it.id);
        return `항목 ${it.id} 을 고쳤습니다.`;
      },
    },

    export_workbook: {
      description: '문제집 전체를 JSON 으로 (다른 문제집을 참고해 새로 만들 때).',
      inputSchema: { type: 'object', properties: { workbook_id: { type: 'integer' } }, required: ['workbook_id'] },
      annotations: { title: '문제집 내보내기', readOnlyHint: true },
      run(auth, a) { const w = guard(() => readableWb(auth, a.workbook_id)); return JSON.stringify(exportWb(w, auth)); },
    },

    get_discussion: {
      description: '문제집이나 항목에 달린 학습토론 글.',
      inputSchema: { type: 'object', properties: { workbook_id: { type: 'integer' }, item_id: { type: 'integer' } }, required: ['workbook_id'] },
      annotations: { title: '학습토론 보기', readOnlyHint: true },
      run(auth, a) {
        const w = guard(() => readableWb(auth, a.workbook_id));
        const list = wbq.comments.all({ w: w.id, i: int(a.item_id), all: a.item_id ? 0 : 1 });
        if (!list.length) return '토론 글이 없습니다.';
        return list.map((c) => `- ${fmtTime(c.created_at)} ${c.name || c.username}${c.item_id ? ` (항목 ${c.item_id})` : ''}${c.parent_id ? ' ↳' : ''}: ${c.text}`).join('\n');
      },
    },

    add_discussion: {
      description: '학습토론에 글을 남긴다 (사용자가 부탁할 때만). 글 앞에 🤖 가 붙는다.',
      inputSchema: { type: 'object', properties: { workbook_id: { type: 'integer' }, item_id: { type: 'integer' }, text: { type: 'string' } }, required: ['workbook_id', 'text'] },
      annotations: { title: '학습토론 글쓰기', readOnlyHint: false, destructiveHint: false },
      run(auth, a) {
        const w = guard(() => readableWb(auth, a.workbook_id));
        const itemId = int(a.item_id);
        if (itemId && guard(() => readableItem(auth, itemId)).it.workbook_id !== w.id) err('다른 문제집의 항목입니다.');
        const id = Number(wbq.insertComment.run(w.id, itemId, auth.user.id, null, `🤖 ${clean(a.text, 3900)}`, Date.now()).lastInsertRowid);
        return `토론 글을 남겼습니다 (번호 ${id}).`;
      },
    },

    list_study_sessions: {
      description: '내가 참가한 그룹스터디방과 최근 스터디 기록(세션) 목록.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { title: '스터디 기록 목록', readOnlyHint: true },
      run(auth) {
        const rooms = roomq.myRooms.all(auth.user.id).filter((r) => r.my_status === 'active');
        if (!rooms.length) return '참가한 스터디방이 없습니다.';
        const out = [];
        for (const r of rooms.slice(0, 20)) {
          out.push(`## 스터디방 "${r.title}" (코드 ${r.code}) · 문제집 "${r.workbook_title}" [${r.workbook_id}]`);
          for (const s of roomq.sessionsOf.all(r.id).slice(0, 10)) {
            out.push(`- 세션 ${s.id}: ${fmtTime(s.started_at)} ~ ${s.ended_at ? fmtTime(s.ended_at).slice(11) : '진행 중'} · ${JSON.parse(s.participants || '[]').join(', ')} · 이벤트 ${s.event_count}${s.summary ? ' · 정리됨' : ''}`);
          }
        }
        return out.join('\n');
      },
    },

    get_study_session: {
      description: '그룹스터디 세션 하나의 기록 (누가 언제 어떤 문제로 이동하고, 무슨 이야기를 하고, 어떤 답을 냈는지). 요약·정리용.',
      inputSchema: { type: 'object', properties: { session_id: { type: 'integer' } }, required: ['session_id'] },
      annotations: { title: '스터디 기록 읽기', readOnlyHint: true },
      run(auth, a) {
        const s = roomq.session.get(int(a.session_id, -1));
        if (!s || !canSeeSession(auth, s)) err('세션이 없습니다.');
        const t = sessionTranscript(s.id);
        return `스터디방 "${s.room_title}" 세션 ${s.id} (${fmtTime(s.started_at)} ~ ${fmtTime(s.ended_at)})\n참가: ${JSON.parse(s.participants || '[]').join(', ')}\n${s.summary ? `이미 있는 정리:\n${s.summary}\n` : ''}\n${t.text || '(기록 없음)'}`;
      },
    },

    save_session_summary: {
      description: '그룹스터디 세션의 정리(요약, 배운 개념, 틀린 문제, 다음에 할 일)를 저장한다. 스터디방 멤버 모두에게 보인다.',
      inputSchema: { type: 'object', properties: { session_id: { type: 'integer' }, summary: { type: 'string', description: '마크다운' } }, required: ['session_id', 'summary'] },
      annotations: { title: '스터디 정리 저장', readOnlyHint: false, destructiveHint: false },
      run(auth, a) {
        const s = roomq.session.get(int(a.session_id, -1));
        if (!s || !canSeeSession(auth, s)) err('세션이 없습니다.');
        saveSummary(s.id, a.summary, auth.client || 'Claude');
        return `세션 ${s.id} 정리를 저장했습니다. 앱의 스터디방 → 기록에서 보입니다.`;
      },
    },
  };

  // 모든 도구에 user(누구 대신 처리할지)를 받는다
  const USER_PROP = { type: 'string', description: '요청한 학생의 풀고 아이디 (요청 글의 "[풀고 ID: …]"). 그 학생이 이 계정을 커넥터 계정으로 등록했으면 그 학생 대신 처리한다. 없으면 로그인한 계정 본인' };
  const toolList = Object.entries(tools).map(([name, t]) => ({
    name, description: t.description, annotations: t.annotations,
    inputSchema: t.noUser ? t.inputSchema : { ...t.inputSchema, properties: { user: USER_PROP, ...t.inputSchema.properties } },
  }));

  // user 가 있으면 그 학생으로 바꿔 처리한다. 그 학생이 이 계정을 커넥터 계정으로 등록했을 때만
  const actAs = (auth, name) => {
    const want = clean(name, 40).replace(/^@/, '');
    if (!want || want === auth.user.username) return auth;
    const u = db.prepare('SELECT id, username, name, pw FROM users WHERE username = ?').get(want);
    if (!u || u.pw === '!deleted') err(`풀고에 ${want} 계정이 없습니다.`);
    // 학생이 커넥터 계정을 여러 개 등록할 수 있다 (학원 계정, 부모님 계정 …): 그중 하나면 된다
    if (!db.prepare('SELECT 1 FROM user_connectors WHERE user_id = ? AND connector_id = ?').get(u.id, auth.user.id)) err(`${want} 님은 이 계정(${auth.user.username})을 AI 커넥터 계정으로 등록하지 않았습니다. ${want} 님이 풀고 앱의 설정 → AI 연결 → "AI 커넥터 계정" 에 ${auth.user.username} 을 적으면(여러 계정은 쉼표로) 대신 처리할 수 있습니다. 지금은 user 를 비우고 로그인한 계정으로만 처리할 수 있습니다.`);
    return { ...auth, user: { id: u.id, username: u.username, name: u.name || '', isAdmin: false }, via: auth.user };
  };

  function rpc(auth, msg) {
    const { id, method, params = {} } = msg || {};
    const reply = (result) => ({ jsonrpc: '2.0', id, result });
    const error = (code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
    if (!msg || msg.jsonrpc !== '2.0' || typeof method !== 'string') return error(-32600, 'Invalid Request');
    if (id === undefined) return null;
    switch (method) {
      case 'initialize':
        return reply({
          protocolVersion: PROTOCOLS.includes(params.protocolVersion) ? params.protocolVersion : PROTOCOLS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'pulgo', title: '풀고 문제집', version: VERSION },
          instructions: INSTRUCTIONS,
        });
      case 'ping': return reply({});
      case 'tools/list': return reply({ tools: toolList });
      case 'tools/call': {
        const t = tools[params.name];
        if (!t) return error(-32602, `없는 도구입니다: ${params.name}`);
        try {
          const args = params.arguments || {};
          const r = t.run(t.noUser ? auth : actAs(auth, args.user), args);
          return reply(typeof r === 'string' ? { content: [{ type: 'text', text: r }] } : r);
        } catch (e) {
          if (!(e instanceof ToolError)) console.error(new Date().toISOString(), 'mcp', params.name, e);
          return reply({ content: [{ type: 'text', text: e instanceof ToolError ? e.message : `서버 오류가 났습니다: ${e.message}` }], isError: true });
        }
      }
      case 'resources/list': return reply({ resources: [] });
      case 'prompts/list': return reply({ prompts: [] });
      default: return error(-32601, `Method not found: ${method}`);
    }
  }

  async function handle(req, res) {
    oauth.cors(res);
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
    if (req.method !== 'POST') {
      res.writeHead(405, { allow: 'POST, OPTIONS', 'content-type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'POST 로 보내세요' }));
    }
    const auth = oauth.mcpAuth(req);
    if (!auth) return oauth.unauthorized(req, res);
    const chunks = [];
    let n = 0;
    for await (const c of req) {
      n += c.length;
      if (n > 4 * 1024 * 1024) return json(res, 413, { jsonrpc: '2.0', id: null, error: { code: -32600, message: '요청이 너무 큽니다' } });
      chunks.push(c);
    }
    let body;
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {
      return json(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    }
    if (Array.isArray(body)) {
      const out = body.map((m) => rpc(auth, m)).filter(Boolean);
      if (!out.length) { res.writeHead(202); return res.end(); }
      return json(res, 200, out);
    }
    const out = rpc(auth, body);
    if (!out) { res.writeHead(202); return res.end(); }
    json(res, 200, out);
  }

  return { handle };
}
