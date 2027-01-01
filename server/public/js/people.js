// 풀이 기록, 질문함, 친구·대화, 풀이 공유
import { get, post, put, del, bus, session } from './api.js';
import { h, clear, toast, modal, fmtTime, fmtDur, confirmBox, debounce } from './util.js';
import { mdEl, mdInline } from './md.js';
import { gradeCard } from './dictation.js';
import { InkCanvas, inkToolbar } from './ink.js';
import { call } from './rtc.js';
import { state, go, loadFriends, userPicker } from './app.js';

// ---------- 풀이 보기 (재생) ----------
function replayBox(strokes, { autoplay = true } = {}) {
  const wrap = h('div', { class: 'replay-ink' });
  const ink = new InkCanvas(wrap, { readOnly: true });
  ink.load(strokes);
  const bar = h('div', { class: 'progress' }, h('div', { class: 'progress-fill' }));
  const speed = h('select', {}, [1, 2, 4, 8].map((v) => h('option', { value: v, text: `${v}배`, selected: v === 2 })));
  const play = () => ink.replay({ speed: Number(speed.value), onProgress: (p) => { bar.firstChild.style.width = `${p * 100}%`; } });
  const box = h('div', { class: 'replay' },
    h('div', { class: 'row' }, h('button', { class: 'btn small', text: '▶ 풀이 과정 재생', onclick: play }), speed,
      h('button', { class: 'btn small', text: '⏹ 전체 보기', onclick: () => ink.stopReplay() }), bar),
    wrap);
  if (autoplay && strokes.length) setTimeout(play, 300);
  return { box, ink };
}

function itemSnapshotEl(it) {
  if (!it || !it.title && !it.body) return null;
  return h('div', { class: 'snapshot' },
    h('strong', { text: `${it.kind === 'concept' ? '📖' : '✏️'} ${it.title || ''}` }),
    mdEl(it.body || ''),
    it.choices?.length ? h('ol', { class: 'snap-choices' }, it.choices.map((c) => h('li', { html: mdInline(c) }))) : null);
}

export async function openSolution(code) {
  let s;
  try { s = (await get(`/api/solutions/${code}`)).solution; } catch (e) { toast(e.message, { kind: 'error' }); return; }
  const { box, ink } = replayBox(s.strokes);
  modal(`✍️ ${s.author.name} 님의 풀이`, h('div', { class: 'solution-view' },
    itemSnapshotEl(s.item),
    s.text ? h('div', { class: 'sol-text' }, mdEl(s.text)) : null,
    s.strokes.length ? box : h('p', { class: 'muted', text: '손글씨 노트 없이 글로만 쓴 풀이입니다.' }),
    h('p', { class: 'muted small', text: fmtTime(s.createdAt) })), [{ label: '닫기' }], { wide: true, onClose: () => ink.destroy() });
}

// 내 풀이를 대화방에 보낸다
export async function shareSolutionDialog({ itemId, questionId, title, strokes }) {
  if (!strokes.length) { toast('노트에 풀이를 먼저 써 주세요'); return; }
  const [chatsR, friends] = await Promise.all([get('/api/chats'), loadFriends()]);
  const sel = h('select', {},
    chatsR.chats.length ? h('optgroup', { label: '대화방' }, chatsR.chats.map((c) => h('option', { value: `c:${c.id}`, text: `${c.kind === 'room' ? '👥' : '💬'} ${c.name}` }))) : null,
    friends.length ? h('optgroup', { label: '친구 (새 1:1 대화)' }, friends.map((f) => h('option', { value: `u:${f.username}`, text: `🙂 ${f.name}` }))) : null);
  if (!sel.options.length) { toast('친구를 먼저 추가하세요'); return; }
  const text = h('textarea', { rows: 3, placeholder: '풀이에 덧붙일 말 (선택). 예: 둘째 줄에서 양변에 2를 곱했어' });
  modal('📤 내 풀이 공유', h('div', {},
    h('p', { class: 'muted', text: `"${title}" 의 풀이 노트(쓴 순서 그대로)와 문제 내용을 보냅니다. 받은 사람은 풀이 과정을 재생해 볼 수 있어요.` }),
    h('label', { class: 'field' }, '보낼 곳', sel), h('label', { class: 'field' }, '설명', text)), [
    { label: '취소' },
    { label: '보내기', kind: 'primary', onClick: async () => {
      try {
        const { code } = await post('/api/solutions', { itemId, questionId, strokes, text: text.value });
        let chatId = sel.value.startsWith('c:') ? Number(sel.value.slice(2)) : null;
        if (!chatId) chatId = (await post('/api/chats', { usernames: [sel.value.slice(2)] })).chat.id;
        await post(`/api/chats/${chatId}/messages`, { text: text.value, kind: 'solution', data: { code } });
        toast('풀이를 보냈어요', { action: '대화 보기', onAction: () => go(`#/chats/${chatId}`) });
      } catch (e) { toast(e.message, { kind: 'error' }); return false; }
    } },
  ]);
}

