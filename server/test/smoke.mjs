// 서버 스모크 테스트: 임시 DATA_DIR 로 서버를 띄우고 주요 흐름을 확인한다.  npm test
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';

// 가짜 Begent SSO (OIDC): code 는 클레임 JSON 을 base64url 로 담은 것, id_token 은 RS256 서명
const SSO_KEY = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const SSO_JWK = { ...SSO_KEY.publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' };
const sso = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/jwks.json') { res.end(JSON.stringify({ keys: [SSO_JWK] })); return; }
  if (u.pathname === '/token') {
    let body = ''; for await (const c of req) body += c;
    const p = new URLSearchParams(body);
    if (req.headers.authorization !== 'Basic ' + Buffer.from('pulgo:sso_test').toString('base64')) { res.writeHead(401); res.end('{"error":"invalid_client"}'); return; }
    const claims = JSON.parse(Buffer.from(p.get('code'), 'base64url'));
    const b = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const t = Math.floor(Date.now() / 1000);
    const data = `${b({ alg: 'RS256', kid: 'k1' })}.${b({ iss: SSO_ISSUER, aud: 'pulgo', iat: t, exp: t + 3600, ...claims })}`;
    const sig = crypto.sign('RSA-SHA256', Buffer.from(data), SSO_KEY.privateKey).toString('base64url');
    res.end(JSON.stringify({ id_token: `${data}.${sig}`, access_token: 'x', token_type: 'Bearer' }));
    return;
  }
  res.writeHead(404); res.end();
});
await new Promise((ok) => sso.listen(0, '127.0.0.1', ok));
const SSO_ISSUER = `http://127.0.0.1:${sso.address().port}`;

const PORT = 3900 + Math.floor(Math.random() * 90);
const BASE = `http://127.0.0.1:${PORT}`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'pulgo-test-'));
const srv = spawn(process.execPath, ['--no-warnings=ExperimentalWarning', path.join(import.meta.dirname, '..', 'src', 'index.js')], {
  env: { ...process.env, PORT: String(PORT), DATA_DIR: DATA, PUBLIC_URL: '', SSO_ISSUER, SSO_CLIENT_ID: 'pulgo', SSO_CLIENT_SECRET: 'sso_test', SSO_WEBHOOK_SECRET: 'whsec_test', LOCAL_LOGIN: 'on' }, stdio: ['ignore', 'pipe', 'inherit'],
});
await new Promise((ok) => srv.stdout.once('data', ok));

let failed = false;
const step = async (name, fn) => {
  try { await fn(); console.log('✓', name); } catch (e) { failed = true; console.error('✗', name, e); }
};

async function api(token, method, p, body) {
  const res = await fetch(BASE + p, {
    method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(`${method} ${p} → ${res.status} ${data.error}`), { status: res.status });
  return data;
}

// SSE: clientId 를 받고 이벤트를 모은다
async function stream(token) {
  const res = await fetch(`${BASE}/api/events?token=${token}`);
  const reader = res.body.getReader();
  const events = [];
  let buf = '';
  let resolveHello;
  const hello = new Promise((r) => { resolveHello = r; });
  (async () => {
    const dec = new TextDecoder();
    for (;;) {
      const { value, done } = await reader.read().catch(() => ({ done: true }));
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const chunk = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const ev = /event: (.*)/.exec(chunk)?.[1];
        const data = /data: (.*)/.exec(chunk)?.[1];
        if (!ev) continue;
        const d = JSON.parse(data);
        if (ev === 'hello') resolveHello(d.clientId);
        events.push({ ev, d });
      }
    }
  })();
  return { clientId: await hello, events, close: () => reader.cancel(), wait: async (ev, n = 30) => {
    for (let k = 0; k < n; k++) { const e = events.find((x) => x.ev === ev); if (e) return e.d; await new Promise((r) => setTimeout(r, 50)); }
    throw new Error(`이벤트 ${ev} 가 오지 않음`);
  } };
}

let A; let B; let wb; let unit1; let probChoice; let probShort; let apiToken; let s1;
const sample = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'samples', '중1-수학-정수와유리수.pulgo.json'), 'utf8'));

await step('가입·로그인', async () => {
  A = (await api(null, 'POST', '/api/signup', { username: 'alice', password: 'secret12', name: '앨리스' })).token;
  B = (await api(null, 'POST', '/api/signup', { username: 'bob', password: 'secret12', name: '밥', role: 'teacher' })).token;
  const me = await api(A, 'GET', '/api/me');
  assert.equal(me.user.isAdmin, true);
  await assert.rejects(api(null, 'POST', '/api/login', { username: 'alice', password: 'nope' }));
});

await step('관리자: 회원 목록', async () => {
  const r = await api(A, 'GET', '/api/admin/users');
  assert.deepEqual(r.users.map((u) => u.username), ['bob', 'alice']);
  assert.equal(r.users[0].role, 'teacher');
  assert.ok(r.users[1].createdAt && r.users[1].lastActive);
  assert.ok(!('pw' in r.users[0]));
  await assert.rejects(api(B, 'GET', '/api/admin/users')); // 관리자만
});

await step('문제집 가져오기·조회 (정답 숨김)', async () => {
  const r = await api(A, 'POST', '/api/workbooks/import', sample);
  wb = (await api(A, 'GET', `/api/workbooks/${r.workbook.id}`)).workbook;
  assert.equal(wb.units.length, 2);
  unit1 = wb.units[0];
  probChoice = unit1.items.find((i) => i.kind === 'problem' && i.type === 'choice');
  probShort = unit1.items.find((i) => i.type === 'short');
  assert.equal(probChoice.answer, '2'); // 주인은 정답을 본다
  await assert.rejects(api(B, 'GET', `/api/workbooks/${wb.id}`)); // 비공개
  await api(A, 'PUT', `/api/workbooks/${wb.id}/sharing`, { visibility: 'users', users: ['bob'] });
  assert.deepEqual((await api(A, 'GET', `/api/workbooks/${wb.id}`)).workbook.sharedUsers, [{ username: 'bob', name: '밥', role: 'teacher' }]);
  const sr = await api(A, 'GET', '/api/users/search?q=%EB%B0%A5'); // 이름으로 찾기
  assert.deepEqual(sr.users.map((u) => u.username), ['bob']);
  const wbB = (await api(B, 'GET', `/api/workbooks/${wb.id}`)).workbook;
  assert.equal(wbB.units[0].items.find((i) => i.id === probChoice.id).answer, undefined);
  const shared = await api(B, 'GET', '/api/workbooks?scope=shared');
  assert.equal(shared.workbooks.length, 1);
});

let sa;
await step('위치 동기화 + 다른 기기 알림', async () => {
  sa = await stream(A);
  await api(A, 'PUT', '/api/position', { itemId: probChoice.id, device: '갤럭시탭' });
  const ev = await sa.wait('position');
  assert.equal(ev.itemId, probChoice.id);
  const cur = await api(A, 'GET', '/api/position');
  assert.equal(cur.itemId, probChoice.id);
});

