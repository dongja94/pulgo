// AI: (1) 커넥터 방식 — 고른 AI(Claude·ChatGPT·Gemini) 앱/웹으로 짧은 질문을 넘기면 AI 가 풀고 MCP 로 문제·노트를 읽고 설명을 앱으로 보낸다 (API 요금 없음)
//     (2) API 키 방식 — 설정에 내 Anthropic API 키를 넣으면 앱이 직접 Claude API 를 부른다 (키는 이 기기에만 저장)
import { native, copyText, openExternal, h, modal } from './util.js';

const KEY = 'pulgo.apiKey';
const MODEL = 'pulgo.model';
const PROVIDER = 'pulgo.ai'; // 기본(마지막으로 고른) AI
const ENABLED = 'pulgo.ais'; // 쓰는 AI 들 (여러 개) — 질문할 때 이 중에서 고른다
const SEEN = 'pulgo.aisSeen'; // 커넥터 연결을 본 AI (한 번 자동으로 켠 뒤, 사용자가 빼면 다시 켜지 않는다)
const FOR = 'pulgo.connectorFor'; // AI 커넥터 계정을 따로 정했으면 내 아이디 (요청 글에 넣는다)
// API 키 방식에서 쓰는 Claude 모델. 가격은 토큰 100만 개당 입력/출력 (Anthropic 가격표, 2026년 12월)
export const MODELS = [
  ['claude-sonnet-5-6', 'Claude Sonnet 5.6 — 추천, 빠르고 똑똑함', '$2 / $10'],
  ['claude-haiku-5-5', 'Claude Haiku 5.5 — 가장 저렴', '$0.10 / $0.50'],
  ['claude-opus-5-6', 'Claude Opus 5.6 — 가장 똑똑함, 비쌈', '$4 / $20'],
];
// 질문 하나(설명 1번)의 대략적인 비용
export const MODEL_COST = { 'claude-sonnet-5-6': '약 20~30원', 'claude-haiku-5-5': '약 1~2원', 'claude-opus-5-6': '약 40~60원' };

// ---------- 커넥터 방식에서 쓸 AI ----------
// caps: connector — 풀고 MCP 로 문제·노트를 읽을 수 있음 / write — 설명 보내기·문제 넣기(쓰기 도구)를 쓸 수 있음 / prefill — 주소로 질문을 채워 열 수 있음
// verified: 실제로 확인했는지. 확인 전인 기능은 일단 되는 것으로 보고 시도한다
export const AIS = {
  claude: {
    name: 'Claude', icon: '🟠', pkg: 'com.anthropic.claude',
    open: (t) => `https://claude.ai/new${t && t.length <= 6000 ? `?q=${encodeURIComponent(t)}` : ''}`,
    caps: { connector: true, write: true, prefill: true }, verified: true,
    summary: '풀고 커넥터로 문제와 손글씨 노트를 직접 보고, 설명을 이 앱으로 보내 주고, 비슷한 문제·문제집도 만들어 넣어 줍니다.',
    limits: ['무료 요금제도 커스텀 커넥터를 1개까지 쓸 수 있습니다.'],
    steps: ['PC 브라우저에서 claude.ai → 맞춤 설정 → 커넥터 를 엽니다.', '"커스텀 커넥터 추가" 에서 이름은 풀고, 주소는 아래 주소를 넣습니다.', '연결을 누르면 Begent 계정 로그인 화면이 나옵니다. 허용하면 끝! 휴대폰·태블릿 Claude 앱에서도 바로 쓸 수 있습니다.'],
    setupUrl: 'https://claude.ai/customize/connectors',
  },
  chatgpt: {
    name: 'ChatGPT', icon: '🟢', pkg: 'com.openai.chatgpt',
    open: (t) => `https://chatgpt.com/${t && t.length <= 6000 ? `?q=${encodeURIComponent(t)}` : ''}`,
    caps: { connector: true, write: true, prefill: true }, verified: false,
    summary: 'ChatGPT 에 풀고를 MCP 서버(앱)로 연결하면 Claude 처럼 문제와 노트를 읽고 설명을 보내 줄 수 있습니다.',
    limits: ['설명 보내기·문제 넣기 같은 "쓰기" 는 Business·Enterprise·Edu 요금제에서만 된다는 보고가 있습니다 (Plus·Pro 는 읽기만 될 수 있음).', '연결은 PC 웹(chatgpt.com)에서 합니다.', '아직 풀고에서 확인하지 않았습니다.'],
    steps: ['PC 브라우저에서 chatgpt.com → 설정 → 앱(또는 커넥터·Plugins) 을 엽니다. 메뉴에 없으면 "고급 → 개발자 모드" 를 켭니다.', '"사용자 지정 MCP 서버/앱 만들기" 에서 이름은 풀고, 주소는 아래 주소, 인증은 OAuth 를 고릅니다.', 'Begent 계정 로그인 화면이 나오면 로그인하고 허용합니다.'],
    setupUrl: 'https://chatgpt.com/#settings',
  },
  gemini: {
    name: 'Gemini', icon: '🔵', pkg: 'com.google.android.apps.bard',
    open: () => 'https://gemini.google.com/app',
    caps: { connector: true, write: true, prefill: false }, verified: false,
    summary: 'Gemini 에 풀고를 커스텀 앱(MCP)으로 연결하면 문제와 노트를 읽고 설명을 보내 줄 수 있습니다.',
    limits: ['커스텀 앱 연결은 지금 미국·18세 이상 개인 계정에서만 된다는 보고가 있습니다.', '주소로 질문을 채워 열 수 없어서, 질문은 복사해 두고 Gemini 를 엽니다. 입력창에 붙여넣으세요.', '아직 풀고에서 확인하지 않았습니다.'],
    steps: ['PC 브라우저에서 gemini.google.com → 설정 → 연결된 앱(Connected Apps) 을 엽니다.', '"커스텀 앱 추가(Add a custom app)" 에 아래 주소를 넣습니다.', 'Begent 계정 로그인 화면이 나오면 로그인하고 허용합니다.'],
    setupUrl: 'https://gemini.google.com/app',
  },
};