// 질문에 직접 풀어서 답하기 (캔버스)
function answerWithSolution(qn, onDone) {
  const wrap = h('div', { class: 'answer-ink' });
  const scroll = h('div', { class: 'note-scroll short' }, wrap);
  const ink = new InkCanvas(wrap, {});
  const text = h('textarea', { rows: 3, placeholder: '설명 (선택)' });
  modal(`✍️ ${qn.from.name} 님의 질문에 풀이로 답하기`, h('div', { class: 'solution-view' },
    h('div', { class: 'expl-q', text: `Q. ${qn.text}` }),
    itemSnapshotEl(qn.item),
    qn.hasImage ? h('details', {}, h('summary', { text: `${qn.from.name} 님의 노트 보기` }), h('img', { class: 'q-img', src: `/api/questions/${qn.id}/image?token=${encodeURIComponent(session.token)}` })) : null,
    inkToolbar(ink, { h }), scroll, text), [
    { label: '취소' },
    { label: '풀이 보내기', kind: 'primary', onClick: async () => {
      if (ink.isEmpty() && !text.value.trim()) { toast('풀이를 쓰세요'); return false; }
      try {
        let solution = null;
        if (!ink.isEmpty()) solution = (await post('/api/solutions', { questionId: qn.id, strokes: ink.visible(), text: text.value })).code;
        await post(`/api/questions/${qn.id}/answer`, { text: text.value, solution });
        toast('풀이를 보냈어요');
        onDone?.();
      } catch (e) { toast(e.message, { kind: 'error' }); return false; }
    } },
  ], { wide: true, onClose: () => ink.destroy() });
}

// ---------- 풀이 기록 ----------
// userId: 감독관이 보는 관리학생의 기록 (학생이 정한 학년·과목 범위 안만)
export async function viewRecords(el, { userId } = {}) {
  const other = !!userId;
  const r = await get(other ? `/api/students/${userId}/attempts` : '/api/attempts');
  el.append(h('div', { class: 'page-head' }, h('h1', { text: other ? `📝 ${r.student?.name || '관리학생'} 님의 풀이 기록` : '📝 풀이 기록' }),
    other ? h('p', { class: 'muted' }, '관리학생 · 볼 수 있는 범위: ', ...(r.student?.scopes || []).map((x) => h('span', { class: 'badge', text: x })))
      : h('p', { class: 'muted', text: '제출한 문제와 그때 쓴 풀이 노트가 남아 있어요. ▶ 를 누르면 풀이 과정을 다시 볼 수 있어요.' })));
  // 내 기록 화면: 관리학생이 있으면 그 학생들의 기록으로 가는 버튼
  if (!other) {
    const st = (await get('/api/students').catch(() => ({ students: [] }))).students;
    if (st.length) el.append(h('div', { class: 'row wrap students-row' }, h('strong', { text: '👀 관리학생 기록:' }),
      st.map((x) => h('a', { class: 'btn small', href: `#/records/${x.id}`, title: x.scopes.join(', '), text: `${x.name} (${x.scopes.join(', ')})` }))));
  } else el.append(h('p', {}, h('a', { class: 'btn small', href: '#/records', text: '← 내 기록' })));
  if (!r.attempts.length) { el.append(h('div', { class: 'empty', text: other ? '볼 수 있는 범위 안에 제출한 문제가 아직 없습니다.' : '아직 제출한 문제가 없습니다.' })); return; }
  const total = r.attempts.filter((a) => a.correct !== null);
  const ok = total.filter((a) => a.correct === 1).length;
  el.append(h('div', { class: 'stats-row' },
    h('div', { class: 'stat' }, h('b', { text: r.attempts.length }), h('span', { text: '번 제출' })),
    h('div', { class: 'stat' }, h('b', { text: total.length ? `${Math.round((ok / total.length) * 100)}%` : '-' }), h('span', { text: '정답률' })),
    h('div', { class: 'stat' }, h('b', { text: new Set(r.attempts.filter((a) => a.correct === 0).map((a) => a.item_id)).size }), h('span', { text: '틀린 문제' }))));
  let day = '';
  const list = h('div', { class: 'list' });
  for (const a of r.attempts) {
    const d = new Date(a.created_at).toLocaleDateString('ko-KR', { month: 'long', day: 'numeric', weekday: 'short' });
    if (d !== day) { day = d; list.append(h('h3', { class: 'day', text: d })); }
    list.append(h('div', { class: 'list-row' },
      h('span', { class: 'big-icon', text: a.correct === 1 ? '⭕' : a.correct === 0 ? '❌' : '✍️' }),
      h('div', { class: 'grow' },
        h('div', {}, h('strong', { text: a.item_title }), a.room_id ? h('span', { class: 'badge', text: '👥 스터디' }) : null),
        h('div', { class: 'muted small', text: `${other && a.workbook_grade ? `[${[a.workbook_grade, a.workbook_subject].filter(Boolean).join(' ')}] ` : ''}${a.workbook_title} › ${a.unit_title}${a.answer ? ` · 답 "${a.answer.slice(0, 40)}"` : ''}${a.graded_at ? ` · 🤖 ${a.score} / ${a.max_score}점` : a.grade_requested_at ? ' · 채점 기다리는 중' : ''} · ${fmtTime(a.created_at)}${a.duration_ms ? ` · ${fmtDur(a.duration_ms)}` : ''}` })),
      a.has_strokes || (other && (a.has_image || a.graded_at)) ? h('button', { class: 'btn small', text: '▶ 풀이 보기', onclick: () => showAttempt(a.id, { other }) }) : null,
      other ? null : h('button', { class: 'btn small', text: '다시 풀기', onclick: () => go(`#/s/${a.workbook_id}/${a.item_id}`) })));
  }
  el.append(list);
}