await step('노트 저장·제출 채점', async () => {
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  await api(A, 'PUT', `/api/items/${probChoice.id}/note`, { strokes: [{ id: 's1', c: '#000', w: 2, p: [[1, 2, 0.5, 0]] }], image: png });
  const n = await api(A, 'GET', `/api/items/${probChoice.id}/note`);
  assert.equal(n.strokes.length, 1);
  const wrong = await api(A, 'POST', `/api/items/${probChoice.id}/attempts`, { answer: '1', strokes: [] });
  assert.equal(wrong.correct, 0);
  const ok = await api(A, 'POST', `/api/items/${probChoice.id}/attempts`, { answer: '2', strokes: n.strokes, durationMs: 4000 });
  assert.equal(ok.correct, 1);
  const s = await api(A, 'POST', `/api/items/${probShort.id}/attempts`, { answer: ' 3 개 ' });
  assert.equal(s.correct, 1);
  const list = await api(A, 'GET', `/api/attempts?workbookId=${wb.id}`);
  assert.equal(list.attempts.length, 3);
  const one = await api(A, 'GET', `/api/attempts/${ok.attemptId}`);
  assert.equal(one.attempt.strokes.length, 1);
});

await step('선생님에게 질문 → 답이 앱으로', async () => {
  const sb = await stream(B);
  const qq = await api(A, 'POST', '/api/questions', { itemId: probChoice.id, text: '왜 2번이에요?', to: 'bob' });
  await sb.wait('question');
  const inbox = await api(B, 'GET', '/api/questions?box=inbox');
  assert.equal(inbox.questions[0].id, qq.question.id);
  await api(B, 'POST', `/api/questions/${qq.question.id}/answer`, { text: '해저는 **음수**예요' });
  const ev = await sa.wait('explanation');
  assert.equal(ev.source, 'person');
  sb.close();
});

await step('OAuth 커넥터 연결: 등록 → 동의 → 코드 → 토큰 → /mcp', async () => {
  const redirect = 'https://oauth-redirect.googleusercontent.com/r/test';
  const reg = await fetch(`${BASE}/oauth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'Gemini', redirect_uris: [redirect] }) }).then((r) => r.json());
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  const q = new URLSearchParams({ response_type: 'code', client_id: reg.client_id, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: 'S256', state: 'st1' });
  const consent = await (await fetch(`${BASE}/oauth/authorize?${q}`)).text();
  const rid = /name="rid" value="([^"]+)"/.exec(consent)[1];
  const post = await fetch(`${BASE}/oauth/authorize`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ rid, action: 'allow', username: 'alice', password: 'secret12' }) });
  // 302 가 아니라 meta refresh 페이지 (CSP form-action 이 리다이렉트 체인을 막지 않게)
  assert.equal(post.status, 200);
  const html = await post.text();
  const to = new URL(/http-equiv="refresh" content="0;url=([^"]+)"/.exec(html)[1].replaceAll('&amp;', '&'));
  assert.equal(to.origin + to.pathname, redirect);
  assert.equal(to.searchParams.get('state'), 'st1');
  const tok = await fetch(`${BASE}/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code: to.searchParams.get('code'), redirect_uri: redirect, client_id: reg.client_id, code_verifier: verifier }) }).then((r) => r.json());
  assert.ok(tok.access_token);
  const init = await fetch(`${BASE}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${tok.access_token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }) });
  assert.equal(init.status, 200);
  // 연결된 AI 목록에 Gemini 가 잡힌다 (앱이 쓰는 AI 에 자동으로 더한다)
  const g = await api(A, 'GET', '/api/ai/grants');
  assert.ok(g.connected.includes('gemini'));
  // 커넥터로 문제집을 만들면 앱에 workbook-added 가 간다 (내 문제집 화면을 다시 그리게)
  const sa = await stream(A);
  const made = await fetch(`${BASE}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${tok.access_token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'create_workbook', arguments: { title: 'AI 문제집', units: [{ title: '1단원' }] } } }) }).then((r) => r.json());
  assert.ok(!made.result.isError, JSON.stringify(made));
  const ev = await sa.wait('workbook-added');
  assert.equal(ev.title, 'AI 문제집');
  assert.equal(ev.origin, 'ai');
  sa.close();
  const mine = await api(A, 'GET', '/api/workbooks?scope=shelf');
  const w = mine.workbooks.find((x) => x.id === ev.workbookId);
  assert.ok(w);
  await api(A, 'DELETE', `/api/workbooks/${w.id}`);
});

await step('MCP: 지금 문제 보기·설명 보내기·비슷한 문제', async () => {
  apiToken = (await api(A, 'POST', '/api/tokens', { name: 'test' })).token;
  const mcp = async (method, params = {}) => {
    const res = await fetch(`${BASE}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${apiToken}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
    return (await res.json()).result;
  };
  const unauth = await fetch(`${BASE}/mcp`, { method: 'POST', body: '{}' });
  assert.equal(unauth.status, 401);
  const init = await mcp('initialize', { protocolVersion: '2025-06-18' });
  assert.equal(init.serverInfo.name, 'pulgo');
  const tl = await mcp('tools/list');
  assert.ok(tl.tools.length >= 15);
  await api(A, 'POST', '/api/questions', { itemId: probChoice.id, text: 'AI야 이거 설명해줘', to: 'ai' });
  const cur = await mcp('tools/call', { name: 'get_current_study', arguments: {} });
  assert.ok(cur.content[0].text.includes('부호로 나타내기'), cur.content[0].text);
  assert.ok(cur.content[0].text.includes('question_id'));
  assert.equal(cur.content.at(-1).type, 'image');
  const pend = await mcp('tools/call', { name: 'get_pending_questions', arguments: {} });
  const qid = Number(/질문 (\d+)/.exec(pend.content[0].text)[1]);
  sa.events.length = 0;
  const sent = await mcp('tools/call', { name: 'send_explanation', arguments: { text: '해발의 반대는 해저 → $-80$', question_id: qid } });
  assert.ok(!sent.isError, sent.content[0].text);
  const ev = await sa.wait('explanation');
  assert.equal(ev.source, 'claude');
  assert.equal(ev.itemId, probChoice.id);
  const sim = await mcp('tools/call', { name: 'add_similar_problems', arguments: { item_id: probChoice.id, problems: [{ kind: 'problem', title: '비슷한 문제', body: '영하 3도를 부호로?', type: 'choice', choices: ['+3', '-3'], answer: '-3' }] } });
  assert.ok(!sim.isError, sim.content[0].text);
  await sa.wait('items-added');
  const wb2 = (await api(A, 'GET', `/api/workbooks/${wb.id}`)).workbook;
  const added = wb2.units[0].items.find((i) => i.title === '비슷한 문제');
  assert.equal(added.section, 'extra');
  assert.equal(added.personal, true); // 내 문제집이어도 비슷한 문제는 나만 보는 추가문제
  assert.ok(!wb2.units[0].items.some((i) => i.title === '비슷한 문제' && !i.personal));
  assert.equal((await api(A, 'GET', `/api/workbooks/${wb.id}/export`)).units[0].items.some((i) => i.title === '비슷한 문제'), false); // 문제집 자체는 그대로
  // 공유받은 사람(B)이 비슷한 문제를 만들면 B 에게만 보인다
  const bt = (await api(B, 'POST', '/api/tokens', { name: 't' })).token;
  const r = await fetch(`${BASE}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${bt}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'add_items', arguments: { unit_id: unit1.id, items: [{ kind: 'problem', title: '밥 전용', body: 'x', type: 'short', answer: '1' }] } } }) });
  assert.ok((await r.json()).result.content[0].text.includes('개인'));
  const wbA = (await api(A, 'GET', `/api/workbooks/${wb.id}`)).workbook;
  assert.ok(!wbA.units[0].items.some((i) => i.title === '밥 전용'));
  const cw = await mcp('tools/call', { name: 'create_workbook', arguments: { title: 'AI 문제집', units: [{ title: '단원', items: [{ kind: 'concept', title: '개념', body: '설명' }, { kind: 'problem', section: 'test', title: 't', body: '1+1?', type: 'short', answer: '2' }] }] } });
  assert.ok(cw.content[0].text.includes('개념 1, 문제 1'), cw.content[0].text);
  const att = await mcp('tools/call', { name: 'get_attempts', arguments: { workbook_id: wb.id } });
  assert.ok(att.content[0].text.includes('정답 2/3'), att.content[0].text);
});

