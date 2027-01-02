// 문제 풀이 화면: 왼쪽 개념·문제, 오른쪽 S펜 풀이 노트, 옆 서랍에 AI 설명·질문·학습토론
import { get, put, post, del, bus, session } from './api.js';
import { h, clear, toast, modal, confirmBox, fmtTime, debounce, deviceName } from './util.js';
import { md, mdEl, mdInline } from './md.js';
import { InkCanvas, inkToolbar } from './ink.js';
import { aiConf, AIS, API_AIS, aiName, aiCan, aiOptions, apiOptions, pickAi, pickApi, sendToClaude, connectorPrompt, explainWithApi, makeProblemsWithApi, problemText, gradeWithApi } from './ai.js';
import { makePaper, DictationPlayer, gradeCard, CELL_SIZES, getCell, setCell } from './dictation.js';
import { state, go, loadFriends, userPicker, subjectGroup } from './app.js';
import { attachLookup, toggleTranslation, readAloud, stopReading, closePopup } from './lookup.js';
import { speak, stopSpeaking, playScript, parseScript, canListen, listen, stopListening, listenUnavailableReason } from './speech.js';
import { compare } from './score.js';
import { openSolution, shareSolutionDialog } from './people.js';

const SEC_LABEL = { main: '', test: '🏁 종합테스트', extra: '✨ 추가문제' };
const TYPE_LABEL = { choice: '객관식', short: '단답형', essay: '✍️ 서술형·논술', speak: '🎤 읽기', dictation: '✏️ 받아쓰기' };
const AI_GRADED = ['essay', 'dictation']; // AI 가 채점하는 유형

// 문제집의 항목을 보여 줄 순서로: 단원마다 본문 → 종합테스트 → 추가문제.
// 비슷한 문제(similarTo)는 원래 문제 바로 다음에 둔다: 그 문제를 풀고 이어서 비슷한 문제를 푼다
export function flatten(wb) {
  const out = [];
  const order = { main: 0, test: 1, extra: 2 };
  for (const u of wb.units) {
    const items = [...u.items].sort((a, b) => order[a.section] - order[b.section]);
    const ids = new Set(items.map((x) => x.id));
    const after = new Map(); // 원래 문제 id → 비슷한 문제들 (만든 순서)
    const base = [];
    for (const it of items) {
      if (it.similarTo && it.similarTo !== it.id && ids.has(it.similarTo)) {
        if (!after.has(it.similarTo)) after.set(it.similarTo, []);
        after.get(it.similarTo).push(it);
      } else base.push(it);
    }
    const add = (it) => { out.push({ ...it, unit: u }); for (const s of after.get(it.id) || []) add(s); };
    base.forEach(add);
  }
  return out;
}

export function itemIcon(it) {
  if (it.kind === 'concept') return '📖';
  if (it.kind === 'passage') return '📄';
  if (it.section === 'test') return '🏁';
  if (it.section === 'extra') return '✨';
  return '✏️';
}

export function statusIcon(st) {
  if (!st) return '';
  if (st.last === 1) return '✅';
  if (st.last === 0) return '❌';
  return '✍️';
}

