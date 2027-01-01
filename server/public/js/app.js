// 풀고 웹앱 셸: 로그인, 라우터, 홈·내 문제집·스토어, 문제집, 설정, 전역 알림(전화·질문·설명)
import { session, api, get, post, put, patch, del, bus, connectLive, disconnectLive } from './api.js';
import { h, $, clear, toast, modal, ask, confirmBox, fmtTime, copyText, ring, native, platform, deviceName, openExternal, debounce } from './util.js';
import { mdEl } from './md.js';
import { call } from './rtc.js';
import { aiConf, API_AIS, apiOptions, pickApi, makeWorkbookWithApi, AIS, aiName, aiCanMake, anyAiCanMake, chooseAi, aiOptions, pickAi, syncConnectedAis, sendToClaude, connectorPrompt } from './ai.js';

export const state = { me: null, friends: null, studying: null };
export const go = (hash) => { if (location.hash === hash) route(); else location.hash = hash; };

let friendsAt = 0;
export async function loadFriends(force) {
  if (!force && state.friends && Date.now() - friendsAt < 30_000) return state.friends;
  state.friends = (await get('/api/friends')).friends;
  friendsAt = Date.now();
  return state.friends;
}

// ---------- 셸 ----------
const app = $('#app');
let view;
let cleanup = null;
const badge = h('span', { class: 'nav-badge' });

function shell() {
  clear(app);
  const nav = [
    ['#/', '📚', '내 문제집'], ['#/store', '🏪', '문제집 스토어'], ['#/wrong', '📕', '오답노트'], ['#/records', '📝', '기록'], ['#/questions', '❓', '질문'],
    ['#/chats', '💬', '친구·대화'], ['#/rooms', '👥', '그룹스터디'],
  ];
  const navEl = h('nav', { class: 'nav' }, nav.map(([href, icon, label]) => h('a', { href, class: 'nav-item', 'data-href': href },
    h('span', { class: 'nav-icon', text: icon }), h('span', { class: 'nav-label', text: label }), href === '#/chats' ? badge : null)));
  view = h('main', { id: 'view' });
  app.append(h('header', { class: 'topbar' },
    h('a', { class: 'logo', href: '#/' }, h('img', { src: '/icon-192.png', alt: '' }), h('span', { text: '풀고' })),
    navEl,
    // 설정(로그아웃 포함)은 메뉴가 넘쳐도(태블릿 글자 크게 설정 등) 늘 보이게 오른쪽에 고정
    h('a', { href: '#/settings', class: 'nav-item nav-pin', 'data-href': '#/settings', title: '설정·로그아웃' }, h('span', { class: 'nav-icon', text: '⚙️' }), h('span', { class: 'nav-label', text: '설정' })),
    h('span', { class: 'live-dot', title: '실시간 연결' })), view);
}

function setActiveNav(hash) {
  document.querySelectorAll('.nav-item').forEach((a) => {
    const href = a.dataset.href;
    a.classList.toggle('on', href === '#/' ? (hash === '#/' || hash.startsWith('#/w/') || hash.startsWith('#/s/') || hash.startsWith('#/edit/')) : hash.startsWith(href) || (href === '#/rooms' && (hash.startsWith('#/room/') || hash.startsWith('#/session/'))));
  });
}

