// S펜 필기 캔버스. 획마다 압력·시간을 저장해 풀이 과정을 다시 재생할 수 있다.
// 획: { id, c: 색, w: 굵기, h: 형광펜, s: 시작 시각(ms), p: [[x, y, 압력, 시작부터 ms]], e: 지운 시각(있으면 안 보임) }
// 좌표는 폭 1000 기준 논리 좌표라 기기마다 화면 크기가 달라도 같은 자리에 그려진다.
const W = 1000;
const PAGE = 1400;
const rid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

export class InkCanvas {
  constructor(wrap, { onChange, onStroke, onErase, onClear, readOnly = false, background = 'grid' } = {}) {
    this.wrap = wrap;
    this.wrap.classList.add('ink-wrap');
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'ink-canvas';
    this.wrap.append(this.canvas);
    this.ctx = this.canvas.getContext('2d');
    this.strokes = [];
    this.redoStack = [];
    this.history = []; // 되돌리기: {type:'add', id} | {type:'erase', ids, at}
    this.tool = 'pen';
    this.color = '#1f2937';
    this.width = 3;
    this.penOnly = localStorage.getItem('pulgo.penOnly') !== '0';
    this.readOnly = readOnly;
    this.background = background;
    this.cb = { onChange, onStroke, onErase, onClear };
    this.paper = null; // 종이 무늬 (받아쓰기 칸 공책 등): (ctx) => void, 논리 좌표로 그린다
    this.pageHeight = PAGE;
    this.height = PAGE;
    this.cur = null;
    this.remoteCursor = null;
    this._bind();
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(this.wrap);
    this.resize();
  }

  destroy() { this.ro.disconnect(); this.stopReplay(); }

  // ----- 크기 -----
  resize() {
    const cssW = this.wrap.clientWidth || 300;
    this.scale = cssW / W;
    const need = Math.max(this.pageHeight, this._contentBottom() + 500);
    this.height = Math.max(this.height, need);
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    this.canvas.style.width = `${cssW}px`;
    this.canvas.style.height = `${Math.round(this.height * this.scale)}px`;
    this.canvas.width = Math.round(cssW * dpr);
    this.canvas.height = Math.round(this.height * this.scale * dpr);
    this.dpr = dpr;
    const g = 40 * this.scale;
    this.canvas.style.backgroundSize = `${g}px ${g}px`;
    this.canvas.dataset.bg = this.background;
    this.redraw();
  }

  _contentBottom() {
    let m = 0;
    for (const s of this.strokes) if (!s.e) for (const p of s.p) if (p[1] > m) m = p[1];
    return m;
  }

  _grow(y) {
    if (y > this.height - 300) {
      this.height += 700;
      this.resize();
    }
  }

  // ----- 데이터 -----
  load(strokes = []) {
    this.strokes = Array.isArray(strokes) ? strokes.filter((s) => s && Array.isArray(s.p)) : [];
    this.history = [];
    this.redoStack = [];
    this.height = this.pageHeight;
    this.resize();
  }

  // 종이 바꾸기: paper(ctx) 가 칸·번호를 그린다 (그림으로 내보낼 때도 같이 그려 AI 가 칸을 본다). null 이면 보통 노트
  setPaper(paper, pageHeight = PAGE) {
    this.paper = paper || null;
    this.pageHeight = paper ? pageHeight : PAGE;
    this.background = paper ? 'plain' : 'grid';
    this.height = this.pageHeight;
    this.resize();
  }
  visible() { return this.strokes.filter((s) => !s.e); }
  isEmpty() { return !this.visible().length; }
  data() { return this.strokes; }

  // 다른 사람이 그린 획 (스터디방)
  addRemote(stroke) { this.strokes.push(stroke); this._grow(Math.max(...stroke.p.map((p) => p[1]))); this.redraw(); }
  eraseRemote(ids) { const set = new Set(ids); this.strokes = this.strokes.filter((s) => !set.has(s.id)); this.redraw(); }
  clearRemote() { this.strokes = []; this.redraw(); }