let chatId;
await step('친구·대화·통화 시그널', async () => {
  await api(A, 'POST', '/api/friends', { username: 'bob' });
  const fr = await api(B, 'GET', '/api/friends');
  assert.equal(fr.friends[0].username, 'alice');
  chatId = (await api(A, 'POST', '/api/chats', { usernames: ['bob'] })).chat.id;
  assert.equal((await api(A, 'POST', '/api/chats', { usernames: ['bob'] })).chat.id, chatId); // 1:1 재사용
  const sb = await stream(B);
  await api(A, 'POST', `/api/chats/${chatId}/messages`, { text: '안녕' });
  assert.equal((await sb.wait('message')).text, '안녕');
  const chats = await api(B, 'GET', '/api/chats');
  assert.equal(chats.chats[0].unread, 1);
  const j = await api(A, 'POST', '/api/calls/join', { space: `c${chatId}`, clientId: sa.clientId, video: true });
  assert.equal(j.participants.length, 0);
  await sb.wait('call-ring');
  const j2 = await api(B, 'POST', '/api/calls/join', { space: `c${chatId}`, clientId: sb.clientId, video: true });
  assert.equal(j2.participants[0].clientId, sa.clientId);
  await api(B, 'POST', '/api/rtc', { space: `c${chatId}`, clientId: sb.clientId, to: sa.clientId, signal: { type: 'offer', sdp: 'x' } });
  assert.equal((await sa.wait('rtc')).signal.type, 'offer');
  await api(B, 'POST', '/api/calls/leave', { space: `c${chatId}`, clientId: sb.clientId });
  await api(A, 'POST', '/api/calls/leave', { space: `c${chatId}`, clientId: sa.clientId });
  const msgs = await api(A, 'GET', `/api/chats/${chatId}/messages`);
  assert.ok(msgs.messages.at(-1).text.includes('통화가 끝났습니다'));
  sb.close();
});

await step('스터디방: 참가·화면 이동·판서·기록 다시 보기', async () => {
  const room = (await api(A, 'POST', '/api/rooms', { workbookId: wb.id, title: '수학 스터디' })).room;
  await api(B, 'POST', `/api/rooms/${room.code}/join`);
  const sb = await stream(B);
  const ea = await api(A, 'POST', `/api/rooms/${room.code}/enter`, { clientId: sa.clientId });
  s1 = ea.sessionId;
  await api(B, 'POST', `/api/rooms/${room.code}/enter`, { clientId: sb.clientId });
  await api(A, 'POST', `/api/rooms/${room.code}/event`, { clientId: sa.clientId, type: 'nav', data: { itemId: probChoice.id } });
  const nav = await sb.wait('room-event');
  assert.ok(nav);
  await api(A, 'POST', `/api/rooms/${room.code}/event`, { clientId: sa.clientId, type: 'stroke', data: { itemId: probChoice.id, stroke: { id: 'k1', c: '#f00', w: 3, p: [[10, 10, 0.5, 0], [20, 20, 0.5, 16]] } } });
  await api(B, 'POST', `/api/rooms/${room.code}/event`, { clientId: sb.clientId, type: 'answer', data: { itemId: probChoice.id, answer: '2', correct: 1 } });
  await api(B, 'POST', `/api/chats/${room.chatId}/messages`, { text: '2번 같아' });
  const again = await api(B, 'POST', `/api/rooms/${room.code}/enter`, { clientId: sb.clientId });
  assert.equal(again.boards[probChoice.id].length, 1);
  await api(A, 'POST', `/api/rooms/${room.code}/exit`, { clientId: sa.clientId });
  await api(B, 'POST', `/api/rooms/${room.code}/exit`, { clientId: sb.clientId });
  const ss = await api(A, 'GET', `/api/rooms/${room.code}/sessions`);
  assert.equal(ss.sessions[0].id, s1);
  assert.ok(ss.sessions[0].endedAt);
  const s = await api(B, 'GET', `/api/sessions/${s1}`);
  const types = s.events.map((e) => e.type);
  for (const t of ['join', 'nav', 'stroke', 'answer', 'chat', 'leave']) assert.ok(types.includes(t), `${t} 없음: ${types}`);
  const tr = await api(A, 'GET', `/api/sessions/${s1}/transcript`);
  assert.ok(tr.text.includes('2번 같아'));
  await api(A, 'PUT', `/api/sessions/${s1}/summary`, { text: '정리' });
  sb.close();
});

await step('학습토론·복사·내보내기', async () => {
  await api(B, 'POST', `/api/workbooks/${wb.id}/comments`, { itemId: probChoice.id, text: '해저가 헷갈려요' });
  const cs = await api(A, 'GET', `/api/workbooks/${wb.id}/comments?itemId=${probChoice.id}`);
  assert.equal(cs.comments.length, 1);
  const cp = await api(B, 'POST', `/api/workbooks/${wb.id}/copy`);
  const full = (await api(B, 'GET', `/api/workbooks/${cp.workbook.id}`)).workbook;
  assert.equal(full.units[0].items.find((i) => i.title === '부호로 나타내기').answer, '2');
  const ex = await fetch(`${BASE}/api/workbooks/${wb.id}/export`, { headers: { authorization: `Bearer ${A}` } });
  assert.equal((await ex.json()).format, 'pulgo-workbook/1');
});

await step('풀이 공유: 대화방으로 보내기 + 질문에 풀이로 답하기', async () => {
  const strokes = [{ id: 'z1', c: '#000', w: 3, s: Date.now(), p: [[1, 1, 0.5, 0], [50, 50, 0.5, 100]] }, { id: 'z2', c: '#000', w: 3, s: Date.now(), e: Date.now(), p: [[1, 1, 0.5, 0], [2, 2, 0.5, 1]] }];
  const sol = await api(A, 'POST', '/api/solutions', { itemId: probChoice.id, strokes, text: '해저는 음수' });
  const m = await api(A, 'POST', `/api/chats/${chatId}/messages`, { text: '내 풀이', kind: 'solution', data: { code: sol.code } });
  assert.equal(m.message.kind, 'solution');
  const seen = await api(B, 'GET', `/api/solutions/${sol.code}`);
  assert.equal(seen.solution.strokes.length, 1); // 지운 획은 빼고
  assert.equal(seen.solution.item.title, '부호로 나타내기');
  // B 는 볼 수 없는 문제집(AI 문제집이 아닌 새 비공개 문제집)의 문제를 A 가 B 에게 질문
  const priv = await api(A, 'POST', '/api/workbooks', { title: '비공개', units: [{ title: 'u', items: [{ kind: 'problem', title: '비밀 문제', body: '2+3?', type: 'short', answer: '5' }] }] });
  const pItem = priv.workbook.units[0].items[0];
  const qq = await api(A, 'POST', '/api/questions', { itemId: pItem.id, text: '풀어 주세요', to: 'bob' });
  const inbox = await api(B, 'GET', '/api/questions?box=inbox');
  assert.equal(inbox.questions.find((x) => x.id === qq.question.id).item.body, '2+3?');
  const bs = await api(B, 'POST', '/api/solutions', { questionId: qq.question.id, strokes });
  sa.events.length = 0;
  await api(B, 'POST', `/api/questions/${qq.question.id}/answer`, { text: '이렇게 풀어요', solution: bs.code });
  const ev = await sa.wait('explanation');
  assert.equal(ev.solution, bs.code);
  await assert.rejects(api(A, 'POST', '/api/solutions', { questionId: 99999, strokes }));
});