export const aiConf = {
  get key() { return localStorage.getItem(KEY) || ''; },
  set key(v) { if (v) localStorage.setItem(KEY, v.trim()); else localStorage.removeItem(KEY); },
  get model() { const m = localStorage.getItem(MODEL); return MODELS.some(([id]) => id === m) ? m : MODELS[0][0]; },
  set model(v) { localStorage.setItem(MODEL, v); },
  get hasKey() { return !!this.key; },
  get provider() { const p = localStorage.getItem(PROVIDER); return AIS[p] ? p : 'claude'; },
  set provider(v) { localStorage.setItem(PROVIDER, v); if (!this.enabled.includes(v)) this.enabled = [...this.enabled, v]; },
  // 쓰는 AI 목록. 예전 설정(하나만 고름)은 그 하나로 시작한다
  get enabled() {
    let v = [];
    try { v = JSON.parse(localStorage.getItem(ENABLED) || '[]'); } catch {}
    v = Array.isArray(v) ? v.filter((k) => AIS[k]) : [];
    return v.length ? v : [this.provider];
  },
  set enabled(list) {
    const v = Object.keys(AIS).filter((k) => list.includes(k)); // AIS 순서대로
    localStorage.setItem(ENABLED, JSON.stringify(v));
    if (v.length && !v.includes(this.provider)) localStorage.setItem(PROVIDER, v[0]);
  },
  get ai() { return AIS[this.provider]; },
  // 다른 계정(예: 부모님)의 커넥터를 함께 쓰면 내 풀고 아이디. 요청 글에 넣어 AI 가 user 로 넘기게 한다
  get forUser() { return localStorage.getItem(FOR) || ''; },
  set forUser(v) { if (v) localStorage.setItem(FOR, v); else localStorage.removeItem(FOR); },
};
export const aiName = () => aiConf.ai.name;
// 서버에 풀고 커넥터가 연결된 AI(예: Gemini·ChatGPT)를 처음 보면 쓰는 AI 에 자동으로 더한다
export function syncConnectedAis(keys) {
  let seen = [];
  try { seen = JSON.parse(localStorage.getItem(SEEN) || '[]'); } catch {}
  const fresh = (keys || []).filter((k) => AIS[k] && !seen.includes(k));
  if (!fresh.length) return [];
  const before = aiConf.enabled;
  const had = !!localStorage.getItem(ENABLED);
  // 아직 목록을 정한 적 없고 지금 기본 AI 가 연결돼 있지 않으면, 연결된 AI 들로 시작
  const base = had || keys.includes(aiConf.provider) ? before : [];
  aiConf.enabled = [...base, ...fresh];
  localStorage.setItem(SEEN, JSON.stringify([...seen, ...fresh]));
  return fresh.filter((k) => !before.includes(k));
}
export const aiCan = (cap) => aiConf.ai.caps[cap] !== false;
const canMakeAi = (ai) => ai.caps.connector !== false && ai.caps.write !== false;