// ---------- 라우터 ----------
const ROUTES = [
  [/^#\/?$/, () => viewHome],
  [/^#\/w\/(\d+)$/, () => viewWorkbook, (m) => ({ id: m[1] })],
  [/^#\/s\/(\d+)(?:\/(\d+))?$/, async () => (await import('./study.js')).viewStudy, (m) => ({ wbId: m[1], itemId: m[2] })],
  [/^#\/edit\/(\d+)$/, async () => (await import('./editor.js')).viewEditor, (m) => ({ id: m[1] })],
  [/^#\/store(?:\/(public|shared|mine))?$/, () => viewStore, (m) => ({ tab: m[1] || 'all' })],
  [/^#\/find(?:\/(shared))?$/, () => viewStore, (m) => ({ tab: m[1] ? 'shared' : 'public' })],
  [/^#\/wrong$/, async () => (await import('./people.js')).viewWrongNote],
  [/^#\/records(?:\/(\d+))?$/, async () => (await import('./people.js')).viewRecords, (m) => ({ userId: m[1] })],
  [/^#\/questions(?:\/(inbox))?$/, async () => (await import('./people.js')).viewQuestions, (m) => ({ box: m[1] || 'mine' })],
  [/^#\/chats(?:\/(\d+))?$/, async () => (await import('./people.js')).viewChats, (m) => ({ chatId: m[1] })],
  [/^#\/rooms$/, async () => (await import('./room.js')).viewRooms],
  [/^#\/room\/([a-z0-9]+)$/, async () => (await import('./room.js')).viewRoom, (m) => ({ code: m[1] })],
  [/^#\/session\/(\d+)$/, async () => (await import('./room.js')).viewSession, (m) => ({ id: m[1] })],
  [/^#\/settings$/, () => viewSettings],
  [/^#\/admin\/users$/, () => viewAdminUsers],
];

let routing = 0;
async function route() {
  if (!state.me) return;
  const hash = location.hash || '#/';
  const my = ++routing;
  try { cleanup?.(); } catch (e) { console.error(e); }
  cleanup = null;
  clear(view);
  view.className = '';
  setActiveNav(hash);
  for (const [re, load, args] of ROUTES) {
    const m = re.exec(hash);
    if (!m) continue;
    try {
      const fn = await load();
      if (my !== routing) return;
      const c = await fn(view, args ? args(m) : {});
      if (my !== routing) { if (typeof c === 'function') c(); return; }
      cleanup = typeof c === 'function' ? c : null;
    } catch (e) {
      console.error(e);
      view.append(h('div', { class: 'empty' }, h('p', { text: e.message || '화면을 열 수 없습니다' }), h('a', { href: '#/', class: 'btn', text: '홈으로' })));
    }
    return;
  }
  go('#/');
}
window.addEventListener('hashchange', route);

// ---------- 로그인 ----------
// Begent 계정(SSO)이 켜져 있으면 "Begent 계정으로 로그인" 버튼. 아이디·비밀번호 폼은 서버 설정(localLogin)에 따라
let authConf = null;
async function loadAuthConf() {
  if (!authConf) { try { authConf = await get('/api/auth/config'); } catch { authConf = { sso: false, localLogin: 'on', signup: true }; } }
  return authConf;
}
const brand = () => h('div', { class: 'login-brand' }, h('img', { src: '/icon-192.png', alt: '' }), h('h1', { text: '풀고' }), h('p', { text: '개념 → 문제 → 종합테스트, S펜으로 풀고 친구와 함께 공부해요' }));
function loggedIn(r) {
  session.set(r.token, r.user);
  native?.setToken?.(r.token);
  start();
}

// 서버에 풀고 커넥터가 연결된 AI 를 쓰는 AI 에 더한다 (Gemini·ChatGPT 에 연결해 두면 질문할 때 고를 수 있게)
async function syncAis() {
  try {
    const r = await get('/api/ai/grants');
    const added = syncConnectedAis(r.connected);
    if (added.length) toast(`${added.map((k) => AIS[k].name).join('·')} 에도 풀고가 연결돼 있어서 쓰는 AI 에 더했어요. 질문·부탁할 때 고를 수 있어요`, { ms: 7000 });
  } catch { /* 오프라인 */ }
}

async function viewLogin() {
  clear(app);
  const conf = await loadAuthConf();
  let mode = 'login';
  const id = h('input', { autocomplete: 'username', placeholder: '아이디 (영문 소문자·숫자)', autocapitalize: 'none' });
  const pw = h('input', { type: 'password', autocomplete: 'current-password', placeholder: '비밀번호' });
  const name = h('input', { placeholder: '이름 (친구에게 보이는 이름)' });
  const role = h('select', {}, h('option', { value: 'student', text: '학생' }), h('option', { value: 'teacher', text: '선생님·부모님' }));
  const err = h('p', { class: 'error' });
  const extra = h('div', { class: 'signup-only' }, h('label', { class: 'field' }, '이름', name), h('label', { class: 'field' }, '나는', role));
  const btn = h('button', { class: `btn ${conf.sso ? '' : 'primary big'}`, text: '로그인' });
  const toggle = conf.signup ? h('button', { class: 'link', text: '처음이에요 → 회원가입' }) : '';
  const local = h('form', { class: 'login-local' }, h('label', { class: 'field' }, '아이디', id), h('label', { class: 'field' }, '비밀번호', pw), extra, err, btn, toggle);
  extra.hidden = true;
  if (toggle) toggle.addEventListener('click', (e) => {
    e.preventDefault();
    mode = mode === 'login' ? 'signup' : 'login';
    extra.hidden = mode === 'login';
    btn.textContent = mode === 'login' ? '로그인' : '가입하기';
    toggle.textContent = mode === 'login' ? '처음이에요 → 회원가입' : '이미 계정이 있어요 → 로그인';
    pw.autocomplete = mode === 'login' ? 'current-password' : 'new-password';
  });
  local.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.textContent = '';
    btn.disabled = true;
    try {
      const body = { username: id.value.trim().toLowerCase(), password: pw.value, device: deviceName() };
      loggedIn(mode === 'login' ? await post('/api/login', body) : await post('/api/signup', { ...body, name: name.value, role: role.value }));
    } catch (ex) { err.textContent = ex.message; }
    btn.disabled = false;
  });

  const box = h('div', { class: 'login-box' }, brand());
  if (conf.sso) {
    box.append(
      h('a', { class: 'btn primary big sso-btn', href: '/auth/sso/start', text: 'Begent 계정으로 로그인' }),
      h('p', { class: 'muted small', text: 'Begent 계정 하나로 풀고와 Begent 서비스를 모두 씁니다. 계정이 없으면 로그인 화면에서 가입할 수 있어요. 예전 풀고 아이디는 처음 로그인할 때 연결합니다.' }));
    if (conf.localLogin === 'on') box.append(h('details', { class: 'login-more' }, h('summary', { text: '풀고 아이디로 로그인' }), local));
    else if (conf.localLogin === 'admin') box.append(h('details', { class: 'login-more' }, h('summary', { text: '관리자 비상 로그인' }), local));
  } else {
    btn.className = 'btn primary big';
    box.append(local);
  }
  app.append(h('div', { class: 'login-page' }, box));
}

// Begent 계정으로 처음 들어온 사람: 예전 풀고 아이디 연결 또는 새로 시작
async function viewLink(linkToken) {
  clear(app);
  let info;
  try { info = await get(`/api/auth/sso/pending?t=${encodeURIComponent(linkToken)}`); } catch (e) {
    app.append(h('div', { class: 'login-page' }, h('div', { class: 'login-box' }, brand(), h('p', { class: 'error', text: e.message }),
      h('a', { class: 'btn primary big', href: '/auth/sso/start', text: '다시 로그인' }))));
    return;
  }
  const done = (r) => {
    if (r.returnTo?.startsWith('/oauth/')) { location.href = r.returnTo; return; }
    loggedIn(r);
  };
  const id = h('input', { autocomplete: 'username', placeholder: '예전 풀고 아이디', autocapitalize: 'none' });
  const pw = h('input', { type: 'password', autocomplete: 'current-password', placeholder: '비밀번호' });
  const err1 = h('p', { class: 'error' });
  const role = h('select', {}, h('option', { value: 'student', text: '학생' }), h('option', { value: 'teacher', text: '선생님·부모님' }));
  const err2 = h('p', { class: 'error' });
  const existing = h('form', { class: 'card' },
    h('h2', { text: '예전에 풀고를 썼어요' }),
    h('p', { class: 'muted small', text: '예전 아이디·비밀번호를 한 번만 확인하면, 그동안 만든 문제집·풀이 기록·친구를 그대로 씁니다.' }),
    h('label', { class: 'field' }, '아이디', id), h('label', { class: 'field' }, '비밀번호', pw), err1,
    h('button', { class: 'btn primary', text: '연결하고 시작' }));
  existing.addEventListener('submit', async (e) => {
    e.preventDefault(); err1.textContent = '';
    try { done(await post('/api/auth/sso/link', { linkToken, mode: 'existing', username: id.value.trim().toLowerCase(), password: pw.value, device: deviceName() })); } catch (ex) { err1.textContent = ex.message; }
  });
  const fresh = h('div', { class: 'card' },
    h('h2', { text: '처음이에요' }),
    h('p', { class: 'muted small', text: `새 풀고 계정을 만듭니다. 친구가 나를 찾을 아이디는 ${info.suggested} 입니다.` }),
    h('label', { class: 'field' }, '나는', role), err2,
    h('button', { class: 'btn', text: '새로 시작하기', onclick: async () => {
      err2.textContent = '';
      try { done(await post('/api/auth/sso/link', { linkToken, mode: 'new', role: role.value, device: deviceName() })); } catch (ex) { err2.textContent = ex.message; }
    } }));
  app.append(h('div', { class: 'login-page' }, h('div', { class: 'login-box wide' }, brand(),
    h('p', { text: `${info.name || info.username} 님, 환영합니다!` }), existing, fresh)));
}

// ---------- 홈 ----------
async function viewHome(el) {
  const [cur, recent] = await Promise.all([get('/api/position'), get('/api/recent')]);
  const hello = h('div', { class: 'hello' }, h('h1', { text: `${state.me.name} 님, 오늘도 풀어 볼까요?` }));
  if (cur.workbookId && cur.itemId) {
    hello.append(h('a', { class: 'continue-card', href: `#/s/${cur.workbookId}/${cur.itemId}` },
      h('span', { class: 'cc-label', text: '이어서 풀기' }), h('strong', { text: cur.title }),
      h('span', { class: 'muted', text: `${cur.unitTitle} › ${cur.itemTitle}` }),
      h('span', { class: 'muted small', text: `${fmtTime(cur.updatedAt)}${cur.device ? ` · ${cur.device}` : ''}` }),
      h('span', { class: 'cc-go', text: '▶' })));
  }
  el.append(hello);
  if (recent.workbooks.length > 1) {
    el.append(h('h2', { text: '최근에 푼 문제집' }), h('div', { class: 'wb-row' }, recent.workbooks.map((w) => wbCard(w))));
  }
  // 내 문제집 = 내가 만든 문제집 + 스토어에서 받은 문제집 (ebookreader 의 내 서재)
  const [shelfR, storeR] = await Promise.all([get('/api/workbooks?scope=shelf'), get('/api/workbooks?scope=store').catch(() => ({ workbooks: [] }))]);
  const all = shelfR.workbooks;
  const saved = sessionStorage.getItem('pulgo.shelf');
  let shelf = ['all', 'mine', 'got'].includes(saved) ? saved : 'all';
  const tabs = h('div', { class: 'tabs' });
  const tools = h('div', { class: 'row wrap' },
    h('a', { class: 'btn primary', href: '#/store', text: '🏪 스토어에서 받기' }),
    h('button', { class: 'btn', text: '＋ 새 문제집', onclick: newWorkbook }),
    h('button', { class: 'btn', text: '📥 파일 가져오기', onclick: importWorkbook }),
    h('button', { class: 'btn ai', text: '🤖 AI 로 만들기', onclick: aiWorkbook }),
    h('button', { class: 'btn', text: '📖 가진 문제집으로 만들기', onclick: bookGuide }));
  const notice = h('div');
  const filter = wbFilter('pulgo.shelfFilter', () => drawGrid());
  const grid = h('div', { class: 'wb-grid' });
  el.append(h('div', { class: 'section-head' }, h('h2', { text: '📚 내 문제집' }), tabs, h('span', { class: 'grow' }), filter.text), tools, notice, filter.rows, grid);
  const lists = { all, mine: all.filter((w) => w.mine), got: all.filter((w) => !w.mine) };
  // 새로 공유받았거나 그룹스터디로 받은 문제집 중 아직 안 받은 것
  const fresh = storeR.workbooks.filter((w) => (w.via === 'shared' || w.via === 'room') && !w.inLibrary);
  const drawGrid = () => {
    const list = filter.apply(lists[shelf]);
    clear(grid);
    if (!list.length) {
      grid.append(h('div', { class: 'empty' }, filter.active ? h('p', { text: '찾는 문제집이 없어요.' })
        : shelf === 'mine' ? h('p', { text: '아직 만든 문제집이 없어요. 새로 만들거나, 파일을 가져오거나, AI 에게 만들어 달라고 해 보세요.' })
          : h('div', {}, h('p', { text: '아직 내 문제집이 비어 있어요. 문제집 스토어에서 마음에 드는 문제집을 받아 보세요.' }), h('a', { class: 'btn primary', href: '#/store', text: '🏪 문제집 스토어로' }))));
    }
    for (const x of list) grid.append(wbCard(x, { shelf: true }));
  };
  const draw = () => {
    clear(tabs).append(...[['all', '전체', lists.all], ['mine', '✏️ 내가 만든', lists.mine], ['got', '📥 받은', lists.got]].map(([k, l, arr]) =>
      h('button', { class: `tab ${shelf === k ? 'on' : ''}`, text: `${l} ${arr.length}`, onclick: () => { shelf = k; sessionStorage.setItem('pulgo.shelf', k); draw(); } })));
    clear(notice);
    if (fresh.length) {
      notice.append(h('a', { class: 'notice-bar', href: '#/store/shared' }, `🎁 나에게 공유된 문제집이 ${fresh.length}권 있어요: ${fresh.slice(0, 3).map((x) => `「${x.title}」`).join(', ')}${fresh.length > 3 ? ' …' : ''}`, h('strong', { text: ' 스토어에서 받기 ▶' })));
    }
    filter.set(lists[shelf]);
    drawGrid();
  };
  draw();
  // 문제집이 새로 생기거나(AI 커넥터·다른 기기) 앱으로 돌아오면 다시 그린다
  let again = null;
  const redraw = () => {
    clearTimeout(again);
    again = setTimeout(() => {
      if (!/^#\/?$/.test(location.hash || '#/') || !el.isConnected) return;
      const y = window.scrollY;
      route().then(() => window.scrollTo(0, y));
    }, 300);
  };
  // 앱으로 돌아왔을 때는 목록이 바뀐 경우에만 (화면이 깜빡이지 않게)
  const sig = (ws) => ws.map((w) => `${w.id}:${w.updatedAt || ''}`).join(',');
  const recheck = async () => {
    const r = await get('/api/workbooks?scope=shelf').catch(() => null);
    if (r && sig(r.workbooks) !== sig(all)) redraw();
  };
  const offs = [bus.on('workbook-added', redraw), bus.on('resync', recheck)];
  return () => { clearTimeout(again); offs.forEach((off) => off()); };
}

// ---------- 문제집 스토어: 내가 올린 것 + 나에게 공유된 것 + 전체 공개. 📥 받으면 '내 문제집' 에 들어간다 ----------
const STORE_TABS = [['all', '전체'], ['public', '🌐 전체 공개'], ['shared', '🎁 나에게 공유됨'], ['mine', '📤 내가 올린']];
async function viewStore(el, { tab }) {
  el.append(h('div', { class: 'page-head' }, h('h1', { text: '🏪 문제집 스토어' }),
    h('p', { class: 'muted', text: '마음에 드는 문제집을 📥 받으면 "내 문제집" 에 들어가요. 내가 만든 문제집은 여기에 올려서 친구에게 공유하거나 전체 공개할 수 있어요.' }),
    h('div', { class: 'tabs' }, STORE_TABS.map(([k, l]) => h('a', { class: `tab ${tab === k ? 'on' : ''}`, href: k === 'all' ? '#/store' : `#/store/${k}`, text: l })))));
  const r = await get('/api/workbooks?scope=store');
  const inTab = (w) => tab === 'all' || (tab === 'shared' ? w.via === 'shared' || w.via === 'room' : w.via === tab);
  const list = r.workbooks.filter(inTab);
  const filter = wbFilter('pulgo.findFilter', () => drawGrid());
  const only = h('label', { class: 'check' }, h('input', { type: 'checkbox', onchange: () => drawGrid() }), '아직 안 받은 것만');
  const found = h('span', { class: 'muted small' });
  const grid = h('div', { class: 'wb-grid' });
  el.append(h('div', { class: 'row wrap' }, filter.text, tab !== 'mine' ? only : null, h('span', { class: 'grow' }), found,
    h('button', { class: 'btn', text: '📤 내 문제집 올리기', onclick: uploadToStore })), filter.rows, grid);
  filter.set(list);
  const drawGrid = () => {
    const notYet = only.querySelector('input').checked;
    const shown = filter.apply(list, true).filter((x) => !notYet || (!x.inLibrary && !x.mine));
    found.textContent = `${shown.length}권`;
    clear(grid);
    if (!shown.length) {
      grid.append(h('div', { class: 'empty' }, h('p', { text: filter.active || notYet ? '찾는 문제집이 없어요.'
        : tab === 'shared' ? '친구나 선생님이 공유한 문제집, 참가한 그룹스터디의 문제집이 여기에 보여요.'
          : tab === 'mine' ? '아직 스토어에 올린 문제집이 없어요. "📤 내 문제집 올리기" 를 눌러 보세요.' : '아직 올라온 문제집이 없어요.' })));
    }
    // 공개 문제집이 수백 권이라 60권씩 그린다
    let n = 0;
    const more = () => {
      grid.querySelector('.store-more')?.remove();
      for (const x of shown.slice(n, n + 60)) grid.append(wbCard(x, { store: true }));
      n += 60;
      if (n < shown.length) grid.append(h('button', { class: 'btn store-more', text: `더 보기 (${shown.length - n}권 더)`, onclick: more }));
    };
    more();
  };
  drawGrid();
}

// 내가 만든 문제집 중 하나를 골라 스토어에 올린다 (공유 / 전체 공개)
async function uploadToStore() {
  const mine = (await get('/api/workbooks?scope=mine')).workbooks;
  if (!mine.length) { toast('먼저 "내 문제집" 에서 문제집을 만드세요'); return; }
  const sel = h('select', {}, mine.map((w) => h('option', { value: w.id, text: `${w.cover} ${w.title} ${w.visibility === 'private' ? '' : `(${visLabel(w.visibility)})`}` })));
  modal('📤 스토어에 올리기', h('div', {}, h('label', { class: 'field' }, '올릴 문제집', sel),
    h('p', { class: 'muted small', text: '다음 화면에서 공유할 친구를 고르거나 전체 공개를 고릅니다.' })), [
    { label: '취소' },
    { label: '다음', kind: 'primary', onClick: () => { shareDialog(mine.find((w) => w.id === Number(sel.value))); } },
  ]);
}

// ---------- 학년·과목으로 고르기 (내 문제집·스토어) ----------
const LEVELS = [['초', '초등'], ['중', '중학'], ['고', '고등'], ['기타', '기타']];
// 학년 칸: 초·중·고로 시작하지 않는 학년(빈 학년, 유클리드 원론 같은 교양서)은 기타
const levelOf = (g) => (/^[초중고]/.test(g || '') ? g[0] : '기타');
const SUBJECT_GROUPS = [
  ['국어', /국어|독서|문학|언어|화법|작문/], ['수학', /수학|기하|대수|미적분|확률|통계/], ['영어', /영어/],
  ['사회', /사회|역사|한국사|세계사|지리/], ['과학', /과학|물리|화학|생명|지구/], ['도덕·윤리', /도덕|윤리/],
  ['음악·미술·체육', /음악|미술|체육/], ['기술·정보', /기술|실과|정보/], ['통합교과', /바른|슬기로운|즐거운/],
];
// '영어 독해와 작문' 처럼 겹치면 영어가 먼저
const MATCH_ORDER = [...SUBJECT_GROUPS].sort((a, b) => (b[0] === '영어') - (a[0] === '영어'));
export const subjectGroup = (subj) => (MATCH_ORDER.find(([, re]) => re.test(subj || '')) || ['기타'])[0];
const gradeKey = (g) => { const m = /^([초중고])\s*(\d)/.exec(g || ''); return m ? '초중고'.indexOf(m[1]) * 10 + Number(m[2]) : 99; };

function wbFilter(key, onChange) {
  const st = { level: '', grade: '', group: '', subject: '', text: '', ...JSON.parse(sessionStorage.getItem(key) || '{}') };
  let all = [];
  const text = h('input', { type: 'search', class: 'shelf-filter', placeholder: '제목·과목·학년·만든 사람으로 찾기', value: st.text });
  const rows = h('div', { class: 'filter-rows' });
  const save = () => { sessionStorage.setItem(key, JSON.stringify(st)); draw(); onChange(); };
  const chip = (label, on, onclick, n) => h('button', { class: `chip ${on ? 'on' : ''}`, onclick }, label, n !== undefined ? h('span', { class: 'chip-n', text: n }) : null);
  const match = (w, skip = '') => {
    const t = st.text.trim().toLowerCase();
    return (skip === 'level' || !st.level || levelOf(w.grade) === st.level)
      && (skip === 'grade' || !st.grade || w.grade === st.grade)
      && (skip === 'group' || !st.group || subjectGroup(w.subject) === st.group)
      && (skip === 'subject' || !st.subject || w.subject === st.subject)
      && (!t || `${w.title} ${w.subject} ${w.grade} ${w.ownerName}`.toLowerCase().includes(t));
  };
  const count = (skip, pred) => all.filter((w) => match(w, skip) && pred(w)).length;
  function draw() {
    clear(rows);
    if (!all.length) return;
    // 학교
    rows.append(h('div', { class: 'chips' }, h('span', { class: 'filter-label', text: '학년' }),
      chip('전체', !st.level, () => { st.level = ''; st.grade = ''; save(); }),
      LEVELS.filter(([l]) => all.some((w) => levelOf(w.grade) === l)).map(([l, name]) =>
        chip(name, st.level === l, () => { st.level = st.level === l ? '' : l; st.grade = ''; save(); }, count('level', (w) => levelOf(w.grade) === l))),
      st.level ? [h('span', { class: 'filter-sep', text: '›' }),
        [...new Set(all.filter((w) => levelOf(w.grade) === st.level).map((w) => w.grade).filter(Boolean))].sort((a, b) => gradeKey(a) - gradeKey(b)).map((g) =>
          chip(g, st.grade === g, () => { st.grade = st.grade === g ? '' : g; save(); }, count('grade', (w) => w.grade === g)))] : null));
    // 과목
    const groups = [...SUBJECT_GROUPS.map(([g]) => g), '기타'].filter((g) => all.some((w) => subjectGroup(w.subject) === g));
    rows.append(h('div', { class: 'chips' }, h('span', { class: 'filter-label', text: '과목' }),
      chip('전체', !st.group, () => { st.group = ''; st.subject = ''; save(); }),
      groups.map((g) => { const n = count('group', (w) => subjectGroup(w.subject) === g); return n || st.group === g ? chip(g, st.group === g, () => { st.group = st.group === g ? '' : g; st.subject = ''; save(); }, n) : null; })));
    if (st.group) {
      const subs = [...new Set(all.filter((w) => subjectGroup(w.subject) === st.group && match(w, 'subject')).map((w) => w.subject).filter(Boolean))].sort();
      if (subs.length > 1 || st.subject) {
        rows.append(h('div', { class: 'chips sub' }, h('span', { class: 'filter-label', text: '' }),
          subs.map((x) => chip(x, st.subject === x, () => { st.subject = st.subject === x ? '' : x; save(); }, count('subject', (w) => w.subject === x)))));
      }
    }
    const any = st.level || st.grade || st.group || st.subject || st.text;
    if (any) rows.append(h('button', { class: 'btn small filter-reset', text: '✕ 조건 지우기', onclick: () => { Object.assign(st, { level: '', grade: '', group: '', subject: '', text: '' }); text.value = ''; save(); } }));
  }
  text.oninput = () => { st.text = text.value; sessionStorage.setItem(key, JSON.stringify(st)); draw(); onChange(); };
  return {
    text, rows,
    set(list) { all = list; draw(); },
    apply: (list, byGrade) => { const r = list.filter((w) => match(w)); return byGrade ? r.sort((a, b) => gradeKey(a.grade) - gradeKey(b.grade)) : r; },
    get active() { return !!(st.level || st.grade || st.group || st.subject || st.text); },
  };
}

// 받기(내 문제집에 넣기) / 내 문제집에서 빼기
async function toggleLibrary(w) {
  if (w.inLibrary) {
    if (!(await confirmBox('내 문제집에서 빼기', `"${w.title}" 를 내 문제집에서 뺄까요?\n풀이 기록은 남아 있고, 스토어에서 다시 받을 수 있어요.`, '빼기'))) return false;
    await del(`/api/workbooks/${w.id}/library`);
    toast('내 문제집에서 뺐어요');
  } else {
    await post(`/api/workbooks/${w.id}/library`);
    toast('📥 받았어요! "내 문제집" 에 들어갔어요', { action: '내 문제집', onAction: () => go('#/') });
  }
  w.inLibrary = !w.inLibrary;
  return true;
}

const VIA = { public: '🌐 전체 공개', shared: '🎁 나에게 공유', room: '👥 그룹스터디' };
function wbCard(w, { store = false, shelf = false } = {}) {
  const c = w.counts;
  const p = w.progress;
  let action = null;
  if (store && w.mine) {
    action = h('button', { class: 'btn small wb-get', text: '⚙ 공유·공개 설정', onclick: (e) => { e.preventDefault(); e.stopPropagation(); shareDialog(w); } });
  } else if (store) {
    action = h('button', { class: `btn small ${w.inLibrary ? '' : 'primary'} wb-get`, text: w.inLibrary ? '✓ 받음' : '📥 받기', onclick: async (e) => {
      e.preventDefault(); e.stopPropagation();
      if (await toggleLibrary(w)) { action.textContent = w.inLibrary ? '✓ 받음' : '📥 받기'; action.classList.toggle('primary', !w.inLibrary); }
    } });
  }
  const tag = w.mine ? (shelf || store ? storeLabel(w.visibility) : visLabel(w.visibility)) : store ? VIA[w.via] || '' : '';
  return h('a', { class: 'wb-card', href: `#/w/${w.id}` },
    h('div', { class: 'wb-cover', text: w.cover || '📘' }),
    h('div', { class: 'wb-info' },
      h('strong', { class: 'wb-title', text: w.title }),
      h('span', { class: 'muted small', text: [w.subject, w.grade].filter(Boolean).join(' · ') || ' ' }),
      h('span', { class: 'muted small', text: `단원 ${c.units} · 개념 ${c.concepts} · 문제 ${c.problems}` }),
      h('span', { class: 'small' }, !w.mine ? `👤 ${w.ownerName} ` : '✏️ 내가 만든 ', tag, w.origin === 'ai' ? ' 🤖' : ''),
      p && p.tried && c.problems ? h('div', { class: 'mini-progress', title: `맞힌 문제 ${p.solved} / ${c.problems}` }, h('div', { style: { width: `${Math.min(100, (p.solved / c.problems) * 100)}%` } })) : null,
      action));
}
const storeLabel = (v) => ({ private: '· 스토어에 안 올림', users: '· 📤 친구에게 공유 중', public: '· 📤 전체 공개 중' }[v] || '');
const aiCanMakeFor = (ai) => ai.caps.connector !== false && ai.caps.write !== false;
const visLabel = (v) => ({ private: '🔒', users: '👥 공유', public: '🌐 공개' }[v] || '');

async function newWorkbook() {
  const title = await ask('새 문제집', { label: '제목', placeholder: '예: 초5 분수의 덧셈' });
  if (!title) return;
  const r = await post('/api/workbooks', { title, units: [{ title: '1단원', items: [] }] });
  go(`#/edit/${r.workbook.id}`);
}

function importWorkbook() {
  const f = h('input', { type: 'file', accept: '.json,application/json' });
  f.onchange = async () => {
    try {
      const data = JSON.parse(await f.files[0].text());
      const r = await post('/api/workbooks/import', data);
      toast('가져왔어요');
      go(`#/w/${r.workbook.id}`);
    } catch (e) { toast(`가져오지 못했습니다: ${e.message}`, { kind: 'error' }); }
  };
  f.click();
}

async function aiWorkbook() {
  if (!anyAiCanMake() && !aiConf.hasKey) { toast('문제집을 만들 AI 가 없어요. 설정 → AI 연결에서 AI 를 켜거나, AI API 키를 넣으세요', { kind: 'error', ms: 6000 }); return; }
  // 키를 넣은 API(바로 만들기) + 쓰는 AI(커넥터로 부탁) 중에서 고른다. 마지막에 고른 것이 먼저
  const who = h('select', {},
    apiOptions({ label: (a) => `⚡ ${a.name} API 로 바로 만들기 (내 키)` }),
    aiOptions({ make: true, selected: !aiConf.hasKey, label: (a) => `${a.icon} ${a.name} 앱·웹에 부탁 (커넥터)` }));
  if (!who.value) who.selectedIndex = 0;
  const topic = h('textarea', { rows: 5, placeholder: '예: 중2 일차함수, 단원 3개, 단원마다 문제 6개와 종합테스트 4문제\n예: (교재 사진을 AI 에 함께 올리고) 이 교재 3단원을 참고해서' });
  const hint = h('p', { class: 'muted small' });
  const drawHint = () => {
    const v = who.value;
    hint.textContent = v.startsWith('api:')
      ? `${API_AIS[v.slice(4)].name} API 로 이 앱에서 바로 만들어요 (1~3분쯤 걸려요). 사용한 만큼 API 요금이 나와요. 한 번에 단원 2~4개 정도가 잘 돼요.`
      : `${AIS[v.slice(3)]?.name || 'AI'} 에 풀고가 연결되어 있어야 합니다 (⚙️ 설정 → AI 연결). 교재 사진을 함께 올리려면 이 방법을 쓰세요.`;
  };
  who.onchange = drawHint; drawHint();
  modal('🤖 AI 로 문제집 만들기', h('div', {},
    h('label', { class: 'field' }, '만들 AI', who),
    h('label', { class: 'field' }, '부탁할 내용', topic), hint), [
    { label: '취소' },
    { label: '보내기', kind: 'primary', onClick: () => {
      const t = topic.value.trim();
      if (!t) { toast('부탁할 내용을 써 주세요'); return false; }
      const ap = pickApi(who.value);
      if (ap) { makeWorkbookByApi(ap, t); return; }
      pickAi(who.value);
      toast(sendToClaude(connectorPrompt.newWorkbook(t)), { ms: 7000 });
    } },
  ]);
}
// API 키로 문제집을 바로 만들어 등록한다
async function makeWorkbookByApi(p, topic) {
  const name = API_AIS[p].name;
  const status = h('p', { class: 'muted', text: '시작하는 중…' });
  const ctl = { stop: false };
  const wait = modal('📘 문제집을 만드는 중…', h('div', {}, h('p', { text: `${name} 가 문제집을 만들고 있어요. 분량에 따라 1~3분쯤 걸려요. 이 화면을 닫지 마세요.` }), status), [], { onClose: () => { ctl.stop = true; } });
  const t0 = Date.now();
  const tick = setInterval(() => { status.textContent = `${Math.round((Date.now() - t0) / 1000)}초 지남…`; }, 1000);
  try {
    const spec = await makeWorkbookWithApi({ p, topic, onProgress: (n) => { status.textContent = `${Math.round((Date.now() - t0) / 1000)}초 · ${n.toLocaleString()}자 받음`; } });
    if (ctl.stop) return;
    const r = await post('/api/workbooks', spec);
    wait.close();
    const c = spec.units.reduce((a, u) => a + u.items.filter((x) => x.kind === 'problem').length, 0);
    toast(`📘 "${spec.title}" 를 만들었어요 (단원 ${spec.units.length}개, 문제 ${c}개)`, { ms: 7000 });
    go(`#/w/${r.workbook.id}`);
  } catch (e) {
    wait.close();
    toast(e.message, { kind: 'error', ms: 8000 });
  } finally { clearInterval(tick); }
}

// 내가 가진 종이 문제집을 동영상으로 찍어 AI 에게 풀고 문제집으로 만들어 달라고 하는 방법 + 저작권 안내
const COPYRIGHT_NOTE = '구매한 문제집을 옮겨 만든 문제집은 나(와 함께 공부하는 가족)만 쓰세요. 친구에게 공유하거나 스토어에 전체 공개하면 출판사·저자의 저작권을 침해하는 저작권법 위반이 됩니다.';
function bookGuide() {
  if (!aiCanMake() && anyAiCanMake()) aiConf.provider = aiConf.enabled.find((k) => aiCanMakeFor(AIS[k]));
  const can = aiCanMake();
  const step = (n, title, text, ...more) => h('div', { class: 'guide-step' }, h('strong', { text: `${n}. ${title}` }), h('p', { text }), ...more);
  // 내 컴퓨터 파일을 열 수 있는 PC 프로그램: Claude 는 Claude 데스크톱, Gemini 는 Antigravity
  const PC_APPS = { claude: 'Claude 데스크톱', gemini: 'Antigravity(Gemini)' };
  const pcApps = [PC_APPS[aiConf.provider], ...Object.values(PC_APPS)].filter((x, i, a) => x && a.indexOf(x) === i);
  const where = h('input', { placeholder: `예: D:\\문제집\\수학1-1.mp4  (${pcApps.join('·')} 에서 쓸 때만)` });
  modal('📖 내가 가진 문제집으로 풀고 문제집 만들기', h('div', { class: 'book-guide' },
    h('p', { text: '집에 있는 종이 문제집을 동영상으로 찍어 AI 에게 보내면, AI 가 풀고 문제집으로 만들어 등록해 줘요. 풀고에서 풀면 채점·오답노트·AI 설명을 모두 쓸 수 있어요.' }),
    step(1, '📹 문제집 찍기', '첫 페이지부터 끝 페이지까지 한 장씩 넘기며 동영상으로 찍어요. 밝은 곳에서, 글자가 화면에 꽉 차게, 페이지마다 1~2초씩 멈춰 주세요. 정답·해설 페이지도 함께 찍으면 정답이 더 정확해져요. (동영상을 올릴 수 없는 AI 라면 페이지 사진을 여러 장 올려도 돼요.)'),
    step(2, '🤖 AI 에게 부탁하기', `아래에서 부탁할 AI 의 "○○ 에게 부탁 보내기" 를 누르면 부탁 글이 복사되고 그 AI 가 열려요. 그 AI 에 풀고가 연결되어 있어야 해요 (⚙️ 설정 → AI 연결).`,
      h('ul', {},
        h('li', { text: `💻 PC 의 ${pcApps.join(' 또는 ')}: 찍은 동영상을 PC 로 옮기고, 아래 칸에 파일 위치(폴더나 파일 경로)를 적은 뒤 보내기를 누르세요. 위치가 든 부탁 글이 복사되니, 그 프로그램의 입력창에 붙여 넣어 보내면 AI 가 파일을 열어 보고 문제집을 만들어 줘요. 그 프로그램에도 풀고가 연결되어 있어야 해요. (웹 브라우저의 claude.ai·gemini.google.com 은 내 컴퓨터 파일을 열 수 없어요.) 사진 여러 장이면 사진이 든 폴더, PDF 도 돼요.` }),
        h('li', { text: '📱 휴대폰·태블릿 앱: 위치 칸은 비워 두고 보내기를 누른 뒤, AI 앱에서 찍은 동영상을 첨부하고 부탁 글을 붙여 넣어 보내세요.' })),
      h('label', { class: 'field' }, '파일 위치', where)),
    step(3, '✅ 확인하고 고치기', '만들어진 문제집은 "내 문제집 → ✏️ 내가 만든" 에 나만 보기로 들어와요. 몇 문제 풀어 보고, 잘못 옮겨진 곳은 ✏️ 편집에서 고치세요. 문제집이 두꺼우면 단원 몇 개씩 나눠 찍어서 부탁하면 더 정확해요.'),
    h('div', { class: 'notice-bar' }, h('strong', { text: '⚠️ 저작권 주의 ' }), COPYRIGHT_NOTE),
    can ? null : h('p', { class: 'muted small', text: `지금 고른 ${aiName()} 는 풀고에 문제집을 넣을 수 없어요. ⚙️ 설정 → AI 연결에서 Claude 를 고르세요.` })), [
    { label: '닫기' },
    // 쓰는 AI 마다 보내기 버튼
    ...aiConf.enabled.filter((k) => aiCanMakeFor(AIS[k])).map((k, i) => ({ label: `${AIS[k].icon} ${AIS[k].name} 에게 부탁 보내기`, kind: i ? '' : 'primary', onClick: () => {
      aiConf.provider = k;
      toast(sendToClaude(connectorPrompt.fromBook(where.value.trim().replace(/^"|"$/g, ''))), { ms: 7000 });
    } })),
  ], { wide: true });
}

// ---------- 감독관 (설정 → 내 정보) ----------
// 선생님·부모님을 감독관으로 등록하면 내 풀이 기록을 볼 수 있다. 전체 / 학년 / 과목 / 학년+과목
const SUP_GRADES = [['', '전체 학년'], ['초', '초등 전체'], ['중', '중등 전체'], ['고', '고등 전체'],
  ...['초1', '초2', '초3', '초4', '초5', '초6', '중1', '중2', '중3', '고1', '고2', '고3', '자격증', '교양'].map((g) => [g, g])];
const SUP_SUBJECTS = ['국어', '수학', '영어', '사회', '과학', '역사', '한국사', '도덕', '정보', '음악', '미술', '체육', '기술·가정', '한자'];
function supervisorBox() {
  const box = h('div', { class: 'sup-box' });
  const list = h('div', { class: 'list' });
  const who = h('input', { placeholder: '선생님·부모님의 풀고 아이디', autocomplete: 'off' });
  const grade = h('select', {}, SUP_GRADES.map(([v, l]) => h('option', { value: v, text: l })));
  const subject = h('input', { placeholder: '과목 (비우면 전체)', list: 'sup-subjects', autocomplete: 'off' });
  const draw = (sups) => {
    clear(list);
    if (!sups.length) { list.append(h('p', { class: 'muted small', text: '아직 등록한 감독관이 없어요.' })); return; }
    for (const x of sups) list.append(h('div', { class: 'list-row' },
      h('span', { class: 'grow' }, `${x.user.role === 'teacher' ? '👩‍🏫' : '🙂'} ${x.user.name} (${x.user.username})`, h('span', { class: 'badge', text: x.scope })),
      h('button', { class: 'btn small', text: '빼기', onclick: async () => {
        if (!(await confirmBox('감독관 빼기', `${x.user.name} 님이 더 이상 내 "${x.scope}" 기록을 볼 수 없게 할까요?`, '빼기'))) return;
        draw((await del(`/api/me/supervisors/${x.id}`)).supervisors);
      } })));
  };
  const add = async () => {
    const name = who.value.trim();
    if (!name) { toast('감독관의 아이디를 적어 주세요'); return; }
    try {
      const r = await post('/api/me/supervisors', { username: name, grade: grade.value, subject: subject.value.trim() });
      draw(r.supervisors);
      who.value = ''; subject.value = '';
      state.friends = null;
      toast('감독관으로 등록했어요. 친구 목록에도 보여요');
    } catch (e) { toast(e.message, { kind: 'error' }); }
  };
  box.append(h('h3', { text: '👀 감독관 (선생님·부모님)' }),
    h('p', { class: 'muted small', text: '감독관으로 등록한 사람은 내 풀이 기록을 볼 수 있어요. 학년이나 과목을 고르면 그 학년·과목 문제집의 기록만 보여요. 같은 사람을 여러 범위로 등록해도 돼요 (예: 수학 선생님은 "수학", 부모님은 "전체").' }),
    list,
    h('div', { class: 'row wrap sup-add' }, who, grade, subject, h('datalist', { id: 'sup-subjects' }, SUP_SUBJECTS.map((x) => h('option', { value: x }))),
      h('button', { class: 'btn primary', text: '등록', onclick: add })));
  get('/api/me/supervisors').then((r) => draw(r.supervisors)).catch(() => {});
  return box;
}

// ---------- 문제집 ----------
async function viewWorkbook(el, { id }) {
  let wb = (await get(`/api/workbooks/${id}`)).workbook;
  const { flatten, itemIcon, statusIcon } = await import('./study.js');
  let flat = flatten(wb);
  const startId = wb.position?.itemId && flat.some((x) => x.id === wb.position.itemId) ? wb.position.itemId : flat[0]?.id;
  const solved = Object.values(wb.stats).filter((s) => s.last === 1).length;
  const problems = flat.filter((x) => x.kind === 'problem').length;
  el.append(h('div', { class: 'wb-head' },
    h('div', { class: 'wb-cover big', text: wb.cover }),
    h('div', { class: 'grow' },
      h('h1', { text: wb.title }),
      h('p', { class: 'muted', text: `${[wb.subject, wb.grade].filter(Boolean).join(' · ')} · ${wb.mine ? '내 문제집' : `${wb.ownerName} 님`} · ${visLabel(wb.visibility)}` }),
      wb.description ? mdEl(wb.description) : null,
      problems ? h('div', { class: 'progress' }, h('div', { class: 'progress-fill', style: { width: `${(solved / problems) * 100}%` } }), h('span', { class: 'small', text: `맞힌 문제 ${solved} / ${problems}` })) : null,
      h('div', { class: 'row wrap' },
        startId ? h('a', { class: 'btn primary big', href: `#/s/${wb.id}/${startId}`, text: wb.position ? '▶ 이어서 풀기' : '▶ 풀기 시작' }) : null,
        wb.canEdit ? h('a', { class: 'btn', href: `#/edit/${wb.id}`, text: '✏️ 편집' }) : null,
        wb.canEdit ? h('button', { class: 'btn', text: wb.visibility === 'private' ? '📤 스토어에 올리기' : '⚙ 스토어 공유·공개 설정', onclick: () => shareDialog(wb) }) : null,
        wb.mine || wb.visibility === 'public' ? h('button', { class: 'btn', text: '👥 그룹스터디 만들기', onclick: () => createRoom(wb) }) : null,
        !wb.mine ? h('button', { class: `btn ${wb.inLibrary ? '' : 'primary'}`, text: wb.inLibrary ? '내 문제집에서 빼기' : '📥 받기 (내 문제집에 넣기)', onclick: async () => { if (await toggleLibrary(wb)) route(); } }) : null,
        !wb.mine ? h('button', { class: 'btn', text: '📄 복사해서 내 것으로', onclick: async () => { const r = await post(`/api/workbooks/${wb.id}/copy`); toast('복사했어요'); go(`#/w/${r.workbook.id}`); } }) : null,
        h('button', { class: 'btn', text: '🤖 복습 문제 부탁', title: '틀린 문제를 보고 AI 가 약한 개념을 설명하고 복습 문제를 내 줍니다', onclick: async () => { if (await chooseAi()) toast(sendToClaude(connectorPrompt.review(wb.id)), { ms: 6000 }); } }),
        h('a', { class: 'btn', href: `/api/workbooks/${wb.id}/export?token=${encodeURIComponent(session.token)}`, download: '', text: '⬇ 내보내기' }),
        wb.canEdit ? h('button', { class: 'btn danger', text: '🗑', title: '문제집 지우기', onclick: async () => {
          if (await confirmBox('문제집 지우기', `"${wb.title}" 를 지울까요? 풀이 기록도 함께 지워집니다.`, '지우기')) { await del(`/api/workbooks/${wb.id}`); go('#/'); }
        } }) : null))));

  const outline = h('div', { class: 'outline big' });
  const fillOutline = () => {
    clear(outline);
    for (const u of wb.units) {
      const tests = u.items.filter((x) => x.section === 'test');
      const done = tests.filter((x) => wb.stats[x.id]?.last === 1).length;
      outline.append(h('div', { class: 'ol-unit' }, h('span', { text: u.title }), tests.length ? h('span', { class: 'muted small', text: `종합테스트 ${done}/${tests.length}` }) : null));
      if (u.summary) outline.append(h('p', { class: 'muted small unit-sum', text: u.summary }));
      for (const it of flat.filter((x) => x.unit.id === u.id)) {
        outline.append(h('a', { class: `ol-item ${it.id === wb.position?.itemId ? 'on' : ''}`, href: `#/s/${wb.id}/${it.id}` },
          h('span', { text: itemIcon(it) }), h('span', { class: 'grow', text: it.title || '(제목 없음)' }),
          it.personal ? h('span', { class: 'badge extra', text: '나만' }) : null,
          h('span', { text: statusIcon(wb.stats[it.id]) }), wb.comments[it.id] ? h('span', { class: 'muted small', text: `💬${wb.comments[it.id]}` }) : null));
      }
    }
  };
  fillOutline();
  // 비슷한 문제 등 새 문제가 들어오면(AI 앱에 갔다 돌아온 경우 포함) 목차를 바로 다시 그린다
  const refresh = async () => {
    try {
      wb = (await get(`/api/workbooks/${wb.id}`)).workbook;
      flat = flatten(wb);
      fillOutline();
    } catch { /* 다음에 */ }
  };
  const offs = [
    bus.on('items-added', (d) => { if (d.workbookId === wb.id) refresh(); }),
    bus.on('resync', refresh),
  ];
  const talk = h('div', { class: 'comments' });
  const input = h('textarea', { rows: 2, placeholder: '이 문제집에 대해 이야기해요 (질문, 공부 방법, 감상…)' });
  el.append(h('div', { class: 'two-col' },
    h('section', {}, h('h2', { text: '목차' }), outline),
    h('section', {}, h('h2', { text: '💬 학습토론' }), talk,
      h('div', { class: 'ask-box' }, input, h('button', { class: 'btn primary', text: '글 남기기', onclick: async () => {
        if (!input.value.trim()) return;
        await post(`/api/workbooks/${wb.id}/comments`, { text: input.value });
        input.value = '';
        loadTalk();
      } })))));
  async function loadTalk() {
    const r = await get(`/api/workbooks/${wb.id}/comments?all=1`);
    clear(talk);
    if (!r.comments.length) talk.append(h('p', { class: 'muted', text: '아직 글이 없습니다.' }));
    const titles = new Map(flat.map((x) => [x.id, x.title]));
    for (const c of r.comments.slice(-50)) {
      talk.append(h('div', { class: `comment ${c.parentId ? 'reply' : ''}` },
        h('div', { class: 'expl-meta' }, h('strong', { text: c.name }), c.itemId ? h('a', { class: 'small', href: `#/s/${wb.id}/${c.itemId}`, text: `📌 ${titles.get(c.itemId) || '항목'}` }) : null,
          h('span', { class: 'muted small', text: fmtTime(c.createdAt) })),
        mdEl(c.text)));
    }
  }
  loadTalk();
  return () => offs.forEach((off) => off());
}

// 사람 고르기: 아이디·이름으로 검색해서 실제로 있는 사람만 고른다 (아이디 오타 방지)
export function userPicker({ initial = [], friends = [], onChange } = {}) {
  const picked = new Map(); // username → { username, name, role }
  const chosen = h('div', { class: 'chips picker-chosen' });
  const input = h('input', { type: 'search', placeholder: '아이디나 이름으로 찾기', autocomplete: 'off', autocapitalize: 'none' });
  const results = h('div', { class: 'picker-results' });
  const quick = h('div', { class: 'chips' });
  const icon = (u) => (u.role === 'teacher' ? '👩‍🏫' : '🙂');
  const drawChosen = () => {
    clear(chosen);
    if (!picked.size) chosen.append(h('span', { class: 'muted small', text: '아직 고른 사람이 없어요' }));
    for (const u of picked.values()) {
      chosen.append(h('span', { class: 'chip on' }, `${icon(u)} ${u.name} `, h('span', { class: 'picker-id', text: `@${u.username}` }),
        h('button', { class: 'picker-x', text: '✕', title: '빼기', onclick: () => toggle(u) })));
    }
    clear(quick);
    quick.append(...friends.map((f) => h('button', { class: `chip ${picked.has(f.username) ? 'on' : ''}`, text: `${icon(f)} ${f.name}`, title: `@${f.username}`, onclick: () => toggle(f) })));
  };
  const toggle = (u, force) => {
    if (picked.has(u.username) && force !== true) picked.delete(u.username);
    else picked.set(u.username, { username: u.username, name: u.name || u.username, role: u.role });
    drawChosen(); onChange?.([...picked.keys()]);
  };
  let found = [];
  let seq = 0;
  const search = debounce(async () => {
    const w = input.value.trim();
    const my = ++seq;
    if (!w) { found = []; clear(results); return; }
    let users = [];
    try { users = (await get(`/api/users/search?q=${encodeURIComponent(w)}`)).users; } catch { /* 오프라인 */ }
    if (my !== seq) return;
    const lw = w.toLowerCase();
    found = users.sort((a, b) => (b.username.toLowerCase() === lw) - (a.username.toLowerCase() === lw));
    clear(results);
    if (!found.length) { results.append(h('div', { class: 'muted small picker-empty', text: `'${w}' 에 맞는 사람이 없어요` })); return; }
    results.append(...found.map((u) => h('button', { class: 'picker-item', onclick: () => { toggle(u, true); input.value = ''; found = []; clear(results); input.focus(); } },
      h('span', { text: `${icon(u)} ${u.name}` }), h('span', { class: 'picker-id', text: `@${u.username}` }),
      picked.has(u.username) ? h('span', { class: 'badge ok', text: '골랐음' }) : null)));
  }, 200);
  input.addEventListener('input', search);
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const w = input.value.trim().toLowerCase();
    const hit = found.find((u) => u.username.toLowerCase() === w) || (found.length === 1 ? found[0] : null);
    if (hit) { toggle(hit, true); input.value = ''; found = []; clear(results); }
  });
  for (const u of initial) picked.set(u.username, { username: u.username, name: u.name || u.username, role: u.role });
  drawChosen();
  return {
    el: h('div', { class: 'picker' }, chosen, input, results, friends.length ? h('div', { class: 'muted small', text: '친구' }) : null, quick),
    get usernames() { return [...picked.keys()]; },
  };
}

async function shareDialog(wb) {
  const friends = await loadFriends();
  const vis = h('div', { class: 'radio-col' }, [['private', '🔒 스토어에 올리지 않음 (나만 보기)'], ['users', '👥 고른 친구에게만 공유'], ['public', '🌐 전체 공개 (누구나 스토어에서 받을 수 있음)']].map(([v, l]) =>
    h('label', { class: 'check' }, h('input', { type: 'radio', name: 'vis', value: v, checked: wb.visibility === v }), l)));
  const users = userPicker({ initial: wb.sharedUsers || [], friends, onChange: (list) => { if (list.length) vis.querySelector('[value=users]').checked = true; } });
  modal(`📤 스토어 등록 · ${wb.title}`, h('div', {}, vis, h('div', { class: 'field' }, '공유할 친구', users.el),
    h('p', { class: 'muted small', text: '공유받은 친구는 스토어의 "나에게 공유됨" 에서 받아 풀 수 있어요. 고칠 수는 없고, 풀이 기록은 각자 따로 저장됩니다.' }),
    h('p', { class: 'notice-bar small', text: `⚠️ ${COPYRIGHT_NOTE}` })), [
    { label: '취소' },
    { label: '저장', kind: 'primary', onClick: async () => {
      const v = vis.querySelector('input:checked').value;
      const r = await put(`/api/workbooks/${wb.id}/sharing`, { visibility: v, users: users.usernames });
      if (r.missing.length) toast(`없는 아이디: ${r.missing.join(', ')}`, { kind: 'error' });
      else toast(v === 'private' ? '스토어에서 내렸어요' : '스토어에 올렸어요');
      route();
    } },
  ]);
}

async function createRoom(wb) {
  (await import('./room.js')).createRoomDialog(wb.id);
}

// ---------- 관리자: 회원 목록 ----------
async function viewAdminUsers(el) {
  if (!state.me.isAdmin) { el.append(h('p', { class: 'muted', text: '관리자만 볼 수 있습니다.' })); return; }
  const { users } = await get('/api/admin/users');
  const day = (ms) => { const d = new Date(ms); return `${d.getFullYear()}.${d.getMonth() + 1}.${d.getDate()}`; };
  const q = h('input', { type: 'search', placeholder: '아이디·이름으로 찾기' });
  const sum = h('p', { class: 'muted' });
  const list = h('div', { class: 'list' });
  const draw = () => {
    const w = q.value.trim().toLowerCase();
    const shown = users.filter((u) => !w || u.username.toLowerCase().includes(w) || u.name.toLowerCase().includes(w));
    const teachers = users.filter((u) => u.role === 'teacher').length;
    sum.textContent = `전체 ${users.length}명 (학생 ${users.length - teachers} · 선생님·부모님 ${teachers}) · 지금 접속 ${users.filter((u) => u.online).length}명${w ? ` · 찾은 회원 ${shown.length}명` : ''}`;
    clear(list);
    list.append(...shown.map((u) => h('div', { class: 'list-row' },
      h('div', { class: 'grow' },
        h('strong', { text: u.name }), ' ', h('span', { class: 'muted', text: `@${u.username}` }), ' ',
        u.isAdmin ? h('span', { class: 'badge ok', text: '관리자' }) : null,
        h('span', { class: 'badge', text: u.role === 'teacher' ? '👩‍🏫 선생님·부모님' : '학생' }),
        u.online ? h('span', { class: 'badge live', text: '접속 중' }) : null,
        h('div', { class: 'muted small mono', text: `가입 ${day(u.createdAt)} · 마지막 접속 ${u.lastActive ? fmtTime(u.lastActive) : '-'} · 문제집 ${u.workbooks}권 · 푼 기록 ${u.attempts}개` })))));
    if (!shown.length) list.append(h('p', { class: 'muted', text: '없어요.' }));
  };
  q.oninput = draw;
  el.append(h('div', { class: 'page-head' }, h('h1', { text: '👥 가입한 회원' }), h('a', { class: 'btn small', href: '#/settings', text: '← 설정' })),
    h('label', { class: 'field' }, q), sum, list);
  draw();
}

// ---------- 설정 ----------
async function viewSettings(el) {
  const me = state.me;
  const name = h('input', { value: me.name });
  const role = h('select', {}, h('option', { value: 'student', text: '학생', selected: me.role === 'student' }), h('option', { value: 'teacher', text: '선생님·부모님', selected: me.role === 'teacher' }));
  const cur = h('input', { type: 'password', placeholder: '지금 비밀번호', autocomplete: 'current-password' });
  const npw = h('input', { type: 'password', placeholder: '새 비밀번호 (6자 이상)', autocomplete: 'new-password' });
  const mcpUrl = `${location.origin}/mcp`;
  const grants = h('div', { class: 'list' });
  // API 키: Claude·GPT·Gemini 각각 (여러 개 넣으면 질문·문제 만들기에서 고른다)
  const apiBlocks = Object.entries(API_AIS).map(([p, a]) => {
    const key = h('input', { type: 'password', value: aiConf.keyOf(p), placeholder: a.keyHint, autocomplete: 'off' });
    const model = h('select', {}, a.models.map(([v, l, price]) => h('option', { value: v, text: `${l} (${price})`, selected: aiConf.modelOf(p) === v })));
    const cost = h('p', { class: 'muted small' });
    const state = h('span', { class: 'small' });
    const drawState = () => { state.textContent = aiConf.keyOf(p) ? '✅ 사용 중' : '키 없음'; };
    const drawCost = () => { cost.textContent = `가격은 토큰 100만 개당 입력 / 출력 (${a.vendor} 가격표, 2027년 1월). 질문 하나에 대략 ${a.cost[model.value] || ''} 듭니다 (설명 길이에 따라 달라요).`; };
    model.onchange = () => { drawCost(); if (aiConf.keyOf(p)) { aiConf.setModel(p, model.value); toast(`${a.name} 모델을 바꿨어요`); } };
    drawCost(); drawState();
    return h('details', { class: 'api-block', open: !!aiConf.keyOf(p) },
      h('summary', {}, h('strong', { text: `${a.icon} ${a.name} API` }), ' ', state),
      h('label', { class: 'field' }, 'API 키', key), h('label', { class: 'field' }, '모델', model), cost,
      h('div', { class: 'row' },
        h('button', { class: 'btn primary', text: '저장', onclick: () => { aiConf.setKey(p, key.value); aiConf.setModel(p, model.value); drawState(); toast(key.value.trim() ? `${a.name} API 키를 저장했어요` : `${a.name} API 키를 지웠어요`); } }),
        h('button', { class: 'btn', text: '지우기', onclick: () => { aiConf.setKey(p, ''); key.value = ''; drawState(); toast('지웠어요'); } }),
        h('a', { class: 'small', href: a.keyUrl, target: '_blank', rel: 'noopener', text: `${a.name} API 키 만들기` })));
  });
  // 쓰는 AI 고르기 (여러 개) + 보고 있는 AI 의 연결 방법·제약
  const aiBox = h('div');
  let viewing = aiConf.provider;
  const drawAi = () => {
    const on = aiConf.enabled;
    const cur = viewing;
    const ai = AIS[cur];
    const using = on.includes(cur);
    const toggle = () => {
      if (using && on.length === 1) { toast('AI 를 하나는 써야 해요'); return; }
      aiConf.enabled = using ? on.filter((k) => k !== cur) : [...on, cur];
      drawAi();
      toast(using ? `${ai.name} 를 빼었어요` : `${ai.name} 도 쓰도록 했어요. 질문할 때 고를 수 있어요`);
    };
    clear(aiBox).append(
      h('p', { class: 'muted small', text: '쓰는 AI 를 여러 개 켜 두면, 질문·채점·문제 만들기를 부탁할 때 어느 AI 에게 보낼지 고를 수 있어요. 마지막에 고른 AI 가 다음에 먼저 골라져 있어요.' }),
      h('div', { class: 'ai-pick' }, Object.entries(AIS).map(([k, a]) => h('button', { class: `ai-opt ${k === cur ? 'on' : ''}`, onclick: () => { viewing = k; drawAi(); } },
        h('strong', { text: `${a.icon} ${a.name}` }), h('span', { class: 'small', text: on.includes(k) ? '✅ 사용 중' : a.verified ? '✓ 확인됨' : '확인 전' })))),
      h('div', { class: 'row' }, h('button', { class: `btn ${using ? '' : 'primary'}`, text: using ? `${ai.name} 빼기` : `${ai.name} 사용하기`, onclick: toggle })),
      h('p', { text: ai.summary }),
      h('div', { class: 'ai-limits' }, h('strong', { text: '제약 사항' }), h('ul', {}, ai.limits.map((t) => h('li', { text: t }))),
        h('p', { class: 'small' }, `질문 → 앱으로 설명 받기: ${ai.caps.connector && ai.caps.write ? '⭕' : ai.caps.connector ? '△ 대화창에서만' : '✕ (문제를 질문에 담아 보냄)'}`, ' · ',
          `비슷한 문제·문제집 만들어 넣기: ${aiCanMakeFor(ai) ? '⭕' : '✕'}`, ' · ', `질문 채워서 열기: ${ai.caps.prefill ? '⭕' : '✕ (붙여넣기)'}`)),
      h('h3', { text: `${ai.name} 에 풀고 연결하기` }),
      h('ol', { class: 'steps' }, ai.steps.map((t) => h('li', { text: t }))),
      h('div', { class: 'copy-row' }, h('code', { text: mcpUrl }), h('button', { class: 'btn small', text: '복사', onclick: () => { copyText(mcpUrl); toast('복사했어요'); } }),
        h('a', { class: 'btn small', href: ai.setupUrl, target: '_blank', rel: 'noopener', text: `${ai.name} 열기` })));
  };
  drawAi();
  // AI 커넥터 계정: 다른 계정의 AI 를 함께 쓸 때 (예: 학원 계정, 부모님 계정). 쉼표로 여러 개
  const myConns = () => state.me.connectors || (state.me.connector ? [state.me.connector] : []);
  const connIn = h('input', { placeholder: '예: 학원계정, 부모님아이디 (쉼표로 여러 개, 비우면 내 계정)', value: myConns().map((x) => x.username).join(', '), autocomplete: 'off' });
  const connInfo = h('div', { class: 'conn-info' });
  const managed = h('div');
  const drawConn = () => {
    const cs = myConns();
    const names = cs.map((c) => `${c.name}(${c.username})`).join(', ');
    clear(connInfo).append(cs.length
      ? h('p', { class: 'ok-note' }, `✓ ${names} 계정의 커넥터를 함께 써요. 이 중 어느 계정으로 풀고 커넥터를 연결한 AI(예: 학원 PC, 집 PC)에서 부탁해도 돼요. AI 에게 보내는 요청에 내 아이디(${me.username})가 함께 들어가서 AI 가 내 문제·노트를 찾아 처리해요. 내 계정으로 연결한 AI 도 그대로 쓸 수 있어요.`)
      : h('p', { class: 'muted small', text: '지금은 내 계정으로 커넥터에 로그인해요 (위의 연결 방법대로 AI 에 연결하고 내 계정으로 로그인).' }));
  };
  const saveConn = async (v) => {
    try {
      const r = await put('/api/me/connector', { usernames: v });
      state.me = { ...state.me, connectors: r.accounts, connector: r.account };
      session.set(session.token, state.me);
      aiConf.forUser = r.accounts.length ? me.username : '';
      connIn.value = r.accounts.map((x) => x.username).join(', ');
      drawConn();
      syncAis();
      toast(r.accounts.length ? `${r.accounts.map((x) => x.username).join(', ')} 계정의 커넥터를 함께 쓰도록 했어요` : '내 계정으로 커넥터를 쓰도록 했어요');
    } catch (e) { toast(e.message, { kind: 'error' }); }
  };
  const loadManaged = async () => {
    const r = await get('/api/me/connector');
    clear(managed);
    if (!r.managed.length) return;
    managed.append(h('h4', { text: '내 커넥터를 함께 쓰는 사람' }),
      h('p', { class: 'muted small', text: `이 사람들이 AI 에게 부탁하면 ${me.username} 계정으로 로그인한 커넥터가 그 사람 대신 문제·노트를 읽고 설명·채점을 보내요.` }),
      h('div', { class: 'list' }, r.managed.map((u) => h('div', { class: 'list-row' }, h('span', { class: 'grow', text: `${u.name} (${u.username})` }),
        h('button', { class: 'btn small', text: '빼기', onclick: async () => { await del(`/api/me/connector/managed/${u.id}`); loadManaged(); } })))));
  };
  drawConn();
  const tokens = h('div', { class: 'list' });
  const supBox = supervisorBox();

  el.append(h('div', { class: 'page-head' }, h('h1', { text: '⚙️ 설정' })),
    h('section', { class: 'card' }, h('h2', { text: '내 정보' }),
      h('div', { class: 'row account-row' }, h('p', { class: 'muted grow', text: `아이디: ${me.username} (친구가 이 아이디로 나를 추가합니다)${me.sso ? ' · Begent 계정으로 로그인함' : ''}` }),
        h('button', { class: 'btn danger small', text: '로그아웃', onclick: logout })),
      me.sso ? h('p', {}, `이름: ${me.name} `, h('span', { class: 'muted small', text: '(Begent 계정의 이름을 씁니다)' })) : h('label', { class: 'field' }, '이름', name),
      h('label', { class: 'field' }, '나는', role),
      h('button', { class: 'btn primary', text: '저장', onclick: async () => {
        const r = await patch('/api/me', me.sso ? { role: role.value } : { name: name.value, role: role.value });
        state.me = r.user; session.set(session.token, r.user); toast('저장했어요');
      } }),
      me.sso ? h('p', {}, h('a', { class: 'btn', href: authConf?.accountUrl || 'https://sso.begentgroup.com/account', target: '_blank', rel: 'noopener', text: '🔐 Begent 계정 관리 (이름·비밀번호·탈퇴)' })) : '',
      me.sso ? '' : h('details', {}, h('summary', { text: '비밀번호 바꾸기' }), cur, npw, h('button', { class: 'btn', text: '바꾸기', onclick: async () => {
        try { await patch('/api/me', { currentPassword: cur.value, newPassword: npw.value }); toast('바꿨어요. 다른 기기는 다시 로그인해야 합니다'); cur.value = npw.value = ''; } catch (e) { toast(e.message, { kind: 'error' }); }
      } })),
      supBox),

    me.isAdmin ? h('section', { class: 'card' }, h('h2', { text: '👑 관리자' }),
      h('a', { class: 'btn', href: '#/admin/users', text: '👥 가입한 회원 목록 보기' })) : '',

    h('section', { class: 'card', id: 'claude' }, h('h2', { text: '🤖 AI 연결 (커넥터)' }),
      h('p', { text: '쓰고 있는 AI 에 풀고를 한 번 연결해 두면, AI 앱·웹에서 "이 문제 모르겠어" 라고만 해도 AI 가 지금 푸는 문제와 손글씨 노트를 직접 보고 설명을 이 앱 화면으로 보내 줍니다. 각자 자기 AI 계정(구독)으로 쓰므로 API 요금이 없습니다. 쓸 AI 를 고르세요.' }),
      aiBox,
      h('h3', { text: '👪 AI 커넥터 계정' }),
      h('p', { class: 'small', text: '다른 사람의 AI 계정(구독)을 함께 쓸 때 그 사람의 풀고 아이디를 적어요. 학원에서는 학원 계정, 집에서는 부모님 계정처럼 여러 개면 쉼표(,)로 나눠 적으세요. 적은 계정 중 어느 것으로 로그인한 AI 커넥터든 내 요청을 대신 처리해요. 비워 두면 내 계정으로만 커넥터에 로그인해요.' }),
      h('div', { class: 'row' }, connIn, h('button', { class: 'btn primary', text: '저장', onclick: () => saveConn(connIn.value.trim()) }),
        h('button', { class: 'btn', text: '비우기', onclick: () => saveConn('') })),
      connInfo, managed,
      h('h3', { text: '연결된 AI' }), grants),

    h('section', { class: 'card' }, h('h2', { text: '⚡ AI API 키 (선택)' }),
      h('p', { class: 'muted', text: 'Claude·GPT·Gemini 의 API 키를 넣으면 AI 앱을 거치지 않고 이 앱에서 바로 설명·채점을 받고 문제·문제집을 만듭니다. 여러 개를 넣으면 질문하거나 만들 때 어느 AI 로 할지 고를 수 있어요. 키는 이 기기에만 저장되고 서버로 보내지 않습니다. 사용한 만큼 그 회사의 API 요금이 나옵니다.' }),
      apiBlocks),

    h('section', { class: 'card' }, h('h2', { text: '✏️ 필기' }),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: localStorage.getItem('pulgo.penOnly') !== '0', onchange: (e) => localStorage.setItem('pulgo.penOnly', e.target.checked ? '1' : '0') }),
        'S펜으로만 쓰기 (손가락·손바닥은 무시하고, 손가락으로는 노트를 스크롤)')),

    h('section', { class: 'card' }, h('h2', { text: '🔑 API 토큰 (고급)' }),
      h('p', { class: 'muted', text: '스크립트나 Claude Code 에서 문제집을 올릴 때 씁니다. MCP 에 Authorization: Bearer 토큰으로도 쓸 수 있습니다.' }),
      tokens, h('button', { class: 'btn', text: '토큰 만들기', onclick: async () => {
        const n = await ask('API 토큰 만들기', { label: '이름', value: 'Claude Code' });
        if (n === null) return;
        const r = await post('/api/tokens', { name: n });
        modal('새 토큰', h('div', {}, h('p', { text: '이 토큰은 지금만 보입니다. 안전한 곳에 복사해 두세요.' }), h('code', { class: 'token', text: r.token })), [
          { label: '복사', kind: 'primary', onClick: () => { copyText(r.token); toast('복사했어요'); } }]);
        loadTokens();
      } })),

    h('section', { class: 'card' },
      h('p', { class: 'muted small', text: `${deviceName()} · 풀고 ${platform}` }),
      h('button', { class: 'btn danger', text: '로그아웃', onclick: logout })));

  const loadGrants = async () => {
    const r = await get('/api/ai/grants');
    if (syncConnectedAis(r.connected).length) drawAi();
    clear(grants);
    if (!r.grants.length) grants.append(h('p', { class: 'muted small', text: '아직 연결된 AI 가 없습니다.' }));
    for (const g of r.grants) grants.append(h('div', { class: 'list-row' }, h('span', { class: 'grow', text: `${g.name} · 마지막 사용 ${fmtTime(g.lastUsed || g.createdAt)}` }),
      h('button', { class: 'btn small', text: '연결 끊기', onclick: async () => { await del(`/api/ai/grants/${g.id}`); loadGrants(); } })));
  };
  const loadTokens = async () => {
    const r = await get('/api/tokens');
    clear(tokens);
    for (const t of r.tokens) tokens.append(h('div', { class: 'list-row' }, h('span', { class: 'grow', text: `${t.name} · ${fmtTime(t.created_at)}` }),
      h('button', { class: 'btn small', text: '지우기', onclick: async () => { await del(`/api/tokens/${t.id}`); loadTokens(); } })));
  };
  loadGrants();
  loadManaged().catch(() => {});
  loadTokens();
}

async function logout() {
  let r = {};
  try { r = await post('/api/logout'); } catch { /* 이미 끊김 */ }
  call.leave();
  disconnectLive();
  session.set('', null);
  native?.setToken?.('');
  state.me = null;
  if (r.redirect) { location.href = r.redirect; return; } // Begent 계정에서도 로그아웃 → 풀고 처음 화면으로 돌아온다
  viewLogin();
}

// ---------- 전역 실시간 알림 ----------
let ringing = null;
function globalEvents() {
  bus.on('connected', () => document.body.classList.add('online'));
  bus.on('disconnected', () => document.body.classList.remove('online'));
  bus.on('logout', () => { state.me = null; disconnectLive(); viewLogin(); });

  bus.on('message', (m) => {
    updateBadge();
    if (m.user?.id === state.me.id) return;
    if (!location.hash.startsWith(`#/chats/${m.chatId}`) && !location.hash.startsWith('#/room/')) {
      toast(`💬 ${m.user ? `${m.user.name}: ` : ''}${m.kind === 'solution' ? '✍️ 풀이를 보냈어요' : m.kind === 'item' ? '📘 문제를 공유했어요' : m.text}`, { action: '보기', onAction: () => go(`#/chats/${m.chatId}`) });
      native?.notify?.('풀고', `${m.user?.name || ''}: ${m.text || '새 메시지'}`);
    }
  });
  bus.on('explanation', (e) => {
    if (state.studying?.itemId === e.itemId) return; // 풀이 화면이 직접 보여 준다
    toast(e.source === 'person' ? `👩‍🏫 ${e.author} 님이 질문에 답했어요` : `🤖 ${e.author || 'AI'} 의 설명이 도착했어요`, { action: '보기', onAction: () => go('#/questions') });
    native?.notify?.('풀고', e.source === 'person' ? `${e.author} 님이 답했어요` : `${e.author || 'AI'} 의 설명이 도착했어요`);
  });
  bus.on('question', (x) => {
    toast(`❓ ${x.from?.name} 님이 질문했어요: ${x.text}`, { action: '답하기', onAction: () => go('#/questions/inbox') });
    native?.notify?.('풀고', `${x.from?.name} 님의 질문`);
  });
  bus.on('items-added', (d) => {
    if (state.studying?.wbId === d.workbookId || !d.itemIds?.length) return;
    toast(`✨ 새 문제 ${d.itemIds.length}개가 들어왔어요`, { action: '풀기', onAction: () => go(`#/s/${d.workbookId}/${d.itemIds[0]}`) });
  });
  // AI 커넥터가 만든 문제집 (다른 기기에서 만든 것도)
  bus.on('workbook-added', (d) => {
    if (d.origin !== 'ai') return;
    toast(`📘 새 문제집 "${d.title}" 이 들어왔어요`, { action: '열기', ms: 8000, onAction: () => go(`#/w/${d.workbookId}`) });
  });
  bus.on('workbook-shared', (d) => toast(`📘 ${d.by} 님이 "${d.title}" 를 공유했어요. 스토어에서 받을 수 있어요`, { action: '스토어', onAction: () => go('#/store/shared') }));
  bus.on('room-request', (d) => toast(`🙋 ${d.name} 님이 그룹스터디 "${d.title}" 에 참가를 신청했어요`, { action: '보기', ms: 8000, onAction: () => go(`#/room/${d.code}`) }));
  bus.on('room-approved', (d) => { if (!location.hash.startsWith(`#/room/${d.code}`)) toast(`🎉 그룹스터디 "${d.title}" 참가가 승인됐어요`, { action: '들어가기', ms: 8000, onAction: () => go(`#/room/${d.code}`) }); });
  bus.on('room-removed', (d) => toast(d.pending ? `그룹스터디 "${d.title}" 참가 신청이 거절됐어요` : `그룹스터디 "${d.title}" 에서 내보내졌어요`));
  bus.on('friend-added', (d) => { state.friends = null; toast(`🙂 ${d.user.name} 님과 친구가 되었어요`); });
  bus.on('student-added', (d) => { state.friends = null; toast(`👀 ${d.user.name} 님이 나를 감독관으로 등록했어요 (${d.scope}). 관리학생의 풀이 기록을 볼 수 있어요`, { action: '기록 보기', ms: 9000, onAction: () => go(`#/records/${d.user.id}`) }); });

  // 전화
  bus.on('call-ring', (d) => {
    if (call.active || ringing) return;
    ring(true);
    native?.notify?.('풀고', `${d.from.name} 님의 ${d.video ? '영상' : '음성'}통화`);
    const stop = () => { ring(false); ringing = null; };
    ringing = { space: d.space, box: modal(`${d.video ? '🎥 영상' : '📞 음성'}통화`, h('div', { class: 'ring-box' }, h('div', { class: 'ring-icon', text: d.video ? '🎥' : '📞' }), h('p', { text: `${d.from.name} 님이 "${d.chatName}" 에서 전화를 걸었어요` })), [
      { label: '거절', kind: 'danger', onClick: () => { post('/api/calls/decline', { space: d.space }).catch(() => {}); } },
      { label: '음성으로 받기', onClick: () => { call.join(d.space, { video: false, title: d.chatName }); } },
      d.video ? { label: '영상으로 받기', kind: 'primary', onClick: () => { call.join(d.space, { video: true, title: d.chatName }); } } : null,
    ].filter(Boolean), { onClose: stop }) };
  });
  const stopRing = (d) => { if (ringing && ringing.space === d.space) ringing.box.close(); };
  bus.on('call-cancel', stopRing);
  bus.on('call-ended', stopRing);
  bus.on('call-peer-joined', (d) => { if (ringing && ringing.space === d.space && d.userId === state.me.id) ringing.box.close(); });
}

async function updateBadge() {
  try {
    const r = await get('/api/chats');
    const n = r.chats.reduce((a, c) => a + (c.unread || 0), 0);
    badge.textContent = n ? String(n) : '';
    native?.setUnread?.(n);
  } catch { /* 무시 */ }
}

// ---------- 시작 ----------
async function start() {
  loadAuthConf();
  try {
    const r = await get('/api/me');
    state.me = r.user;
    aiConf.forUser = (r.user.connectors || []).length || r.user.connector ? r.user.username : '';
    session.set(session.token, r.user);
  } catch (e) {
    if (e.status === 401 || !session.user) { viewLogin(); return; }
    state.me = session.user; // 오프라인: 마지막 정보로
  }
  shell();
  connectLive();
  updateBadge();
  syncAis();
  // /r/코드 (스터디방 초대 링크), /w/번호 로 들어온 경우
  const m = /^\/(r|w)\/([a-z0-9]+)$/.exec(location.pathname);
  if (m) {
    history.replaceState(null, '', `/${m[1] === 'r' ? `#/room/${m[2]}` : `#/w/${m[2]}`}`);
  }
  route();
}

globalEvents();
// Begent 계정 로그인에서 돌아옴: ?sso=1회용코드 (세션 토큰 받기) / ?link=연결토큰 (처음 온 사람)
async function boot() {
  const qs = new URLSearchParams(location.search);
  const sso = qs.get('sso'), link = qs.get('link');
  if (sso || link) history.replaceState(null, '', '/' + location.hash);
  if (link) return viewLink(link);
  if (sso) {
    try {
      const r = await post('/api/auth/sso/session', { code: sso });
      session.set(r.token, r.user);
      native?.setToken?.(r.token);
    } catch (e) { toast(e.message, { kind: 'error' }); }
  }
  if (native?.getToken && !session.token) {
    const t = native.getToken();
    if (t) session.set(t, null);
  }
  if (session.token) start(); else viewLogin();
}
boot();

// 앱 셸(안드로이드)에서 링크로 열 때
window.pulgoOpen = (path) => {
  const m = /\/(r|w)\/([a-z0-9]+)/.exec(path || '');
  if (m) go(m[1] === 'r' ? `#/room/${m[2]}` : `#/w/${m[2]}`);
};

if ('serviceWorker' in navigator && platform === 'web') navigator.serviceWorker.register('/sw.js').catch(() => {});
export { openExternal };
