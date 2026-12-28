// 받아쓰기: 칸 공책(노트 종이), 문장 불러 주기, AI 채점 결과 카드
import { h } from './util.js';
import { mdEl } from './md.js';
import { speak, stopSpeaking } from './speech.js';

const W = 1000;
// 칸 크기 (노트 폭 1000 기준). 초등 저학년은 크게 써야 해서 기본은 '크게'
export const CELL_SIZES = [[64, '작게'], [80, '보통'], [100, '크게'], [125, '아주 크게'], [150, '가장 크게']];
const DEFAULT_CELL = 100;
export const getCell = () => {
  const v = Number(localStorage.getItem('pulgo.dictCell'));
  return CELL_SIZES.some(([n]) => n === v) ? v : DEFAULT_CELL;
};
export const setCell = (v) => localStorage.setItem('pulgo.dictCell', String(v));

// 칸 공책 배치: 문장마다 번호 + 칸 줄 (긴 문장은 여러 줄). 좌표는 노트와 같은 폭 1000 기준
export function sheetLayout(d, size = getCell()) {
  const sents = d?.sentences?.length ? d.sentences : [''];
  const left = 78;
  const top = 40;
  const avail = W - left - 24;
  const cols = Math.max(4, Math.floor(avail / size));
  const cell = Math.floor(avail / cols);
  const gap = Math.round(Math.max(22, cell * 0.3));
  const rows = [];
  let y = top;
  sents.forEach((s, i) => {
    const lines = Math.max(1, Math.ceil(([...s].length + 1) / cols));
    rows.push({ n: i + 1, y, lines, h: lines * cell });
    y += lines * cell + gap;
  });
  return { cols, cell, left, top, rows, height: y + 260 }; // 아래는 여유 (연습용)
}

