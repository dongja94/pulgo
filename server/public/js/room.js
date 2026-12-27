// 그룹스터디방: 같은 문제를 함께 보고(진행자 따라가기), 공유 판서, 정답 제출 소식, 대화, 음성·영상통화.
// 모인 시간은 세션으로 기록되어 나중에 재생·정리할 수 있다.
import { get, post, put, del, bus, session, whenConnected } from './api.js';
import { h, clear, toast, modal, ask, fmtTime, fmtDur, copyText, confirmBox } from './util.js';
import { md, mdEl, mdInline } from './md.js';
import { InkCanvas, inkToolbar } from './ink.js';
import { call } from './rtc.js';
import { aiConf, sendToClaude, connectorPrompt, summarizeWithApi } from './ai.js';
import { state, go } from './app.js';
import { flatten, itemIcon } from './study.js';
import { msgEl } from './people.js';

// ---------- 방 목록 ----------
export async function viewRooms(el) {
  const r = await get('/api/rooms');
  const code = h('input', { placeholder: '초대 링크 또는 코드' });
  el.append(h('div', { class: 'page-head' }, h('h1', { text: '👥 그룹스터디' }),
    h('p', { class: 'muted', text: '친구들과 같은 문제를 보면서 함께 풀고, 판서하고, 통화해요. 함께 공부한 과정은 기록되어 나중에 다시 볼 수 있어요.' })),
  h('div', { class: 'row wrap' },
    h('button', { class: 'btn primary', text: '＋ 스터디방 만들기', onclick: createRoomDialog }),
    code, h('button', { class: 'btn', text: '참가', onclick: () => {
      const m = /([a-z0-9]{6,16})\s*$/.exec(code.value.trim());
      if (m) go(`#/room/${m[1]}`); else toast('코드를 확인하세요');
    } })));
  const list = h('div', { class: 'wb-grid' });
  if (!r.rooms.length) list.append(h('div', { class: 'empty', text: '아직 참가한 스터디방이 없습니다. 문제집 화면에서 "스터디방 만들기" 를 누르거나, 친구에게 받은 초대 링크를 여세요.' }));
  for (const x of r.rooms) {
    list.append(h('a', { class: 'wb-card', href: `#/room/${x.code}` },
      h('div', { class: 'wb-cover', text: x.cover || '👥' }),
      h('div', { class: 'wb-info' }, h('strong', { class: 'wb-title', text: x.title }),
        h('span', { class: 'muted small', text: `📘 ${x.workbookTitle}` }),
        h('span', { class: 'muted small', text: `멤버 ${x.memberCount} · 기록 ${x.sessionCount || 0}` }),
        x.live ? h('span', { class: 'badge live', text: `🔴 지금 ${x.online.join(', ')}` }) : h('span', { class: 'muted small', text: fmtTime(x.updatedAt) }))));
  }
  el.append(list);
}

async function createRoomDialog() {
  const [mine, shared] = await Promise.all([get('/api/workbooks?scope=mine'), get('/api/workbooks?scope=shared')]);
  const all = [...mine.workbooks, ...shared.workbooks];
  if (!all.length) { toast('문제집이 먼저 있어야 합니다'); return; }
  const sel = h('select', {}, all.map((w) => h('option', { value: w.id, text: `${w.cover} ${w.title}` })));
  const title = h('input', { placeholder: '방 이름 (선택)' });
  modal('스터디방 만들기', h('div', {}, h('label', { class: 'field' }, '함께 풀 문제집', sel), h('label', { class: 'field' }, '방 이름', title),
    h('p', { class: 'muted small', text: '방에 참가한 친구는 이 문제집을 볼 수 있게 됩니다.' })), [
    { label: '취소' },
    { label: '만들기', kind: 'primary', onClick: async () => { const r = await post('/api/rooms', { workbookId: Number(sel.value), title: title.value }); go(`#/room/${r.room.code}`); } },
  ]);
}