await step('문제 하나 공유: 문제 1개짜리 문제집으로', async () => {
  const priv = await api(A, 'POST', '/api/workbooks', { title: '원본', units: [{ title: '단원', items: [
    { kind: 'concept', title: '개념', body: '설명' },
    { kind: 'problem', section: 'test', title: '공유할 문제', body: '1+1?', type: 'short', answer: '2', explanation: '더하기', hints: ['손가락'] }] }] });
  const src = priv.workbook.units[0].items[1];
  await assert.rejects(api(A, 'POST', `/api/items/${src.id}/share`, { users: [] }));
  await assert.rejects(api(A, 'POST', `/api/items/${priv.workbook.units[0].items[0].id}/share`, { users: ['bob'] })); // 개념은 안 됨
  const r = await api(A, 'POST', `/api/items/${src.id}/share`, { chatId, users: 'nobody', text: '이거 풀어 봐' });
  assert.deepEqual(r.sharedWith, ['bob']);
  assert.deepEqual(r.missing, ['nobody']);
  await assert.rejects(api(B, 'GET', `/api/workbooks/${priv.workbook.id}`)); // 원본은 여전히 비공개
  const got = (await api(B, 'GET', `/api/workbooks/${r.workbook.id}`)).workbook;
  assert.equal(got.counts.problems, 1);
  assert.equal(got.counts.concepts, 0);
  assert.equal(got.units[0].items[0].section, 'main');
  const sol = await api(B, 'GET', `/api/items/${r.itemId}/solution`);
  assert.equal(sol.answer, '2');
  assert.equal((await api(B, 'POST', `/api/items/${r.itemId}/attempts`, { answer: '2' })).correct, 1);
  const msgs = (await api(B, 'GET', `/api/chats/${chatId}/messages`)).messages;
  assert.equal(msgs.at(-1).data.workbookId, r.workbook.id);
});

await step('서재: 공유받은 문제집을 받기 → 받은 문제집', async () => {
  const sh = (await api(B, 'GET', '/api/workbooks?scope=shared')).workbooks.find((w) => w.id === wb.id);
  assert.equal(sh.inLibrary, false);
  assert.ok(!(await api(B, 'GET', '/api/workbooks?scope=library')).workbooks.some((w) => w.id === wb.id));
  await api(B, 'POST', `/api/workbooks/${wb.id}/library`);
  const lib = (await api(B, 'GET', '/api/workbooks?scope=library')).workbooks;
  assert.ok(lib.some((w) => w.id === wb.id && w.inLibrary && w.progress));
  await assert.rejects(api(A, 'POST', `/api/workbooks/${wb.id}/library`)); // 내 문제집은 받지 않는다
  await api(B, 'DELETE', `/api/workbooks/${wb.id}/library`);
  assert.ok(!(await api(B, 'GET', '/api/workbooks?scope=library')).workbooks.some((w) => w.id === wb.id));
  assert.equal((await api(A, 'GET', '/api/workbooks?scope=mine')).workbooks.find((w) => w.id === wb.id).progress.solved, 2);
});

await step('내 문제집·스토어 + 그룹스터디 참가 방식', async () => {
  // 내 문제집 = 내가 만든 것 + 받은 것, 스토어 = 내가 올린 것 + 공유된 것 + 공개
  await api(B, 'POST', `/api/workbooks/${wb.id}/library`);
  const shelfB = (await api(B, 'GET', '/api/workbooks?scope=shelf')).workbooks;
  assert.ok(shelfB.some((w) => w.id === wb.id && !w.mine));
  const shelfA = (await api(A, 'GET', '/api/workbooks?scope=shelf')).workbooks;
  assert.ok(shelfA.some((w) => w.id === wb.id && w.mine));
  assert.equal((await api(B, 'GET', '/api/workbooks?scope=store')).workbooks.find((w) => w.id === wb.id).via, 'shared');
  assert.equal((await api(A, 'GET', '/api/workbooks?scope=store')).workbooks.find((w) => w.id === wb.id).via, 'mine');
  await api(B, 'DELETE', `/api/workbooks/${wb.id}/library`);

  const C = (await api(null, 'POST', '/api/signup', { username: 'carol', password: 'secret12', name: '캐롤' })).token;
  const cId = (await api(C, 'GET', '/api/me')).user.id;
  // 공유받은 문제집으로는 그룹스터디를 못 만든다
  await assert.rejects(api(B, 'POST', '/api/rooms', { workbookId: wb.id }));
  await assert.rejects(api(A, 'POST', '/api/rooms', { workbookId: wb.id, joinMode: 'password', password: '12' })); // 너무 짧음
  // 비밀번호 방
  const pr = (await api(A, 'POST', '/api/rooms', { workbookId: wb.id, title: '비번방', joinMode: 'password', password: 'open-sesame' })).room;
  assert.equal(pr.joinMode, 'password');
  assert.equal((await api(C, 'GET', `/api/rooms/${pr.code}`)).room.isMember, false);
  await assert.rejects(api(C, 'GET', `/api/workbooks/${wb.id}`)); // 아직 못 본다
  await assert.rejects(api(C, 'POST', `/api/rooms/${pr.code}/join`, { password: 'wrong' }));
  assert.equal((await api(C, 'POST', `/api/rooms/${pr.code}/join`, { password: 'open-sesame' })).status, 'active');
  await api(C, 'GET', `/api/workbooks/${wb.id}`); // 참가하면 공유받는다
  assert.equal((await api(C, 'GET', '/api/workbooks?scope=store')).workbooks.find((w) => w.id === wb.id).via, 'room');
  // 내보내면 공유도 끝난다
  await api(A, 'DELETE', `/api/rooms/${pr.code}/members/${cId}`);
  await assert.rejects(api(C, 'GET', `/api/workbooks/${wb.id}`));
  // 승인 방
  const ar = (await api(A, 'POST', '/api/rooms', { workbookId: wb.id, title: '승인방', joinMode: 'approval' })).room;
  assert.equal((await api(C, 'POST', `/api/rooms/${ar.code}/join`)).status, 'pending');
  await assert.rejects(api(C, 'GET', `/api/workbooks/${wb.id}`));
  await assert.rejects(api(C, 'POST', `/api/rooms/${ar.code}/enter`, { clientId: 'x' }));
  const info = (await api(A, 'GET', `/api/rooms/${ar.code}`)).room;
  assert.equal(info.pending.length, 1);
  await assert.rejects(api(C, 'POST', `/api/rooms/${ar.code}/members/${cId}`)); // 방장만 승인
  await api(A, 'POST', `/api/rooms/${ar.code}/members/${cId}`);
  assert.equal((await api(C, 'GET', `/api/rooms/${ar.code}`)).room.isMember, true);
  await api(C, 'GET', `/api/workbooks/${wb.id}`);
  // 설정 바꾸기, 나가기
  await assert.rejects(api(C, 'PATCH', `/api/rooms/${ar.code}`, { joinMode: 'open' }));
  assert.equal((await api(A, 'PATCH', `/api/rooms/${ar.code}`, { joinMode: 'open' })).room.joinMode, 'open');
  await api(C, 'DELETE', `/api/rooms/${ar.code}/members/${cId}`);
  await assert.rejects(api(C, 'GET', `/api/workbooks/${wb.id}`));
  await api(A, 'DELETE', `/api/rooms/${pr.code}`);
  await api(A, 'DELETE', `/api/rooms/${ar.code}`);
});