async function showAttempt(id, { other = false } = {}) {
  const r = await get(`/api/attempts/${id}`);
  const a = r.attempt;
  const { box, ink } = replayBox(a.strokes);
  modal(`${a.correct === 1 ? '⭕' : a.correct === 0 ? '❌' : '✍️'} ${a.item_title}`, h('div', { class: 'solution-view' },
    itemSnapshotEl(r.item),
    r.grade ? gradeCard(r.grade, { item: r.item })
      : h('p', {}, h('strong', { text: '내 답: ' }), a.answer, h('span', { class: 'muted', text: ` (정답: ${String(r.item.answer || '').split('|')[0]})` })),
    other && a.has_image ? h('img', { class: 'attempt-img', src: `/api/attempts/${a.id}/image.png?token=${encodeURIComponent(session.token)}`, alt: '제출한 답안' }) : null,
    box), [
    other ? null : { label: '📤 이 풀이 공유', onClick: () => { shareSolutionDialog({ itemId: a.item_id, title: a.item_title, strokes: a.strokes }); } },
    { label: '닫기', kind: 'primary' },
  ].filter(Boolean), { wide: true, onClose: () => ink.destroy() });
}

// ---------- 오답노트 ----------
const WHY = ['계산 실수', '개념을 몰랐음', '문제를 잘못 읽음', '헷갈렸음', '시간이 부족했음', '찍었음'];
const ansText = (it) => {
  if (it.answer === undefined || it.answer === null || it.answer === '') return '';
  return it.type === 'choice' ? ('①②③④⑤⑥⑦⑧⑨⑩'[Number(it.answer) - 1] || String(it.answer)) : String(it.answer).split('|')[0];
};
const myAnsText = (it, a) => (it.type === 'choice' ? ('①②③④⑤⑥⑦⑧⑨⑩'[Number(a) - 1] || a) : a);