// 질문·부탁할 때 고르는 목록: 쓰는 AI 마다 <option value="ai:claude">. make: 문제를 넣을 수 있는 AI 만
export function aiOptions({ make = false, selected = true, label = (a) => `🤖 ${a.name} (내 ${a.name} 앱·웹)` } = {}) {
  return aiConf.enabled.filter((k) => !make || canMakeAi(AIS[k]))
    .map((k) => h('option', { value: `ai:${k}`, text: label(AIS[k]), selected: selected && k === aiConf.provider }));
}
// 보낼 AI 고르기: 쓰는 AI 가 하나면 바로 그것, 여럿이면 고르는 창. 취소하면 null
export function chooseAi({ make = false, title = '어느 AI 에게 보낼까요?' } = {}) {
  const ks = aiConf.enabled.filter((k) => !make || canMakeAi(AIS[k]));
  if (ks.length <= 1) { if (ks[0]) aiConf.provider = ks[0]; return Promise.resolve(ks[0] || null); }
  return new Promise((ok) => {
    let done = false;
    const m = modal(title, h('div', { class: 'ai-pick' }, ks.map((k) => h('button', {
      class: `ai-opt ${k === aiConf.provider ? 'on' : ''}`,
      onclick: () => { done = true; aiConf.provider = k; m.close(); ok(k); },
    }, h('strong', { text: `${AIS[k].icon} ${AIS[k].name}` })))), [{ label: '취소' }], { onClose: () => { if (!done) ok(null); } });
  });
}
// 고른 값이 AI 면 그 AI 로 바꾸고(다음에도 기본) true
export function pickAi(value) {
  const k = String(value || '').startsWith('ai:') ? value.slice(3) : null;
  if (!k || !AIS[k]) return false;
  aiConf.provider = k;
  return true;
}

// ---------- (1) 커넥터 방식: 고른 AI 앱·웹으로 질문을 넘긴다 ----------
// 커넥터 계정을 따로 정했으면 요청 글 끝에 내 아이디를 붙인다 (AI 가 풀고 도구에 user 로 넘긴다)
export function withMyId(prompt) {
  const id = aiConf.forUser;
  return id && aiCan('connector') ? `${prompt}\n\n[풀고 ID: ${id}] 풀고 커넥터 도구를 부를 때마다 user:"${id}" 를 꼭 넣어 줘.` : prompt;
}