await step('오답노트: 틀리면 모이고, 다시 맞히면 해결', async () => {
  let wn = (await api(A, 'GET', '/api/wrongnote')).items;
  let x = wn.find((i) => i.item.id === probChoice.id); // 앞에서 1 을 냈다가 2 로 맞혔다
  assert.equal(x.resolved, true);
  assert.equal(x.wrongAnswer, '1');
  assert.equal(x.item.answer, '2'); // 제출한 문제는 정답을 보여 준다
  await api(A, 'POST', `/api/items/${probChoice.id}/attempts`, { answer: '3' });
  x = (await api(A, 'GET', '/api/wrongnote')).items.find((i) => i.item.id === probChoice.id);
  assert.equal(x.resolved, false);
  assert.equal(x.wrongs, 2);
  await api(A, 'PUT', `/api/wrongnote/${probChoice.id}`, { memo: '계산 실수' });
  assert.equal((await api(A, 'GET', '/api/wrongnote')).items.find((i) => i.item.id === probChoice.id).memo, '계산 실수');
  await api(A, 'PUT', `/api/wrongnote/${probChoice.id}`, { hidden: true });
  assert.ok(!(await api(A, 'GET', '/api/wrongnote')).items.some((i) => i.item.id === probChoice.id));
  await new Promise((r) => setTimeout(r, 5));
  await api(A, 'POST', `/api/items/${probChoice.id}/attempts`, { answer: '4' }); // 빼도 또 틀리면 돌아온다
  assert.ok((await api(A, 'GET', '/api/wrongnote')).items.some((i) => i.item.id === probChoice.id));
  await api(A, 'PUT', `/api/wrongnote/${probShort.id}`, { added: true }); // 맞힌 문제도 직접 넣기
  assert.ok((await api(A, 'GET', '/api/wrongnote')).items.some((i) => i.item.id === probShort.id && i.added));
  assert.deepEqual((await api(B, 'GET', '/api/wrongnote')).items.filter((i) => i.item.id === probChoice.id), []); // 남의 오답은 안 보임
  await assert.rejects(api(A, 'PUT', `/api/wrongnote/${unit1.items.find((i) => i.kind === 'concept').id}`, { added: true }));
  await api(A, 'PUT', `/api/wrongnote/${probChoice.id}`, { memo: '부호 헷갈림' });
  const res = await fetch(`${BASE}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${apiToken}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'get_wrong_notes', arguments: {} } }) });
  assert.match((await res.json()).result.content[0].text, /부호 헷갈림/);
});

await step('듣기·읽기(발음) 문제', async () => {
  const r = await api(A, 'POST', '/api/workbooks/import', { title: '영어 듣기·읽기', subject: '영어', grade: '중1', units: [{ title: 'Listening', items: [
    { kind: 'problem', title: '듣기 1', body: '대화를 듣고, 두 사람이 만날 장소는?', choices: ['library', 'park', 'school'], answer: '1', listen: { lang: 'en', script: 'M: Where shall we meet?\nW: Let\'s meet at the library.', plays: 2 } },
    { kind: 'problem', title: '읽기 1', body: '다음 문장을 소리 내어 읽어 보세요.', type: 'speak', speak: { text: 'I usually get up at 7.' } },
    { kind: 'problem', title: '따라 말하기', body: '듣고 따라 말해 보세요.', speak: { text: 'Nice to meet you.', hide: true, pass: 0.9 } },
  ] }] });
  await api(A, 'PUT', `/api/workbooks/${r.workbook.id}/sharing`, { visibility: 'users', users: ['bob'] });
  const items = (await api(B, 'GET', `/api/workbooks/${r.workbook.id}`)).workbook.units[0].items;
  assert.equal(items[0].listen.plays, 2);
  assert.match(items[0].listen.script, /library/);
  assert.equal(items[0].answer, undefined);
  assert.equal(items[1].type, 'speak');
  assert.equal(items[1].speak.pass, 0.8);
  assert.equal(items[2].type, 'speak');
  assert.equal(items[2].speak.hide, true);
  const bad = await api(B, 'POST', `/api/items/${items[1].id}/attempts`, { answer: 'I usually get' });
  assert.equal(bad.correct, 0);
  assert.ok(bad.score > 0.4 && bad.score < 0.8, String(bad.score));
  const good = await api(B, 'POST', `/api/items/${items[1].id}/attempts`, { answer: 'i usually get up at seven' }); // 숫자는 글자로 읽어도 맞음
  assert.equal(good.correct, 1);
  assert.equal(good.score, 1);
  // 고쳐도 듣기 대본이 남고, 지우면 없어진다
  await api(A, 'PATCH', `/api/items/${items[0].id}`, { title: '듣기 1번' });
  assert.match((await api(A, 'GET', `/api/items/${items[0].id}`)).item.listen.script, /library/);
  await api(A, 'PATCH', `/api/items/${items[0].id}`, { listen: null });
  assert.equal((await api(A, 'GET', `/api/items/${items[0].id}`)).item.listen, undefined);
  const ex = await fetch(`${BASE}/api/workbooks/${r.workbook.id}/export`, { headers: { authorization: `Bearer ${A}` } }).then((x) => x.json());
  assert.equal(ex.units[0].items[1].speak.text, 'I usually get up at 7.');
});

await step('받아쓰기·서술형: 제출 → AI 채점 (API·커넥터)', async () => {
  const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
  const r = await api(A, 'POST', '/api/workbooks/import', { title: '초2 받아쓰기', subject: '국어', grade: '초2', units: [{ title: '1회', items: [
    { kind: 'problem', type: 'dictation', title: '받아쓰기 1회', body: '잘 듣고 쓰세요.', dictation: { sentences: ['1. 나는 학교에 갑니다.', '꽃이 활짝 피었어요.', '하늘이 맑아요.'], repeat: 3, gap: 7 } },
    { kind: 'problem', type: 'essay', title: '논술', body: '숙제가 필요한지 쓰세요.', answer: '필요하다…', rubric: '- 주장 (4점)\n- 근거 (6점)', maxScore: 10 },
    { kind: 'problem', title: '문장만으로', dictation: Array.from({ length: 12 }, (_, i) => `문장 ${i + 1}`) },
  ] }] });
  const w = await api(A, 'GET', `/api/workbooks/${r.workbook.id}`);
  const [dict, essay, many] = w.workbook.units[0].items;
  assert.equal(dict.type, 'dictation');
  assert.deepEqual(dict.dictation, { lang: 'ko', sentences: ['나는 학교에 갑니다.', '꽃이 활짝 피었어요.', '하늘이 맑아요.'], repeat: 3, gap: 7 });
  assert.equal(dict.maxScore, 100);
  assert.equal(essay.rubric, '- 주장 (4점)\n- 근거 (6점)');
  assert.equal(essay.maxScore, 10);
  assert.equal(many.type, 'dictation');
  assert.equal(many.dictation.sentences.length, 10); // 한 회차 10문장까지
  // 편집해도 문장이 남는다
  await api(A, 'PATCH', `/api/items/${dict.id}`, { title: '받아쓰기 1회(고침)' });
  assert.equal((await api(A, 'GET', `/api/items/${dict.id}`)).item.dictation.sentences.length, 3);
  // 빈 칸 공책은 못 낸다
  await assert.rejects(api(A, 'POST', `/api/items/${dict.id}/attempts`, { answer: '', strokes: [] }), { status: 400 });
  const stroke = [{ id: 's1', c: '#000', w: 3, s: 0, p: [[100, 60, 0.5, 0], [140, 80, 0.5, 30]] }];
  const at = await api(A, 'POST', `/api/items/${dict.id}/attempts`, { answer: '', strokes: stroke, image: PNG });
  assert.equal(at.correct, null);
  assert.equal(at.answer, '나는 학교에 갑니다.\n꽃이 활짝 피었어요.\n하늘이 맑아요.');
  assert.equal((await fetch(`${BASE}/api/attempts/${at.attemptId}/image.png`, { headers: { authorization: `Bearer ${A}` } })).status, 200);
  // 종이에 쓴 것을 사진으로 낸다: 글씨(strokes) 없이 사진만으로 제출된다
  const ph = await api(A, 'POST', `/api/items/${dict.id}/attempts`, { answer: '', strokes: [], image: PNG, photo: true });
  assert.equal(ph.correct, null);
  assert.equal((await fetch(`${BASE}/api/attempts/${ph.attemptId}/image.png`, { headers: { authorization: `Bearer ${A}` } })).status, 200);
  await assert.rejects(api(A, 'POST', `/api/items/${dict.id}/attempts`, { answer: '', strokes: [], photo: true }), { status: 400 }); // 사진 없이 photo 만
  // 커넥터 AI 에게 채점 부탁 → MCP 로 읽고 점수 보내기
  const sa2 = await stream(A);
  await api(A, 'POST', `/api/attempts/${at.attemptId}/grade-request`);
  const mcp = async (name, args) => {
    const res = await fetch(`${BASE}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${apiToken}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
    return (await res.json()).result;
  };
  const req = await mcp('get_grading_requests', {});
  assert.match(req.content[0].text, new RegExp(`제출 기록 ${at.attemptId}`));
  assert.match(req.content[0].text, /2\. 꽃이 활짝 피었어요\./);
  assert.ok(req.content.some((c) => c.type === 'image'));
  // AI 가 점수를 잘못 세도 맞은 문장 수로 다시 센다: 2/3 → 66.7
  const sub = await mcp('submit_grade', { attempt_id: at.attemptId, score: 90, max_score: 100, feedback: '잘했어요!', results: [
    { n: 1, ok: true, written: '나는 학교에 갑니다.' }, { n: 2, ok: false, written: '꼿이 활짝 피었어요.', note: '꽃 받침 ㅊ' }, { n: 3, ok: true } ] });
  assert.match(sub.content[0].text, /66\.7 \/ 100/);
  const ev = await sa2.wait('graded');
  assert.equal(ev.attemptId, at.attemptId);
  assert.equal(ev.correct, 0); // 하나 틀림 → 오답노트
  assert.equal(ev.results[1].note, '꽃 받침 ㅊ');
  sa2.close();
  assert.equal((await mcp('get_grading_requests', {})).content[0].text.includes('기다리는 답안이 없습니다'), true);
  const list = (await api(A, 'GET', `/api/attempts?itemId=${dict.id}`)).attempts;
  assert.equal(list.find((x) => x.id === at.attemptId).score, 66.7);
  assert.equal((await api(A, 'GET', `/api/attempts/${at.attemptId}`)).grade.results.length, 3);
  // 다시 연습 → 다 맞음 (앱에서 API 키로 채점한 결과 저장)
  const at2 = await api(A, 'POST', `/api/items/${dict.id}/attempts`, { answer: '', strokes: stroke, image: PNG });
  const g2 = await api(A, 'POST', `/api/attempts/${at2.attemptId}/grade`, { score: 100, maxScore: 100, results: [1, 2, 3].map((n) => ({ n, ok: true })), author: 'Claude (sonnet-5-6)' });
  assert.equal(g2.grade.score, 100);
  assert.equal(g2.grade.correct, 1);
  // 서술형: 타자 답 + 배점 넘는 점수는 배점으로
  const at3 = await api(A, 'POST', `/api/items/${essay.id}/attempts`, { answer: '숙제는 복습에 도움이 되어 필요합니다.' });
  const g3 = await api(A, 'POST', `/api/attempts/${at3.attemptId}/grade`, { score: 15, feedback: '근거를 하나 더' });
  assert.equal(g3.grade.score, 10);
  assert.equal(g3.grade.maxScore, 10);
  assert.equal(g3.grade.correct, null);
  // 다른 사람 기록은 채점 못 함, 객관식은 채점 저장 안 함
  await assert.rejects(api(B, 'POST', `/api/attempts/${at3.attemptId}/grade`, { score: 1 }), { status: 404 });
  const at4 = await api(A, 'POST', `/api/items/${probChoice.id}/attempts`, { answer: '1' });
  await assert.rejects(api(A, 'POST', `/api/attempts/${at4.attemptId}/grade`, { score: 1 }), { status: 400 });
});

