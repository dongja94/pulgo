// 읽기(말하기) 문제 채점: 읽어야 할 글과 음성 인식 결과를 단어 단위로 맞춰 본다.
// 서버(채점)와 브라우저(어느 단어가 틀렸는지 표시)가 같은 파일을 쓴다. DOM 을 쓰지 않는다.

const NUM = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];

// 비교용 단어: 소문자, 따옴표 통일, 문장부호 제거. 인식기가 숫자로 적는 경우(2 ↔ two)도 맞춘다
export function words(text) {
  return String(text || '')
    .replace(/[’‘`]/g, "'")
    .replace(/[^\p{L}\p{N}'\s-]/gu, ' ')
    .replace(/-/g, ' ')
    .toLowerCase()
    .split(/\s+/)
    .map((w) => w.replace(/^'+|'+$/g, ''))
    .filter(Boolean)
    .map((w) => (/^\d+$/.test(w) && NUM[Number(w)] ? NUM[Number(w)] : w));
}

const same = (a, b) => a === b || a.replace(/'/g, '') === b.replace(/'/g, '');

// LCS 로 맞춘 결과: target 단어마다 맞았는지, 점수(0~1)
export function compare(target, said) {
  const t = words(target);
  const s = words(said);
  const n = t.length;
  const m = s.length;
  const L = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = same(t[i], s[j]) ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const ok = new Array(n).fill(false);
  for (let i = 0, j = 0; i < n && j < m;) {
    if (same(t[i], s[j])) { ok[i] = true; i++; j++; } else if (L[i + 1][j] >= L[i][j + 1]) i++; else j++;
  }
  const hit = ok.filter(Boolean).length;
  // 덧붙여 말한 단어가 많으면 조금 깎는다
  const extra = Math.max(0, m - hit - Math.ceil(n * 0.2));
  const score = n ? Math.max(0, (hit - extra * 0.5) / n) : 0;
  return { words: t, ok, score: Math.round(score * 100) / 100 };
}

export const DEFAULT_PASS = 0.8;