  setTool(t) { this.tool = t; this.wrap.dataset.tool = t; }
  setColor(c) { this.color = c; if (this.tool === 'eraser') this.setTool('pen'); }
  setWidth(w) { this.width = w; }
  setPenOnly(v) { this.penOnly = v; localStorage.setItem('pulgo.penOnly', v ? '1' : '0'); }

  undo() {
    const h = this.history.pop();
    if (!h) return;
    if (h.type === 'add') {
      const k = this.strokes.findIndex((s) => s.id === h.id);
      if (k >= 0) { const [s] = this.strokes.splice(k, 1); this.redoStack.push({ type: 'add', stroke: s }); this.cb.onErase?.([h.id]); }
    } else if (h.type === 'erase') {
      const restored = [];
      for (const s of this.strokes) if (h.ids.includes(s.id)) { delete s.e; restored.push(s); }
      this.redoStack.push(h);
      for (const s of restored) this.cb.onStroke?.(s);
    }
    this.redraw();
    this.cb.onChange?.();
  }

  redo() {
    const h = this.redoStack.pop();
    if (!h) return;
    if (h.type === 'add') { this.strokes.push(h.stroke); this.history.push({ type: 'add', id: h.stroke.id }); this.cb.onStroke?.(h.stroke); }
    else { this._erase(h.ids); }
    this.redraw();
    this.cb.onChange?.();
  }

  clear() {
    const ids = this.visible().map((s) => s.id);
    if (!ids.length) return;
    const at = Date.now();
    for (const s of this.strokes) if (!s.e) s.e = at;
    this.history.push({ type: 'erase', ids, at });
    this.redraw();
    this.cb.onClear?.();
    this.cb.onChange?.();
  }

  _erase(ids) {
    const at = Date.now();
    for (const s of this.strokes) if (ids.includes(s.id) && !s.e) s.e = at;
    this.history.push({ type: 'erase', ids, at });
    this.cb.onErase?.(ids);
  }