export function sendToAi(text) {
  const ai = aiConf.ai;
  const prompt = withMyId(text);
  copyText(prompt);
  if (native?.askAi) {
    native.askAi(aiConf.provider, prompt); // 안드로이드: 그 AI 앱으로 공유 (없으면 웹)
    return `${ai.name} 앱으로 보냈습니다. 안 보이면 입력창에 붙여넣으세요 (복사해 두었습니다)`;
  }
  if (aiConf.provider === 'claude' && native?.askClaude) {
    native.askClaude(prompt);
    return 'Claude 앱으로 보냈습니다. 안 보이면 입력창에 붙여넣으세요 (복사해 두었습니다)';
  }
  const fits = ai.caps.prefill && prompt.length <= 6000;
  if (fits) {
    openExternal(ai.open(prompt));
    return `${ai.name} 를 열었습니다. 보내기를 누르세요`;
  }
  // 질문을 채워 열 수 없으면(Gemini, 너무 긴 질문) 열기 전에 붙여넣기 안내. "다음에 보지 않기" 면 바로 연다
  const paste = '질문을 복사해 두었습니다. 입력창에 붙여넣고 보내세요';
  if (localStorage.getItem(PASTE_HINT + aiConf.provider)) {
    openExternal(ai.open(''));
    return `${paste} (Ctrl+V)`;
  }
  pasteHint(ai, aiConf.provider);
  return null; // 안내 창이 대신 알린다
}
const PASTE_HINT = 'pulgo.pasteHint.';
function pasteHint(ai, key) {
  const skip = h('input', { type: 'checkbox' });
  modal(`${ai.icon} ${ai.name} 에 질문 붙여넣기`, h('div', { class: 'paste-hint' },
    h('p', {}, `${ai.name} 는 풀고에서 질문을 바로 넣어 줄 수 없어서, 질문을 `, h('strong', { text: '복사해 두었어요.' })),
    h('ol', { class: 'steps' },
      h('li', { text: `아래 "${ai.name} 열기" 를 눌러요.` }),
      h('li', {}, `${ai.name} 입력창을 누르고 `, h('strong', { text: '붙여넣기' }), ' 를 하면 질문이 자동으로 들어가요.'),
      h('li', { text: '보내기를 누르면 끝!' })),
    h('p', { class: 'muted small', text: 'PC: 입력창 클릭 → Ctrl+V · 휴대폰·태블릿: 입력창을 길게 눌러 "붙여넣기"' }),
    h('label', { class: 'tool-check' }, skip, '다음에 보지 않기')), [
    { label: '취소' },
    { label: `${ai.name} 열기`, kind: 'primary', onClick: () => {
      if (skip.checked) localStorage.setItem(PASTE_HINT + key, '1');
      openExternal(ai.open(''));
    } },
  ]);
}
export const sendToClaude = sendToAi; // 예전 이름

