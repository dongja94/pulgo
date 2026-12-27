// 마크다운 + 수식($...$, $$...$$) 렌더링. 원문 HTML 은 글자로 보인다 (다른 사람이 올린 문제집도 안전하게)
import { Marked } from '/vendor/marked.esm.js';
import katex from '/vendor/katex.mjs';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const marked = new Marked({
  gfm: true,
  breaks: true,
  renderer: {
    html({ text }) { return esc(text); },
    link({ href, title, tokens }) {
      const t = this.parser.parseInline(tokens);
      if (!/^(https?:|\/|#)/i.test(href || '')) return t;
      return `<a href="${esc(href)}" target="_blank" rel="noopener"${title ? ` title="${esc(title)}"` : ''}>${t}</a>`;
    },
    image({ href, title, text }) {
      if (!/^(https?:|\/assets\/|data:image\/)/i.test(href || '')) return esc(text || '');
      return `<img src="${esc(href)}" alt="${esc(text || '')}"${title ? ` title="${esc(title)}"` : ''} loading="lazy">`;
    },
  },
});

function renderMath(src, display) {
  try {
    return katex.renderToString(src, { displayMode: display, throwOnError: false, strict: 'ignore', output: 'html', trust: false });
  } catch { return esc(src); }
}

export function md(text) {
  const store = [];
  const keep = (html) => `\uE000${store.push(html) - 1}\uE001`;
  let s = String(text ?? '');
  // 코드 안의 $ 는 그대로 둔다
  s = s.replace(/```[\s\S]*?```|`[^`\n]+`/g, (m) => keep(marked.parse(m).replace(/^<p>|<\/p>\n?$/g, '')));
  s = s.replace(/\$\$([\s\S]+?)\$\$/g, (_, m) => keep(renderMath(m.trim(), true)));
  s = s.replace(/\\\[([\s\S]+?)\\\]/g, (_, m) => keep(renderMath(m.trim(), true)));
  s = s.replace(/\\\(([\s\S]+?)\\\)/g, (_, m) => keep(renderMath(m.trim(), false)));
  s = s.replace(/(^|[^\\$])\$([^\s$](?:[^$\n]*?[^\s$])?)\$(?!\d)/g, (_, pre, m) => pre + keep(renderMath(m, false)));
  // 밑줄은 허용 (국어·영어의 '밑줄 친 부분'). 속성 없는 <u></u> 만
  s = s.replace(/<(\/?)u>/gi, (_, close) => keep(close ? '</u>' : '<u>'));
  let html = marked.parse(s);
  html = html.replace(/\uE000(\d+)\uE001/g, (_, i) => store[Number(i)]);
  return html;
}

// 짧은 한 줄(보기 등): 문단 태그 없이
export function mdInline(text) {
  return md(text).replace(/^<p>([\s\S]*)<\/p>\s*$/, '$1');
}

export function mdEl(text, cls = 'md') {
  const d = document.createElement('div');
  d.className = cls;
  d.innerHTML = md(text);
  return d;
}
