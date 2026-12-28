// 소리: 읽어 주기(TTS)와 음성 인식(STT).
// Android 앱 WebView 에는 브라우저 음성 기능이 없어서 앱이 주는 PulgoNative 의 speak/listen 을 쓴다.
// 브라우저·PC 앱은 Web Speech API (speechSynthesis / SpeechRecognition).
const N = window.PulgoNative;
const hasNativeTts = !!N?.speak;
const hasNativeStt = !!N?.listen;
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
const isDesktopApp = !!window.PulgoDesktop || navigator.userAgent.includes('PulgoDesktop');

const LOCALE = { en: 'en-US', ko: 'ko-KR' };
let seq = 0;
const waiting = new Map(); // id → { resolve, reject, onPartial }

// 앱이 부른다: pulgoNativeEvent('tts-done', id) / ('stt-partial', id, text) / ('stt-result', id, json) / ('stt-error', id, msg)
window.pulgoNativeEvent = (type, id, payload) => {
  const w = waiting.get(String(id));
  if (!w) return;
  if (type === 'stt-partial') { w.onPartial?.(payload); return; }
  waiting.delete(String(id));
  if (type === 'tts-done') w.resolve();
  else if (type === 'stt-result') { try { w.resolve(JSON.parse(payload)); } catch { w.resolve({ text: String(payload || ''), alts: [] }); } }
  else w.reject(new Error(payload || '오류'));
};

export const canSpeak = () => hasNativeTts || 'speechSynthesis' in window;
export const canListen = () => hasNativeStt || (!!SR && !isDesktopApp);
export const listenUnavailableReason = () => (isDesktopApp
  ? 'PC 앱에서는 음성 인식을 쓸 수 없어요. 태블릿 앱이나 Chrome·Edge 브라우저에서 해 주세요.'
  : '이 기기(브라우저)에서는 음성 인식을 쓸 수 없어요. 태블릿 앱이나 Chrome·Edge 에서 해 주세요.');

// ----- 목소리 고르기 (브라우저) -----
let voices = [];
const loadVoices = () => { voices = window.speechSynthesis?.getVoices() || []; };
if ('speechSynthesis' in window) { loadVoices(); window.speechSynthesis.onvoiceschanged = loadVoices; }
const FEMALE = /female|woman|zira|aria|jenny|samantha|karen|susan|hazel|heami|sunhi|yuna|sora|google us english|ji-?min/i;
const MALE = /male|man|david|mark|guy|daniel|george|james|injoon|hyunsu|google uk english male/i;
function pickVoice(lang, gender) {
  const list = voices.filter((v) => v.lang.replace('_', '-').toLowerCase().startsWith(lang === 'ko' ? 'ko' : 'en'));
  const pref = list.filter((v) => (lang === 'en' ? /en-us/i.test(v.lang) : true));
  const pool = pref.length ? pref : list;
  if (gender === 'm') return pool.find((v) => MALE.test(v.name) && !/female/i.test(v.name)) || pool[0];
  if (gender === 'f') return pool.find((v) => FEMALE.test(v.name)) || pool[0];
  return pool.find((v) => /natural|online|google/i.test(v.name)) || pool[0];
}

// 말하기. gender: 'm' | 'f' | '' (같은 목소리만 있으면 높낮이로 구분)
export function speak(text, { lang = 'en', rate = 1, gender = '' } = {}) {
  const t = String(text || '').trim();
  if (!t) return Promise.resolve();
  const pitch = gender === 'm' ? 0.85 : gender === 'f' ? 1.15 : 1;
  if (hasNativeTts) {
    const id = `t${++seq}`;
    return new Promise((resolve, reject) => { waiting.set(id, { resolve, reject }); N.speak(t, LOCALE[lang] || lang, rate, pitch, id); });
  }
  if (!('speechSynthesis' in window)) return Promise.reject(new Error('이 기기에서는 읽어 주기를 쓸 수 없어요'));
  return new Promise((resolve) => {
    const u = new SpeechSynthesisUtterance(t);
    u.lang = LOCALE[lang] || lang;
    const v = pickVoice(lang, gender);
    if (v) u.voice = v;
    u.rate = rate;
    u.pitch = v && gender && !(gender === 'm' ? MALE : FEMALE).test(v.name) ? pitch : 1;
    u.onend = () => resolve();
    u.onerror = () => resolve();
    window.speechSynthesis.speak(u);
  });
}