  // ----- 입력 -----
  _bind() {
    const c = this.canvas;
    // 손바닥 거부: 펜으로 쓰는 동안(그리고 막 뗀 직후) 닿은 손은 무시한다.
    // 획은 시작한 포인터(pointerId)의 움직임·떼기로만 이어지고 끝난다 (손바닥을 떼도 펜 획이 끊기지 않게)
    let panY = null;
    let panId = null;
    let penAt = 0; // 펜이 마지막으로 닿아 있던 시각
    const palmTime = () => Date.now() - penAt < 800;
    const pt = (e) => {
      const r = c.getBoundingClientRect();
      return [(e.clientX - r.left) / this.scale, (e.clientY - r.top) / this.scale];
    };
    c.addEventListener('pointerdown', (e) => {
      if (this.readOnly || this.replaying) return;
      if (e.pointerType === 'pen' && !this.sawPen) { this.sawPen = true; if (localStorage.getItem('pulgo.penOnly') === null) this.setPenOnly(true); }
      if (e.pointerType === 'touch') {
        if ((this.cur && this.curPen) || palmTime()) return; // 펜으로 쓰는 중에 닿은 손바닥
        if (this.penOnly) { if (panId === null) { panId = e.pointerId; panY = e.clientY; } return; } // 손가락은 스크롤
        if (this.cur) return; // 이미 다른 손가락으로 쓰는 중
      }
      if (e.pointerType === 'pen') {
        penAt = Date.now();
        panId = null; panY = null; // 손바닥이 먼저 닿아 스크롤하던 것은 멈춘다
        if (this.cur && !this.curPen && !this.cur.erase) this.cur = null; // 손바닥으로 그려지던 획은 버린다
        if (this.cur) return;
      }
      if (e.button === 2 || e.button === 5 || (e.buttons & 32)) this._tmpEraser = true; // S펜 버튼·지우개 끝
      e.preventDefault();
      c.setPointerCapture(e.pointerId);
      const [x, y] = pt(e);
      this.curPid = e.pointerId; // 이 획을 이어 갈 포인터
      this.curPen = e.pointerType === 'pen';
      if (this.tool === 'eraser' || this._tmpEraser) { this.cur = { erase: true, last: [x, y] }; this._eraseAt(x, y); return; }
      const hl = this.tool === 'hl';
      this.cur = { id: rid(), c: hl ? this._hlColor() : this.color, w: hl ? this.width * 6 : this.width, h: hl, s: Date.now(), p: [[r1(x), r1(y), r2(e.pointerType === 'pen' ? e.pressure || 0.5 : 0.5), 0]] };
    });
    c.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'pen') penAt = Date.now();
      if (e.pointerId === panId) {
        if ((this.cur && this.curPen) || palmTime()) { panY = e.clientY; return; }
        const sc = this._scroller();
        if (sc) sc.scrollTop -= e.clientY - panY;
        panY = e.clientY;
        return;
      }
      if (!this.cur || !this._mine(e)) return;
      e.preventDefault();
      const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
      for (const ev of evs.length ? evs : [e]) {
        const [x, y] = pt(ev);
        if (this.cur.erase) { this._eraseAt(x, y); continue; }
        const last = this.cur.p[this.cur.p.length - 1];
        if (Math.hypot(x - last[0], y - last[1]) < 0.8) continue;
        this.cur.p.push([r1(x), r1(y), r2(ev.pointerType === 'pen' ? ev.pressure || 0.5 : 0.5), Date.now() - this.cur.s]);
        this._drawSeg(this.cur, this.cur.p.length - 1);
      }
    });
    const end = (e) => {
      if (e.pointerType === 'pen') penAt = Date.now();
      if (e.pointerId === panId) { panId = null; panY = null; return; }
      if (!this.cur || !this._mine(e)) return;
      const s = this.cur;
      this.cur = null;
      this._tmpEraser = false;
      if (s.erase) {
        if (s.ids?.length) { this.cb.onChange?.(); }
        return;
      }
      if (s.p.length === 1) s.p.push([s.p[0][0] + 0.5, s.p[0][1] + 0.5, s.p[0][2], 1]);
      this.strokes.push(s);
      this.history.push({ type: 'add', id: s.id });
      this.redoStack = [];
      this._grow(Math.max(...s.p.map((p) => p[1])));
      this.redraw();
      this.cb.onStroke?.(s);
      this.cb.onChange?.();
    };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
    c.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  _mine(e) { return this.curPid === e.pointerId; }

  _scroller() {
    let el = this.wrap;
    while (el && el !== document.body) {
      const st = getComputedStyle(el);
      if (/(auto|scroll)/.test(st.overflowY) && el.scrollHeight > el.clientHeight) return el;
      el = el.parentElement;
    }
    return document.scrollingElement;
  }

  _hlColor() {
    const c = this.color;
    if (c === '#1f2937') return 'rgba(250,204,21,0.35)';
    return `${c}55`;
  }

  _eraseAt(x, y) {
    const r = 14;
    const hit = [];
    for (const s of this.strokes) {
      if (s.e) continue;
      for (let i = 0; i < s.p.length; i++) {
        const a = s.p[i];
        const b = s.p[i + 1] || a;
        if (distSeg(x, y, a[0], a[1], b[0], b[1]) < r + s.w / 2) { hit.push(s.id); break; }
      }
    }
    if (hit.length) {
      this._erase(hit);
      if (this.cur) this.cur.ids = [...(this.cur.ids || []), ...hit];
      this.redraw();
    }
  }

  // ----- 그리기 -----
  redraw(upTo = Infinity) {
    const { ctx } = this;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.setTransform(this.scale * this.dpr, 0, 0, this.scale * this.dpr, 0, 0);
    if (this.paper) { ctx.save(); this.paper(ctx); ctx.restore(); }
    for (const s of this.strokes) {
      if (s.e && s.e <= upTo) continue;
      if (upTo !== Infinity && s.s > upTo) continue;
      drawStroke(ctx, s, upTo === Infinity ? Infinity : upTo - s.s);
    }
    if (this.remoteCursor) {
      ctx.fillStyle = 'rgba(239,68,68,0.7)';
      ctx.beginPath();
      ctx.arc(this.remoteCursor.x, this.remoteCursor.y, 8, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  _drawSeg(s, i) {
    const { ctx } = this;
    ctx.setTransform(this.scale * this.dpr, 0, 0, this.scale * this.dpr, 0, 0);
    const a = s.p[i - 1];
    const b = s.p[i];
    ctx.strokeStyle = s.c;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = widthOf(s, b[2]);
    if (s.h) ctx.globalCompositeOperation = 'multiply';
    ctx.beginPath();
    ctx.moveTo(a[0], a[1]);
    ctx.lineTo(b[0], b[1]);
    ctx.stroke();
    ctx.globalCompositeOperation = 'source-over';
  }

  showPointer(x, y) {
    this.remoteCursor = { x, y };
    clearTimeout(this._ptT);
    this._ptT = setTimeout(() => { this.remoteCursor = null; this.redraw(); }, 1500);
    this.redraw();
  }

  // 흰 배경 PNG (Claude 에게 보여 줄 노트 그림). 비었으면 null
  toPNG(maxW = 1000) {
    const vis = this.visible();
    if (!vis.length) return null;
    if (this.paper) return this.sheetPNG(maxW);
    let minY = Infinity;
    let maxY = 0;
    for (const s of vis) for (const p of s.p) { minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1]); }
    const top = Math.max(0, minY - 40);
    const hgt = Math.min(maxY - top + 60, 4000);
    const k = maxW / W;
    const cv = document.createElement('canvas');
    cv.width = maxW;
    cv.height = Math.max(50, Math.round(hgt * k));
    const ctx = cv.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, cv.width, cv.height);
    ctx.setTransform(k, 0, 0, k, 0, -top * k);
    for (const s of vis) drawStroke(ctx, s);
    return cv.toDataURL('image/png');
  }

  // 종이(칸·번호)까지 그린 한 장 전체 (받아쓰기 답안)
  sheetPNG(maxW = 1000) {
    const k = maxW / W;
    const hgt = Math.min(this.pageHeight, 4000);
    const cv = document.createElement('canvas');
    cv.width = maxW;
    cv.height = Math.round(hgt * k);
    const ctx = cv.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, cv.width, cv.height);
    ctx.setTransform(k, 0, 0, k, 0, 0);
    if (this.paper) { ctx.save(); this.paper(ctx, { print: true }); ctx.restore(); }
    for (const s of this.visible()) drawStroke(ctx, s);
    return cv.toDataURL('image/png');
  }

  // ----- 재생 (풀이 과정 다시 보기) -----
  // 시간 순으로 획을 다시 그린다. 오래 쉰 구간은 0.6초로 줄인다
  timeline() {
    const evs = [];
    for (const s of this.strokes) {
      evs.push({ at: s.s, s });
    }
    evs.sort((a, b) => a.at - b.at);
    const map = [];
    let virt = 0;
    let prevEnd = null;
    for (const { at, s } of evs) {
      if (prevEnd !== null) virt += Math.min(Math.max(0, at - prevEnd), 600);
      const dur = s.p[s.p.length - 1][3] || 0;
      map.push({ s, v0: virt, real0: at });
      virt += dur;
      prevEnd = at + dur;
    }
    return { map, total: virt };
  }

  replay({ speed = 1, onProgress, onEnd } = {}) {
    this.stopReplay();
    const { map, total } = this.timeline();
    if (!map.length) { onEnd?.(); return; }
    this.replaying = true;
    const start = performance.now();
    const step = () => {
      const v = (performance.now() - start) * speed;
      const { ctx } = this;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
      ctx.setTransform(this.scale * this.dpr, 0, 0, this.scale * this.dpr, 0, 0);
      for (const m of map) {
        if (m.v0 > v) break;
        // 지운 획은 지운 때(실제 시각) 이후 사라지게: 실제 시각을 가상 시각으로 근사
        if (m.s.e) {
          const after = map.find((x) => x.real0 >= m.s.e);
          const ev = after ? after.v0 : total;
          if (v >= ev) continue;
        }
        drawStroke(ctx, m.s, v - m.v0);
      }
      onProgress?.(Math.min(1, v / Math.max(1, total)));
      if (v < total) this._raf = requestAnimationFrame(step);
      else { this.replaying = false; this.redraw(); onEnd?.(); }
    };
    this._raf = requestAnimationFrame(step);
  }
  stopReplay() { if (this._raf) cancelAnimationFrame(this._raf); this._raf = null; if (this.replaying) { this.replaying = false; this.redraw(); } }
}