// 커넥터로 읽기만 되는 AI 는 설명을 앱으로 보내지 못하므로 대화창에서 답하게 한다.
// 커넥터가 안 되는 AI 는 문제 글을 질문에 직접 넣는다.
const reply = (qid) => (aiCan('write') ? ` 설명은 send_explanation(question_id=${qid}) 으로 풀고 앱에도 보내 줘.` : ' 설명은 이 대화창에 써 줘.');
export const connectorPrompt = {
  question: (qid, text, item) => (aiCan('connector')
    ? `[풀고] ${text}\n\n풀고 커넥터의 get_current_study 로 내가 지금 보고 있는 문제(또는 개념)와 내 풀이 노트를 확인하고 설명해 줘. 정답을 바로 말하기보다 단계별로 이끌어 줘.${reply(qid)}`
    : `[풀고] 아래 문제에 대해 질문이 있어. 정답을 바로 말하기보다 단계별로 이끌어 줘. 수식은 $...$ 로 써 줘.\n\n${item ? problemText(item) : ''}\n\n[내 질문]\n${text}`),
  similar: (itemId, n, extra) => `[풀고] 문제 ${itemId} 와 비슷한 문제 ${n}개를 만들어 줘${extra ? ` (${extra})` : ''}. 풀고 커넥터의 get_items 로 원래 문제를 보고, add_similar_problems(item_id=${itemId}) 로 앱에 넣어 줘. 정답과 해설도 꼭 넣어 줘. 문제마다 그 문제만 보고 풀 수 있게, 지문(시·글·자료)이 필요하면 문제 본문에 지문을 직접 넣어 줘 ("앞의 시" 처럼 원래 문제를 가리키지 말고).`,
  unitProblems: (unitId, n, extra) => `[풀고] 단원 ${unitId} 에 맞는 문제 ${n}개를 만들어 줘${extra ? ` (${extra})` : ''}. 풀고 커넥터의 get_items(unit_id=${unitId}) 로 단원 내용을 보고, add_items(unit_id=${unitId}) 로 넣어 줘. 정답과 해설, 힌트도 넣어 줘.`,
  // 내가 가진(구매한) 종이 문제집을 찍은 동영상·사진으로 만들기. 나만 보는 문제집으로 둔다 (저작권)
  fromBook: (where) => `[풀고] ${where ? `내 컴퓨터의 "${where}" 에 있는 동영상(또는 사진·PDF)` : '함께 올린 동영상(또는 사진)'}은 내가 구매한 문제집을 첫 페이지부터 끝 페이지까지 한 장씩 넘기며 찍은 거야.${where ? ' 그 파일을 열어서 보고,' : ''} 페이지 순서대로 단원·개념·문제를 옮겨서 풀고 문제집으로 만들어 줘.
- 단원은 문제집의 단원 그대로, 단원마다 개념 설명 → 문제 → 단원 끝 종합테스트(section "test") 순서로.
- 문제 글과 보기는 문제집 그대로 옮기고, 객관식은 보기와 정답 번호를, 단답형은 정답을 넣어 줘.
- 정답·해설 페이지가 있으면 그대로 쓰고, 없으면 직접 풀어서 정답과 해설을 넣어 줘.
- 그림이 꼭 필요한 문제는 그림 내용을 글로 설명해 줘. 수식은 $...$ 로.
- 풀고 커넥터의 create_workbook 으로 만들고, 분량이 많으면 add_unit·add_items 로 단원씩 나눠 넣어 줘.
- 구매한 문제집이라 나만 볼 거야. 공개하거나 다른 사람과 공유하지 마.
- 흐리거나 잘려서 읽기 어려운 페이지는 마지막에 알려 줘.`,
  newWorkbook: (topic) => `[풀고] "${topic}" 문제집을 만들어 줘. 단원마다 개념 설명 → 관련 문제 → 단원 끝 종합테스트(section "test") 순서로 구성하고, 문제마다 정답·해설·힌트를 넣어서 풀고 커넥터의 create_workbook 으로 올려 줘. 수식은 $...$ 로 써 줘.`,
  session: (sid) => (aiCan('write')
    ? `[풀고] 그룹스터디 세션 ${sid} 를 정리해 줘. 풀고 커넥터의 get_study_session(session_id=${sid}) 으로 기록을 읽고, 함께 푼 문제·배운 개념·헷갈렸던 점·다음에 할 일을 마크다운으로 정리해서 save_session_summary 로 저장해 줘.`
    : `[풀고] 그룹스터디 세션 ${sid} 를 정리해 줘. 풀고 커넥터의 get_study_session(session_id=${sid}) 으로 기록을 읽고, 함께 푼 문제·배운 개념·헷갈렸던 점·다음에 할 일을 마크다운으로 정리해 줘.`),
  // 받아쓰기·서술형 채점 부탁. 커넥터가 없으면 타자로 쓴 답만 글로 보낸다 (손글씨는 볼 수 없다)
  grade: (attemptId, item, typed) => {
    const what = item.type === 'dictation' ? '받아쓰기' : '서술형 답안';
    if (!aiCan('connector')) return `[풀고] 아래 ${what}을 채점해 줘. ${item.maxScore || 10}점 만점으로 점수를 매기고, 잘한 점과 고칠 점을 알려 줘.\n\n${problemText(item)}${item.rubric ? `\n\n[채점 기준]\n${item.rubric}` : ''}\n\n[내 답]\n${typed}`;
    return `[풀고] 내가 방금 낸 ${what}을 채점해 줘. 풀고 커넥터의 get_grading_requests(attempt_id=${attemptId}) 로 내 답안 그림과 정답${item.type === 'dictation' ? '' : '·채점 기준'}을 보고 ${item.type === 'dictation' ? '문장마다 맞춤법·띄어쓰기·받침·문장부호를 확인해서' : '채점 기준에 따라'} 점수를 매겨 줘.${aiCan('write') ? ` 결과는 submit_grade(attempt_id=${attemptId}) 로 풀고 앱에 보내 줘.` : ' 점수와 문장별 결과, 피드백을 이 대화창에 써 줘.'}`;
  },
  review: (wbId) => (aiCan('write')
    ? `[풀고] 문제집 ${wbId} 에서 내가 틀린 문제들을 보고(get_attempts) 약한 개념을 설명해 주고, 복습용 비슷한 문제를 add_similar_problems 로 몇 개 넣어 줘.`
    : `[풀고] 문제집 ${wbId} 에서 내가 틀린 문제들을 보고(get_attempts) 약한 개념을 설명해 주고, 복습용 비슷한 문제를 몇 개 내 줘.`),
};
// 문제를 앱에 넣어야 하는 부탁(비슷한 문제·단원 문제·문제집 만들기)은 쓰기가 되는 AI 만
export const aiCanMake = () => aiCan('connector') && aiCan('write');
// 쓰는 AI 중 하나라도 문제를 넣을 수 있는지
export const anyAiCanMake = () => aiConf.enabled.some((k) => canMakeAi(AIS[k]));