export function stopSpeaking() {
  for (const [id, w] of waiting) if (id.startsWith('t')) { waiting.delete(id); w.resolve(); }
  if (hasNativeTts) N.stopSpeak?.();
  else window.speechSynthesis?.cancel();
}

// 듣기 대본: "A: …", "M: …", "남자: …" 처럼 말하는 사람을 적으면 목소리를 바꿔 차례로 읽는다
const SPEAKER = /^\s*([A-Za-z가-힣][A-Za-z가-힣 .]{0,9})\s*[:：]\s*(.+)$/;
const MALE_TAG = /^(m|man|boy|male|남|남자|남학생|아빠|아버지|할아버지|선생님\(남\)|b|tom|john|mike|minsu|민수)$/i;
const FEMALE_TAG = /^(w|woman|girl|female|여|여자|여학생|엄마|어머니|할머니|a|amy|mary|jane|sora|수지)$/i;
export function parseScript(script) {
  const lines = String(script || '').split(/\n+/).map((l) => l.trim()).filter(Boolean);
  const seen = [];
  return lines.map((l) => {
    const m = SPEAKER.exec(l);
    if (!m || /^\d/.test(m[1])) return { who: '', text: l, gender: '' };
    const who = m[1].trim();
    if (!seen.includes(who)) seen.push(who);
    const g = MALE_TAG.test(who) ? 'm' : FEMALE_TAG.test(who) ? 'f' : (seen.indexOf(who) % 2 ? 'm' : 'f');
    return { who, text: m[2], gender: g };
  });
}

// 대본 전체를 읽는다. onLine(i) 로 지금 줄을 알린다. 멈추면 stopped 가 true
export async function playScript(script, { lang = 'en', rate = 1, onLine, isStopped } = {}) {
  const lines = parseScript(script);
  for (let i = 0; i < lines.length; i++) {
    if (isStopped?.()) return;
    onLine?.(i);
    await speak(lines[i].text, { lang, rate, gender: lines[i].gender });
    if (isStopped?.()) return;
    await new Promise((r) => setTimeout(r, lines[i].who ? 450 : 300));
  }
  onLine?.(-1);
}

// 음성 인식 한 번. { text, alts }
let activeRec = null;
export function listen({ lang = 'en', onPartial } = {}) {
  if (hasNativeStt) {
    const id = `s${++seq}`;
    return new Promise((resolve, reject) => { waiting.set(id, { resolve, reject, onPartial }); N.listen(LOCALE[lang] || lang, id); });
  }
  if (!SR || isDesktopApp) return Promise.reject(new Error(listenUnavailableReason()));
  return new Promise((resolve, reject) => {
    const rec = new SR();
    activeRec = rec;
    rec.lang = LOCALE[lang] || lang;
    rec.interimResults = true;
    rec.maxAlternatives = 3;
    rec.continuous = false;
    let final = null;
    rec.onresult = (e) => {
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) final = { text: r[0].transcript, alts: [...r].map((a) => a.transcript) };
        else interim += r[0].transcript;
      }
      if (interim) onPartial?.(interim);
    };
    rec.onerror = (e) => { activeRec = null; reject(new Error(e.error === 'not-allowed' ? '마이크를 쓸 수 있게 허용해 주세요' : e.error === 'no-speech' ? '소리가 들리지 않았어요. 다시 해 볼까요?' : `음성 인식 오류 (${e.error})`)); };
    rec.onend = () => { activeRec = null; resolve(final || { text: '', alts: [] }); };
    rec.start();
  });
}
export function stopListening() {
  if (hasNativeStt) N.stopListen?.();
  else activeRec?.stop();
}
