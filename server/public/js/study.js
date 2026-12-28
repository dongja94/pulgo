// 문제 풀이 화면: 왼쪽 개념·문제, 오른쪽 S펜 풀이 노트, 옆 서랍에 AI 설명·질문·학습토론
import { get, put, post, del, bus, session } from './api.js';
import { h, clear, toast, modal, fmtTime, debounce, deviceName } from './util.js';
import { md, mdEl, mdInline } from './md.js';
import { InkCanvas, inkToolbar } from './ink.js';
import { aiConf, aiName, aiCan, aiCanMake, sendToClaude, connectorPrompt, explainWithApi, makeProblemsWithApi, problemText } from './ai.js';
import { state, go, loadFriends, userPicker, subjectGroup } from './app.js';
import { attachLookup, toggleTranslation, readAloud, stopReading, closePopup } from './lookup.js';
import { speak, stopSpeaking, playScript, parseScript, canListen, listen, stopListening, listenUnavailableReason } from './speech.js';
import { compare } from './score.js';
import { openSolution, shareSolutionDialog } from './people.js';

const SEC_LABEL = { main: '', test: '🏁 종합테스트', extra: '✨ 추가문제' };
const TYPE_LABEL = { choice: '객관식', short: '단답형', essay: '서술형', speak: '🎤 읽기' };

// 문제집의 항목을 보여 줄 순서로: 단원마다 본문 → 종합테스트 → 추가문제
export function flatten(wb) {
  const out = [];
  for (const u of wb.units) {
    const order = { main: 0, test: 1, extra: 2 };
    const items = [...u.items].sort((a, b) => order[a.section] - order[b.section]);
    for (const it of items) out.push({ ...it, unit: u });
  }
  return out;
}