// ---------- 스터디방 ----------
export async function viewRoom(el, { code }) {
  let info = (await get(`/api/rooms/${code}`)).room;
  if (!info.isMember) {
    el.append(h('div', { class: 'join-card' },
      h('div', { class: 'wb-cover big', text: info.cover || '👥' }), h('h1', { text: info.title }),
      h('p', { text: `📘 ${info.workbookTitle} · 방장 ${info.ownerName} · 멤버 ${info.memberCount}` }),
      h('button', { class: 'btn primary big', text: '스터디방 참가하기', onclick: async () => { await post(`/api/rooms/${code}/join`); go(`#/room/${code}`); } })));
    return;
  }
  el.classList.add('full');
  const clientId = await whenConnected();
  let st = await post(`/api/rooms/${code}/enter`, { clientId });
  info = st.room;
  let wb = (await get(`/api/workbooks/${info.workbookId}`)).workbook;
  let flat = flatten(wb);
  const boards = new Map(Object.entries(st.boards || {}).map(([k, v]) => [Number(k), v]));
  let itemId = st.itemId && flat.some((x) => x.id === st.itemId) ? st.itemId : flat[0]?.id;
  let leader = st.leader;
  let online = st.online;
  let follow = true;
  let selected = null;
  const offs = [];

  // ----- 레이아웃 -----
  const people = h('div', { class: 'room-people' });
  const followBtn = h('button', { class: 'btn small', onclick: () => { follow = !follow; drawTop(); if (follow && st.itemId) showItem(st.itemId, false); } });
  const leadBtn = h('button', { class: 'btn small', text: '🎤 내가 진행', onclick: () => post(`/api/rooms/${code}/event`, { clientId, type: 'leader' }) });
  const top = h('div', { class: 'study-top' },
    h('a', { class: 'btn small', href: '#/rooms', text: '←' }),
    h('div', { class: 'crumbs' }, h('strong', { text: info.title }), h('span', { class: 'muted', text: ` · 📘 ${wb.title}` })),
    people, h('span', { class: 'grow' }), followBtn, leadBtn,
    h('button', { class: 'btn small', text: '📞', title: '음성통화', onclick: () => call.join(`r${info.id}`, { video: false, title: info.title }) }),
    h('button', { class: 'btn small', text: '🎥', title: '영상통화', onclick: () => call.join(`r${info.id}`, { video: true, title: info.title }) }),
    h('button', { class: 'btn small', text: '🔗 초대', onclick: () => invite() }),
    h('button', { class: 'btn small', text: '📼 기록', onclick: () => sessionsDialog(code, info) }),
    h('button', { class: 'btn small', text: '⋯', onclick: () => roomMenu() }));
  const content = h('section', { class: 'pane content' });
  const boardScroll = h('div', { class: 'note-scroll' });
  const boardWrap = h('div');
  boardScroll.append(boardWrap);
  const ink = new InkCanvas(boardWrap, {
    onStroke: (s) => send('stroke', { itemId, stroke: s }),
    onErase: (ids) => send('erase', { itemId, ids }),
    onClear: () => send('clear', { itemId }),
  });
  const board = h('section', { class: 'pane note' }, h('div', { class: 'board-label', text: '🧑‍🤝‍🧑 함께 쓰는 판서 — 모두에게 보여요' }), inkToolbar(ink, { h }), boardScroll);
  const callHost = h('div', { class: 'room-call' });
  const feed = h('div', { class: 'feed' });
  const msgs = h('div', { class: 'messages' });
  const input = h('textarea', { rows: 1, placeholder: '대화', onkeydown: (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendChat(); } } });
  const sideCol = h('aside', { class: 'room-side' }, callHost, h('h3', { text: '정답 제출' }), feed, h('h3', { text: '대화' }), msgs,
    h('div', { class: 'chat-input' }, input, h('button', { class: 'btn primary', text: '보내기', onclick: sendChat })));
  const prevBtn = h('button', { class: 'btn', text: '◀ 이전', onclick: () => step(-1) });
  const nextBtn = h('button', { class: 'btn primary', text: '다음 ▶', onclick: () => step(1) });
  const outlineSel = h('select', { class: 'grow', onchange: (e) => showItem(Number(e.target.value), true) });
  el.append(h('div', { class: 'study room' }, top,
    h('div', { class: 'room-main' }, h('div', { class: 'study-main' }, content, board), sideCol),
    h('div', { class: 'study-bottom' }, prevBtn, outlineSel, nextBtn)));
  call.mount(callHost);
  offs.push(() => { call.mount(null); ink.destroy(); });

  const isLeader = () => leader === clientId;
  function drawTop() {
    clear(people).append(...online.map((p) => h('span', { class: `avatar ${p.clientId === leader ? 'leader' : ''}`, title: p.clientId === leader ? `${p.name} (진행)` : p.name, text: (p.name || '?').slice(0, 2) })));
    followBtn.textContent = isLeader() ? '🎤 내가 진행 중' : follow ? '👀 진행자 따라가는 중' : '🙋 혼자 보는 중 (누르면 따라가기)';
    followBtn.disabled = isLeader();
    leadBtn.hidden = isLeader();
  }

  function send(type, data) {
    post(`/api/rooms/${code}/event`, { clientId, type, data }).catch((e) => toast(e.message, { kind: 'error' }));
  }

  function step(d) {
    const k = flat.findIndex((x) => x.id === itemId) + d;
    if (k >= 0 && k < flat.length) showItem(flat[k].id, true);
  }

  // mine: 내가 움직였으면 진행자일 때 모두에게 알리고, 아니면 따라가기를 끈다
  function showItem(id, mine) {
    if (!flat.some((x) => x.id === id)) return;
    itemId = id;
    if (mine) {
      if (isLeader()) send('nav', { itemId: id });
      else if (follow) { follow = false; drawTop(); toast('혼자 보기로 바꿨어요. 위의 버튼을 누르면 다시 진행자를 따라가요'); }
    }
    renderItem();
    ink.load(boards.get(id) || []);
  }

  function renderItem() {
    const item = flat.find((x) => x.id === itemId);
    const k = flat.indexOf(item);
    prevBtn.disabled = k <= 0;
    nextBtn.disabled = k >= flat.length - 1;
    clear(outlineSel).append(...flat.map((x) => h('option', { value: x.id, text: `${itemIcon(x)} ${x.unit.title} › ${x.title}`, selected: x.id === itemId })));
    selected = null;
    clear(content).append(
      h('div', { class: 'item-head' }, h('span', { class: `badge ${item.kind === 'concept' ? 'concept' : 'problem'}`, text: item.kind === 'concept' ? '개념' : '문제' }),
        item.section === 'test' ? h('span', { class: 'badge test', text: '🏁 종합테스트' }) : null),
      h('h1', { class: 'item-title', text: item.title }), mdEl(item.body, 'md item-body'));
    if (item.kind !== 'problem') return;
    const result = h('div', { class: 'result' });
    let inp;
    if (item.type === 'choice') {
      inp = h('div', { class: 'choices' }, item.choices.map((c, i) => {
        const b = h('button', { class: 'choice', onclick: () => { selected = String(i + 1); inp.querySelectorAll('.choice').forEach((x) => x.classList.toggle('on', x === b)); } },
          h('span', { class: 'num', text: '①②③④⑤⑥⑦⑧⑨⑩'[i] }), h('span', { class: 'ctext', html: mdInline(c) }));
        return b;
      }));
    } else inp = h(item.type === 'short' ? 'input' : 'textarea', { class: item.type === 'short' ? 'short-input' : 'essay-input', placeholder: '답' });
    content.append(h('div', { class: 'answer-area' }, inp, h('div', { class: 'answer-actions' },
      h('button', { class: 'btn primary', text: '제출', onclick: async () => {
        const answer = item.type === 'choice' ? selected : inp.value.trim();
        if (!answer) { toast('답을 정하세요'); return; }
        const r = await post(`/api/items/${item.id}/attempts`, { answer, strokes: ink.visible().filter((s) => s.u === state.me.id || !s.u), roomId: info.id });
        send('answer', { itemId: item.id, answer, correct: r.correct });
        addFeed({ name: '나', answer, correct: r.correct, itemId: item.id });
        clear(result).append(h('div', { class: `verdict ${r.correct === 1 ? 'ok' : r.correct === 0 ? 'no' : 'essay'}`, text: r.correct === 1 ? '⭕ 정답!' : r.correct === 0 ? '❌ 오답' : '✍️ 제출' }),
          h('details', {}, h('summary', { text: '정답·해설 보기' }), h('div', { html: mdInline(String(r.answer || '').split('|')[0]) }), r.explanation ? mdEl(r.explanation) : null));
      } }))), result);
  }

  function addFeed({ name, answer, correct, itemId: iid }) {
    const it = flat.find((x) => x.id === iid);
    feed.prepend(h('div', { class: 'feed-row' }, h('span', { text: correct === 1 ? '⭕' : correct === 0 ? '❌' : '✍️' }),
      h('span', { class: 'grow', text: `${name} · ${it?.title || ''} · "${answer}"` })));
    while (feed.children.length > 30) feed.lastChild.remove();
  }

  async function loadChat() {
    const r = await get(`/api/chats/${info.chatId}/messages`);
    clear(msgs).append(...r.messages.map(msgEl));
    msgs.scrollTop = msgs.scrollHeight;
  }
  async function sendChat() {
    const t = input.value.trim();
    if (!t) return;
    input.value = '';
    await post(`/api/chats/${info.chatId}/messages`, { text: t });
  }

  function invite() {
    const url = `${location.origin}/r/${code}`;
    modal('🔗 친구 초대', h('div', {}, h('p', { text: '이 링크를 받은 친구는 풀고에 로그인해서 바로 참가할 수 있어요.' }),
      h('div', { class: 'copy-row' }, h('code', { text: url }), h('button', { class: 'btn small', text: '복사', onclick: () => { copyText(url); toast('복사했어요'); } })),
      navigator.share ? h('button', { class: 'btn', text: '공유하기', onclick: () => navigator.share({ title: info.title, text: `풀고 스터디방 "${info.title}" 에 들어와!`, url }) }) : null));
  }

  function roomMenu() {
    modal('스터디방', h('div', { class: 'col' },
      h('p', { class: 'muted', text: `멤버: ${(info.members || []).map((m) => m.name || m.username).join(', ')}` }),
      h('button', { class: 'btn', text: '📘 문제집 화면으로', onclick: () => go(`#/w/${wb.id}`) }),
      h('button', { class: 'btn', text: '💬 대화방 전체 보기', onclick: () => go(`#/chats/${info.chatId}`) }),
      info.isOwner ? h('button', { class: 'btn danger', text: '스터디방 지우기', onclick: async () => {
        if (await confirmBox('스터디방 지우기', '방과 대화, 기록이 모두 지워집니다.', '지우기')) { await del(`/api/rooms/${code}`); go('#/rooms'); }
      } }) : h('button', { class: 'btn danger', text: '스터디방 나가기', onclick: async () => {
        if (await confirmBox('나가기', '이 스터디방에서 나갈까요?', '나가기')) { await post(`/api/rooms/${code}/leave`); go('#/rooms'); }
      } })), [{ label: '닫기' }]);
  }

  // ----- 실시간 -----
  offs.push(bus.on('room-event', (e) => {
    if (e.roomId !== info.id) return;
    const d = e.data;
    switch (e.type) {
      case 'presence': online = d.online; leader = d.leader; drawTop(); break;
      case 'nav': st.itemId = d.itemId; if (follow && !isLeader()) showItem(d.itemId, false); break;
      case 'stroke': {
        if (!boards.has(d.itemId)) boards.set(d.itemId, []);
        boards.get(d.itemId).push(d.stroke);
        if (d.itemId === itemId) ink.addRemote(d.stroke);
        break;
      }
      case 'erase': {
        const set = new Set(d.ids);
        boards.set(d.itemId, (boards.get(d.itemId) || []).filter((s) => !set.has(s.id)));
        if (d.itemId === itemId) ink.eraseRemote(d.ids);
        break;
      }
      case 'clear': boards.set(d.itemId, []); if (d.itemId === itemId) ink.clearRemote(); break;
      case 'answer': addFeed({ name: e.from?.name || d.name, answer: d.answer, correct: d.correct, itemId: d.itemId }); break;
      case 'comment': toast(`💬 ${d.name}: ${d.text}`); break;
      case 'closed': toast('스터디방이 지워졌습니다'); go('#/rooms'); break;
      default: break;
    }
  }));
  // 내 획도 보드 기록에 넣는다 (다른 항목에 갔다 와도 남게)
  const origStroke = ink.cb.onStroke;
  ink.cb.onStroke = (s) => { if (!boards.has(itemId)) boards.set(itemId, []); boards.get(itemId).push({ ...s, u: state.me.id }); origStroke(s); };
  const origErase = ink.cb.onErase;
  ink.cb.onErase = (ids) => { const set = new Set(ids); boards.set(itemId, (boards.get(itemId) || []).filter((s) => !set.has(s.id))); origErase(ids); };
  const origClear = ink.cb.onClear;
  ink.cb.onClear = () => { boards.set(itemId, []); origClear(); };

  offs.push(bus.on('message', (m) => {
    if (m.chatId !== info.chatId) return;
    msgs.append(msgEl(m));
    msgs.scrollTop = msgs.scrollHeight;
  }));
  // 연결이 다시 되면 방에 다시 들어간다
  offs.push(bus.on('connected', async (d) => {
    try {
      st = await post(`/api/rooms/${code}/enter`, { clientId: d.clientId });
      leader = st.leader; online = st.online;
      for (const [k, v] of Object.entries(st.boards || {})) boards.set(Number(k), v);
      drawTop();
      if (follow && st.itemId) showItem(st.itemId, false);
    } catch { /* 무시 */ }
  }));
  offs.push(bus.on('items-added', async (d) => {
    if (d.workbookId !== wb.id) return;
    wb = (await get(`/api/workbooks/${wb.id}`)).workbook;
    flat = flatten(wb);
    renderItem();
  }));
  offs.push(() => post(`/api/rooms/${code}/exit`, { clientId: session.clientId || clientId }).catch(() => {}));

  drawTop();
  showItem(itemId, false);
  loadChat();
  return () => offs.forEach((f) => f());
}