export async function viewWrongNote(el) {
  const all = (await get('/api/wrongnote')).items;
  let tab = sessionStorage.getItem('pulgo.wrongTab') || 'todo';
  let wbSel = sessionStorage.getItem('pulgo.wrongWb') || '';
  el.append(h('div', { class: 'page-head' }, h('h1', { text: '📕 오답노트' }),
    h('p', { class: 'muted', text: '틀린 문제가 저절로 모여요. 다시 풀어서 맞히면 "해결한 문제" 로 옮겨져요. 왜 틀렸는지 적어 두면 같은 실수를 줄일 수 있어요.' })));
  if (!all.length) {
    el.append(h('div', { class: 'empty' }, h('p', { text: '아직 틀린 문제가 없어요. 👍' }), h('p', { class: 'small', text: '문제를 풀다 틀리면 여기에 모여요. 맞혔지만 다시 볼 문제는 풀이 화면의 "📕 오답노트에 넣기" 로 넣을 수 있어요.' })));
    return;
  }
  const todoN = all.filter((x) => !x.resolved).length;
  el.append(h('div', { class: 'stats-row' },
    h('div', { class: 'stat' }, h('b', { text: todoN }), h('span', { text: '다시 풀 문제' })),
    h('div', { class: 'stat' }, h('b', { text: all.length - todoN }), h('span', { text: '해결한 문제' })),
    h('div', { class: 'stat' }, h('b', { text: all.reduce((n, x) => n + x.wrongs, 0) }), h('span', { text: '번 틀림 (모두)' }))));
  const tabs = h('div', { class: 'tabs' });
  const wbs = [...new Map(all.map((x) => [x.workbook.id, x.workbook])).values()];
  const sel = h('select', { onchange: () => { wbSel = sel.value; draw(); } }, h('option', { value: '', text: '모든 문제집' }),
    wbs.map((w) => h('option', { value: w.id, text: `${w.cover} ${w.title} (${all.filter((x) => x.workbook.id === w.id && !x.resolved).length})`, selected: String(w.id) === wbSel })));
  const startBtn = h('button', { class: 'btn primary' });
  const list = h('div', { class: 'wn-list' });
  el.append(h('div', { class: 'section-head' }, tabs, h('span', { class: 'grow' }), sel, startBtn), list);

  function draw() {
    sessionStorage.setItem('pulgo.wrongTab', tab);
    sessionStorage.setItem('pulgo.wrongWb', wbSel);
    clear(tabs).append(...[['todo', '❌ 다시 풀 문제'], ['done', '⭕ 해결한 문제'], ['all', '전체']].map(([k, l]) =>
      h('button', { class: `tab ${tab === k ? 'on' : ''}`, text: l, onclick: () => { tab = k; draw(); } })));
    const shown = all.filter((x) => (tab === 'all' || (tab === 'todo' ? !x.resolved : x.resolved)) && (!wbSel || String(x.workbook.id) === wbSel));
    startBtn.textContent = `▶ ${tab === 'done' ? '복습하기' : '다시 풀기 시작'} (${shown.length}문제)`;
    startBtn.disabled = !shown.length;
    startBtn.onclick = () => startQueue(shown);
    clear(list);
    if (!shown.length) list.append(h('div', { class: 'empty', text: tab === 'todo' ? '다시 풀 문제가 없어요. 모두 해결했어요! 🎉' : '해당하는 문제가 없어요.' }));
    let lastWb = null;
    for (const x of shown) {
      if (x.workbook.id !== lastWb) {
        lastWb = x.workbook.id;
        list.append(h('h3', { class: 'day' }, h('a', { href: `#/w/${x.workbook.id}`, text: `${x.workbook.cover} ${x.workbook.title}` })));
      }
      list.append(card(x));
    }
  }

  function startQueue(items) {
    sessionStorage.setItem('pulgo.queue', JSON.stringify({ label: tab === 'done' ? '오답 복습' : '오답 다시 풀기', list: items.map((x) => ({ w: x.workbook.id, i: x.item.id })) }));
    go(`#/s/${items[0].workbook.id}/${items[0].item.id}`);
  }

  function card(x) {
    const it = x.item;
    const memo = h('textarea', { rows: 2, value: x.memo, placeholder: '왜 틀렸을까? 다음에는 어떻게 풀까? (나만 보여요)' });
    const saved = h('span', { class: 'muted small' });
    const save = debounce(async () => {
      try { await put(`/api/wrongnote/${it.id}`, { memo: memo.value }); x.memo = memo.value; saved.textContent = '저장됨'; } catch (e) { saved.textContent = `저장 못 함: ${e.message}`; }
    }, 800);
    memo.oninput = () => { saved.textContent = '…'; save(); };
    const why = h('div', { class: 'chips' }, WHY.map((w) => h('button', { class: `chip ${x.memo.includes(w) ? 'on' : ''}`, text: w, onclick: (e) => {
      const has = memo.value.includes(w);
      memo.value = has ? memo.value.replace(w, '').replace(/^[\s,·]+|[\s,·]+$/g, '').replace(/\s*·\s*·\s*/g, ' · ') : (memo.value ? `${w} · ${memo.value}` : w);
      e.target.classList.toggle('on', !has);
      memo.oninput();
    } })));
    const answer = h('div', { class: 'wn-answer', hidden: true },
      h('div', {}, h('strong', { text: it.type === 'essay' ? '모범 답안: ' : '정답: ' }), h('span', { html: mdInline(ansText(it)) })),
      it.explanation ? h('div', { class: 'expl' }, h('strong', { text: '해설' }), mdEl(it.explanation)) : null);
    const showAns = ansText(it) ? h('button', { class: 'btn small', text: '👀 정답·해설 보기', onclick: (e) => { answer.hidden = !answer.hidden; e.target.textContent = answer.hidden ? '👀 정답·해설 보기' : '🙈 정답 가리기'; } }) : null;
    const row = h('div', { class: 'wn-card' },
      h('div', { class: 'wn-meta' },
        h('span', { class: `badge ${x.resolved ? 'ok' : 'live'}`, text: x.resolved ? '⭕ 해결' : '❌ 다시 풀 문제' }),
        x.added && !x.wrongs ? h('span', { class: 'badge', text: '📌 직접 넣음' }) : null,
        h('span', { class: 'muted small', text: `${x.unitTitle}${x.wrongs ? ` · 틀림 ${x.wrongs}번 / 제출 ${x.tries}번` : ''}${x.lastWrongAt ? ` · 마지막으로 틀린 날 ${fmtTime(x.lastWrongAt)}` : ''}` })),
      itemSnapshotEl(it),
      x.wrongAnswer !== null ? h('p', { class: 'wn-my' }, h('strong', { text: '내가 쓴 답: ' }), h('span', { class: 'wrong-ans', html: mdInline(String(myAnsText(it, x.wrongAnswer))) })) : null,
      answer,
      h('div', { class: 'wn-memo' }, why, memo, saved),
      h('div', { class: 'row wrap' },
        h('button', { class: 'btn primary', text: '✏️ 다시 풀기', onclick: () => { sessionStorage.removeItem('pulgo.queue'); go(`#/s/${x.workbook.id}/${it.id}`); } }),
        showAns,
        x.wrongHasStrokes ? h('button', { class: 'btn small', text: '▶ 그때 내 풀이 보기', onclick: () => showAttempt(x.wrongAttemptId) }) : null,
        h('span', { class: 'grow' }),
        h('button', { class: 'btn small', text: '오답노트에서 빼기', title: '다음에 또 틀리면 다시 들어와요', onclick: async () => {
          await put(`/api/wrongnote/${it.id}`, { hidden: true });
          all.splice(all.indexOf(x), 1);
          toast('뺐어요. 다음에 또 틀리면 다시 들어와요');
          draw();
        } })));
    return row;
  }
  draw();
}