// ---------- (2) API 키 방식 ----------
const API = 'https://api.anthropic.com/v1/messages';
const TUTOR = `당신은 초·중·고 학생을 돕는 친절한 과외 선생님입니다. 한국어로, 학생 눈높이에 맞게 짧은 문단과 단계로 설명하세요.
- 정답을 바로 알려 주기보다 핵심 개념을 짚고 단계별로 스스로 풀도록 이끄세요. 학생이 정답을 원하거나 이미 제출했다면 알려 주어도 됩니다.
- 학생의 손글씨 풀이 노트 그림이 있으면 어디가 맞고 어디서 틀렸는지 짚어 주세요.
- 마크다운을 쓰고, 수식은 $...$ (줄 수식은 $$...$$) 로 쓰세요.`;

function headers(model) {
  const h = {
    'content-type': 'application/json',
    'x-api-key': aiConf.key,
    'anthropic-version': '2026-10-21',
    'anthropic-dangerous-direct-browser-access': 'true',
  };
  // 안전 분류기가 거절하면 서버가 다른 모델로 이어 답한다 (Haiku 는 지원하지 않음)
  if (!model.startsWith('claude-haiku')) h['anthropic-beta'] = 'server-side-fallback-2026-07-01';
  return h;
}
const withFallback = (model, body) => (model.startsWith('claude-haiku') ? body : { ...body, fallbacks: 'default' });

async function apiError(res) {
  let msg = `Claude API 오류 (${res.status})`;
  try { const j = await res.json(); if (j.error?.message) msg += `: ${j.error.message}`; } catch { /* 본문 없음 */ }
  if (res.status === 401) msg = 'API 키가 올바르지 않습니다. 설정에서 확인하세요';
  if (res.status === 429) msg = '요청이 너무 많습니다. 잠시 뒤 다시 해 보세요';
  return new Error(msg);
}

function problemText(item, { solution } = {}) {
  const lines = [`[${item.kind === 'concept' ? '개념 설명' : '문제'}] ${item.title || ''}`, item.body];
  if (item.kind === 'problem') {
    if (item.choices?.length) lines.push(item.choices.map((c, i) => `${i + 1}) ${c}`).join('\n'));
    if (solution?.answer) lines.push(`(정답: ${solution.answer})`);
    if (solution?.explanation) lines.push(`(해설: ${solution.explanation})`);
  }
  return lines.join('\n\n');
}

// 설명을 스트리밍으로 받는다. onText(전체 글) 가 조금씩 불린다
export async function explainWithApi({ item, question, noteImage, attempts, solution, onText, signal }) {
  const model = aiConf.model;
  const content = [];
  if (noteImage) {
    content.push({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: noteImage.split(',')[1] } });
  }
  const tries = attempts?.length ? `\n\n[학생의 제출 기록]\n${attempts.slice(0, 5).map((a) => `- 답 "${a.answer}" → ${a.correct === 1 ? '정답' : a.correct === 0 ? '오답' : '서술형'}`).join('\n')}` : '';
  content.push({ type: 'text', text: `${problemText(item, { solution })}${tries}${noteImage ? '\n\n(위 그림은 학생의 풀이 노트입니다)' : ''}\n\n[학생의 질문]\n${question}` });
  const res = await fetch(API, {
    method: 'POST', signal, headers: headers(model),
    body: JSON.stringify(withFallback(model, {
      model, max_tokens: 16000, stream: true, system: TUTOR,
      output_config: { effort: 'medium' },
      messages: [{ role: 'user', content }],
    })),
  });
  if (!res.ok) throw await apiError(res);
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  let text = '';
  let stop = null;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const chunk = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const line = chunk.split('\n').find((l) => l.startsWith('data: '));
      if (!line) continue;
      let ev;
      try { ev = JSON.parse(line.slice(6)); } catch { continue; }
      if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta') { text += ev.delta.text; onText?.(text); }
      else if (ev.type === 'message_delta' && ev.delta?.stop_reason) stop = ev.delta.stop_reason;
      else if (ev.type === 'error') throw new Error(ev.error?.message || 'Claude API 오류');
    }
  }
  if (stop === 'refusal' && !text) throw new Error('Claude 가 이 질문에는 답하지 않았습니다. 질문을 바꿔 보세요');
  return { text, model };
}

