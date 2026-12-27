// AI: (1) 커넥터 방식 — 내 Claude 앱/웹으로 짧은 질문을 넘기면 Claude 가 풀고 MCP 로 문제·노트를 읽고 설명을 앱으로 보낸다 (API 요금 없음)
//     (2) API 키 방식 — 설정에 내 Anthropic API 키를 넣으면 앱이 직접 Claude API 를 부른다 (키는 이 기기에만 저장)
import { native, copyText, openExternal } from './util.js';

const KEY = 'pulgo.apiKey';
const MODEL = 'pulgo.model';
export const MODELS = [
  ['claude-opus-5-6', 'Claude Opus 5.6 (가장 똑똑함)'],
  ['claude-sonnet-5-6', 'Claude Sonnet 5.6 (빠르고 저렴)'],
  ['claude-haiku-5-5', 'Claude Haiku 5.5 (가장 저렴)'],
];
export const aiConf = {
  get key() { return localStorage.getItem(KEY) || ''; },
  set key(v) { if (v) localStorage.setItem(KEY, v.trim()); else localStorage.removeItem(KEY); },
  get model() { return localStorage.getItem(MODEL) || MODELS[0][0]; },
  set model(v) { localStorage.setItem(MODEL, v); },
  get hasKey() { return !!this.key; },
};

// ---------- (1) 커넥터 방식 ----------
const URL_MAX = 6000;
export function sendToClaude(prompt) {
  copyText(prompt);
  if (native?.askClaude) {
    native.askClaude(prompt); // 안드로이드: Claude 앱으로 공유 (없으면 웹)
    return 'Claude 앱으로 보냈습니다. 안 보이면 입력창에 붙여넣으세요 (복사해 두었습니다)';
  }
  const short = prompt.length <= URL_MAX;
  openExternal(`https://claude.ai/new${short ? `?q=${encodeURIComponent(prompt)}` : ''}`);
  return short ? 'Claude 를 열었습니다. 보내기를 누르세요' : '글이 길어 복사해 두었습니다. Claude 입력창에 붙여넣으세요';
}

export const connectorPrompt = {
  question: (qid, text) => `[풀고] ${text}\n\n풀고 커넥터의 get_current_study 로 내가 지금 보고 있는 문제(또는 개념)와 내 풀이 노트를 확인하고 설명해 줘. 정답을 바로 말하기보다 단계별로 이끌어 줘. 설명은 send_explanation(question_id=${qid}) 으로 풀고 앱에도 보내 줘.`,
  similar: (itemId, n, extra) => `[풀고] 문제 ${itemId} 와 비슷한 문제 ${n}개를 만들어 줘${extra ? ` (${extra})` : ''}. 풀고 커넥터의 get_items 로 원래 문제를 보고, add_similar_problems(item_id=${itemId}) 로 앱에 넣어 줘. 정답과 해설도 꼭 넣어 줘.`,
  unitProblems: (unitId, n, extra) => `[풀고] 단원 ${unitId} 에 맞는 문제 ${n}개를 만들어 줘${extra ? ` (${extra})` : ''}. 풀고 커넥터의 get_items(unit_id=${unitId}) 로 단원 내용을 보고, add_items(unit_id=${unitId}) 로 넣어 줘. 정답과 해설, 힌트도 넣어 줘.`,
  newWorkbook: (topic) => `[풀고] "${topic}" 문제집을 만들어 줘. 단원마다 개념 설명 → 관련 문제 → 단원 끝 종합테스트(section "test") 순서로 구성하고, 문제마다 정답·해설·힌트를 넣어서 풀고 커넥터의 create_workbook 으로 올려 줘. 수식은 $...$ 로 써 줘.`,
  session: (sid) => `[풀고] 그룹스터디 세션 ${sid} 를 정리해 줘. 풀고 커넥터의 get_study_session(session_id=${sid}) 으로 기록을 읽고, 함께 푼 문제·배운 개념·헷갈렸던 점·다음에 할 일을 마크다운으로 정리해서 save_session_summary 로 저장해 줘.`,
  review: (wbId) => `[풀고] 문제집 ${wbId} 에서 내가 틀린 문제들을 보고(get_attempts) 약한 개념을 설명해 주고, 복습용 비슷한 문제를 add_similar_problems 로 몇 개 넣어 줘.`,
};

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
- 원래 문제와 숫자·상황을 바꾸어 같은 개념을 연습하게 하세요.`;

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