// ---------- 질문함 ----------
export async function viewQuestions(el, { box = 'mine' } = {}) {
  el.append(h('div', { class: 'page-head' }, h('h1', { text: '❓ 질문' }),
    h('div', { class: 'tabs' },
      h('a', { class: `tab ${box === 'mine' ? 'on' : ''}`, href: '#/questions', text: '내가 한 질문' }),
      h('a', { class: `tab ${box === 'inbox' ? 'on' : ''}`, href: '#/questions/inbox', text: '나에게 온 질문' }))));
  const list = h('div', { class: 'list' });
  el.append(list);
  const load = async () => {
    const r = await get(`/api/questions?box=${box}`);
    clear(list);
    if (!r.questions.length) list.append(h('div', { class: 'empty', text: box === 'inbox' ? '나에게 온 질문이 없습니다.' : '아직 한 질문이 없습니다. 문제를 풀다가 🤖 AI·질문 을 누르세요.' }));
    for (const x of r.questions) {
      const card = h('div', { class: `q-card ${x.status}` },
        h('div', { class: 'expl-meta' },
          h('strong', { text: box === 'inbox' ? `${x.from.name} 님` : x.to ? `→ ${x.to.name} 님` : '→ 🤖 Claude' }),
          h('span', { class: `badge ${x.status === 'answered' ? 'ok' : ''}`, text: x.status === 'answered' ? '답변 완료' : '기다리는 중' }),
          h('span', { class: 'muted small', text: fmtTime(x.createdAt) })),
        x.itemTitle ? h('a', { class: 'small', href: x.workbookId ? `#/s/${x.workbookId}/${x.itemId}` : '#', text: `📘 ${x.workbookTitle} › ${x.itemTitle}` }) : null,
        h('div', { class: 'expl-q', text: x.text }),
        box === 'inbox' ? itemSnapshotEl(x.item) : null,
        x.hasImage ? h('details', {}, h('summary', { text: '노트 그림' }), h('img', { class: 'q-img', src: `/api/questions/${x.id}/image?token=${encodeURIComponent(session.token)}` })) : null,
        x.answers.map((e) => h('div', { class: 'expl-card' },
          h('div', { class: 'expl-meta' }, h('strong', { text: e.source === 'claude' ? `🤖 ${e.author || 'Claude'}` : e.source === 'api' ? `⚡ ${e.author}` : `👩‍🏫 ${e.author}` }), h('span', { class: 'muted small', text: fmtTime(e.createdAt) })),
          mdEl(e.text), e.solution ? h('button', { class: 'btn small', text: '✍️ 풀이 노트 보기', onclick: () => openSolution(e.solution) }) : null)));
      if (box === 'inbox') {
        const ta = h('textarea', { rows: 2, placeholder: '글로 답하기' });
        card.append(h('div', { class: 'ask-box' }, ta, h('div', { class: 'row' },
          h('button', { class: 'btn primary', text: '✍️ 풀어서 답하기', onclick: () => answerWithSolution(x, load) }),
          h('button', { class: 'btn', text: '글로 답하기', onclick: async () => {
            if (!ta.value.trim()) return;
            await post(`/api/questions/${x.id}/answer`, { text: ta.value });
            toast('답을 보냈어요');
            load();
          } }))));
      }
      list.append(card);
    }
  };
  await load();
  return bus.on(box === 'inbox' ? 'question' : 'explanation', load);
}