export async function viewStudy(el, { wbId, itemId }) {
  el.classList.add('full');
  let wb = (await get(`/api/workbooks/${wbId}`)).workbook;
  let flat = flatten(wb);
  if (!flat.length) {
    el.append(h('div', { class: 'empty' }, h('p', { text: '아직 항목이 없는 문제집입니다.' }), wb.canEdit ? h('button', { class: 'btn primary', text: '편집하기', onclick: () => go(`#/edit/${wb.id}`) }) : null));
    return;
  }
  let idx = Math.max(0, flat.findIndex((x) => x.id === Number(itemId)));
  let item = flat[idx];
  let openedAt = Date.now();
  let selected = null;
  let solution = null;
  let hintN = 0;
  const cleanups = [];

  // ----- 레이아웃 -----
  const crumbs = h('div', { class: 'crumbs' });
  const pos = h('span', { class: 'pos' });
  const content = h('section', { class: 'pane content' });
  const noteScroll = h('div', { class: 'note-scroll' });
  const inkWrap = h('div');
  noteScroll.append(inkWrap);
  const outline = h('aside', { class: 'drawer left' });
  const side = h('aside', { class: 'drawer right' });
  const sideBody = h('div', { class: 'side-body' });
  const tabs = h('div', { class: 'tabs' });
  side.append(h('div', { class: 'drawer-head' }, tabs, h('button', { class: 'icon-btn', text: '✕', onclick: () => side.classList.remove('open') })), sideBody);
  let sideTab = 'ai';

  const ink = new InkCanvas(inkWrap, { onChange: () => saveNote() });
  const notePane = h('section', { class: 'pane note' },
    inkToolbar(ink, { h, extra: [
      h('button', { class: 'tool share', title: '내 풀이를 친구·대화방에 공유', text: '📤 풀이 공유', onclick: () => shareSolutionDialog({ itemId: item.id, title: item.title, strokes: ink.visible() }) }),
      h('button', { class: 'tool', title: '노트 크게/작게', text: '⇔', onclick: () => main.classList.toggle('note-wide') })] }),
    noteScroll);
  const main = h('div', { class: 'study-main' }, content, notePane);
  const aiBtn = h('button', { class: 'btn small ai', text: '🤖 AI·질문', onclick: () => openSide('ai') });
  const talkBtn = h('button', { class: 'btn small', text: '💬 토론', onclick: () => openSide('talk') });
  const top = h('div', { class: 'study-top' },
    h('button', { class: 'btn small', text: '☰ 목차', onclick: () => outline.classList.toggle('open') }),
    crumbs, h('span', { class: 'grow' }), pos, aiBtn, talkBtn,
    h('button', { class: 'btn small', title: '노트 숨기기/보이기', text: '📝', onclick: () => main.classList.toggle('no-note') }));
  const prevBtn = h('button', { class: 'btn', text: '◀ 이전', onclick: () => move(-1) });
  const nextBtn = h('button', { class: 'btn primary', text: '다음 ▶', onclick: () => move(1) });
  const bottom = h('div', { class: 'study-bottom' }, prevBtn, h('span', { class: 'grow' }), nextBtn);
  const queueBar = h('div', { class: 'queue-bar', hidden: true });
  el.append(h('div', { class: 'study' }, top, queueBar, main, bottom, outline, side));

  // ----- 오답노트에서 '다시 풀기' 로 들어온 경우: 오답을 차례로 (다른 문제집으로도 넘어감) -----
  const queue = () => { try { return JSON.parse(sessionStorage.getItem('pulgo.queue') || 'null'); } catch { return null; } };
  const queuePos = () => { const qq = queue(); return qq ? qq.list.findIndex((x) => x.w === wb.id && x.i === item.id) : -1; };
  function nextInQueue() {
    const qq = queue();
    const k = queuePos();
    const nx = qq?.list[k + 1];
    if (!nx) { sessionStorage.removeItem('pulgo.queue'); toast('오답을 다 풀었어요! 👏'); go('#/wrong'); return; }
    if (nx.w === wb.id) { const j = flat.findIndex((x) => x.id === nx.i); if (j >= 0) { saveNote.flush(); idx = j; render(); return; } }
    go(`#/s/${nx.w}/${nx.i}`);
  }
  function renderQueue() {
    const qq = queue();
    const k = queuePos();
    queueBar.hidden = k < 0;
    if (k < 0) return;
    clear(queueBar).append(h('span', { text: `📕 ${qq.label || '오답 다시 풀기'} ${k + 1} / ${qq.list.length}` }), h('span', { class: 'grow' }),
      h('button', { class: 'btn small', text: '그만하기', onclick: () => { sessionStorage.removeItem('pulgo.queue'); go('#/wrong'); } }),
      h('button', { class: 'btn small primary', text: k + 1 < qq.list.length ? '다음 오답 ▶' : '끝내기 ✓', onclick: nextInQueue }));
  }
  cleanups.push(() => ink.destroy());

  // ----- 영어·국어: 단어 뜻·해석·읽어 주기 -----
  let curLang = null;
  let dictOn = localStorage.getItem('pulgo.dict') === '1';
  let rate = Number(localStorage.getItem('pulgo.rate') || 1);
  cleanups.push(attachLookup(content, { lang: () => curLang, isOn: () => dictOn }));
  cleanups.push(() => { stopReading(); stopSpeaking(); stopListening(); });

  // ----- 노트 저장 -----
  let noteItemId = null;
  const saveNote = debounce(async () => {
    if (!noteItemId) return;
    const id = noteItemId;
    try { await put(`/api/items/${id}/note`, { strokes: ink.data(), image: ink.toPNG(900) }); } catch (e) { console.warn('노트 저장 실패', e); }
  }, 1500);
  cleanups.push(() => saveNote.flush());

  async function loadNote() {
    saveNote.flush();
    noteItemId = null;
    ink.load([]);
    try {
      const n = await get(`/api/items/${item.id}/note`);
      if (flat[idx].id !== item.id) return;
      ink.load(n.strokes);
    } catch { /* 빈 노트 */ }
    noteItemId = item.id;
  }

  // ----- 위치 동기화 -----
  const syncPos = debounce(() => put('/api/position', { itemId: item.id, device: deviceName(), clientId: session.clientId }).catch(() => {}), 400);

  // ----- 그리기 -----
  let player = null; // 받아쓰기 불러 주기
  // 받아쓰기 칸 공책 (칸 크기는 기기마다 기억)
  let paperP = null;
  const applyPaper = () => { paperP = makePaper(item.dictation, () => player?.cur ?? -1, getCell()); ink.setPaper(paperP.paper, paperP.height); };
  // 지금 부르는 번호의 칸 줄이 보이게 노트를 스크롤
  const scrollToRow = (i) => {
    const row = paperP?.layout.rows[i];
    const sc = row && ink._scroller();
    if (!sc) return;
    const canvasTop = ink.canvas.getBoundingClientRect().top - sc.getBoundingClientRect().top + sc.scrollTop;
    const top = canvasTop + (row.y - 30) * ink.scale;
    const bottom = canvasTop + (row.y + row.h + 30) * ink.scale;
    if (top < sc.scrollTop || bottom > sc.scrollTop + sc.clientHeight) sc.scrollTo({ top: Math.max(0, top - 10), behavior: 'smooth' });
  };
  let autoWide = false;
  cleanups.push(() => player?.stop());
  function render() {
    item = flat[idx];
    selected = null;
    solution = null;
    hintN = 0;
    openedAt = Date.now();
    history.replaceState(null, '', `#/s/${wb.id}/${item.id}`);
    clear(crumbs).append(
      h('a', { href: `#/w/${wb.id}`, text: wb.title }), h('span', { text: ' › ' }), h('span', { text: item.unit.title }));
    pos.textContent = `${idx + 1} / ${flat.length}`;
    prevBtn.disabled = idx === 0;
    nextBtn.disabled = idx === flat.length - 1;
    // 받아쓰기: 오른쪽 노트가 칸 공책이 되고 넓어진다
    player?.stop();
    player = null;
    if (item.type === 'dictation') {
      applyPaper();
      if (!main.classList.contains('note-wide')) { main.classList.add('note-wide'); autoWide = true; }
      main.classList.remove('no-note');
    } else {
      ink.setPaper(null);
      if (autoWide) { main.classList.remove('note-wide'); autoWide = false; }
    }
    renderContent();
    renderQueue();
    renderOutline();
    if (side.classList.contains('open')) renderSide();
    loadNote();
    syncPos();
  }

  // 이 항목의 언어: 문제집 과목이 영어·국어이거나, 듣기·읽기 문제이거나, 본문이 영어 위주면
  function langOf(it) {
    const g = subjectGroup(wb.subject);
    if (g === '영어') return 'en';
    if (g === '국어') return 'ko';
    if (it.listen) return it.listen.lang;
    if (it.speak) return it.speak.lang;
    const t = `${it.body} ${(it.choices || []).join(' ')}`.replace(/\$[^$]*\$/g, '');
    const en = (t.match(/[A-Za-z]/g) || []).length;
    const ko = (t.match(/[가-힣]/g) || []).length;
    return en > 40 && en > ko * 1.5 ? 'en' : null;
  }

  function langTools(bodyEl) {
    const roots = () => [bodyEl, ...content.querySelectorAll('.choices, .listen-script')];
    const dictBtn = h('button', { class: `btn small ${dictOn ? 'on' : ''}`, title: '단어를 누르면 뜻이 나와요', text: dictOn ? '📖 단어 뜻 켜짐' : '📖 단어 뜻', onclick: () => {
      dictOn = !dictOn; localStorage.setItem('pulgo.dict', dictOn ? '1' : '0');
      dictBtn.classList.toggle('on', dictOn); dictBtn.textContent = dictOn ? '📖 단어 뜻 켜짐' : '📖 단어 뜻';
      tip.hidden = !dictOn;
      if (!dictOn) closePopup();
    } });
    const tip = h('span', { class: 'muted small', hidden: !dictOn, text: item.type === 'choice' ? '단어를 누르면 뜻이 나와요 (보기를 고를 때는 끄세요)' : '단어를 누르면 뜻이 나와요' });
    const readBtn = h('button', { class: 'btn small', text: '🔊 읽어 주기', onclick: () => readAloud(roots(), { lang: curLang, rate, onState: (on) => { readBtn.textContent = on ? '⏹ 그만 읽기' : '🔊 읽어 주기'; } }) });
    const speed = h('select', { class: 'small-select', title: '읽는 빠르기', onchange: () => { rate = Number(speed.value); localStorage.setItem('pulgo.rate', speed.value); } },
      [['0.7', '천천히'], ['0.85', '조금 천천히'], ['1', '보통'], ['1.15', '빠르게']].map(([v, l]) => h('option', { value: v, text: l, selected: Number(v) === rate })));
    const trBtn = curLang === 'en' ? h('button', { class: 'btn small', text: '🌐 해석', onclick: async () => {
      trBtn.disabled = true;
      const on = await toggleTranslation(roots());
      trBtn.disabled = false;
      trBtn.textContent = on ? '🌐 해석 숨기기' : '🌐 해석';
    } }) : null;
    return h('div', { class: 'lang-tools no-lookup' }, dictBtn, trBtn, readBtn, speed, tip);
  }

  // 듣기: 대본을 읽어 준다. plays 번까지 (제출하거나 정답을 보면 더 들을 수 있다)
  function listenCard(L = item.listen) {
    let played = 0;
    let stopped = false;
    let playing = false;
    const lines = parseScript(L.script);
    const status = h('span', { class: 'muted small' });
    const btn = h('button', { class: 'btn primary', onclick: () => toggle() });
    const audio = L.audio ? h('audio', { src: L.audio, preload: 'auto' }) : null;
    const unlimited = () => !L.plays || item.kind !== 'problem' || solution;
    const draw = () => {
      btn.textContent = playing ? '⏹ 멈추기' : played ? '🔁 다시 듣기' : '▶ 듣기';
      btn.disabled = !playing && !unlimited() && played >= L.plays;
      status.textContent = unlimited() ? (played ? `${played}번 들었어요` : '') : `${Math.min(played, L.plays)} / ${L.plays}번 들었어요${played >= L.plays ? ' · 더 들으려면 먼저 답을 내세요' : ''}`;
    };
    async function toggle() {
      if (playing) { stopped = true; stopSpeaking(); audio?.pause(); playing = false; draw(); return; }
      stopReading();
      playing = true; stopped = false; played++; draw();
      try {
        if (audio) { audio.currentTime = 0; audio.playbackRate = rate; await audio.play(); await new Promise((r) => { audio.onended = r; audio.onpause = r; }); } else await playScript(L.script, { lang: L.lang, rate, isStopped: () => stopped, onLine: (i) => { status.textContent = i >= 0 ? `🔊 ${i + 1} / ${lines.length}` : ''; } });
      } catch (e) { toast(e.message, { kind: 'error' }); }
      playing = false; draw();
    }
    if (L === item.listen) cardRedraw = draw;
    draw();
    return h('div', { class: 'listen-card no-lookup' },
      h('div', { class: 'listen-head' }, h('span', { class: 'listen-icon', text: '🎧' }), h('strong', { text: item.kind === 'problem' ? '잘 듣고 답하세요' : '들어 보세요' }),
        L.plays && item.kind === 'problem' ? h('span', { class: 'muted small', text: `(${L.plays}번까지 들을 수 있어요)` }) : null),
      h('div', { class: 'row' }, btn, status), audio);
  }
  let cardRedraw = null;
  // 대본 (개념은 바로, 문제는 제출한 뒤에)
  function scriptEl() {
    const lines = parseScript(item.listen.script);
    return h('div', { class: 'listen-script' }, h('strong', { class: 'small', text: '📜 대본' }),
      ...lines.map((l) => h('p', {}, l.who ? h('b', { text: `${l.who}: ` }) : null, l.text)));
  }

  function renderContent() {
    clear(content);
    stopReading(); stopSpeaking(); closePopup();
    curLang = langOf(item);
    content.dataset.lang = curLang || '';
    const st = wb.stats[item.id];
    const badge = item.kind === 'concept' ? h('span', { class: 'badge concept', text: '개념' })
      : item.kind === 'passage' ? h('span', { class: 'badge concept', text: '📄 지문' })
      : h('span', { class: 'badge problem', text: TYPE_LABEL[item.type] || '문제' });
    const pa = passageOf(item);
    const group = pa ? passageGroup(pa) : [];
    const groupPos = pa ? h('span', { class: 'badge passage-pos', text: `지문 문제 ${group.findIndex((x) => x.id === item.id) + 1} / ${group.length}` }) : null;
    const sec = SEC_LABEL[item.section] ? h('span', { class: `badge ${item.section}`, text: SEC_LABEL[item.section] }) : null;
    let testPos = null;
    if (item.section === 'test') {
      const tests = item.unit.items.filter((x) => x.section === 'test');
      testPos = h('span', { class: 'muted', text: ` ${tests.findIndex((x) => x.id === item.id) + 1} / ${tests.length}` });
    }
    content.append(
      h('div', { class: 'item-head' }, badge, sec, testPos, groupPos, item.personal ? h('span', { class: 'badge extra', text: '나만 보는 문제' }) : null,
        item.author === 'ai' ? h('span', { class: 'badge ai', text: '🤖 AI 출제' }) : null,
        st ? h('span', { class: 'muted small', text: ` ${statusIcon(st)} ${st.tries}번 풀었음` }) : null),
      h('h1', { class: 'item-title', text: item.title }));
    const bodyEl = mdEl(item.body, 'md item-body');
    cardRedraw = null;
    if (curLang) content.append(langTools(bodyEl));
    if (item.listen) content.append(listenCard());
    if (pa) content.append(passageBox(pa));
    const ref = origRef();
    if (ref) content.append(ref);
    content.append(bodyEl);
    if (item.listen && item.kind !== 'problem' && item.listen.script) content.append(scriptEl());

    if (item.kind === 'problem') content.append(answerArea());
    else if (item.kind === 'passage') {
      const qs = passageGroup(item);
      content.append(h('div', { class: 'concept-actions' },
        qs.length ? h('p', { class: 'muted', text: `이 지문을 읽고 ${qs.length}문제를 풀어요. 문제마다 위에 지문이 함께 나와요.` }) : null,
        h('button', { class: 'btn primary', text: qs.length ? '지문을 읽었어요 → 문제 풀기' : '다음', onclick: () => move(1) })));
    } else {
      content.append(h('div', { class: 'concept-actions' },
        h('button', { class: 'btn', text: '🤖 이 개념이 잘 이해가 안 돼요', onclick: () => { openSide('ai'); quickAsk('이 개념이 무슨 뜻인지 쉽게 설명해 주세요. 예시도 들어 주세요.'); } }),
        h('button', { class: 'btn primary', text: '이해했어요 → 다음', onclick: () => move(1) })));
    }
    content.scrollTop = 0;
  }

  // 지문 하나에 문제 여러 개: 문제의 지문, 지문의 문제들
  function passageOf(x) { return x?.passageId ? flat.find((y) => y.id === x.passageId) || null : null; }
  function passageGroup(pa) { return flat.filter((y) => y.passageId === pa.id); }
  function withPassage(x) { const pa = passageOf(x); return pa ? { ...x, passage: { title: pa.title, body: pa.body, listen: pa.listen } } : x; }
  function passageBox(pa) {
    const k = flat.findIndex((y) => y.id === pa.id);
    return h('details', { class: 'passage-box', open: true },
      h('summary', {}, `📄 ${pa.title || '지문'}`),
      pa.listen ? listenCard(pa.listen) : null,
      mdEl(pa.body || '', 'md item-body'),
      k >= 0 ? h('button', { class: 'btn small', text: '지문만 크게 보기', onclick: () => { idx = k; render(); } }) : null);
  }

  // 비슷한 문제: 원래 문제와 바로 앞 문제의 지문을 펼쳐 볼 수 있게 ("앞의 시" 처럼 다른 문제를 가리키는 경우)
  function origRef() {
    if (!item.similarTo) return null;
    const refers = /앞의|앞 문제|위의|위 글|위 시|위 지문|원래 문제|원문제/.test(item.body || '');
    const o = flat.find((x) => x.id === item.similarTo);
    const p = idx > 0 && flat[idx - 1].kind === 'problem' && flat[idx - 1].id !== o?.id ? flat[idx - 1] : null;
    const card = (x, label, open) => h('details', { class: 'orig-ref', open },
      h('summary', {}, `📄 ${label} 보기`, h('span', { class: 'muted small', text: ` — ${x.title || ''}` })),
      mdEl(x.body || '', 'md item-body'),
      x.choices?.length ? h('ol', { class: 'orig-choices' }, x.choices.map((c) => h('li', {}, h('span', { html: mdInline(c) })))) : null,
      h('button', { class: 'btn small', text: `${label}로 가기`, onclick: () => { const k = flat.findIndex((y) => y.id === x.id); if (k >= 0) { idx = k; render(); } } }));
    const op = passageOf(o);
    const cards = [op ? card(op, '원래 문제의 지문', refers) : null, o ? card(o, '원래 문제', refers && !p && !op) : null, p ? card(p, '앞 문제', refers && !op) : null].filter(Boolean);
    return cards.length ? h('div', { class: 'orig-refs' }, cards) : null;
  }

  function answerArea() {
    const box = h('div', { class: 'answer-area' });
    let lastSubmit = null;
    const result = h('div', { class: 'result' });
    let input;
    if (item.type === 'choice') {
      input = h('div', { class: 'choices' }, item.choices.map((c, i) => {
        const b = h('button', { class: 'choice', onclick: () => {
          selected = String(i + 1);
          input.querySelectorAll('.choice').forEach((x) => x.classList.toggle('on', x === b));
        } }, h('span', { class: 'num', text: '①②③④⑤⑥⑦⑧⑨⑩'[i] }), h('span', { class: 'ctext', html: mdInline(c) }));
        return b;
      }));
    } else if (item.type === 'speak') {
      input = speakInput();
    } else if (item.type === 'dictation') {
      input = dictationInput();
    } else if (item.type === 'short') {
      input = h('input', { class: 'short-input', placeholder: '답을 쓰세요', autocomplete: 'off', onkeydown: (e) => { if (e.key === 'Enter') submit(); } });
    } else {
      input = h('textarea', { class: 'essay-input', rows: item.type === 'essay' ? 8 : 4, placeholder: item.type === 'essay' ? '여기에 타자로 쓰거나, 오른쪽 노트에 S펜으로 쓰세요. 둘 다 함께 채점돼요' : '풀이와 답을 쓰세요 (노트에 쓴 풀이도 함께 저장됩니다)' });
    }
    // 서술형·논술: 배점과 채점 기준
    const essayInfo = item.type === 'essay' ? h('div', { class: 'essay-info' },
      h('strong', { text: `📝 배점 ${item.maxScore || 10}점` }), h('span', { class: 'muted small', text: ' · 제출하면 AI 가 채점해요' }),
      item.rubric ? h('details', {}, h('summary', { text: '채점 기준 보기' }), mdEl(item.rubric)) : null) : null;
    const history = AI_GRADED.includes(item.type) ? gradeHistory() : null;
    const hintBox = h('div', { class: 'hints' });
    const submitBtn = h('button', { class: 'btn primary big', text: item.type === 'dictation' ? '✅ 다 썼어요 · 제출' : '제출', onclick: () => submit() });
    box.append(essayInfo || '', input, history || '',
      h('div', { class: 'answer-actions' }, item.type === 'speak' ? null : submitBtn,
        item.hintCount ? h('button', { class: 'btn', text: `💡 힌트 (${item.hintCount})`, onclick: (e) => showHint(e.target) }) : null,
        h('button', { class: 'btn', text: item.type === 'essay' ? '모범 답안 보기' : '정답 보기', onclick: () => reveal() }),
        h('button', { class: 'btn', text: '✨ 비슷한 문제', onclick: () => similarDialog() }),
        h('button', { class: 'btn', text: '📤 문제 공유', onclick: () => shareItem() })),
      hintBox, result);

    async function showHint(btn) {
      if (hintN >= item.hintCount) return;
      const r = await get(`/api/items/${item.id}/hint?n=${hintN}`);
      hintBox.append(h('div', { class: 'hint' }, h('strong', { text: `힌트 ${hintN + 1}` }), mdEl(r.hint || '')));
      hintN++;
      btn.textContent = hintN >= item.hintCount ? '💡 힌트 끝' : `💡 힌트 (${hintN}/${item.hintCount})`;
    }

    // 받아쓰기: 문장을 번호와 함께 불러 준다. 학생은 오른쪽 칸 공책에 쓴다
    function dictationInput() {
      const D = item.dictation || { sentences: [] };
      const wrap = h('div', { class: 'dict-box no-lookup' });
      if (!D.sentences.length) { wrap.append(h('p', { class: 'muted', text: '아직 받아쓰기 문장이 없습니다. 편집에서 문장을 넣어 주세요.' })); return wrap; }
      const status = h('div', { class: 'dict-status' });
      const nums = h('div', { class: 'dict-nums' });
      const playBtn = h('button', { class: 'btn primary big' });
      const againBtn = h('button', { class: 'btn', text: '🔁 다시 듣기', onclick: () => player.again() });
      const restartBtn = h('button', { class: 'btn', text: '🔄 처음부터 다시', onclick: restart });
      const speed = h('select', { onchange: (e) => player.setRate(Number(e.target.value)) },
        [['0.7', '🐢 천천히'], ['0.85', '보통'], ['1', '🐇 빠르게']].map(([v, l]) => h('option', { value: v, text: l })));
      // 칸 크기: 바꾸면 칸 위치가 달라져서, 이미 쓴 글씨가 있으면 지우고 바꾼다
      const cellSel = h('select', { onchange: async (e) => {
        const v = Number(e.target.value);
        if (!ink.isEmpty() && !(await confirmBox('칸 크기 바꾸기', '칸 크기를 바꾸면 이미 쓴 글씨와 칸이 어긋나요. 쓴 글씨를 지우고 칸 크기를 바꿀까요?', '지우고 바꾸기'))) { e.target.value = String(getCell()); return; }
        if (!ink.isEmpty()) { ink.clear(); saveNote(); }
        setCell(v);
        applyPaper();
      } }, CELL_SIZES.map(([v, l]) => h('option', { value: String(v), text: l })));
      cellSel.value = String(getCell());
      player = new DictationPlayer(D, { onState: draw, onError: (e) => toast(e.message || '읽어 주기를 할 수 없어요', { kind: 'error', ms: 9000 }) });
      speed.value = String(player.rate);
      let shownRow = -1;
      function draw() {
        const p = player;
        const last = p.cur >= p.n - 1;
        playBtn.textContent = p.playing ? '⏸ 멈추기' : p.cur < 0 ? '▶ 받아쓰기 시작' : last ? '✅ 다 불렀어요' : `✍️ 다 썼어요 · ${p.cur + 2}번 듣기`;
        playBtn.disabled = !p.playing && p.cur >= 0 && last;
        againBtn.disabled = p.cur < 0;
        restartBtn.disabled = p.cur < 0;
        status.textContent = p.cur < 0 ? `문장 ${p.n}개를 하나씩 ${p.repeat}번씩 불러 줘요. 잘 듣고 오른쪽 칸에 번호에 맞춰 쓰세요.`
          : p.playing ? `🔊 ${p.cur + 1}번 / ${p.n}${p.time ? ` · ${p.time}/${p.repeat}번째 읽는 중` : ''}`
            : last ? '다 불렀어요! 다시 확인하고 제출하세요.' : `✍️ ${p.cur + 1}번을 다 쓰면 아래 버튼을 눌러 ${p.cur + 2}번을 들어요.`;
        nums.querySelectorAll('button').forEach((b, i) => b.classList.toggle('on', i === p.cur));
        ink.redraw(); // 지금 문장 줄 표시
        if (p.cur >= 0 && p.cur !== shownRow) { shownRow = p.cur; scrollToRow(p.cur); }
      }
      playBtn.onclick = () => {
        if (player.playing) player.stop();
        else if (player.cur < 0) player.play(0);
        else player.next();
      };
      // 처음부터 다시: 쓴 글씨를 지울지 고른다
      async function restart() {
        let wipe = false;
        if (!ink.isEmpty()) {
          const pick = await new Promise((res) => {
            let done = false;
            modal('처음부터 다시', h('p', { text: '1번부터 다시 불러 줄게요. 지금까지 쓴 글씨는 어떻게 할까요?' }), [
              { label: '취소', onClick: () => { done = true; res(null); } },
              { label: '글씨는 두기', onClick: () => { done = true; res('keep'); } },
              { label: '지우고 다시', kind: 'primary', onClick: () => { done = true; res('wipe'); } },
            ], { onClose: () => { if (!done) res(null); } });
          });
          if (!pick) return;
          wipe = pick === 'wipe';
        }
        if (wipe) { ink.clear(); saveNote(); }
        player.reset();
        shownRow = -1;
        player.play(0);
      }
      nums.append(...D.sentences.map((_, i) => h('button', { class: 'dict-num', text: String(i + 1), title: `${i + 1}번 다시 듣기`, onclick: () => player.again(i) })));
      wrap.append(status, h('div', { class: 'row wrap' }, playBtn, againBtn, restartBtn),
        h('div', { class: 'dict-nums-box' }, h('div', { class: 'dict-nums-label', text: '🔢 번호를 누르면 그 문장만 다시 들어요' }), nums),
        h('div', { class: 'row wrap dict-opts' }, h('label', {}, '빠르기 ', speed), h('label', {}, '✏️ 칸 크기 ', cellSel)),
        // 탭에 쓰기 어려우면 공책에 쓰고 사진으로 제출
        h('div', { class: 'dict-photo' },
          h('button', { class: 'btn', text: '📷 종이에 쓴 것 사진으로 제출', onclick: () => photoSubmit() }),
          h('span', { class: 'muted small', text: '탭에 쓰기 어려우면 공책에 번호를 붙여 받아쓰고, 사진을 찍어 올리세요. AI 가 사진을 보고 채점해요.' })));
      draw();
      // 세로 화면처럼 위쪽 칸이 낮으면 번호 버튼까지 보이게 받아쓰기 상자로 내려 준다
      requestAnimationFrame(() => {
        const top = wrap.getBoundingClientRect().top - content.getBoundingClientRect().top + content.scrollTop;
        const bottom = top + wrap.offsetHeight;
        if (bottom > content.scrollTop + content.clientHeight) content.scrollTop = Math.max(0, Math.min(top - 8, bottom - content.clientHeight + 8));
      });
      return wrap;
    }

    // 지난 채점 기록 (반복 연습): 1회 60점 → 2회 80점 …
    function gradeHistory() {
      const el = h('div', { class: 'grade-history' });
      get(`/api/attempts?itemId=${item.id}`).then((r) => {
        const list = r.attempts.filter((a) => a.graded_at).reverse();
        if (!list.length) return;
        el.append(h('span', { class: 'muted small', text: '지난 채점: ' }), ...list.slice(-8).map((a, i) => h('button', {
          class: 'chip', text: `${i + 1}회 ${a.score}점`, title: fmtTime(a.created_at),
          onclick: async () => { const x = await get(`/api/attempts/${a.id}`); if (x.grade) modal(`${i + 1}회 채점 결과`, gradeCard(x.grade, { item })); },
        })));
      }).catch(() => {});
      return el;
    }

    // 제출한 뒤: AI 채점 받기 (내 API 키로 바로 / 고른 AI 에게 커넥터로)
    function gradePanel(attemptId, typed, image) {
      const panel = h('div', { class: 'grade-panel' });
      const out = h('div');
      const retry = h('button', { class: 'btn', text: '🔁 다시 하기', onclick: () => {
        if (item.type === 'dictation') { ink.clear(); saveNote(); player?.reset(); } else input.value = '';
        clear(result); content.scrollTop = 0;
      } });
      // 키를 넣은 API 마다 "바로 채점" 버튼
      const byApi = aiConf.apiList.map((p, i) => h('button', { class: `btn ${i ? '' : 'primary'}`, text: `⚡ 바로 채점 (${API_AIS[p].name} API)`, onclick: async (e) => {
        e.target.disabled = true;
        aiConf.api = p;
        clear(out).append(h('div', { class: 'expl-card waiting' }, h('strong', { text: `⚡ ${API_AIS[p].name} 가 채점하는 중…` })));
        try {
          if (!solution?.answer) solution = await get(`/api/items/${item.id}/solution`).catch(() => solution);
          const g = await gradeWithApi({ p, item: withPassage(item), answerText: solution?.answer, image, typed });
          const r = await post(`/api/attempts/${attemptId}/grade`, g);
          showGrade(r.grade);
        } catch (ex) { clear(out); toast(ex.message, { kind: 'error' }); }
        e.target.disabled = false;
      } }));
      // 쓰는 AI 마다 버튼 하나 (설정에서 여러 AI 를 켰으면 골라서 부탁)
      const seeBy = (k) => AIS[k].caps.connector !== false || (item.type === 'essay' && typed);
      const canSee = aiConf.enabled.some(seeBy);
      const byAi = aiConf.enabled.map((k, i) => h('button', { class: `btn ${byApi.length || i ? '' : 'primary'}`, text: `${AIS[k].icon} ${AIS[k].name} 에게 채점 부탁`, disabled: !seeBy(k), onclick: async () => {
        pickAi(`ai:${k}`);
        try {
          if (aiCan('connector')) await post(`/api/attempts/${attemptId}/grade-request`);
          toast(sendToClaude(connectorPrompt.grade(attemptId, withPassage(item), typed)), { ms: 6000 });
          const back = aiCan('connector') && aiCan('write');
          clear(out).append(h('div', { class: 'expl-card waiting' }, h('strong', { text: back ? `⏳ ${aiName()} 의 채점을 기다리는 중…` : `💬 ${aiName()} 대화창에서 채점 결과를 보세요` }),
            h('p', { class: 'muted small', text: back ? `${aiName()} 대화창에서 보내기를 누르세요. 채점이 끝나면 점수가 이 화면에 나타나요.` : `${aiName()} 는 결과를 풀고로 보내 줄 수 없어서 대화창에 나와요.` })));
          waitingGrade = attemptId;
        } catch (ex) { toast(ex.message, { kind: 'error' }); }
      } }));
      function showGrade(g) {
        waitingGrade = null;
        clear(out).append(gradeCard(g, { item }));
        if (item.type === 'essay' && solution?.answer) out.append(h('details', { class: 'solution' }, h('summary', { text: '모범 답안 보기' }), mdEl(solution.answer)));
        const prev = wb.stats[item.id] || { tries: 0, ever: null };
        if (g.correct !== null && g.correct !== undefined) { wb.stats[item.id] = { ...prev, ever: Math.max(prev.ever ?? -1, g.correct), last: g.correct }; renderOutline(); }
      }
      panel.showGrade = showGrade;
      panel.append(
        h('div', { class: 'verdict essay', text: item.type === 'dictation' ? '✏️ 제출했어요! AI 에게 채점을 받아 보세요' : '✍️ 제출했어요! AI 에게 채점을 받아 보세요' }),
        h('div', { class: 'row wrap' }, byApi, byAi, retry),
        !canSee ? h('p', { class: 'muted small', text: `${aiConf.enabled.map((k) => AIS[k].name).join('·')} 는 풀고 커넥터를 쓸 수 없어 손글씨를 볼 수 없어요. 설정에서 Claude API 키를 넣거나 커넥터가 되는 AI 를 고르세요.` }) : null,
        out);
      return panel;
    }

    // 읽기 문제: 읽을 글(또는 듣고 따라 말하기) + 들어 보기 + 마이크
    function speakInput() {
      const S = item.speak;
      const wrap = h('div', { class: 'speak-box no-lookup' });
      const target = h('div', { class: `speak-target ${S.hide ? 'hidden-text' : ''}` });
      const heard = h('div', { class: 'speak-heard muted' });
      const drawTarget = (res) => {
        clear(target);
        if (S.hide && !res) { target.append(h('span', { text: '🎧 들려주는 문장을 잘 듣고 똑같이 따라 말해 보세요' })); return; }
        // 원래 글의 낱말마다 맞았는지 색으로
        let k = 0;
        for (const tok of S.text.split(/(\s+)/)) {
          if (/^\s+$/.test(tok) || !tok) { target.append(tok); continue; }
          const n = compareWords(tok);
          const ok = res ? res.ok.slice(k, k + n).every(Boolean) : null;
          k += n;
          target.append(h('span', { class: `sp-word ${ok === null || n === 0 ? '' : ok ? 'ok' : 'bad'}`, text: tok, onclick: () => speak(tok.replace(/[^\p{L}\p{N}'’-]/gu, ''), { lang: S.lang, rate }) }));
        }
      };
      const compareWords = (tok) => compare(tok, '').words.length;
      drawTarget(null);
      const hearBtn = h('button', { class: 'btn', text: S.hide ? '🔊 문장 듣기' : '🔊 들어 보기', onclick: () => speak(S.text, { lang: S.lang, rate }) });
      const micBtn = h('button', { class: 'btn primary big', text: '🎤 읽기 시작' });
      let busy = false;
      micBtn.onclick = async () => {
        if (busy) { stopListening(); return; }
        if (!canListen()) { toast(listenUnavailableReason(), { kind: 'error', ms: 6000 }); return; }
        stopReading(); stopSpeaking();
        busy = true; micBtn.textContent = '⏹ 다 읽었어요'; micBtn.classList.add('rec');
        heard.textContent = '듣고 있어요… 소리 내어 읽어 보세요';
        try {
          const r = await listen({ lang: S.lang, onPartial: (t) => { heard.textContent = `🎙 ${t}`; } });
          const cands = [r.text, ...(r.alts || [])].filter(Boolean);
          if (!cands.length) { heard.textContent = '소리를 알아듣지 못했어요. 조금 더 크게, 또박또박 읽어 볼까요?'; return; }
          const best = cands.map((t) => ({ t, c: compare(S.text, t) })).sort((a, b) => b.c.score - a.c.score)[0];
          drawTarget(best.c);
          heard.textContent = `내가 읽은 말: "${best.t}"`;
          input.dataset.said = best.t;
          await submit();
        } catch (e) { heard.textContent = e.message; } finally {
          busy = false; micBtn.textContent = '🎤 다시 읽기'; micBtn.classList.remove('rec');
        }
      };
      wrap.drawTarget = drawTarget;
      wrap.append(target, h('div', { class: 'row wrap' }, micBtn, hearBtn), heard);
      if (!canListen()) wrap.append(h('p', { class: 'muted small', text: listenUnavailableReason() }));
      return wrap;
    }

    // 종이에 쓴 답을 사진으로: 고르기 → 미리 보기(돌리기) → 제출. 긴 변 1600px 흑백 PNG 로 줄여 보낸다
    function photoSubmit() {
      const f = h('input', { type: 'file', accept: 'image/*', capture: 'environment' });
      f.onchange = async () => {
        const file = f.files?.[0];
        if (!file) return;
        let img;
        try { img = await loadImage(file); } catch { toast('사진을 열 수 없어요', { kind: 'error' }); return; }
        let turn = 0;
        const cv = h('canvas', { class: 'photo-preview' });
        const paint = () => {
          const MAX = 1600;
          const k = Math.min(1, MAX / Math.max(img.width, img.height));
          const w = Math.round(img.width * k), hh = Math.round(img.height * k);
          const side = turn % 2 === 1;
          cv.width = side ? hh : w; cv.height = side ? w : hh;
          const g = cv.getContext('2d');
          g.save();
          g.translate(cv.width / 2, cv.height / 2);
          g.rotate((turn * Math.PI) / 2);
          g.filter = 'grayscale(1) contrast(1.2)';
          g.drawImage(img, -w / 2, -hh / 2, w, hh);
          g.restore();
        };
        paint();
        modal('📷 사진으로 제출', h('div', { class: 'photo-box' },
          h('p', { class: 'muted small', text: '글씨가 잘 보이는지 확인하세요. 옆으로 누워 있으면 돌려 주세요.' }), cv), [
          { label: '↻ 돌리기', onClick: () => { turn = (turn + 1) % 4; paint(); return false; } },
          { label: '다시 고르기', onClick: () => { f.value = ''; f.click(); } },
          { label: '이 사진으로 제출', kind: 'primary', onClick: () => { submit({ photo: cv.toDataURL('image/png') }); } },
        ], { wide: true });
      };
      f.click();
    }
    function loadImage(file) {
      return new Promise((ok, no) => {
        const url = URL.createObjectURL(file);
        const im = new Image();
        im.onload = () => { URL.revokeObjectURL(url); ok(im); };
        im.onerror = (e) => { URL.revokeObjectURL(url); no(e); };
        im.src = url;
      });
    }

    async function submit({ photo = null } = {}) {
      const answer = item.type === 'choice' ? selected : item.type === 'speak' ? (input.dataset.said || '') : item.type === 'dictation' ? '' : input.value.trim();
      if (!answer && item.type === 'speak') { toast('🎤 읽기 시작을 누르고 소리 내어 읽어 보세요'); return; }
      if (item.type === 'dictation' && ink.isEmpty() && !photo) { toast('오른쪽 칸에 받아쓴 글씨가 없어요. 종이에 썼다면 📷 사진으로 제출을 누르세요'); return; }
      if (item.type === 'essay' && !answer && ink.isEmpty()) { toast('답을 타자로 쓰거나 오른쪽 노트에 써 주세요'); return; }
      if (!answer && !AI_GRADED.includes(item.type)) { toast(item.type === 'choice' ? '보기를 고르세요' : '답을 쓰세요'); return; }
      if (item.type === 'dictation') player?.stop();
      const image = photo || (AI_GRADED.includes(item.type) && !ink.isEmpty() ? ink.toPNG(1000) : null);
      submitBtn.disabled = true;
      try {
        saveNote.flush();
        const r = await post(`/api/items/${item.id}/attempts`, { answer, strokes: photo ? [] : ink.visible(), durationMs: Date.now() - openedAt, image, photo: !!photo });
        lastSubmit = { attemptId: r.attemptId, typed: answer, image };
        solution = { answer: r.answer, explanation: r.explanation, score: r.score };
        const prev = wb.stats[item.id] || { tries: 0, ever: null };
        wb.stats[item.id] = { tries: prev.tries + 1, ever: Math.max(prev.ever ?? -1, r.correct ?? -1), last: r.correct };
        showResult(r.correct, answer);
        renderOutline();
        bus.emit('study-answer', { itemId: item.id, answer, correct: r.correct });
      } catch (e) { toast(e.message, { kind: 'error' }); }
      submitBtn.disabled = false;
    }

    async function reveal() {
      if (!solution) solution = await get(`/api/items/${item.id}/solution`);
      showResult(undefined);
    }

    function showResult(correct, answer) {
      clear(result);
      // 받아쓰기·서술형: 제출하면 채점 받기 (정답은 채점한 뒤에)
      if (AI_GRADED.includes(item.type) && correct === null && lastSubmit) {
        gradeBox = gradePanel(lastSubmit.attemptId, lastSubmit.typed, lastSubmit.image);
        result.append(gradeBox);
        result.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        return;
      }
      if (item.type === 'dictation') {
        result.append(h('div', { class: 'solution' }, h('strong', { text: '받아쓰기 문장' }),
          h('ol', {}, (item.dictation?.sentences || []).map((x) => h('li', { text: x })))));
        return;
      }
      if (item.type === 'choice') {
        input.querySelectorAll('.choice').forEach((b, i) => {
          b.classList.toggle('right', String(i + 1) === String(solution.answer));
          b.classList.toggle('wrong', correct === 0 && String(i + 1) === answer);
        });
      }
      cardRedraw?.();
      const pct = solution.score !== undefined ? ` (${Math.round(solution.score * 100)}점)` : '';
      if (item.type === 'speak' && answer) input.drawTarget?.(compare(item.speak.text, answer));
      const head = item.type === 'speak' && correct !== undefined ? h('div', { class: `verdict ${correct ? 'ok' : 'no'}`, text: correct ? `⭕ 잘 읽었어요!${pct}` : `❌ 조금 더 또박또박 읽어 볼까요?${pct} 빨간 낱말을 눌러 들어 보세요` })
        : correct === 1 ? h('div', { class: 'verdict ok', text: '⭕ 정답이에요!' })
        : correct === 0 ? h('div', { class: 'verdict no', text: '❌ 아쉬워요. 다시 생각해 볼까요?' })
          : correct === null ? h('div', { class: 'verdict essay', text: '✍️ 제출했어요. 모범 답안과 비교해 보세요' }) : null;
      const ans = item.type === 'choice' ? `${'①②③④⑤⑥⑦⑧⑨⑩'[Number(solution.answer) - 1] || solution.answer}` : String(solution.answer || '').split('|')[0];
      result.append(head || '',
        h('div', { class: 'solution' },
          h('div', {}, h('strong', { text: item.type === 'essay' ? '모범 답안: ' : item.type === 'speak' ? '읽을 글: ' : '정답: ' }), h('span', { html: mdInline(ans) })),
          item.listen?.script ? scriptEl() : null,
          solution.explanation ? h('div', { class: 'expl' }, h('strong', { text: '해설' }), mdEl(solution.explanation)) : null,
          h('div', { class: 'row' },
            correct === 0 ? h('button', { class: 'btn', text: '🤖 왜 틀렸는지 물어보기', onclick: () => { openSide('ai'); quickAsk(`제 답은 "${answer}" 였는데 틀렸어요. 제 풀이(노트)에서 어디가 틀렸는지 알려 주세요.`); } }) : null,
            h('button', { class: 'btn', text: '✨ 비슷한 문제 더 풀기', onclick: () => similarDialog() }),
            correct !== 0 ? h('button', { class: 'btn', text: '📕 오답노트에 넣기', title: '찍어서 맞혔거나 다시 볼 문제', onclick: async (e) => {
              await put(`/api/wrongnote/${item.id}`, { added: true }); e.target.disabled = true; e.target.textContent = '📕 오답노트에 넣었어요';
            } }) : null,
            queuePos() >= 0 ? h('button', { class: 'btn primary', text: '다음 오답 ▶', onclick: nextInQueue })
              : h('button', { class: 'btn primary', text: '다음 ▶', onclick: () => move(1) }))),
        correct === 0 ? h('p', { class: 'muted small' }, '📕 이 문제는 ', h('a', { href: '#/wrong', text: '오답노트' }), '에 담겼어요. 다시 풀어 맞히면 해결한 문제로 옮겨져요.') : null);
      result.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
    return box;
  }

  function renderOutline() {
    clear(outline);
    outline.append(h('div', { class: 'drawer-head' }, h('strong', { text: wb.title }), h('button', { class: 'icon-btn', text: '✕', onclick: () => outline.classList.remove('open') })));
    const list = h('div', { class: 'outline' });
    for (const u of wb.units) {
      const tests = u.items.filter((x) => x.section === 'test');
      const done = tests.filter((x) => wb.stats[x.id]?.last === 1).length;
      list.append(h('div', { class: 'ol-unit' }, h('span', { text: u.title }), tests.length ? h('span', { class: 'muted small', text: `종합 ${done}/${tests.length}` }) : null));
      flat.forEach((it, k) => {
        if (it.unit.id !== u.id) return;
        list.append(h('button', { class: `ol-item ${k === idx ? 'on' : ''} ${it.passageId ? 'in-passage' : ''}`, onclick: () => { idx = k; render(); outline.classList.remove('open'); } },
          h('span', { text: itemIcon(it) }), h('span', { class: 'grow', text: it.title || '(제목 없음)' }),
          h('span', { text: statusIcon(wb.stats[it.id]) }), wb.comments[it.id] ? h('span', { class: 'muted small', text: `💬${wb.comments[it.id]}` }) : null));
      });
    }
    outline.append(list);
  }

  function move(d) {
    const k = idx + d;
    if (k < 0 || k >= flat.length) return;
    saveNote.flush();
    idx = k;
    render();
  }

  // ----- 옆 서랍: AI·질문 / 토론 -----
  function openSide(tab) {
    sideTab = tab;
    side.classList.add('open');
    renderSide();
  }

  function renderSide() {
    clear(tabs).append(
      h('button', { class: `tab ${sideTab === 'ai' ? 'on' : ''}`, text: '🤖 AI·질문', onclick: () => openSide('ai') }),
      h('button', { class: `tab ${sideTab === 'talk' ? 'on' : ''}`, text: '💬 학습토론', onclick: () => openSide('talk') }));
    clear(sideBody);
    if (sideTab === 'ai') renderAi(); else renderTalk();
  }

  let askInput;
  let gradeBox = null; // 지금 보이는 채점 패널
  let waitingGrade = null; // 커넥터 AI 채점을 기다리는 제출 번호
  let target;
  const explList = h('div', { class: 'expl-list' });
  async function renderAi() {
    askInput = h('textarea', { rows: 3, placeholder: '무엇이 궁금한지 써 보세요 (예: 둘째 줄이 왜 이렇게 되는지 모르겠어요)' });
    target = h('select', { class: 'target' },
      aiOptions({ selected: !aiConf.hasKey }),
      apiOptions({ label: (a) => `⚡ ${a.name} API (내 키로 바로 답)` }));
    const friends = await loadFriends();
    const people = friends.sort((a, b) => (b.role === 'teacher') - (a.role === 'teacher'));
    if (people.length) target.append(h('optgroup', { label: '선생님·친구에게' }, people.map((f) => h('option', { value: `u:${f.username}`, text: `${f.role === 'teacher' ? '👩‍🏫' : '🙂'} ${f.name}` }))));
    const withNote = h('input', { type: 'checkbox', checked: true });
    const chips = ['이 개념이 뭔지 모르겠어요', '이 문제 어떻게 풀어요?', '제 풀이 어디가 틀렸어요?', '힌트만 살짝 주세요'];
    sideBody.append(
      h('div', { class: 'ask-box' },
        h('div', { class: 'chips' }, chips.map((c) => h('button', { class: 'chip', text: c, onclick: () => { askInput.value = c; } }))),
        askInput,
        h('div', { class: 'row' }, target, h('label', { class: 'tool-check' }, withNote, '노트 함께')),
        h('button', { class: 'btn primary', text: '질문하기', onclick: () => doAsk(askInput.value, target.value, withNote.checked) }),
        h('p', { class: 'muted small', text: aiConf.hasKey ? '' : `${aiName()} 등 AI 에 풀고를 연결해 두면, AI 가 이 문제와 노트를 보고 설명을 이 화면으로 보내 줍니다. (설정 → AI 연결)` })),
      h('h3', { text: '설명' }), explList);
    loadExpl();
  }

  async function loadExpl() {
    clear(explList).append(h('p', { class: 'muted', text: '불러오는 중…' }));
    const r = await get(`/api/explanations?itemId=${item.id}`);
    clear(explList);
    if (!r.explanations.length) explList.append(h('p', { class: 'muted', text: '아직 받은 설명이 없습니다.' }));
    for (const e of r.explanations) { seenExpl.add(e.id); explList.append(explCard(e)); }
  }

  function explCard(e, fresh) {
    const who = e.source === 'claude' ? `🤖 ${e.author || 'AI'} (커넥터)` : e.source === 'api' ? `⚡ ${e.author || 'AI'}` : `👩‍🏫 ${e.author}`;
    return h('div', { class: `expl-card ${fresh ? 'fresh' : ''}`, 'data-eid': String(e.id) },
      h('div', { class: 'expl-meta' }, h('strong', { text: who }), h('span', { class: 'muted small', text: fmtTime(e.createdAt) }),
        h('button', { class: 'icon-btn small', title: '지우기', text: '🗑', onclick: async (ev) => { await del(`/api/explanations/${e.id}`); ev.target.closest('.expl-card').remove(); } })),
      e.question ? h('div', { class: 'expl-q', text: `Q. ${e.question}` }) : null,
      mdEl(e.text),
      e.solution ? h('button', { class: 'btn small', text: '✍️ 풀이 노트 보기', onclick: () => openSolution(e.solution) }) : null);
  }

  function quickAsk(text) {
    const t = () => { if (askInput) { askInput.value = text; } };
    setTimeout(t, 50);
  }

  let waiting = null;
  let waitQid = null; // 커넥터 AI 의 설명을 기다리는 질문 번호
  const seenExpl = new Set();
  async function doAsk(text, to, withNote) {
    text = (text || '').trim() || '이 문제를 어떻게 푸는지 모르겠어요.';
    const image = withNote ? ink.toPNG(900) : null;
    const apiP = pickApi(to);
    if (apiP) {
      const card = h('div', { class: 'expl-card fresh' }, h('div', { class: 'expl-meta' }, h('strong', { text: `⚡ ${API_AIS[apiP].name} 가 쓰는 중…` })), h('div', { class: 'md' }));
      explList.prepend(card);
      const out = card.querySelector('.md');
      try {
        if (item.kind === 'problem' && !solution) solution = await get(`/api/items/${item.id}/solution`).catch(() => null);
        const attempts = item.kind === 'problem' ? (await get(`/api/attempts?itemId=${item.id}`)).attempts : [];
        const r = await explainWithApi({ p: apiP, item: withPassage(item), question: text, noteImage: image, attempts, solution, onText: (t) => { out.innerHTML = md(t); } });
        const saved = await post('/api/explanations', { itemId: item.id, question: text, text: r.text, author: r.model, clientId: session.clientId });
        card.replaceWith(explCard(saved.explanation, true));
      } catch (e) {
        card.remove();
        toast(e.message, { kind: 'error' });
      }
      return;
    }
    try {
      const r = await post('/api/questions', { itemId: item.id, text, to: to.startsWith('u:') ? to.slice(2) : 'ai', image });
      if (to.startsWith('u:')) {
        toast('질문을 보냈습니다. 답이 오면 이 화면에 나타납니다');
      } else {
        pickAi(to); // 고른 AI 로 보내고, 다음에도 먼저 고른다
        waitQid = r.question.id;
        const msg = sendToClaude(connectorPrompt.question(r.question.id, text, withPassage(item)));
        toast(msg, { ms: 6000 });
        waiting?.remove();
        const back = aiCan('connector') && aiCan('write'); // 설명이 이 화면으로 오는지
        waiting = h('div', { class: 'expl-card waiting' }, h('strong', { text: back ? `⏳ ${aiName()} 의 설명을 기다리는 중…` : `💬 ${aiName()} 대화창에서 설명을 보세요` }),
          h('p', { class: 'muted small', text: back ? `${aiName()} 대화창에서 보내기를 누르세요. ${aiName()} 가 풀고 커넥터로 이 문제를 읽고 설명을 이 화면으로 보냅니다.`
            : `${aiName()} 는 설명을 풀고로 보내 줄 수 없어서, 설명은 ${aiName()} 대화창에 나옵니다.` }));
        explList.prepend(waiting);
      }
      askInput.value = '';
    } catch (e) { toast(e.message, { kind: 'error' }); }
  }

  async function renderTalk() {
    const list = h('div', { class: 'comments' }, h('p', { class: 'muted', text: '불러오는 중…' }));
    const input = h('textarea', { rows: 2, placeholder: '이 문제·개념에 대해 생각을 나눠 보세요' });
    sideBody.append(list, h('div', { class: 'ask-box' }, input, h('div', { class: 'row' },
      h('button', { class: 'btn primary', text: '글 남기기', onclick: async () => {
        if (!input.value.trim()) return;
        await post(`/api/workbooks/${wb.id}/comments`, { itemId: item.id, text: input.value });
        input.value = '';
        wb.comments[item.id] = (wb.comments[item.id] || 0) + 1;
        load();
      } }),
      item.kind === 'problem' ? h('button', { class: 'btn', text: '📤 이 문제 공유', onclick: () => shareItem() }) : '')));
    async function load() {
      const r = await get(`/api/workbooks/${wb.id}/comments?itemId=${item.id}`);
      clear(list);
      if (!r.comments.length) list.append(h('p', { class: 'muted', text: '아직 글이 없습니다. 첫 글을 남겨 보세요.' }));
      for (const c of r.comments) list.append(commentEl(c, load));
    }
    load();
  }

  function commentEl(c, reload) {
    return h('div', { class: `comment ${c.parentId ? 'reply' : ''}` },
      h('div', { class: 'expl-meta' }, h('strong', { text: c.name }), h('span', { class: 'muted small', text: fmtTime(c.createdAt) }),
        c.userId === state.me.id || wb.canEdit ? h('button', { class: 'icon-btn small', text: '🗑', onclick: async () => { await del(`/api/comments/${c.id}`); reload(); } }) : null,
        !c.parentId ? h('button', { class: 'icon-btn small', text: '↩ 답글', onclick: async () => {
          const t = prompt('답글');
          if (t) { await post(`/api/workbooks/${wb.id}/comments`, { parentId: c.id, text: t }); reload(); }
        } }) : null),
      mdEl(c.text));
  }

  // 공유 단위는 문제집: 이 문제 하나만 담은 새 문제집을 만들어 고른 사람에게 공유한다
  async function shareItem() {
    const [friends, chats] = await Promise.all([loadFriends(), get('/api/chats').then((r) => r.chats).catch(() => [])]);
    const users = userPicker({ friends });
    const chat = h('select', {}, h('option', { value: '', text: '보내지 않음' }),
      chats.map((c) => h('option', { value: c.id, text: `${c.kind === 'room' ? '👥' : '💬'} ${c.name}` })));
    const title = h('input', { value: `${item.title || '문제'} · ${wb.title}`.slice(0, 120) });
    const msg = h('input', { placeholder: '함께 보낼 말 (선택)' });
    modal('📤 이 문제 공유', h('div', {},
      h('p', { class: 'muted small', text: '이 문제 하나만 담은 새 문제집을 만들어 고른 사람에게 공유해요. (개념은 빼고 문제·정답·해설·힌트만 담겨요)' }),
      h('div', { class: 'field' }, '공유할 사람', users.el),
      h('label', { class: 'field' }, '대화방에도 보내기 (그 방 사람 모두에게 공유)', chat),
      h('label', { class: 'field' }, '새 문제집 이름', title),
      h('label', { class: 'field' }, '메시지', msg)), [
      { label: '취소' },
      { label: '공유하기', kind: 'primary', onClick: async () => {
        try {
          const r = await post(`/api/items/${item.id}/share`, { users: users.usernames, chatId: chat.value || null, title: title.value, text: msg.value });
          toast(`${r.sharedWith.join(', ')} 님에게 공유했어요${r.missing.length ? ` (없는 아이디: ${r.missing.join(', ')})` : ''}`, { action: '열기', onAction: () => go(`#/w/${r.workbook.id}`) });
        } catch (e) { toast(e.message, { kind: 'error' }); return false; }
      } },
    ]);
  }

  // ----- 비슷한 문제 -----
  function similarDialog() {
    const n = h('select', {}, [2, 3, 5].map((v) => h('option', { value: v, text: `${v}개`, selected: v === 3 })));
    const extra = h('input', { placeholder: '예: 조금 더 어렵게, 서술형으로' });
    const how = h('select', {},
      apiOptions({ label: (a) => `⚡ ${a.name} API 로 바로 만들기 (내 키)` }),
      aiOptions({ make: true, selected: !aiConf.hasKey, label: (a) => `🤖 ${a.name} 앱·웹에 부탁하기 (커넥터)` }));
    if (!how.options.length) { toast(`${aiName()} 는 문제를 풀고에 넣을 수 없어요. 설정에서 API 키를 넣거나 AI 연결을 Claude 로 고르세요`, { kind: 'error', ms: 6000 }); return; }
    modal('✨ 비슷한 문제 만들기', h('div', {},
      h('p', { class: 'muted', text: `"${item.title}" 와 비슷한 문제를 만들어 이 문제 바로 다음에 나만 보는 추가문제로 넣습니다. 문제집 자체는 바뀌지 않아요.` }),
      h('label', { class: 'field' }, '개수', n), h('label', { class: 'field' }, '요청 (선택)', extra), h('label', { class: 'field' }, '방법', how)), [
      { label: '취소' },
      { label: '만들기', kind: 'primary', onClick: async (close) => {
        if (pickAi(how.value)) {
          toast(sendToClaude(connectorPrompt.similar(item.id, n.value, extra.value)), { ms: 6000 });
          return;
        }
        const ap = pickApi(how.value);
        close();
        const wait = modal('문제를 만드는 중…', h('p', { text: `${API_AIS[ap].name} 가 비슷한 문제를 만들고 있어요. 잠시만 기다려 주세요.` }), []);
        try {
          if (!solution) solution = await get(`/api/items/${item.id}/solution`).catch(() => null);
          const probs = await makeProblemsWithApi({ p: ap, source: problemText(withPassage(item), { solution }), n: Number(n.value), request: extra.value });
          const r = await post(`/api/units/${item.unit.id}/items/bulk`, { items: probs, similarTo: item.id, author: 'ai' });
          wait.close();
          await reload(r.ids[0]);
          toast(`비슷한 문제 ${r.ids.length}개를 넣었어요`);
        } catch (e) { wait.close(); toast(e.message, { kind: 'error' }); }
        return false;
      } },
    ]);
  }

  async function reload(gotoId) {
    wb = (await get(`/api/workbooks/${wb.id}`)).workbook;
    flat = flatten(wb);
    const k = flat.findIndex((x) => x.id === (gotoId || item.id));
    idx = k >= 0 ? k : Math.min(idx, flat.length - 1);
    render();
  }

  // ----- 실시간 -----
  cleanups.push(bus.on('graded', (g) => {
    if (g.itemId !== item.id) return;
    if (gradeBox?.showGrade && (waitingGrade === g.attemptId || !waitingGrade)) gradeBox.showGrade(g);
    toast(`🤖 채점이 끝났어요: ${g.score} / ${g.maxScore}점`);
  }));
  const showNewExpl = (e) => {
    if (e.itemId !== item.id || seenExpl.has(e.id)) return;
    seenExpl.add(e.id);
    if (e.questionId && e.questionId === waitQid) waitQid = null;
    {
      waiting?.remove();
      waiting = null;
      if (!side.classList.contains('open') || sideTab !== 'ai') openSide('ai');
      else explList.querySelector('.muted')?.remove();
      setTimeout(() => { if (!explList.querySelector(`[data-eid="${e.id}"]`)) explList.prepend(explCard(e, true)); }, side.querySelector('.expl-list') ? 0 : 300);
      toast(e.source === 'person' ? `${e.author} 님이 답했어요` : 'Claude 의 설명이 도착했어요');
    }
  };
  cleanups.push(bus.on('explanation', showNewExpl));
  // AI 앱에 갔다 돌아오면 연결이 끊겨 알림을 놓쳤을 수 있다: 기다리던 설명·채점을 다시 확인
  cleanups.push(bus.on('resync', async () => {
    refreshItems().catch(() => {});
    if (waitQid) {
      try {
        const r = await get(`/api/explanations?itemId=${item.id}`);
        for (const e of r.explanations.filter((x) => x.questionId === waitQid).reverse()) showNewExpl(e);
      } catch { /* 다음에 */ }
    }
    if (waitingGrade && gradeBox?.showGrade) {
      try {
        const x = await get(`/api/attempts/${waitingGrade}`);
        if (x.grade?.gradedAt) { waitingGrade = null; gradeBox.showGrade(x.grade); toast(`🤖 채점이 끝났어요: ${x.grade.score} / ${x.grade.maxScore}점`); }
      } catch { /* 다음에 */ }
    }
  }));
  // 새로 들어온 문제를 다시 받아 목차·위치에 반영한다 (AI 앱에서 넣은 비슷한 문제 등)
  let refreshing = null;
  function refreshItems() {
    refreshing ||= doRefresh().finally(() => { refreshing = null; });
    return refreshing;
  }
  async function doRefresh() {
    const before = new Set(flat.map((x) => x.id));
    wb = (await get(`/api/workbooks/${wb.id}`)).workbook;
    flat = flatten(wb);
    idx = Math.max(0, flat.findIndex((x) => x.id === item.id));
    renderOutline();
    pos.textContent = `${idx + 1} / ${flat.length}`;
    prevBtn.disabled = idx === 0;
    nextBtn.disabled = idx === flat.length - 1;
    const fresh = flat.filter((x) => !before.has(x.id)).map((x) => x.id);
    if (fresh.length) toast(`새 문제 ${fresh.length}개가 들어왔어요`, { action: '풀기', ms: 8000, onAction: () => { idx = flat.findIndex((x) => x.id === fresh[0]); render(); } });
  }
  cleanups.push(bus.on('items-added', (d) => { if (d.workbookId === wb.id) refreshItems().catch(() => {}); }));
  cleanups.push(bus.on('position', (p) => {
    if (p.workbookId === wb.id && p.itemId !== item.id) {
      const k = flat.findIndex((x) => x.id === p.itemId);
      if (k >= 0) toast(`${p.device || '다른 기기'}에서 "${flat[k].title}" 로 이동했어요`, { action: '여기서도 이동', onAction: () => { idx = k; render(); } });
    }
  }));
  const onKey = (e) => {
    if (e.target.closest('input,textarea,select')) return;
    if (e.key === 'ArrowRight') move(1);
    if (e.key === 'ArrowLeft') move(-1);
  };
  document.addEventListener('keydown', onKey);
  cleanups.push(() => document.removeEventListener('keydown', onKey));

  state.studying = { wbId: wb.id, get itemId() { return item.id; } };
  cleanups.push(() => { state.studying = null; });
  render();
  return () => cleanups.forEach((f) => f());
}