await step('AI 커넥터 계정: 다른 계정의 커넥터로 대신 처리', async () => {
  const mcp = async (name, args) => {
    const res = await fetch(`${BASE}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${apiToken}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
    return (await res.json()).result;
  };
  const tl = await (await fetch(`${BASE}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${apiToken}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) })).json();
  assert.ok(tl.result.tools.find((t) => t.name === 'get_current_study').inputSchema.properties.user);
  // 등록 전: bob 대신은 안 됨
  const no = await mcp('create_workbook', { user: 'bob', title: '밥 문제집', units: [] });
  assert.equal(no.isError, true);
  assert.match(no.content[0].text, /등록하지 않았습니다/);
  assert.match((await mcp('list_my_students', {})).content[0].text, /등록한 학생이 없습니다/);
  // bob 이 alice 를 커넥터 계정으로 등록
  await assert.rejects(api(B, 'PUT', '/api/me/connector', { username: 'nobody' }), { status: 404 });
  const set = await api(B, 'PUT', '/api/me/connector', { username: 'alice' });
  assert.equal(set.account.username, 'alice');
  assert.equal((await api(B, 'GET', '/api/me')).user.connector.username, 'alice');
  assert.match((await mcp('list_my_students', {})).content[0].text, /- bob/);
  const made = await mcp('create_workbook', { user: 'bob', title: '밥 문제집', units: [{ title: '단원' }] });
  assert.equal(made.isError, undefined);
  const id = Number(/\[(\d+)\]/.exec(made.content[0].text)[1]);
  assert.equal((await api(B, 'GET', `/api/workbooks/${id}`)).workbook.owner, 'bob');
  // user 를 비우면 로그인한 계정(alice) 본인
  assert.match((await mcp('list_workbooks', {})).content[0].text, /AI 문제집/);
  // alice 쪽에서 bob 을 빼면 다시 안 됨
  const mg = await api(A, 'GET', '/api/me/connector');
  assert.deepEqual(mg.managed.map((u) => u.username), ['bob']);
  await api(A, 'DELETE', `/api/me/connector/managed/${mg.managed[0].id}`);
  assert.equal((await mcp('get_wrong_notes', { user: 'bob' })).isError, true);
  assert.equal((await api(B, 'GET', '/api/me')).user.connector, null);
});

