// 단어 뜻·번역 (영어·국어). API 요금 없이 무료 공개 자료를 서버가 대신 받아 와서 기억해 둔다.
//  - 영어 단어의 한국어 뜻·문장 번역: Google 번역 웹 엔드포인트 (키 없음)
//  - 영영 뜻·발음 기호·발음 파일: dictionaryapi.dev (ebookreader 와 같음)
//  - 국어 단어 뜻: 한국어 위키낱말사전(ko.wiktionary.org). STDICT_KEY 가 있으면 표준국어대사전 Open API 를 먼저 쓴다
import { db, now } from './db.js';
import { fail, clean, limiter } from './http.js';

db.exec(`CREATE TABLE IF NOT EXISTS webcache (key TEXT PRIMARY KEY, value TEXT NOT NULL, at INTEGER NOT NULL)`);
const cq = {
  get: db.prepare('SELECT value, at FROM webcache WHERE key = ?'),
  put: db.prepare('INSERT OR REPLACE INTO webcache (key, value, at) VALUES (?, ?, ?)'),
};
const TTL = 60 * 24 * 3600 * 1000;
const NULL_TTL = 24 * 3600 * 1000; // 못 찾은 것은 하루만 기억
async function cached(key, fn) {
  const r = cq.get.get(key);
  if (r && now() - r.at < (r.value === 'null' ? NULL_TTL : TTL)) return JSON.parse(r.value);
  const v = await fn();
  if (v !== undefined) cq.put.run(key, JSON.stringify(v), now());
  return v;
}
async function fetchJson(url, ms = 8000) {
  const res = await fetch(url, { signal: AbortSignal.timeout(ms), headers: { 'user-agent': 'Mozilla/5.0 (pulgo study app)' } });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

const STDICT_KEY = process.env.STDICT_KEY || '';
const limit = limiter(240, 10 * 60 * 1000);

// ---------- 번역 ----------
export async function translate(text, from = 'auto', to = 'ko') {
  const t = String(text || '').trim();
  if (!t) return '';
  return cached(`tr:${from}:${to}:${t}`, async () => {
    const q = encodeURIComponent(t);
    // 한 곳이 막히면(429 등) 다음 곳으로
    const tries = [
      async () => (await fetchJson(`https://translate.googleapis.com/translate_a/single?client=gtx&sl=${from}&tl=${to}&dt=t&q=${q}`))?.[0]?.map((x) => x[0]).join(''),
      async () => { const j = await fetchJson(`https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=${from}&tl=${to}&q=${q}`); return Array.isArray(j) ? (Array.isArray(j[0]) ? j[0][0] : j[0]) : ''; },
      async () => { const j = await fetchJson(`https://api.mymemory.translated.net/get?q=${q}&langpair=${from === 'auto' ? 'en' : from}|${to}`); return j?.responseStatus === 200 ? j.responseData?.translatedText : ''; },
    ];
    let last;
    for (const f of tries) {
      try { const v = await f(); if (v) return v; } catch (e) { last = e; }
    }
    throw last || new Error('번역 결과가 없습니다');
  });
}

// ---------- 영어 단어 ----------
function enCandidates(w) {
  const list = new Set([w]);
  const stem = (suf, ...rep) => {
    if (w.length > suf.length + 2 && w.endsWith(suf)) {
      const b = w.slice(0, -suf.length);
      rep.forEach((r) => list.add(b + r));
      if (b.length >= 3 && b.at(-1) === b.at(-2)) list.add(b.slice(0, -1));
    }
  };
  stem('ies', 'y'); stem('ied', 'y'); stem('es', ''); stem('s', ''); stem('ing', '', 'e'); stem('ed', '', 'e');
  stem('ly', ''); stem('er', '', 'e'); stem('est', '', 'e');
  return [...list].slice(0, 6);
}

async function enWord(raw) {
  const w = String(raw || '').replace(/[’‘]/g, "'").replace(/^[^a-z]+|[^a-z]+$/gi, '').replace(/'s$/i, '').toLowerCase();
  if (!w || w.length > 40) return null;
  return cached(`en:${w}`, async () => {
    // 한국어 뜻 (품사별)
    const g = await fetchJson(`https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=ko&dt=t&dt=bd&q=${encodeURIComponent(w)}`).catch(() => null);
    const ko = (g?.[1] || []).map((p) => ({ pos: POS_KO[p[0]] || p[0], words: (p[1] || []).slice(0, 6) }));
    const simple = (g?.[0] || []).map((x) => x[0]).join('');
    // 영영 뜻·발음
    let entry = null;
    let base = w;
    for (const c of enCandidates(w)) {
      const d = await fetchJson(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(c)}`).catch(() => null);
      if (Array.isArray(d) && d.length) { entry = d[0]; base = c; break; }
    }
    // 원형이 다르면 원형의 한국어 뜻도
    let koBase = [];
    if (base !== w && !ko.length) {
      const g2 = await fetchJson(`https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=ko&dt=t&dt=bd&q=${encodeURIComponent(base)}`).catch(() => null);
      koBase = (g2?.[1] || []).map((p) => ({ pos: POS_KO[p[0]] || p[0], words: (p[1] || []).slice(0, 6) }));
    }
    const phonetic = entry?.phonetic || entry?.phonetics?.find((p) => p.text)?.text || '';
    const audio = entry?.phonetics?.find((p) => p.audio)?.audio || '';
    const defs = (entry?.meanings || []).slice(0, 3).map((m) => ({
      pos: POS_KO[m.partOfSpeech] || m.partOfSpeech,
      items: (m.definitions || []).slice(0, 2).map((d) => ({ def: d.definition, example: d.example || '' })),
    }));
    if (!ko.length && !koBase.length && !defs.length && (!simple || simple.toLowerCase() === w)) return null;
    return { word: w, base, phonetic, audio, simple, ko: ko.length ? ko : koBase, defs };
  });
}
const POS_KO = { noun: '명사', verb: '동사', adjective: '형용사', adverb: '부사', pronoun: '대명사', preposition: '전치사', conjunction: '접속사', interjection: '감탄사', article: '관사', abbreviation: '약어', determiner: '한정사', exclamation: '감탄사', prefix: '접두사', suffix: '접미사' };

// ---------- 국어 단어 ----------
// 붙은 조사·어미를 떼어 사전형 후보를 만든다 (사과를 → 사과, 먹었다 → 먹다, 아름다운 → 아름답다 …)
const JOSA = ['에서부터', '으로부터', '로부터', '에게서', '한테서', '이라도', '까지도', '처럼', '보다', '부터', '까지', '에게', '한테', '께서', '에서', '으로', '이나', '이랑', '하고', '라도', '마저', '조차', '밖에', '만큼', '대로', '이며', '이고', '의', '을', '를', '이', '가', '은', '는', '에', '로', '와', '과', '도', '만', '랑', '나', '께', '야', '아'];
const EOMI = [['었습니다', ''], ['았습니다', ''], ['했습니다', '하'], ['습니다', ''], ['ㅂ니다', ''], ['었다', ''], ['았다', ''], ['였다', ''], ['했다', '하'], ['한다', '하'], ['하는', '하'], ['하여', '하'], ['해서', '하'], ['하고', '하'], ['하면', '하'], ['했던', '하'], ['하게', '하'], ['는다', ''], ['었던', ''], ['았던', ''], ['면서', ''], ['어서', ''], ['아서', ''], ['으면', ''], ['으며', ''], ['지만', ''], ['니까', ''], ['는데', ''], ['은데', ''], ['던', ''], ['는', ''], ['고', ''], ['게', ''], ['지', ''], ['며', ''], ['면', ''], ['어', ''], ['아', ''], ['은', ''], ['을', ''], ['다', '']];
export function koCandidates(raw) {
  const w = String(raw || '').replace(/[^가-힣]/g, '');
  const out = new Set();
  if (!w) return [];
  out.add(w);
  for (const j of JOSA) if (w.length > j.length && w.endsWith(j)) out.add(w.slice(0, -j.length));
  for (const [e, add] of EOMI) {
    if (w.length > e.length && w.endsWith(e)) {
      const stem = w.slice(0, -e.length) + add;
      out.add(`${stem}다`);
      if (add === '하') out.add(stem.slice(0, -1)); // 공부하다 → 공부
    }
  }
  // ㅂ 불규칙: 아름다운 → 아름답다, 쉬운 → 쉽다
  const m = /^(.+)(운|워|웠)/.exec(w);
  if (m) {
    const last = m[1].charCodeAt(m[1].length - 1) - 0xac00;
    if (last >= 0 && last < 11172 && last % 28 === 0) out.add(`${m[1].slice(0, -1)}${String.fromCharCode(0xac00 + last + 17)}다`);
  }
  // 받침 ㄴ/ㄹ 관형형: 간 → 가다, 갈 → 가다
  const lastCh = w.charCodeAt(w.length - 1) - 0xac00;
  if (w.length >= 2 && lastCh >= 0 && lastCh < 11172 && (lastCh % 28 === 4 || lastCh % 28 === 8)) out.add(`${w.slice(0, -1)}${String.fromCharCode(0xac00 + lastCh - (lastCh % 28))}다`);
  return [...out].filter((x) => x.length >= 1).slice(0, 10);
}

function parseWiktionary(title, text) {
  // "== 한국어 ==" 부분만. "=== 명사 ===" 아래 줄이 뜻·예문
  const ko = /==\s*한국어\s*==([\s\S]*?)(?:\n==[^=]|$)/.exec(`${text}\n`);
  if (!ko) return null;
  const senses = [];
  let cur = null;
  for (const raw of ko[1].split('\n')) {
    const line = raw.trim();
    const h = /^===+\s*([^=]+?)\s*(\d*)\s*===+$/.exec(line);
    if (h) {
      const pos = h[1].trim();
      cur = /어원|발음|참고|관련|번역|파생|합성|유의|반의|활용|같이 보기/.test(pos) ? null : { pos, defs: [], examples: [], origin: '' };
      if (cur) senses.push(cur);
      continue;
    }
    if (!cur || !line) continue;
    if (/^어원\s*:/.test(line)) { cur.origin = line.replace(/^어원\s*:\s*/, ''); continue; }
    const bare = line.replace(/^\d+\.\s*/, '');
    if (/IPA|발음\s*[:\[]|^\(표준어|목록\s*:?$|^[가-힣]+\s*:\s*[가-힣]+$/.test(bare) || /^(파생어|합성어|유의어|반의어|비슷한말|반대말|관련 어휘|참고|활용|관용구|속담|높임말|낮춤말|준말|본말|어원)(?=\s|:|：|$)/.test(bare)) continue;
    // 번호가 붙은 줄은 뜻, 그 밖에는 첫 줄이 뜻이고 다음 줄들은 예문
    const num = /^\d+\.\s*(.+)/.exec(line);
    if (num || (/^\(/.test(bare) && cur.defs.length)) cur.defs.push(num ? num[1] : bare);
    else if (!cur.defs.length) cur.defs.push(line);
    else cur.examples.push(line);
  }
  const good = senses.filter((s) => s.defs.length).slice(0, 4);
  return good.length ? { word: title, senses: good.map((s) => ({ pos: s.pos, origin: s.origin, defs: s.defs.slice(0, 3), examples: s.examples.slice(0, 2) })), source: '위키낱말사전' } : null;
}

async function stdict(w) {
  const j = await fetchJson(`https://stdict.korean.go.kr/api/search.do?key=${STDICT_KEY}&type_search=search&req_type=json&q=${encodeURIComponent(w)}&num=10`).catch(() => null);
  const items = j?.channel?.item || [];
  if (!items.length) return null;
  return {
    word: w, source: '표준국어대사전',
    senses: items.slice(0, 4).map((it) => ({ pos: it.pos || '', origin: '', defs: [String(it.sense?.definition || '').trim()].filter(Boolean), examples: [] })),
  };
}

async function koWord(raw) {
  const cands = koCandidates(raw);
  for (const c of cands) {
    const v = await cached(`ko:${c}`, async () => {
      if (STDICT_KEY) { const s = await stdict(c); if (s) return s; }
      const j = await fetchJson(`https://ko.wiktionary.org/w/api.php?action=query&prop=extracts&explaintext=1&format=json&redirects=1&titles=${encodeURIComponent(c)}`).catch(() => null);
      const page = Object.values(j?.query?.pages || {})[0];
      return page?.extract ? parseWiktionary(page.title, page.extract) : null;
    });
    if (v) return { ...v, asked: String(raw), base: c };
  }
  return null;
}

export function langRoutes(r) {
  r.get('/api/dict', async (c) => {
    limit(c.auth.user.id);
    const w = clean(c.url.searchParams.get('w'), 60);
    const lang = c.url.searchParams.get('lang') === 'ko' ? 'ko' : 'en';
    if (!w) fail(400, '단어가 없습니다');
    try {
      const v = lang === 'ko' ? await koWord(w) : await enWord(w);
      return { lang, entry: v || null };
    } catch (e) { fail(502, `사전을 불러오지 못했습니다 (${e.message})`); }
  });
  r.post('/api/translate', async (c) => {
    limit(c.auth.user.id);
    const b = await c.body();
    const texts = (Array.isArray(b.texts) ? b.texts : [b.text]).map((t) => String(t ?? '').slice(0, 3000)).slice(0, 30);
    if (texts.join('').length > 12000) fail(413, '글이 너무 깁니다');
    const from = ['en', 'ko', 'auto'].includes(b.from) ? b.from : 'auto';
    const to = ['ko', 'en'].includes(b.to) ? b.to : 'ko';
    try {
      const out = await Promise.all(texts.map((t) => translate(t, from, to)));
      return { texts: out, text: out[0] };
    } catch (e) { fail(502, `번역하지 못했습니다 (${e.message})`); }
  });
}