// InkCanvas.setPaper 에 넘길 그리기 함수. cur() 가 지금 불러 주는 문장 번호(0부터)
export function makePaper(d, cur = () => -1, size = getCell()) {
  const L = sheetLayout(d, size);
  const paper = (ctx, { print } = {}) => {
    const c = print ? -1 : cur();
    for (const [i, r] of L.rows.entries()) {
      if (i === c) {
        ctx.fillStyle = '#fef9c3';
        ctx.fillRect(0, r.y - 8, W, r.h + 16);
      }
      // 번호
      ctx.fillStyle = i === c ? '#b45309' : '#64748b';
      ctx.font = `bold ${Math.round(Math.min(44, L.cell * 0.5))}px sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(r.n), L.left / 2, r.y + L.cell / 2);
      for (let k = 0; k < r.lines; k++) {
        const y = r.y + k * L.cell;
        // 칸 안 가운데 점선 (글자 크기 맞추기)
        ctx.strokeStyle = '#e2e8f0';
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 5]);
        ctx.beginPath();
        for (let j = 0; j < L.cols; j++) {
          const x = L.left + j * L.cell;
          ctx.moveTo(x + L.cell / 2, y + 4); ctx.lineTo(x + L.cell / 2, y + L.cell - 4);
          ctx.moveTo(x + 4, y + L.cell / 2); ctx.lineTo(x + L.cell - 4, y + L.cell / 2);
        }
        ctx.stroke();
        ctx.setLineDash([]);
        // 칸
        ctx.strokeStyle = '#94a3b8';
        ctx.lineWidth = 1.6;
        ctx.strokeRect(L.left, y, L.cols * L.cell, L.cell);
        ctx.beginPath();
        for (let j = 1; j < L.cols; j++) { const x = L.left + j * L.cell; ctx.moveTo(x, y); ctx.lineTo(x, y + L.cell); }
        ctx.stroke();
      }
    }
    // 아래 연습 공간 안내
    const last = L.rows[L.rows.length - 1];
    ctx.fillStyle = '#cbd5e1';
    ctx.font = '20px sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(print ? '' : '아래는 연습 공간이에요 (채점하지 않아요)', L.left, last.y + last.h + 60);
  };
  return { paper, height: L.height, layout: L };
}

// 문장 불러 주기: "1번" → 문장 (repeat 번, 사이에 gap 초 쉼) → 멈추고 기다림. 다 쓰고 '다음' 을 눌러야 다음 문장
export class DictationPlayer {
  constructor(d, { onState, onError } = {}) {
    this.d = d;
    this.cur = -1;
    this.playing = false;
    this.done = false; // 마지막 문장까지 불렀다
    this.onState = onState || (() => {});
    this.onError = onError || (() => {});
    this.token = 0;
    this.rate = Number(localStorage.getItem('pulgo.dictRate') || 0.85);
  }
  get n() { return this.d.sentences.length; }
  get repeat() { return Math.max(1, Number(this.d.repeat) || 5); }
  get pause() { return Math.max(1, Number(this.d.gap) || 3) * 1000; }
  setRate(r) { this.rate = r; localStorage.setItem('pulgo.dictRate', String(r)); }

  async _say(text, t) {
    if (t !== this.token) return;
    // 읽어 주기를 못 하면(기기에 그 언어 음성이 없는 등) 멈추고 알린다
    try { await speak(text, { lang: this.d.lang, rate: this.rate }); } catch (e) { if (t === this.token) { this.stop(); this.onError(e); } }
  }
  _sleep(ms, t) {
    return new Promise((r) => { const id = setTimeout(r, ms); this._skip = () => { clearTimeout(id); r(); }; }).then(() => t === this.token);
  }

  // i 번째 문장만 읽고 멈춘다 (번호 → 문장 repeat 번)
  async play(i = Math.max(0, this.cur)) {
    if (i < 0 || i >= this.n) return;
    this.stop();
    const t = ++this.token;
    this.cur = i; this.playing = true; this.onState();
    await this._say(this.d.lang === 'en' ? `Number ${i + 1}.` : `${i + 1}번.`, t);
    if (!(await this._sleep(800, t))) return;
    for (let r = 0; r < this.repeat; r++) {
      this.time = r + 1; this.onState();
      await this._say(this.d.sentences[i], t);
      if (t !== this.token) return;
      if (r < this.repeat - 1 && !(await this._sleep(this.pause, t))) return;
    }
    if (t !== this.token) return;
    this.playing = false; this.time = 0;
    if (i === this.n - 1) this.done = true;
    this.onState();
  }
  next() { if (this.cur < this.n - 1) this.play(this.cur + 1); }
  again(i = Math.max(0, this.cur)) { this.play(i); }
  stop() { this.token++; this._skip?.(); stopSpeaking(); this.playing = false; this.time = 0; this.onState(); }
  reset() { this.stop(); this.cur = -1; this.done = false; this.onState(); }
}

// 채점 결과 카드
export function gradeCard(g, { item } = {}) {
  const pct = g.maxScore ? Math.round((g.score / g.maxScore) * 100) : 0;
  const tone = pct >= 90 ? 'ok' : pct >= 60 ? 'mid' : 'no';
  const emoji = pct === 100 ? '💯' : pct >= 90 ? '🎉' : pct >= 60 ? '👍' : '💪';
  const sents = item?.dictation?.sentences || [];
  return h('div', { class: `grade-card ${tone}` },
    h('div', { class: 'grade-head' },
      h('span', { class: 'grade-score', text: `${emoji} ${fmtScore(g.score)} / ${fmtScore(g.maxScore)}점` }),
      h('span', { class: 'muted small', text: `🤖 ${g.gradedBy || 'AI'} 채점` })),
    g.results?.length ? h('ol', { class: 'grade-rows' }, g.results.map((r) => h('li', { class: r.ok ? 'ok' : 'no' },
      h('span', { class: 'gmark', text: r.ok ? '⭕' : '❌' }),
      h('div', { class: 'grow' },
        h('div', {}, h('span', { class: 'muted small', text: `${r.n}. ` }), h('strong', { text: r.answer || sents[r.n - 1] || '' })),
        !r.ok && r.written ? h('div', { class: 'small' }, h('span', { class: 'muted', text: '내가 쓴 글: ' }), h('span', { class: 'written', text: r.written })) : null,
        r.note ? h('div', { class: 'small note', text: r.note }) : null)))) : null,
    g.feedback ? mdEl(g.feedback, 'md grade-feedback') : null);
}
const fmtScore = (n) => (Number.isInteger(n) ? String(n) : (Math.round(n * 10) / 10).toString());