export function itemIcon(it) {
  if (it.kind === 'concept') return '📖';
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
  function listenCard() {
    const L = item.listen;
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
    cardRedraw = draw;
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
      : h('span', { class: 'badge problem', text: TYPE_LABEL[item.type] || '문제' });
    const sec = SEC_LABEL[item.section] ? h('span', { class: `badge ${item.section}`, text: SEC_LABEL[item.section] }) : null;
    let testPos = null;
    if (item.section === 'test') {
      const tests = item.unit.items.filter((x) => x.section === 'test');
      testPos = h('span', { class: 'muted', text: ` ${tests.findIndex((x) => x.id === item.id) + 1} / ${tests.length}` });
    }
    content.append(
      h('div', { class: 'item-head' }, badge, sec, testPos, item.personal ? h('span', { class: 'badge extra', text: '나만 보는 문제' }) : null,
        item.author === 'ai' ? h('span', { class: 'badge ai', text: '🤖 AI 출제' }) : null,
        st ? h('span', { class: 'muted small', text: ` ${statusIcon(st)} ${st.tries}번 풀었음` }) : null),
      h('h1', { class: 'item-title', text: item.title }));
    const bodyEl = mdEl(item.body, 'md item-body');
    cardRedraw = null;
    if (curLang) content.append(langTools(bodyEl));
    if (item.listen) content.append(listenCard());
    content.append(bodyEl);
    if (item.listen && item.kind !== 'problem' && item.listen.script) content.append(scriptEl());

    if (item.kind === 'problem') content.append(answerArea());
    else {
      content.append(h('div', { class: 'concept-actions' },
        h('button', { class: 'btn', text: '🤖 이 개념이 잘 이해가 안 돼요', onclick: () => { openSide('ai'); quickAsk('이 개념이 무슨 뜻인지 쉽게 설명해 주세요. 예시도 들어 주세요.'); } }),
        h('button', { class: 'btn primary', text: '이해했어요 → 다음', onclick: () => move(1) })));
    }
    content.scrollTop = 0;
  }

  function answerArea() {
    const box = h('div', { class: 'answer-area' });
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
    } else if (item.type === 'short') {
      input = h('input', { class: 'short-input', placeholder: '답을 쓰세요', autocomplete: 'off', onkeydown: (e) => { if (e.key === 'Enter') submit(); } });
    } else {
      input = h('textarea', { class: 'essay-input', rows: 4, placeholder: '풀이와 답을 쓰세요 (노트에 쓴 풀이도 함께 저장됩니다)' });
    }
    const hintBox = h('div', { class: 'hints' });
    const submitBtn = h('button', { class: 'btn primary big', text: '제출', onclick: () => submit() });
    box.append(input,
      h('div', { class: 'answer-actions' }, item.type === 'speak' ? null : submitBtn,
        item.hintCount ? h('button', { class: 'btn', text: `💡 힌트 (${item.hintCount})`, onclick: (e) => showHint(e.target) }) : null,
        h('button', { class: 'btn', text: '정답 보기', onclick: () => reveal() }),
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

    async function submit() {
      const answer = item.type === 'choice' ? selected : item.type === 'speak' ? (input.dataset.said || '') : input.value.trim();
      if (!answer && item.type === 'speak') { toast('🎤 읽기 시작을 누르고 소리 내어 읽어 보세요'); return; }
      if (!answer) { toast(item.type === 'choice' ? '보기를 고르세요' : '답을 쓰세요'); return; }
      submitBtn.disabled = true;
      try {
        saveNote.flush();
        const r = await post(`/api/items/${item.id}/attempts`, { answer, strokes: ink.visible(), durationMs: Date.now() - openedAt });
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
        list.append(h('button', { class: `ol-item ${k === idx ? 'on' : ''}`, onclick: () => { idx = k; render(); outline.classList.remove('open'); } },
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
  let target;
  const explList = h('div', { class: 'expl-list' });
  async function renderAi() {
    askInput = h('textarea', { rows: 3, placeholder: '무엇이 궁금한지 써 보세요 (예: 둘째 줄이 왜 이렇게 되는지 모르겠어요)' });
    target = h('select', { class: 'target' },
      h('option', { value: 'claude', text: `🤖 ${aiName()} (내 ${aiName()} 앱·웹)` }),
      aiConf.hasKey ? h('option', { value: 'api', text: '⚡ Claude API (내 키로 바로 답)', selected: true }) : null);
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
        h('p', { class: 'muted small', text: aiConf.hasKey ? '' : `${aiName()} 에 풀고를 연결해 두면, ${aiName()} 가 이 문제와 노트를 보고 설명을 이 화면으로 보내 줍니다. (설정 → AI 연결)` })),
      h('h3', { text: '설명' }), explList);
    loadExpl();
  }

  async function loadExpl() {
    clear(explList).append(h('p', { class: 'muted', text: '불러오는 중…' }));
    const r = await get(`/api/explanations?itemId=${item.id}`);
    clear(explList);
    if (!r.explanations.length) explList.append(h('p', { class: 'muted', text: '아직 받은 설명이 없습니다.' }));
    for (const e of r.explanations) explList.append(explCard(e));
  }

  function explCard(e, fresh) {
    const who = e.source === 'claude' ? `🤖 ${e.author || 'Claude'} (커넥터)` : e.source === 'api' ? `⚡ ${e.author || 'Claude'}` : `👩‍🏫 ${e.author}`;
    return h('div', { class: `expl-card ${fresh ? 'fresh' : ''}` },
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
  async function doAsk(text, to, withNote) {
    text = (text || '').trim() || '이 문제를 어떻게 푸는지 모르겠어요.';
    const image = withNote ? ink.toPNG(900) : null;
    if (to === 'api') {
      const card = h('div', { class: 'expl-card fresh' }, h('div', { class: 'expl-meta' }, h('strong', { text: '⚡ Claude 가 쓰는 중…' })), h('div', { class: 'md' }));
      explList.prepend(card);
      const out = card.querySelector('.md');
      try {
        if (item.kind === 'problem' && !solution) solution = await get(`/api/items/${item.id}/solution`).catch(() => null);
        const attempts = item.kind === 'problem' ? (await get(`/api/attempts?itemId=${item.id}`)).attempts : [];
        const r = await explainWithApi({ item, question: text, noteImage: image, attempts, solution, onText: (t) => { out.innerHTML = md(t); } });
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
        const msg = sendToClaude(connectorPrompt.question(r.question.id, text, item));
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
      aiConf.hasKey ? h('option', { value: 'api', text: '⚡ 내 API 키로 바로 만들기' }) : null,
      aiCanMake() ? h('option', { value: 'claude', text: `🤖 ${aiName()} 앱·웹에 부탁하기 (커넥터)` }) : null);
    if (!how.options.length) { toast(`${aiName()} 는 문제를 풀고에 넣을 수 없어요. 설정에서 API 키를 넣거나 AI 연결을 Claude 로 고르세요`, { kind: 'error', ms: 6000 }); return; }
    modal('✨ 비슷한 문제 만들기', h('div', {},
      h('p', { class: 'muted', text: `"${item.title}" 와 비슷한 문제를 만들어 이 단원의 추가문제로 넣습니다. 다른 사람의 문제집이면 나에게만 보입니다.` }),
      h('label', { class: 'field' }, '개수', n), h('label', { class: 'field' }, '요청 (선택)', extra), h('label', { class: 'field' }, '방법', how)), [
      { label: '취소' },
      { label: '만들기', kind: 'primary', onClick: async (close) => {
        if (how.value === 'claude') {
          toast(sendToClaude(connectorPrompt.similar(item.id, n.value, extra.value)), { ms: 6000 });
          return;
        }
        close();
        const wait = modal('문제를 만드는 중…', h('p', { text: 'Claude 가 비슷한 문제를 만들고 있어요. 잠시만 기다려 주세요.' }), []);
        try {
          if (!solution) solution = await get(`/api/items/${item.id}/solution`).catch(() => null);
          const probs = await makeProblemsWithApi({ source: problemText(item, { solution }), n: Number(n.value), request: extra.value });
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
  cleanups.push(bus.on('explanation', (e) => {
    if (e.itemId === item.id) {
      waiting?.remove();
      waiting = null;
      if (!side.classList.contains('open') || sideTab !== 'ai') openSide('ai');
      else explList.querySelector('.muted')?.remove();
      setTimeout(() => explList.prepend(explCard(e, true)), side.querySelector('.expl-list') ? 0 : 300);
      toast(e.source === 'person' ? `${e.author} 님이 답했어요` : 'Claude 의 설명이 도착했어요');
    }
  }));
  cleanups.push(bus.on('items-added', async (d) => {
    if (d.workbookId !== wb.id) return;
    const before = new Set(flat.map((x) => x.id));
    wb = (await get(`/api/workbooks/${wb.id}`)).workbook;
    flat = flatten(wb);
    idx = Math.max(0, flat.findIndex((x) => x.id === item.id));
    renderOutline();
    const fresh = d.itemIds.filter((id) => !before.has(id));
    if (fresh.length) toast(`새 문제 ${fresh.length}개가 들어왔어요`, { action: '풀기', onAction: () => { idx = flat.findIndex((x) => x.id === fresh[0]); render(); } });
  }));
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