// ---------- 친구·대화 ----------
export async function viewChats(el, { chatId } = {}) {
  el.classList.add('full');
  const left = h('aside', { class: 'chat-side' });
  const right = h('section', { class: 'chat-main' });
  el.append(h('div', { class: `chat-layout ${chatId ? 'has-chat' : ''}` }, left, right));
  const offs = [];

  async function renderSide() {
    const [fr, ch] = await Promise.all([loadFriends(true), get('/api/chats')]);
    clear(left).append(
      h('div', { class: 'side-head' }, h('h2', { text: '친구' }),
        h('button', { class: 'btn small', text: '+ 친구', onclick: addFriend })),
      h('div', { class: 'friend-list' }, fr.length ? fr.map((f) => h('div', { class: 'friend' },
        h('span', { class: `dot ${f.online ? 'on' : ''}` }),
        h('span', { class: 'grow' }, `${f.role === 'teacher' ? '👩‍🏫 ' : ''}${f.name}`,
          f.student ? h('span', { class: 'badge sup', title: `볼 수 있는 기록: ${f.scopes.join(', ')}`, text: '관리학생' }) : null,
          f.supervisor ? h('span', { class: 'badge sup', title: `내 기록을 보는 범위: ${f.supScopes.join(', ')}`, text: '감독관' }) : null),
        h('span', { class: 'muted small', text: f.username }),
        f.student ? h('button', { class: 'icon-btn', title: '풀이 기록 보기', text: '📝', onclick: () => go(`#/records/${f.id}`) }) : null,
        h('button', { class: 'icon-btn', title: '대화', text: '💬', onclick: async () => { const r = await post('/api/chats', { usernames: [f.username] }); go(`#/chats/${r.chat.id}`); } }),
        f.friend && !f.student && !f.supervisor ? h('button', { class: 'icon-btn', title: '친구 삭제', text: '✕', onclick: async () => { if (await confirmBox('친구 삭제', `${f.name} 님을 친구에서 뺄까요?`)) { await del(`/api/friends/${f.id}`); renderSide(); } } }) : null))
        : h('p', { class: 'muted small', text: '아이디로 친구를 추가하세요.' })),
      h('div', { class: 'side-head' }, h('h2', { text: '대화' }), h('button', { class: 'btn small', text: '+ 단체방', onclick: () => newGroup(fr) })),
      h('div', { class: 'chat-list' }, ch.chats.map((c) => h('a', { class: `chat-item ${c.id === Number(chatId) ? 'on' : ''}`, href: `#/chats/${c.id}` },
        h('span', { class: 'big-icon', text: c.kind === 'room' ? '👥' : c.kind === 'group' ? '👪' : '🙂' }),
        h('div', { class: 'grow' }, h('div', {}, h('strong', { text: c.name }), c.inCall ? h('span', { class: 'badge live', text: c.inCall.video ? '🎥 통화 중' : '📞 통화 중' }) : null),
          h('div', { class: 'muted small ellipsis', text: c.lastMessage ? `${c.lastMessage.user ? `${c.lastMessage.user.name}: ` : ''}${msgPreview(c.lastMessage)}` : '' })),
        c.unread ? h('span', { class: 'unread', text: c.unread }) : null))));
  }

  async function addFriend() {
    const fr = await loadFriends(true);
    const mine = new Set(fr.map((f) => f.username));
    const pick = userPicker();
    modal('친구 추가', h('div', {}, h('p', { class: 'muted small', text: '아이디나 이름으로 찾아서 골라 주세요. 여러 명을 한 번에 추가할 수 있어요.' }), pick.el), [
      { label: '취소' },
      { label: '추가', kind: 'primary', onClick: async () => {
        const names = pick.usernames.filter((n) => !mine.has(n));
        if (!names.length) { toast(pick.usernames.length ? '이미 친구예요' : '추가할 사람을 골라 주세요', { kind: 'error' }); return false; }
        try {
          for (const n of names) await post('/api/friends', { username: n });
          toast(`${names.length}명과 친구가 되었어요`); renderSide();
        } catch (e) { toast(e.message, { kind: 'error' }); return false; }
      } },
    ]);
  }

  function newGroup(fr) {
    if (!fr.length) { toast('친구를 먼저 추가하세요'); return; }
    const name = h('input', { placeholder: '방 이름 (선택)' });
    const boxes = fr.map((f) => h('label', { class: 'check' }, h('input', { type: 'checkbox', value: f.username }), f.name));
    modal('단체방 만들기', h('div', {}, h('label', { class: 'field' }, '이름', name), h('div', { class: 'checks' }, boxes)), [
      { label: '취소' },
      { label: '만들기', kind: 'primary', onClick: async () => {
        const usernames = boxes.map((b) => b.firstChild).filter((x) => x.checked).map((x) => x.value);
        if (!usernames.length) { toast('친구를 고르세요'); return false; }
        const r = await post('/api/chats', { usernames, name: name.value, group: true });
        go(`#/chats/${r.chat.id}`);
      } },
    ]);
  }

  async function renderChat() {
    clear(right);
    if (!chatId) { right.append(h('div', { class: 'empty', text: '왼쪽에서 친구나 대화를 고르세요.' })); return; }
    let chat;
    try { chat = (await get(`/api/chats/${chatId}`)).chat; } catch (e) { right.append(h('div', { class: 'empty', text: e.message })); return; }
    const msgs = h('div', { class: 'messages' });
    const input = h('textarea', { rows: 1, placeholder: '메시지', onkeydown: (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } } });
    const space = `c${chat.id}`;
    right.append(
      h('div', { class: 'chat-head' },
        h('a', { class: 'icon-btn back', href: '#/chats', text: '←' }),
        h('div', { class: 'grow' }, h('strong', { text: chat.name }), h('div', { class: 'muted small', text: chat.members.map((m) => m.name).join(', ') })),
        h('button', { class: 'btn small', title: '음성통화', text: '📞', onclick: () => call.join(space, { video: false, title: chat.name }) }),
        h('button', { class: 'btn small', title: '영상통화', text: '🎥', onclick: () => call.join(space, { video: true, title: chat.name }) }),
        chat.kind === 'group' ? h('button', { class: 'btn small', text: '초대', onclick: async () => {
          const inRoom = new Set(chat.members.map((m) => m.username));
          const pick = userPicker({ friends: (await loadFriends()).filter((f) => !inRoom.has(f.username)) });
          modal('초대', h('div', {}, h('p', { class: 'muted small', text: '아이디나 이름으로 찾거나 친구를 눌러 골라 주세요.' }), pick.el), [
            { label: '취소' },
            { label: '초대하기', kind: 'primary', onClick: async () => {
              const names = pick.usernames.filter((n) => !inRoom.has(n));
              if (!names.length) { toast(pick.usernames.length ? '이미 이 방에 있어요' : '초대할 사람을 골라 주세요', { kind: 'error' }); return false; }
              try { await post(`/api/chats/${chat.id}/invite`, { usernames: names }); toast(`${names.length}명을 초대했어요`); } catch (e) { toast(e.message, { kind: 'error' }); return false; }
            } },
          ]);
        } }) : null,
        chat.kind !== 'room' ? h('button', { class: 'btn small', text: '나가기', onclick: async () => {
          if (await confirmBox('대화방 나가기', '이 대화방에서 나갈까요?')) { await post(`/api/chats/${chat.id}/leave`); go('#/chats'); }
        } }) : null),
      chat.inCall && !call.active ? h('div', { class: 'call-banner' }, h('span', { text: `${chat.inCall.video ? '🎥 영상' : '📞 음성'}통화 중 (${chat.inCall.count}명)` }),
        h('button', { class: 'btn small primary', text: '참여', onclick: () => call.join(space, { video: chat.inCall.video, title: chat.name }) })) : '',
      msgs,
      h('div', { class: 'chat-input' }, input, h('button', { class: 'btn primary', text: '보내기', onclick: send })));
    let oldest = null;
    const load = async (before) => {
      const r = await get(`/api/chats/${chat.id}/messages${before ? `?before=${before}` : ''}`);
      if (!r.messages.length) return;
      oldest = r.messages[0].id;
      const frag = r.messages.map(msgEl);
      if (before) { const hgt = msgs.scrollHeight; msgs.prepend(...frag); msgs.scrollTop = msgs.scrollHeight - hgt; } else { msgs.append(...frag); msgs.scrollTop = msgs.scrollHeight; }
    };
    msgs.addEventListener('scroll', () => { if (msgs.scrollTop < 40 && oldest) { const o = oldest; oldest = null; load(o); } });
    await load();
    async function send() {
      const t = input.value.trim();
      if (!t) return;
      input.value = '';
      try { await post(`/api/chats/${chat.id}/messages`, { text: t }); } catch (e) { toast(e.message, { kind: 'error' }); input.value = t; }
    }
    offs.push(bus.on('message', (m) => {
      if (m.chatId !== chat.id) return;
      const atEnd = msgs.scrollHeight - msgs.scrollTop - msgs.clientHeight < 80;
      msgs.append(msgEl(m));
      if (atEnd || m.user?.id === state.me.id) msgs.scrollTop = msgs.scrollHeight;
      post(`/api/chats/${chat.id}/read`, { messageId: m.id }).catch(() => {});
    }));
    input.focus();
  }

  await Promise.all([renderSide(), renderChat()]);
  offs.push(bus.on('message', () => renderSide()));
  offs.push(bus.on('presence', () => renderSide()));
  offs.push(bus.on('chat', () => renderSide()));
  return () => offs.forEach((f) => f());
}