const PROBLEM_SCHEMA = {
  type: 'object',
  properties: {
    problems: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          body: { type: 'string' },
          type: { type: 'string', enum: ['choice', 'short', 'essay'] },
          choices: { type: 'array', items: { type: 'string' } },
          answer: { type: 'string' },
          explanation: { type: 'string' },
          hints: { type: 'array', items: { type: 'string' } },
        },
        required: ['title', 'body', 'type', 'choices', 'answer', 'explanation', 'hints'],
        additionalProperties: false,
      },
    },
  },
  required: ['problems'],
  additionalProperties: false,
};

const MAKER = `당신은 한국 초·중·고 교과 문제를 만드는 출제 선생님입니다. 주어진 자료(개념·문제)의 수준과 범위에 맞는 새 문제를 만드세요.
- body 는 마크다운, 수식은 $...$.
- 객관식(choice)은 choices 에 보기 4~5개(번호 없이), answer 는 1부터 세는 정답 번호("2"). 단답형(short)은 choices 를 빈 배열로, answer 는 정답(여러 표현이면 "3|셋"). 서술형(essay)은 answer 에 모범 답안.
- explanation 에 풀이 과정을 단계별로, hints 에 힌트 1~2개.
- 원래 문제와 숫자·상황을 바꾸어 같은 개념을 연습하게 하세요.
- 문제마다 그 문제만 보고 풀 수 있게 하세요. 지문(시·글·표·자료)이 필요하면 body 에 지문을 직접 넣고, "앞의 시"·"위 글" 처럼 다른 문제의 지문을 가리키지 마세요.`;

// 비슷한 문제·단원 문제 만들기 (구조화 출력)
export async function makeProblemsWithApi({ source, n = 3, request = '' }) {
  const model = aiConf.model;
  const body = withFallback(model, {
    model, max_tokens: 16000, system: MAKER,
    output_config: { effort: 'medium', format: { type: 'json_schema', schema: PROBLEM_SCHEMA } },
    messages: [{ role: 'user', content: `[참고 자료]\n${source}\n\n위 자료와 비슷한 문제를 ${n}개 만들어 주세요.${request ? `\n요청: ${request}` : ''}` }],
  });
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetch(API, { method: 'POST', headers: headers(model), body: JSON.stringify(body) });
    if (!res.ok) throw await apiError(res);
    const msg = await res.json();
    if (msg.stop_reason === 'schema_enforcement_failed') continue; // 다시 시도
    if (msg.stop_reason === 'refusal') throw new Error('Claude 가 이 요청에는 답하지 않았습니다');
    if (msg.stop_reason === 'max_tokens') throw new Error('문제가 너무 길어 잘렸습니다. 개수를 줄여 보세요');
    const text = (msg.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
    try {
      const out = JSON.parse(text);
      return (out.problems || []).map((p) => ({ ...p, kind: 'problem' }));
    } catch { /* 다시 시도 */ }
  }
  throw new Error('문제를 만들지 못했습니다. 다시 해 보세요');
}