const r1 = (v) => Math.round(v * 10) / 10;
const r2 = (v) => Math.round(v * 100) / 100;
const widthOf = (s, p) => (s.h ? s.w : s.w * (0.45 + (p ?? 0.5) * 1.1));

export function drawStroke(ctx, s, upToMs = Infinity) {
  const pts = upToMs === Infinity ? s.p : s.p.filter((p) => p[3] <= upToMs);
  if (pts.length < 2) return;
  ctx.strokeStyle = s.c;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (s.h) ctx.globalCompositeOperation = 'multiply';
  // 압력에 따라 굵기가 변하므로 짧은 조각으로 그린다 (중점 사이를 곡선으로)
  for (let i = 1; i < pts.length; i++) {
    const p0 = pts[i - 2] || pts[i - 1];
    const p1 = pts[i - 1];
    const p2 = pts[i];
    ctx.lineWidth = widthOf(s, p2[2]);
    ctx.beginPath();
    ctx.moveTo((p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2);
    ctx.quadraticCurveTo(p1[0], p1[1], (p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2);
    if (i === pts.length - 1) ctx.lineTo(p2[0], p2[1]);
    ctx.stroke();
  }
  ctx.globalCompositeOperation = 'source-over';
}

function distSeg(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const l = dx * dx + dy * dy;
  let t = l ? ((px - ax) * dx + (py - ay) * dy) / l : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

// 필기 도구 막대
export function inkToolbar(ink, { h, extra = [] }) {
  const colors = ['#1f2937', '#2563eb', '#dc2626', '#16a34a'];
  const bar = h('div', { class: 'ink-toolbar' });
  const btn = (label, title, fn, cls = '') => h('button', { class: `tool ${cls}`, title, text: label, onclick: fn });
  const sel = () => {
    bar.querySelectorAll('[data-tool]').forEach((b) => b.classList.toggle('on', b.dataset.tool === ink.tool));
    bar.querySelectorAll('[data-color]').forEach((b) => b.classList.toggle('on', b.dataset.color === ink.color && ink.tool !== 'eraser'));
  };
  const pen = btn('✏️', '펜', () => { ink.setTool('pen'); sel(); });
  pen.dataset.tool = 'pen';
  const hl = btn('🖍️', '형광펜', () => { ink.setTool('hl'); sel(); });
  hl.dataset.tool = 'hl';
  const er = btn('🧽', '지우개 (S펜 버튼을 누른 채 그어도 지워집니다)', () => { ink.setTool('eraser'); sel(); });
  er.dataset.tool = 'eraser';
  bar.append(pen, hl, er, h('span', { class: 'sep' }));
  for (const c of colors) {
    const b = h('button', { class: 'tool color', title: '색', style: { '--c': c }, onclick: () => { ink.setColor(c); if (ink.tool === 'eraser') ink.setTool('pen'); sel(); } });
    b.dataset.color = c;
    bar.append(b);
  }
  const width = h('select', { class: 'tool-select', title: '굵기', onchange: (e) => ink.setWidth(Number(e.target.value)) },
    [[2, '가늘게'], [3, '보통'], [5, '굵게']].map(([v, l]) => h('option', { value: v, text: l, selected: v === ink.width })));
  bar.append(width, h('span', { class: 'sep' }),
    btn('↶', '되돌리기', () => ink.undo()), btn('↷', '다시', () => ink.redo()), btn('🗑️', '모두 지우기', () => ink.clear()),
    h('span', { class: 'sep' }));
  const po = h('label', { class: 'tool-check', title: '켜면 손가락·손바닥은 무시하고 S펜으로만 씁니다 (손가락으로는 스크롤)' },
    h('input', { type: 'checkbox', checked: ink.penOnly, onchange: (e) => ink.setPenOnly(e.target.checked) }), '펜만');
  bar.append(po, ...extra);
  sel();
  return bar;
}