const msgPreview = (m) => (m.kind === 'item' ? `📘 ${m.data?.title || '문제'}` : m.kind === 'solution' ? `✍️ 풀이: ${m.data?.title || ''}` : m.text);

export function msgEl(m) {
  if (m.kind === 'system') return h('div', { class: 'msg system', text: m.text });
  const mine = m.user?.id === state.me?.id;
  const body = h('div', { class: 'bubble' });
  if (m.kind === 'item' && m.data) {
    body.append(h('a', { class: 'item-card', href: `#/s/${m.data.workbookId}/${m.data.itemId}` }, h('span', { text: '📘 문제 공유' }), h('strong', { text: m.data.title })));
  } else if (m.kind === 'solution' && m.data) {
    body.append(h('button', { class: 'item-card', onclick: () => openSolution(m.data.code) }, h('span', { text: '✍️ 풀이 공유' }), h('strong', { text: m.data.title }), h('span', { class: 'small', text: '눌러서 풀이 과정 보기' })));
  }
  if (m.text) body.append(h('div', { text: m.text }));
  return h('div', { class: `msg ${mine ? 'mine' : ''}` },
    !mine ? h('div', { class: 'msg-name', text: m.user?.name || '' }) : null,
    h('div', { class: 'msg-row' }, body, h('span', { class: 'msg-time', text: fmtTime(m.createdAt) })));
}