await step('AI 커넥터 계정 여러 개 (학원·집)', async () => {
  const D = (await api(null, 'POST', '/api/signup', { username: 'dave', password: 'secret12', name: '데이브' })).token;
  const bobToken = (await api(B, 'POST', '/api/tokens', { name: 'bob-mcp' })).token;
  const mcpAs = async (tok, name, args) => (await (await fetch(`${BASE}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${tok}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) })).json()).result;
  await assert.rejects(api(D, 'PUT', '/api/me/connector', { usernames: 'alice, nobody' }), { status: 404 });
  const set = await api(D, 'PUT', '/api/me/connector', { usernames: 'alice, bob, dave' }); // 내 아이디는 빠진다
  assert.deepEqual(set.accounts.map((x) => x.username), ['alice', 'bob']);
  assert.deepEqual((await api(D, 'GET', '/api/me')).user.connectors.map((x) => x.username), ['alice', 'bob']);
  // 두 계정 어느 커넥터로든 dave 대신 처리
  assert.equal((await mcpAs(apiToken, 'get_wrong_notes', { user: 'dave' })).isError, undefined);
  assert.equal((await mcpAs(bobToken, 'get_wrong_notes', { user: 'dave' })).isError, undefined);
  assert.match((await mcpAs(bobToken, 'list_my_students', {})).content[0].text, /- dave/);
  // 하나로 줄이면 빠진 계정은 안 됨
  await api(D, 'PUT', '/api/me/connector', { usernames: ['bob'] });
  assert.equal((await mcpAs(apiToken, 'get_wrong_notes', { user: 'dave' })).isError, true);
  assert.equal((await mcpAs(bobToken, 'get_wrong_notes', { user: 'dave' })).isError, undefined);
  await api(D, 'PUT', '/api/me/connector', { usernames: '' });
  assert.deepEqual((await api(D, 'GET', '/api/me')).user.connectors, []);
});

await step('감독관: 전체·학년·과목 범위로 풀이 기록 보기', async () => {
  const E = (await api(null, 'POST', '/api/signup', { username: 'erin', password: 'secret12', name: '에린' })).token;
  const mk = async (title, grade, subject) => {
    const w = (await api(E, 'POST', '/api/workbooks', { title, grade, subject, units: [{ title: '1단원', items: [{ kind: 'problem', title: `${title} 문제`, body: '1+1?', type: 'short', answer: '2' }] }] })).workbook;
    const full = (await api(E, 'GET', `/api/workbooks/${w.id}`)).workbook;
    const it = full.units[0].items[0];
    return (await api(E, 'POST', `/api/items/${it.id}/attempts`, { answer: '2' })).attemptId;
  };
  const math = await mk('중1 수학', '중1', '수학');
  const kor = await mk('중1 국어', '중1', '국어');
  const hs = await mk('고1 수학', '고1', '수학Ⅰ');
  // 등록 전에는 못 봄
  await assert.rejects(api(B, 'GET', `/api/students/${(await api(E, 'GET', '/api/me')).user.id}/attempts`), { status: 404 });
  await assert.rejects(api(E, 'POST', '/api/me/supervisors', { username: 'nobody' }), { status: 404 });
  // bob: 수학만, alice: 중등 전체
  const sa = await stream(B);
  let r = await api(E, 'POST', '/api/me/supervisors', { username: 'bob', subject: '수학' });
  assert.equal((await sa.wait('student-added')).scope, '수학');
  sa.close();
  r = await api(E, 'POST', '/api/me/supervisors', { username: 'alice', grade: '중' });
  assert.deepEqual(r.supervisors.map((x) => `${x.user.username}:${x.scope}`).sort(), ['alice:중등 전체', 'bob:수학']);
  const eid = (await api(E, 'GET', '/api/me')).user.id;
  const ids = async (T) => (await api(T, 'GET', `/api/students/${eid}/attempts`)).attempts.map((a) => a.id).sort();
  assert.deepEqual(await ids(B), [math, hs].sort()); // 수학 (수학Ⅰ 포함)
  assert.deepEqual(await ids(A), [math, kor].sort()); // 중등 전체
  // 친구 목록에 관리학생·감독관으로
  const bf = (await api(B, 'GET', '/api/friends')).friends.find((f) => f.username === 'erin');
  assert.equal(bf.student, true);
  assert.deepEqual(bf.scopes, ['수학']);
  assert.equal((await api(E, 'GET', '/api/friends')).friends.find((f) => f.username === 'bob').supervisor, true);
  assert.deepEqual((await api(B, 'GET', '/api/students')).students.map((x) => x.username), ['erin']);
  // 범위 밖 기록은 자세히도 못 봄
  assert.equal((await api(B, 'GET', `/api/attempts/${math}`)).attempt.id, math);
  await assert.rejects(api(B, 'GET', `/api/attempts/${kor}`), { status: 404 });
  // 학생이 빼면 못 봄
  const bobSup = r.supervisors.find((x) => x.user.username === 'bob');
  await api(E, 'DELETE', `/api/me/supervisors/${bobSup.id}`);
  await assert.rejects(api(B, 'GET', `/api/students/${eid}/attempts`), { status: 404 });
  // 감독관이 스스로 그만두기
  await api(A, 'DELETE', `/api/students/${eid}`);
  assert.deepEqual((await api(A, 'GET', '/api/students')).students, []);
});

await step('지문 하나에 문제 여러 개', async () => {
  const w = (await api(B, 'POST', '/api/workbooks', { title: '국어 독해', units: [{ title: '1단원', items: [
    { kind: 'concept', title: '개념', body: '설명' },
    { kind: 'passage', title: '[1~2] 다음 글을 읽고 물음에 답하시오.', body: '옛날 옛적에 호랑이가 살았다.', problems: [
      { title: '1.', body: '무엇이 살았나?', type: 'short', answer: '호랑이' },
      { title: '2.', body: '언제 이야기인가?', type: 'choice', choices: ['옛날', '지금'], answer: '1' }] },
    { kind: 'problem', title: '3.', body: '따로 문제', type: 'short', answer: 'x' }] }] })).workbook;
  const full = (await api(B, 'GET', `/api/workbooks/${w.id}`)).workbook;
  const [, pa, q1, q2, q3] = full.units[0].items;
  assert.equal(pa.kind, 'passage');
  assert.equal(q1.passageId, pa.id);
  assert.equal(q2.passageId, pa.id);
  assert.equal(q3.passageId, undefined);
  assert.equal((await api(B, 'GET', `/api/items/${q2.id}`)).item.passageId, pa.id);
  // 지문 문제 추가: 묶음 끝(2번 뒤)에 들어간다
  const add = (await api(B, 'POST', `/api/units/${full.units[0].id}/items`, { kind: 'problem', passage: true, title: '2-1.', body: '?', type: 'short', answer: 'a', afterId: q2.id })).item;
  let ids = (await api(B, 'GET', `/api/workbooks/${w.id}`)).workbook.units[0].items.map((x) => [x.id, x.passageId || 0]);
  assert.deepEqual(ids.slice(1), [[pa.id, 0], [q1.id, pa.id], [q2.id, pa.id], [add.id, pa.id], [q3.id, 0]]);
  // 고쳐도 지문 문제 표시는 그대로, 끄면 풀린다
  await api(B, 'PATCH', `/api/items/${q1.id}`, { body: '무엇이 살았나요?' });
  assert.equal((await api(B, 'GET', `/api/items/${q1.id}`)).item.passageId, pa.id);
  await api(B, 'PATCH', `/api/items/${add.id}`, { passage: false });
  assert.equal((await api(B, 'GET', `/api/items/${add.id}`)).item.passageId, undefined);
  // 복사해도 묶음이 유지된다
  const cp = (await api(B, 'POST', `/api/workbooks/${w.id}/copy`, {})).workbook;
  const citems = (await api(B, 'GET', `/api/workbooks/${cp.id}`)).workbook.units[0].items;
  assert.equal(citems[2].passageId, citems[1].id);
  assert.equal(citems[3].passageId, citems[1].id);
});

await step('Begent 계정(SSO) 로그인: 연결·새로 시작·웹훅', async () => {
  const conf = await api(null, 'GET', '/api/auth/config');
  assert.equal(conf.sso, true);
  // 로그인 시작 → SSO authorize 로, 콜백까지 (code 에 클레임을 담는다)
  const login = async (claims, { state: badState, ret } = {}) => {
    const r1 = await fetch(`${BASE}/auth/sso/start${ret ? `?return=${encodeURIComponent(ret)}` : ''}`, { redirect: 'manual' });
    assert.equal(r1.status, 302);
    const to = new URL(r1.headers.get('location'));
    assert.equal(to.origin + to.pathname, `${SSO_ISSUER}/authorize`);
    assert.equal(to.searchParams.get('code_challenge_method'), 'S256');
    const tx = /sso_tx=([^;]+)/.exec(r1.headers.get('set-cookie'))[1];
    const code = Buffer.from(JSON.stringify({ nonce: to.searchParams.get('nonce'), ...claims })).toString('base64url');
    const r2 = await fetch(`${BASE}/auth/sso/callback?code=${code}&state=${badState || to.searchParams.get('state')}`, { redirect: 'manual', headers: { cookie: `sso_tx=${tx}` } });
    return { status: r2.status, location: r2.headers.get('location') || '', cookie: r2.headers.get('set-cookie') || '' };
  };
  // state 가 다르면 거부
  assert.equal((await login({ sub: 'sub-a' }, { state: 'wrong' })).status, 400);
  // 처음 온 사람 → 연결 화면. alice 아이디는 이미 있어서 새로 만들면 alice_2
  const first = await login({ sub: 'sub-a', name: '앨리스(SSO)', preferred_username: 'alice' });
  const link = /^\/\?link=(.+)$/.exec(first.location)[1];
  assert.equal((await api(null, 'GET', `/api/auth/sso/pending?t=${link}`)).suggested, 'alice_2');
  await assert.rejects(api(null, 'POST', '/api/auth/sso/link', { linkToken: link, mode: 'existing', username: 'alice', password: 'nope' }));
  const linked = await api(null, 'POST', '/api/auth/sso/link', { linkToken: link, mode: 'existing', username: 'alice', password: 'secret12' });
  const me = (await api(linked.token, 'GET', '/api/me')).user;
  assert.equal(me.username, 'alice');
  assert.equal(me.sso, true);
  assert.equal(me.name, '앨리스(SSO)');
  // 연결 토큰은 한 번만
  await assert.rejects(api(null, 'POST', '/api/auth/sso/link', { linkToken: link, mode: 'new' }));
  // 다시 로그인하면 바로 통과: 쿠키 + 1회용 코드로 토큰 받기
  const again = await login({ sub: 'sub-a', name: '앨리스(SSO)', preferred_username: 'alice' });
  assert.match(again.cookie, /pg_session=/);
  const code = /^\/\?sso=(.+)$/.exec(again.location)[1];
  const sess = await api(null, 'POST', '/api/auth/sso/session', { code });
  assert.equal(sess.user.username, 'alice');
  await assert.rejects(api(null, 'POST', '/api/auth/sso/session', { code }));
  // 이미 다른 Begent 계정과 연결된 풀고 아이디는 다시 연결 못 함
  const other = await login({ sub: 'sub-x', name: '남', preferred_username: 'xx' });
  await assert.rejects(api(null, 'POST', '/api/auth/sso/link', { linkToken: /link=(.+)$/.exec(other.location)[1], mode: 'existing', username: 'alice', password: 'secret12' }), { status: 409 });
  // AI 커넥터 동의 화면으로 돌아가는 로그인은 쿠키만 주고 그 주소로
  const oa = await login({ sub: 'sub-a', name: '앨리스(SSO)' }, { ret: '/oauth/authorize?client_id=c1&x=1' });
  assert.equal(oa.location, '/oauth/authorize?client_id=c1&x=1');
  assert.match(oa.cookie, /pg_session=/);
  // 새로 시작: 새 계정, 비밀번호로는 로그인 불가
  const nw = await login({ sub: 'sub-k', name: '꼬마', preferred_username: 'kiddo' });
  const made = await api(null, 'POST', '/api/auth/sso/link', { linkToken: /link=(.+)$/.exec(nw.location)[1], mode: 'new', role: 'student' });
  assert.equal(made.user.username, 'kiddo');
  assert.equal(made.user.sso, true);
  await assert.rejects(api(null, 'POST', '/api/login', { username: 'kiddo', password: '!sso' }));
  // SSO 사용자는 비밀번호를 앱에서 못 바꾸고, 이름은 Begent 계정을 따른다
  await assert.rejects(api(made.token, 'PATCH', '/api/me', { currentPassword: 'x', newPassword: 'abcdef12' }));
  assert.equal((await api(made.token, 'PATCH', '/api/me', { name: '바꿈', role: 'teacher' })).user.name, '꼬마');
  // 로그아웃하면 SSO 로그아웃 주소를 준다
  assert.match((await api(sess.token, 'POST', '/api/logout')).redirect, /\/logout\?client_id=pulgo/);
  // 웹훅: 서명 확인, 이름 변경, 탈퇴 → 세션 끊김
  const hook = async (ev, secret = 'whsec_test') => {
    const raw = JSON.stringify({ id: crypto.randomUUID(), created: Math.floor(Date.now() / 1000), client_id: 'pulgo', ...ev });
    const t = Math.floor(Date.now() / 1000);
    const sig = crypto.createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex');
    return (await fetch(`${BASE}/auth/sso/webhook`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-sso-signature': `t=${t},v1=${sig}` }, body: raw })).status;
  };
  assert.equal(await hook({ type: 'user.deleted', data: { sub: 'sub-k' } }, 'wrong'), 401);
  assert.equal(await hook({ type: 'user.updated', data: { sub: 'sub-k', name: '꼬마2' } }), 200);
  assert.equal((await api(made.token, 'GET', '/api/me')).user.name, '꼬마2');
  assert.equal(await hook({ type: 'user.deleted', data: { sub: 'sub-k' } }), 200);
  await assert.rejects(api(made.token, 'GET', '/api/me'), { status: 401 });
  // 아이디 로그인(LOCAL_LOGIN=on)도 그대로 된다
  assert.ok((await api(null, 'POST', '/api/login', { username: 'bob', password: 'secret12' })).token);
});

sa?.close();
sso.close();
srv.kill();
await new Promise((r) => srv.once('exit', r));
try { fs.rmSync(DATA, { recursive: true, force: true }); } catch { /* Windows 에서 파일이 잠시 잠겨 있을 수 있다 */ }
console.log(failed ? '\n실패한 단계가 있습니다' : '\n모두 통과');
process.exit(failed ? 1 : 0);
