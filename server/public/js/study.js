// 문제 풀이 화면: 왼쪽 개념·문제, 오른쪽 S펜 풀이 노트, 옆 서랍에 AI 설명·질문·학습토론
import { get, put, post, del, bus, session } from './api.js';
import { h, clear, toast, modal, fmtTime, debounce, deviceName } from './util.js';
import { md, mdEl, mdInline } from './md.js';
import { InkCanvas, inkToolbar } from './ink.js';
import { aiConf, sendToClaude, connectorPrompt, explainWithApi, makeProblemsWithApi, problemText } from './ai.js';
import { state, go, loadFriends } from './app.js';
import { openSolution, shareSolutionDialog } from './people.js';

const SEC_LABEL = { main: '', test: '🏁 종합테스트', extra: '✨ 추가문제' };
const TYPE_LABEL = { choice: '객관식', short: '단답형', essay: '서술형' };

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
  el.append(h('div', { class: 'study' }, top, main, bottom, outline, side));
  cleanups.push(() => ink.destroy());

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
    renderOutline();
    if (side.classList.contains('open')) renderSide();
    loadNote();
    syncPos();
  }

  function renderContent() {
    clear(content);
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
      h('h1', { class: 'item-title', text: item.title }),
      mdEl(item.body, 'md item-body'));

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
    } else if (item.type === 'short') {
      input = h('input', { class: 'short-input', placeholder: '답을 쓰세요', autocomplete: 'off', onkeydown: (e) => { if (e.key === 'Enter') submit(); } });
    } else {
      input = h('textarea', { class: 'essay-input', rows: 4, placeholder: '풀이와 답을 쓰세요 (노트에 쓴 풀이도 함께 저장됩니다)' });
    }
    const hintBox = h('div', { class: 'hints' });
    const submitBtn = h('button', { class: 'btn primary big', text: '제출', onclick: () => submit() });
    box.append(input,
      h('div', { class: 'answer-actions' }, submitBtn,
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

    async function submit() {
      const answer = item.type === 'choice' ? selected : input.value.trim();
      if (!answer) { toast(item.type === 'choice' ? '보기를 고르세요' : '답을 쓰세요'); return; }
      submitBtn.disabled = true;
      try {
        saveNote.flush();
        const r = await post(`/api/items/${item.id}/attempts`, { answer, strokes: ink.visible(), durationMs: Date.now() - openedAt });
        solution = { answer: r.answer, explanation: r.explanation };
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
      const head = correct === 1 ? h('div', { class: 'verdict ok', text: '⭕ 정답이에요!' })
        : correct === 0 ? h('div', { class: 'verdict no', text: '❌ 아쉬워요. 다시 생각해 볼까요?' })
          : correct === null ? h('div', { class: 'verdict essay', text: '✍️ 제출했어요. 모범 답안과 비교해 보세요' }) : null;
      const ans = item.type === 'choice' ? `${'①②③④⑤⑥⑦⑧⑨⑩'[Number(solution.answer) - 1] || solution.answer}` : String(solution.answer || '').split('|')[0];
      result.append(head || '',
        h('div', { class: 'solution' },
          h('div', {}, h('strong', { text: item.type === 'essay' ? '모범 답안: ' : '정답: ' }), h('span', { html: mdInline(ans) })),
          solution.explanation ? h('div', { class: 'expl' }, h('strong', { text: '해설' }), mdEl(solution.explanation)) : null,
          h('div', { class: 'row' },
            correct === 0 ? h('button', { class: 'btn', text: '🤖 왜 틀렸는지 물어보기', onclick: () => { openSide('ai'); quickAsk(`제 답은 "${answer}" 였는데 틀렸어요. 제 풀이(노트)에서 어디가 틀렸는지 알려 주세요.`); } }) : null,
            h('button', { class: 'btn', text: '✨ 비슷한 문제 더 풀기', onclick: () => similarDialog() }),
            h('button', { class: 'btn primary', text: '다음 ▶', onclick: () => move(1) }))));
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
      h('option', { value: 'claude', text: '🤖 Claude (내 Claude 앱·웹, 커넥터)' }),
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
        h('p', { class: 'muted small', text: aiConf.hasKey ? '' : 'Claude 에 풀고 커넥터를 연결해 두면, Claude 가 이 문제와 노트를 보고 설명을 이 화면으로 보내 줍니다. (설정 → Claude 연결)' })),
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
    const who = e.source === 'claude' ? '🤖 Claude (커넥터)' : e.source === 'api' ? `⚡ ${e.author || 'Claude'}` : `👩‍🏫 ${e.author}`;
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
        const msg = sendToClaude(connectorPrompt.question(r.question.id, text));
        toast(msg, { ms: 6000 });
        waiting?.remove();
        waiting = h('div', { class: 'expl-card waiting' }, h('strong', { text: '⏳ Claude 의 설명을 기다리는 중…' }),
          h('p', { class: 'muted small', text: 'Claude 대화창에서 보내기를 누르세요. Claude 가 풀고 커넥터로 이 문제를 읽고 설명을 이 화면으로 보냅니다.' }));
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
    const picked = new Set();
    const users = h('input', { placeholder: '아이디들 (쉼표로)' });
    const sync = () => { users.value = [...picked].join(', '); };
    const chips = h('div', { class: 'chips' }, friends.map((f) => {
      const b = h('button', { class: 'chip', text: `${f.role === 'teacher' ? '👩‍🏫' : '🙂'} ${f.name}`, onclick: () => {
        if (picked.has(f.username)) picked.delete(f.username); else picked.add(f.username);
        b.classList.toggle('on', picked.has(f.username));
        sync();
      } });
      return b;
    }));
    users.addEventListener('input', () => { picked.clear(); users.value.split(/[,\s]+/).filter(Boolean).forEach((n) => picked.add(n)); });
    const chat = h('select', {}, h('option', { value: '', text: '보내지 않음' }),
      chats.map((c) => h('option', { value: c.id, text: `${c.kind === 'room' ? '👥' : '💬'} ${c.name}` })));
    const title = h('input', { value: `${item.title || '문제'} · ${wb.title}`.slice(0, 120) });
    const msg = h('input', { placeholder: '함께 보낼 말 (선택)' });
    modal('📤 이 문제 공유', h('div', {},
      h('p', { class: 'muted small', text: '이 문제 하나만 담은 새 문제집을 만들어 고른 사람에게 공유해요. (개념은 빼고 문제·정답·해설·힌트만 담겨요)' }),
      h('label', { class: 'field' }, '공유할 사람', users), friends.length ? chips : '',
      h('label', { class: 'field' }, '대화방에도 보내기 (그 방 사람 모두에게 공유)', chat),
      h('label', { class: 'field' }, '새 문제집 이름', title),
      h('label', { class: 'field' }, '메시지', msg)), [
      { label: '취소' },
      { label: '공유하기', kind: 'primary', onClick: async () => {
        try {
          const r = await post(`/api/items/${item.id}/share`, { users: users.value, chatId: chat.value || null, title: title.value, text: msg.value });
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
      h('option', { value: 'claude', text: '🤖 Claude 앱·웹에 부탁하기 (커넥터)' }));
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