// ---------- 기록 목록 ----------
async function sessionsDialog(code, info) {
  const r = await get(`/api/rooms/${code}/sessions`);
  modal(`📼 "${info.title}" 기록`, h('div', { class: 'list' },
    r.sessions.length ? r.sessions.map((s) => h('a', { class: 'list-row', href: `#/session/${s.id}`, onclick: () => document.querySelector('.modal-back')?.remove() },
      h('span', { class: 'big-icon', text: s.live ? '🔴' : '📼' }),
      h('div', { class: 'grow' }, h('strong', { text: `${fmtTime(s.startedAt)}${s.endedAt ? ` ~ ${fmtTime(s.endedAt)}` : ' (진행 중)'}` }),
        h('div', { class: 'muted small', text: `${s.participants.join(', ')} · ${s.summary ? '📝 정리됨' : `이벤트 ${s.eventCount}`}` }))))
      : h('p', { class: 'muted', text: '아직 기록이 없습니다. 함께 공부하면 자동으로 기록됩니다.' })), [{ label: '닫기' }]);
}

// ---------- 기록 재생 ----------
export async function viewSession(el, { id }) {
  el.classList.add('full');
  const { session: s, events } = await get(`/api/sessions/${id}`);
  const wb = (await get(`/api/workbooks/${s.workbookId}`)).workbook;
  const flat = flatten(wb);
  const total = Math.max(events.at(-1)?.t || 0, s.endedAt ? s.endedAt - s.startedAt : 0, 1000);
  let t = 0;
  let playing = false;
  let speed = 4;
  let raf = null;
  let last = null;

  const content = h('section', { class: 'pane content' });
  const boardWrap = h('div');
  const ink = new InkCanvas(boardWrap, { readOnly: true });
  const chat = h('div', { class: 'messages replay-chat' });
  const slider = h('input', { type: 'range', min: 0, max: total, value: 0, class: 'grow', oninput: (e) => { t = Number(e.target.value); renderAt(); } });
  const timeEl = h('span', { class: 'mono', text: '00:00' });
  const playBtn = h('button', { class: 'btn primary', text: '▶', onclick: () => toggle() });
  const speedSel = h('select', { onchange: (e) => { speed = Number(e.target.value); } }, [1, 2, 4, 8, 16].map((v) => h('option', { value: v, text: `${v}배`, selected: v === speed })));
  const summary = h('div', { class: 'summary' });
  const marks = h('div', { class: 'marks' });
  el.append(h('div', { class: 'study room' },
    h('div', { class: 'study-top' }, h('a', { class: 'btn small', href: `#/room/${s.roomCode}`, text: '← 방으로' }),
      h('div', { class: 'crumbs' }, h('strong', { text: `📼 ${s.roomTitle}` }), h('span', { class: 'muted', text: ` · ${fmtTime(s.startedAt)} · ${s.participants.join(', ')}` }))),
    h('div', { class: 'room-main' },
      h('div', { class: 'study-main' }, content, h('section', { class: 'pane note' }, h('div', { class: 'board-label', text: '판서' }), h('div', { class: 'note-scroll' }, boardWrap))),
      h('aside', { class: 'room-side' }, h('h3', { text: '📝 정리' }), summary, h('h3', { text: '대화·활동' }), chat)),
    h('div', { class: 'study-bottom' }, playBtn, timeEl, h('div', { class: 'timeline grow' }, marks, slider), h('span', { class: 'mono', text: fmtDur(total) }), speedSel)));

  // 타임라인 표시 (이동·정답·대화)
  for (const e of events) {
    if (!['nav', 'answer', 'chat'].includes(e.type)) continue;
    marks.append(h('span', { class: `mark ${e.type}`, style: { left: `${(e.t / total) * 100}%` }, title: e.type }));
  }

  function stateAt(tt) {
    let item = null;
    const boards = new Map();
    const log = [];
    for (const e of events) {
      if (e.t > tt) break;
      const d = e.data;
      if (e.type === 'nav') item = d.itemId;
      else if (e.type === 'stroke') { if (!boards.has(d.itemId)) boards.set(d.itemId, []); boards.get(d.itemId).push(d.stroke); }
      else if (e.type === 'erase') { const set = new Set(d.ids); boards.set(d.itemId, (boards.get(d.itemId) || []).filter((x) => !set.has(x.id))); }
      else if (e.type === 'clear') boards.set(d.itemId, []);
      if (['chat', 'answer', 'join', 'leave', 'nav', 'call', 'comment'].includes(e.type)) log.push(e);
    }
    return { item: item || flat[0]?.id, boards, log };
  }

  function renderAt() {
    const stt = stateAt(t);
    slider.value = t;
    timeEl.textContent = fmtDur(t);
    const board = stt.boards.get(stt.item) || [];
    const key = `${stt.item}:${board.length}:${board.at(-1)?.id}`;
    if (!last || last.item !== stt.item) {
      const it = flat.find((x) => x.id === stt.item);
      clear(content);
      if (it) content.append(h('div', { class: 'item-head' }, h('span', { class: 'badge', text: `${itemIcon(it)} ${it.unit.title}` })), h('h1', { class: 'item-title', text: it.title }), mdEl(it.body, 'md item-body'),
        it.choices?.length ? h('ol', { class: 'snap-choices' }, it.choices.map((c) => h('li', { html: mdInline(c) }))) : '');
    }
    if (!last || last.key !== key) ink.load(board);
    if (!last || last.logN !== stt.log.length) {
      const flatTitle = (iid) => flat.find((x) => x.id === iid)?.title || '';
      clear(chat).append(...stt.log.slice(-80).map((e) => {
        const d = e.data;
        const at = h('span', { class: 'msg-time', text: fmtDur(e.t) });
        if (e.type === 'chat') return h('div', { class: 'msg' }, h('div', { class: 'msg-name', text: d.name || e.name }), h('div', { class: 'msg-row' }, h('div', { class: 'bubble', text: d.kind === 'solution' ? `✍️ 풀이 공유: ${d.data?.title}` : d.text }), at));
        const txt = e.type === 'answer' ? `${d.correct === 1 ? '⭕' : d.correct === 0 ? '❌' : '✍️'} ${e.name}: ${flatTitle(d.itemId)} "${d.answer}"`
          : e.type === 'nav' ? `➡ ${e.name || ''} ${flatTitle(d.itemId)}` : e.type === 'join' ? `🙋 ${e.name} 들어옴` : e.type === 'leave' ? `👋 ${e.name} 나감`
            : e.type === 'call' ? `📞 ${e.name} 통화 시작` : `💬 ${e.name}: ${d.text}`;
        return h('div', { class: 'msg system' }, txt, ' ', at);
      }));
      chat.scrollTop = chat.scrollHeight;
    }
    last = { item: stt.item, key, logN: stt.log.length };
  }

  function toggle() {
    playing = !playing;
    playBtn.textContent = playing ? '⏸' : '▶';
    if (!playing) { cancelAnimationFrame(raf); return; }
    if (t >= total) t = 0;
    let prev = performance.now();
    const tick = (now) => {
      t = Math.min(total, t + (now - prev) * speed);
      prev = now;
      renderAt();
      if (t < total && playing) raf = requestAnimationFrame(tick);
      else { playing = false; playBtn.textContent = '▶'; }
    };
    raf = requestAnimationFrame(tick);
  }

  function drawSummary(text, by) {
    clear(summary);
    if (text) summary.append(mdEl(text), h('p', { class: 'muted small', text: `정리: ${by || ''}` }));
    else summary.append(h('p', { class: 'muted', text: '아직 정리가 없습니다.' }));
    const edit = h('button', { class: 'btn small', text: '✏️ 직접 쓰기', onclick: async () => {
      const v = await ask('정리 쓰기', { multiline: true, value: text || '' });
      if (v === null) return;
      await put(`/api/sessions/${s.id}/summary`, { text: v });
      drawSummary(v, state.me.name);
    } });
    const viaClaude = h('button', { class: 'btn small', text: '🤖 Claude 에게 정리 부탁', onclick: () => toast(sendToClaude(connectorPrompt.session(s.id)), { ms: 6000 }) });
    const viaApi = aiConf.hasKey ? h('button', { class: 'btn small', text: '⚡ 바로 정리', onclick: async (e) => {
      e.target.disabled = true;
      e.target.textContent = '정리하는 중…';
      try {
        const tr = await get(`/api/sessions/${s.id}/transcript`);
        const out = await summarizeWithApi(tr.text, s.roomTitle);
        await put(`/api/sessions/${s.id}/summary`, { text: out, by: 'Claude' });
        drawSummary(out, 'Claude');
      } catch (er) { toast(er.message, { kind: 'error' }); e.target.disabled = false; e.target.textContent = '⚡ 바로 정리'; }
    } }) : null;
    summary.append(h('div', { class: 'row wrap' }, viaApi, viaClaude, edit));
  }

  drawSummary(s.summary, s.summaryBy);
  renderAt();
  return () => { cancelAnimationFrame(raf); ink.destroy(); };
}

export { md };