// ---------- 채점 (받아쓰기·서술형/논술) ----------
const GRADE_SCHEMA = {
  type: 'object',
  properties: {
    score: { type: 'number' },
    max_score: { type: 'number' },
    feedback: { type: 'string' },
    results: {
      type: 'array',
      items: {
        type: 'object',
        properties: { n: { type: 'integer' }, ok: { type: 'boolean' }, written: { type: 'string' }, answer: { type: 'string' }, note: { type: 'string' } },
        required: ['n', 'ok', 'written', 'answer', 'note'],
        additionalProperties: false,
      },
    },
  },
  required: ['score', 'max_score', 'feedback', 'results'],
  additionalProperties: false,
};
const GRADER = `당신은 초·중·고 학생의 답안을 채점하는 다정하고 꼼꼼한 선생님입니다. 한국어로 답합니다.
- 받아쓰기: 그림은 학생의 칸 공책입니다. 줄 앞 숫자가 문장 번호입니다. 문장마다 학생이 쓴 글을 그대로 읽어 written 에 적고, 정답 문장(answer)과 맞춤법·띄어쓰기·받침·문장부호까지 정확히 같으면 ok=true 입니다. 알아볼 수 없는 글자는 틀림으로 보고 note 에 적습니다. 틀리면 note 에 어디가 틀렸는지 짧게("읽어요 → 일거요: 받침 ㄺ") 씁니다. score 는 맞은 문장 수 ÷ 문장 수 × 100, max_score 는 100.
- 서술형·논술: 채점 기준(없으면 모범 답안의 핵심 내용)에 따라 배점 만점으로 점수를 매깁니다. results 는 빈 배열. feedback 에 잘한 점, 고칠 점, 더 좋은 답을 위한 한두 가지 조언을 마크다운으로 씁니다.
- feedback 은 학생 눈높이에 맞게 칭찬으로 시작하고 짧게 씁니다.`;

// item, answerText(정답·모범 답안), image(dataURL, 받아쓰기 칸 공책·노트), typed(타자로 쓴 답)
export async function gradeWithApi({ item, answerText, image, typed }) {
  const model = aiConf.model;
  const content = [];
  if (image) content.push({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: image.split(',')[1] } });
  const lines = [problemText(item)];
  if (item.type === 'dictation') {
    lines.push(`[받아쓰기 정답 문장]\n${(item.dictation?.sentences || []).map((x, i) => `${i + 1}. ${x}`).join('\n')}`);
    lines.push(image ? '(위 그림이 학생의 받아쓰기 칸 공책입니다)' : '(답안 그림이 없습니다)');
  } else {
    lines.push(`[배점] ${item.maxScore || 10}점`);
    if (item.rubric) lines.push(`[채점 기준]\n${item.rubric}`);
    if (answerText) lines.push(`[모범 답안]\n${answerText}`);
    if (typed) lines.push(`[학생이 타자로 쓴 답]\n${typed}`);
    if (image) lines.push('(위 그림은 학생이 손으로 쓴 답안·풀이 노트입니다)');
  }
  const body = withFallback(model, {
    model, max_tokens: 8000, system: GRADER,
    output_config: { effort: 'medium', format: { type: 'json_schema', schema: GRADE_SCHEMA } },
    messages: [{ role: 'user', content: [...content, { type: 'text', text: lines.join('\n\n') }] }],
  });
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetch(API, { method: 'POST', headers: headers(model), body: JSON.stringify(body) });
    if (!res.ok) throw await apiError(res);
    const msg = await res.json();
    if (msg.stop_reason === 'schema_enforcement_failed') continue;
    if (msg.stop_reason === 'refusal') throw new Error('Claude 가 이 답안은 채점하지 않았습니다');
    const text = (msg.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
    try {
      const g = JSON.parse(text);
      return { score: g.score, maxScore: g.max_score, feedback: g.feedback, results: g.results, author: `Claude (${model.replace(/^claude-/, '')})` };
    } catch { /* 다시 시도 */ }
  }
  throw new Error('채점하지 못했습니다. 다시 해 보세요');
}

// 스터디 세션 정리
export async function summarizeWithApi(transcript, roomTitle) {
  const model = aiConf.model;
  const res = await fetch(API, {
    method: 'POST', headers: headers(model),
    body: JSON.stringify(withFallback(model, {
      model, max_tokens: 8000, output_config: { effort: 'low' },
      system: '학생들의 그룹스터디 기록을 정리하는 선생님입니다. 한국어 마크다운으로: 함께 본 문제·개념, 잘한 점, 헷갈렸던 점, 다음에 할 일을 짧게 정리하세요. 수식은 $...$.',
      messages: [{ role: 'user', content: `스터디방 "${roomTitle}" 기록입니다.\n\n${transcript}` }],
    })),
  });
  if (!res.ok) throw await apiError(res);
  const msg = await res.json();
  return (msg.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
}

export { problemText };
