// 단어 뜻 보기 (영어·국어)와 해석 보기 (영어 → 한국어), 읽어 주기
import { get, post } from './api.js';
import { h, clear, toast } from './util.js';
import { speak, stopSpeaking } from './speech.js';

const EN_WORD = /[A-Za-z][A-Za-z'’-]*/;
const KO_WORD = /[가-힣]+/;

// 누른 곳의 단어 (수식·버튼 글자 등은 빼고)
export function wordAt(x, y, lang) {
  let node; let off;
  if (document.caretPositionFromPoint) { const p = document.caretPositionFromPoint(x, y); node = p?.offsetNode; off = p?.offset; } else if (document.caretRangeFromPoint) { const r = document.caretRangeFromPoint(x, y); node = r?.startContainer; off = r?.startOffset; }
  if (!node || node.nodeType !== 3) return null;
  if (node.parentElement?.closest('.katex, button.btn, .no-lookup, input, textarea')) return null;
  const text = node.data;
  const isCh = lang === 'ko' ? (c) => /[가-힣]/.test(c) : (c) => /[A-Za-z'’-]/.test(c);
  let a = off; let b = off;
  if (!isCh(text[a] || '') && isCh(text[a - 1] || '')) a = b = off - 1;
  if (!isCh(text[a] || '')) return null;
  while (a > 0 && isCh(text[a - 1])) a--;
  while (b < text.length && isCh(text[b])) b++;
  const w = text.slice(a, b).replace(/^['’-]+|['’-]+$/g, '');
  if (!(lang === 'ko' ? KO_WORD : EN_WORD).test(w)) return null;
  const range = document.createRange();
  range.setStart(node, a); range.setEnd(node, b);
  // 문장 (영어: 이 단어가 들어 있는 문장 번역용)
  const block = node.parentElement.closest('p, li, td, .ctext, .choice, h1, blockquote') || node.parentElement;
  const all = block.textContent;
  const pos = all.indexOf(text.slice(Math.max(0, a - 20), b));
  const at = pos >= 0 ? pos + Math.min(20, a) : 0;
  const s0 = Math.max(all.lastIndexOf('.', at - 1), all.lastIndexOf('?', at - 1), all.lastIndexOf('!', at - 1)) + 1;
  const ends = ['.', '?', '!'].map((c) => all.indexOf(c, at + 1)).filter((i) => i >= 0);
  const sentence = all.slice(s0, ends.length ? Math.min(...ends) + 1 : all.length).trim();
  return { word: w, rect: range.getBoundingClientRect(), sentence };
}

let pop = null;
export function closePopup() { pop?.remove(); pop = null; }

export async function showWord(word, { lang = 'en', rect, sentence = '' } = {}) {
  closePopup();
  const body = h('div', { class: 'dict-body' }, h('p', { class: 'muted small', text: '찾는 중…' }));
  pop = h('div', { class: 'dict-pop no-lookup' },
    h('div', { class: 'dict-head' }, h('strong', { class: 'dict-word', text: word }),
      lang === 'en' ? h('button', { class: 'icon-btn', title: '발음 듣기', text: '🔊', onclick: () => speak(word, { lang }) }) : null,
      h('span', { class: 'grow' }), h('button', { class: 'icon-btn', text: '✕', onclick: closePopup })),
    body);
  document.body.append(pop);
  place(rect);
  if (lang === 'en') speak(word, { lang }).catch(() => {});
  let r;
  try { r = await get(`/api/dict?lang=${lang}&w=${encodeURIComponent(word)}`); } catch (e) { clear(body).append(h('p', { class: 'error', text: e.message })); return; }
  if (!pop) return;
  const e = r.entry;
  clear(body);
  if (!e) {
    body.append(h('p', { class: 'muted', text: '사전에서 찾지 못했어요.' }));
  } else if (lang === 'en') {
    const head = pop.querySelector('.dict-head .dict-word');
    if (e.base && e.base !== e.word) head.textContent = `${word} → ${e.base}`;
    if (e.phonetic) head.after(h('span', { class: 'muted small dict-ph', text: e.phonetic }));
    if (e.ko?.length) body.append(...e.ko.slice(0, 4).map((p) => h('div', { class: 'dict-sense' }, h('span', { class: 'badge', text: p.pos }), ` ${p.words.join(', ')}`)));
    else if (e.simple) body.append(h('div', { class: 'dict-sense', text: e.simple }));
    if (e.defs?.length) {
      body.append(h('details', { class: 'dict-more' }, h('summary', { text: '영영 뜻·예문' }),
        ...e.defs.map((d) => h('div', { class: 'dict-def' }, h('span', { class: 'badge', text: d.pos }),
          ...d.items.map((it) => h('div', {}, h('div', { text: it.def }), it.example ? h('div', { class: 'muted small', text: `“${it.example}”` }) : null))))));
    }
  } else {
    if (e.base && e.base !== word) pop.querySelector('.dict-head .dict-word').textContent = `${word} → ${e.base}`;
    for (const s of e.senses) {
      body.append(h('div', { class: 'dict-sense' },
        h('div', {}, h('span', { class: 'badge', text: s.pos }), s.origin ? h('span', { class: 'muted small', text: ` ${s.origin}` }) : null),
        h('ol', { class: 'dict-defs' }, s.defs.map((d) => h('li', { text: d }))),
        s.examples.length ? h('div', { class: 'muted small', text: `예) ${s.examples.join(' / ')}` }) : null));
    }
    body.append(h('div', { class: 'muted small dict-src', text: `출처: ${e.source}` }));
  }
  // 영어: 이 단어가 있는 문장 번역
  if (lang === 'en' && sentence && sentence.split(/\s+/).length > 2) {
    const tr = h('div', { class: 'dict-tr muted small' }, '문장 해석 중…');
    body.append(h('div', { class: 'dict-sent' }, h('div', { class: 'small', text: sentence }), tr));
    post('/api/translate', { text: sentence, from: 'en', to: 'ko' }).then((t) => { tr.textContent = `→ ${t.text}`; }).catch(() => { tr.textContent = ''; });
  }
  place(rect);
}

function place(rect) {
  if (!pop || !rect) return;
  const W = Math.min(360, window.innerWidth - 16);
  pop.style.width = `${W}px`;
  const left = Math.max(8, Math.min(window.innerWidth - W - 8, rect.left + rect.width / 2 - W / 2));
  const below = rect.bottom + 8;
  const ph = pop.offsetHeight || 200;
  pop.style.left = `${left}px`;
  pop.style.top = `${below + ph > window.innerHeight - 8 && rect.top - ph - 8 > 8 ? rect.top - ph - 8 : Math.min(below, window.innerHeight - ph - 8)}px`;
}

// 단어 뜻 모드: 켜져 있으면 container 안의 단어를 눌러 뜻을 본다
export function attachLookup(container, { lang, isOn }) {
  const onClick = (e) => {
    const L = typeof lang === 'function' ? lang() : lang;
    if (!L || !isOn()) return;
    const w = wordAt(e.clientX, e.clientY, L);
    if (!w) return;
    e.preventDefault(); e.stopPropagation();
    showWord(w.word, { lang: L, rect: w.rect, sentence: w.sentence });
  };
  container.addEventListener('click', onClick, true);
  const away = (e) => { if (pop && !pop.contains(e.target)) closePopup(); };
  document.addEventListener('pointerdown', away, true);
  return () => { container.removeEventListener('click', onClick, true); document.removeEventListener('pointerdown', away, true); closePopup(); };
}

// 해석 보기: 문단마다 아래에 한국어 번역을 붙인다. 다시 누르면 지운다
const blocksOf = (root) => [...root.querySelectorAll('p, li, blockquote > p, td, .ctext, h1.item-title')]
  .filter((el) => !el.querySelector('p, li') && /[A-Za-z]{2,}/.test(el.textContent) && !el.closest('.tr-line, .dict-pop, .no-lookup'));
export async function toggleTranslation(roots) {
  const existing = roots.flatMap((r) => [...r.querySelectorAll('.tr-line')]);
  if (existing.length) { existing.forEach((x) => x.remove()); return false; }
  const blocks = roots.flatMap(blocksOf);
  if (!blocks.length) { toast('해석할 영어 문장이 없어요'); return false; }
  const texts = blocks.map((b) => textOf(b));
  try {
    const r = await post('/api/translate', { texts, from: 'en', to: 'ko' });
    blocks.forEach((b, i) => { if (r.texts[i]) b.append(h('span', { class: 'tr-line no-lookup', text: r.texts[i] })); });
    return true;
  } catch (e) { toast(e.message, { kind: 'error' }); return false; }
}

// 읽을 글: 수식은 빼고, 빈칸(____)은 "blank" 로
export function textOf(el) {
  const c = el.cloneNode(true);
  c.querySelectorAll('.katex, .tr-line, .num, button, .no-read').forEach((x) => x.remove());
  return c.textContent.replace(/_{2,}|\(\s*\)|\[\s*\]/g, el.closest('[data-lang=ko]') ? ' 빈칸 ' : ' blank ').replace(/\s+/g, ' ').trim();
}

// 읽어 주기: 문단을 차례로. 읽는 문단에 표시. 다시 부르면 멈춘다
let reading = null;
export async function readAloud(roots, { lang = 'en', rate = 1, onState } = {}) {
  if (reading) { reading.stop = true; stopSpeaking(); return; }
  const me = { stop: false };
  reading = me;
  onState?.(true);
  const blocks = roots.flatMap((r) => [...r.querySelectorAll('p, li, td, .ctext, blockquote')]
    .filter((el) => !el.querySelector('p, li') && !el.closest('.tr-line, .no-read')));
  try {
    for (const b of blocks) {
      if (me.stop) break;
      const t = textOf(b);
      if (!t || (lang === 'en' && !/[A-Za-z]/.test(t))) continue;
      b.classList.add('reading');
      await speak(t, { lang, rate });
      b.classList.remove('reading');
    }
  } catch (e) { toast(e.message, { kind: 'error' }); } finally {
    roots.forEach((r) => r.querySelectorAll('.reading').forEach((x) => x.classList.remove('reading')));
    if (reading === me) reading = null;
    onState?.(false);
  }
}
export const isReading = () => !!reading;
export function stopReading() { if (reading) { reading.stop = true; stopSpeaking(); reading = null; } }
