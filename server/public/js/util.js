// DOM·화면 도우미
export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k === 'style' && typeof v === 'object') { for (const [sk, sv] of Object.entries(v)) { if (sk.startsWith('--')) el.style.setProperty(sk, sv); else el.style[sk] = sv; } }
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  for (const c of kids.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}
export const $ = (sel, root = document) => root.querySelector(sel);
export const clear = (el) => { while (el.firstChild) el.firstChild.remove(); return el; };

export function toast(msg, { action, onAction, ms = 3500, kind = '' } = {}) {
  if (!msg) return; // 알릴 말이 없으면(예: 안내 창을 대신 띄움) 그냥 넘어간다
  let box = $('#toasts');
  if (!box) { box = h('div', { id: 'toasts' }); document.body.append(box); }
  const t = h('div', { class: `toast ${kind}` }, h('span', { text: msg }));
  if (action) t.append(h('button', { class: 'btn small', text: action, onclick: () => { t.remove(); onAction?.(); } }));
  box.append(t);
  setTimeout(() => t.remove(), action ? ms * 2 : ms);
}

// 모달 대화상자. content 는 노드, buttons: [{label, kind, onClick(close) → false 면 안 닫음}]
export function modal(title, content, buttons = [{ label: '닫기' }], { wide = false, onClose } = {}) {
  const back = h('div', { class: 'modal-back' });
  const close = () => { back.remove(); onClose?.(); };
  const box = h('div', { class: `modal ${wide ? 'wide' : ''}` },
    h('div', { class: 'modal-head' }, h('h2', { text: title }), h('button', { class: 'icon-btn', text: '✕', title: '닫기', onclick: close })),
    h('div', { class: 'modal-body' }, content),
    buttons.length ? h('div', { class: 'modal-foot' }, buttons.map((b) => h('button', {
      class: `btn ${b.kind || ''}`, text: b.label,
      onclick: async () => { if ((await b.onClick?.(close)) !== false) close(); },
    }))) : null);
  back.append(box);
  back.addEventListener('pointerdown', (e) => { if (e.target === back) close(); });
  document.body.append(back);
  setTimeout(() => box.querySelector('input,textarea,select')?.focus(), 50);
  return { close, box };
}

export function ask(title, { label = '', value = '', placeholder = '', multiline = false, ok = '확인' } = {}) {
  return new Promise((resolve) => {
    const input = multiline ? h('textarea', { rows: 5, placeholder, value }) : h('input', { placeholder, value });
    let done = false;
    modal(title, h('label', { class: 'field' }, label, input), [
      { label: '취소', onClick: () => { done = true; resolve(null); } },
      { label: ok, kind: 'primary', onClick: () => { done = true; resolve(input.value); } },
    ], { onClose: () => { if (!done) resolve(null); } });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !multiline) { e.preventDefault(); input.closest('.modal').querySelector('.btn.primary').click(); } });
  });
}

export function confirmBox(title, text, ok = '확인') {
  return new Promise((resolve) => {
    let done = false;
    modal(title, h('p', { text }), [
      { label: '취소', onClick: () => { done = true; resolve(false); } },
      { label: ok, kind: 'primary', onClick: () => { done = true; resolve(true); } },
    ], { onClose: () => { if (!done) resolve(false); } });
  });
}

export function fmtTime(ms) {
  if (!ms) return '';
  const d = new Date(ms);
  const n = new Date();
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  if (d.toDateString() === n.toDateString()) return hm;
  return `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
}
export const fmtDur = (ms) => { const s = Math.round(ms / 1000); return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; };

export function debounce(fn, ms) {
  let t;
  const d = (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
  d.flush = (...a) => { clearTimeout(t); fn(...a); };
  d.cancel = () => clearTimeout(t);
  return d;
}

export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch {
    const ta = h('textarea', { value: text, style: { position: 'fixed', opacity: '0' } });
    document.body.append(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  }
}

// 앱 셸이 넣어 주는 다리: Android(PulgoNative) 또는 Windows(PulgoDesktop). 메서드 이름은 같다
export const native = window.PulgoNative || window.PulgoDesktop || null;
export const platform = window.PulgoNative ? 'android' : (window.PulgoDesktop || navigator.userAgent.includes('PulgoDesktop')) ? 'desktop' : 'web';
export const deviceName = () => (platform === 'android' ? '안드로이드 앱' : platform === 'desktop' ? 'PC 앱' : /Android|iPad|Tablet/i.test(navigator.userAgent) ? '태블릿 브라우저' : 'PC 브라우저');

export function openExternal(url) {
  if (native?.openUrl) native.openUrl(url);
  else window.open(url, '_blank', 'noopener');
}

// 짧은 벨소리 (WebAudio)
let ringCtx = null;
export function ring(on) {
  if (!on) { ringCtx?.close(); ringCtx = null; return; }
  if (ringCtx) return;
  try {
    ringCtx = new AudioContext();
    const beep = (t) => {
      const o = ringCtx.createOscillator();
      const g = ringCtx.createGain();
      o.frequency.value = 660;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.25, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.4);
      o.connect(g).connect(ringCtx.destination);
      o.start(t);
      o.stop(t + 0.45);
    };
    const ctx = ringCtx;
    const loop = () => { if (ringCtx !== ctx) return; const t = ctx.currentTime; beep(t); beep(t + 0.5); setTimeout(loop, 2500); };
    loop();
  } catch { /* 소리 없이 */ }
}
