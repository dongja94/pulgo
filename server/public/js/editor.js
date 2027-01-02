// 문제집 편집기: 단원·개념·문제·종합테스트 편집, 그림 넣기, 수식 미리보기, AI 로 문제 만들기
import { api, get, post, patch, del } from './api.js';
import { h, clear, toast, modal, ask, confirmBox, debounce } from './util.js';
import { md, mdEl } from './md.js';
import { aiConf, API_AIS, aiName, aiOptions, apiOptions, pickAi, pickApi, sendToClaude, connectorPrompt, makeProblemsWithApi } from './ai.js';
import { go } from './app.js';
import { itemIcon } from './study.js';

export async function viewEditor(el, { id }) {
  el.classList.add('full');
  let wb = (await get(`/api/workbooks/${id}`)).workbook;
  if (!wb.canEdit) { el.append(h('div', { class: 'empty', text: '이 문제집은 고칠 수 없습니다.' })); return; }
  let curId = null;
  const tree = h('div', { class: 'ed-tree' });
  const form = h('section', { class: 'ed-form' });
  el.append(h('div', { class: 'editor' },
    h('div', { class: 'study-top' }, h('a', { class: 'btn small', href: `#/w/${wb.id}`, text: '← 문제집' }), h('strong', { text: `✏️ ${wb.title} 편집` }), h('span', { class: 'grow' }),
      h('button', { class: 'btn small', text: '문제집 정보', onclick: () => metaDialog() }),
      h('a', { class: 'btn small primary', href: `#/s/${wb.id}`, text: '▶ 풀어 보기' })),
    h('div', { class: 'ed-main' }, h('aside', { class: 'ed-side' }, tree), form)));

  async function reload() {
    wb = (await get(`/api/workbooks/${wb.id}`)).workbook;
    drawTree();
  }

  function drawTree() {
    clear(tree);
    for (const u of wb.units) {
      const order = { main: 0, test: 1, extra: 2 };
      const items = [...u.items].filter((x) => !x.personal).sort((a, b) => order[a.section] - order[b.section] || 0);
      tree.append(h('div', { class: 'ed-unit' },
        h('div', { class: 'ed-unit-head' },
          h('strong', { class: 'grow', text: u.title }),
          h('button', { class: 'icon-btn', title: '위로', text: '↑', onclick: () => moveUnit(u, 'up') }),
          h('button', { class: 'icon-btn', title: '아래로', text: '↓', onclick: () => moveUnit(u, 'down') }),
          h('button', { class: 'icon-btn', title: '단원 이름·요약', text: '✏', onclick: () => editUnit(u) }),
          h('button', { class: 'icon-btn', title: '단원 지우기', text: '🗑', onclick: () => dropUnit(u) })),
        items.map((it) => h('div', { class: `ed-item ${it.id === curId ? 'on' : ''} ${it.passageId ? 'in-passage' : ''}`, onclick: () => openItem(it.id) },
          h('span', { text: itemIcon(it) }), h('span', { class: 'grow', text: it.title || '(제목 없음)' }),
          it.author === 'ai' ? h('span', { class: 'small', text: '🤖' }) : null,
          h('button', { class: 'icon-btn small', text: '↑', onclick: (e) => { e.stopPropagation(); moveItem(it, 'up'); } }),
          h('button', { class: 'icon-btn small', text: '↓', onclick: (e) => { e.stopPropagation(); moveItem(it, 'down'); } }))),
        h('div', { class: 'ed-add' },
          h('button', { class: 'btn small', text: '+ 개념', onclick: () => addItem(u, { kind: 'concept', title: '새 개념', body: '' }) }),
          h('button', { class: 'btn small', text: '+ 문제', onclick: () => addItem(u, { kind: 'problem', type: 'choice', title: '새 문제', body: '', choices: ['', '', '', ''], answer: '1' }) }),
          h('button', { class: 'btn small', text: '+ 지문', title: '지문 하나에 문제 여러 개 (독해·듣기)', onclick: () => addItem(u, { kind: 'passage', title: '[1~3] 다음 글을 읽고 물음에 답하시오.', body: '' }) }),
          h('button', { class: 'btn small', text: '+ 받아쓰기', title: '문장을 불러 주면 칸에 받아쓰고 AI 가 채점', onclick: () => addItem(u, { kind: 'problem', type: 'dictation', title: `받아쓰기 ${u.items.filter((x) => x.type === 'dictation').length + 1}회`, body: '잘 듣고 칸에 바르게 쓰세요.', dictation: { sentences: [] } }) }),
          h('button', { class: 'btn small', text: '+ 종합테스트', onclick: () => addItem(u, { kind: 'problem', section: 'test', type: 'choice', title: '[종합] 새 문제', body: '', choices: ['', '', '', ''], answer: '1' }) }),
          h('button', { class: 'btn small ai', text: '🤖 AI 문제', onclick: () => aiDialog(u) }))));
    }
    tree.append(h('button', { class: 'btn', text: '＋ 단원 추가', onclick: async () => {
      const t = await ask('단원 추가', { label: '단원 이름', value: `${wb.units.length + 1}단원` });
      if (!t) return;
      await post(`/api/workbooks/${wb.id}/units`, { title: t });
      reload();
    } }));
  }

  async function moveUnit(u, dir) { await post(`/api/units/${u.id}/move`, { dir }); reload(); }
  async function moveItem(it, dir) { await post(`/api/items/${it.id}/move`, { dir }); reload(); }
  async function editUnit(u) {
    const title = h('input', { value: u.title });
    const summary = h('textarea', { rows: 3, value: u.summary || '' });
    modal('단원', h('div', {}, h('label', { class: 'field' }, '이름', title), h('label', { class: 'field' }, '요약 (선택)', summary)), [
      { label: '취소' }, { label: '저장', kind: 'primary', onClick: async () => { await patch(`/api/units/${u.id}`, { title: title.value, summary: summary.value }); reload(); } }]);
  }
  async function dropUnit(u) {
    if (!(await confirmBox('단원 지우기', `"${u.title}" 와 안의 항목 ${u.items.length}개를 지울까요?`, '지우기'))) return;
    await del(`/api/units/${u.id}`);
    reload();
  }
  async function addItem(u, spec) {
    const r = await post(`/api/units/${u.id}/items`, spec);
    if (spec.kind === 'passage') toast('지문을 만들었어요. 지문을 쓰고 "+ 이 지문의 문제" 로 문제를 더하세요');
    await reload();
    openItem(r.item.id);
  }

  // ----- 항목 편집 -----
  async function openItem(itemId) {
    curId = itemId;
    drawTree();
    const { item } = await get(`/api/items/${itemId}`);
    clear(form);
    const title = h('input', { value: item.title });
    const section = h('select', {}, [['main', '본문'], ['test', '🏁 종합테스트'], ['extra', '✨ 추가문제']].map(([v, l]) => h('option', { value: v, text: l, selected: item.section === v })));
    const body = h('textarea', { class: 'ed-body', rows: 10, value: item.body, placeholder: '마크다운으로 씁니다. 수식은 $x^2$ 또는 $$\\frac{a}{b}$$' });
    const preview = h('div', { class: 'md ed-preview' });
    const upd = debounce(() => { preview.innerHTML = md(body.value); }, 250);
    body.addEventListener('input', upd);
    upd.flush();
    const imgBtn = h('button', { class: 'btn small', text: '🖼 그림 넣기', onclick: () => uploadImage(body, upd) });
    const KLABEL = { concept: '📖 개념 설명', passage: '📄 지문 (여러 문제가 함께 봄)', problem: '✏️ 문제' };
    // 지문: 이 지문을 보고 푸는 문제를 지문 묶음 끝에 더한다
    const addPassageProblem = async () => {
      const u = wb.units.find((x) => x.id === item.unitId);
      const group = u ? u.items.filter((x) => x.passageId === item.id) : [];
      const after = group.length ? group[group.length - 1].id : item.id;
      const r = await post(`/api/units/${item.unitId}/items`, { kind: 'problem', type: 'choice', passage: true, section: item.section, title: `${group.length + 1}. 새 문제`, body: '', choices: ['', '', '', '', ''], answer: '1', afterId: after });
      await reload();
      openItem(r.item.id);
    };
    const passageChk = h('input', { type: 'checkbox', checked: !!item.passage });
    form.append(h('div', { class: 'ed-row' }, h('span', { class: 'badge', text: KLABEL[item.kind] || '✏️ 문제' }), h('span', { class: 'grow' }),
      item.kind === 'passage' ? h('button', { class: 'btn small primary', text: '+ 이 지문의 문제', onclick: () => addPassageProblem() }) : null,
      h('button', { class: 'btn small danger', text: '🗑 지우기', onclick: async () => {
        if (!(await confirmBox('지우기', '이 항목을 지울까요?', '지우기'))) return;
        await del(`/api/items/${item.id}`);
        curId = null;
        clear(form);
        reload();
      } })),
    h('label', { class: 'field' }, '제목', title),
    item.kind !== 'concept' ? h('label', { class: 'field' }, '구분', section) : '',
    item.kind === 'problem' ? h('label', { class: 'check' }, passageChk, item.passageId || !item.passage ? ' 📄 바로 위 지문을 보고 푸는 문제 (문제에는 물음만 쓰고, 지문은 앱이 함께 보여 줘요)' : ' 📄 바로 위 지문을 보고 푸는 문제 — 위에 지문이 없어요. 지문 바로 뒤로 옮기세요') : '',
    h('div', { class: 'field' }, h('div', { class: 'row' }, h('span', { text: item.kind === 'concept' ? '설명' : item.kind === 'passage' ? '지문' : '문제' }), h('span', { class: 'grow' }), imgBtn), body),
    h('div', { class: 'field' }, h('span', { class: 'muted small', text: '미리보기' }), preview));

    // 듣기 (선택): 대본을 TTS 로 읽어 준다
    const L = item.listen || {};
    const lLang = h('select', {}, [['en', '영어'], ['ko', '한국어']].map(([v, l]) => h('option', { value: v, text: l, selected: (L.lang || 'en') === v })));
    const lPlays = h('select', {}, [['1', '1번'], ['2', '2번'], ['3', '3번'], ['0', '제한 없음']].map(([v, l]) => h('option', { value: v, text: l, selected: String(L.plays ?? 2) === v })));
    const lScript = h('textarea', { rows: 5, value: L.script || '', placeholder: '대본. 말하는 사람이 여럿이면 줄마다 이름을 붙여요 (목소리가 바뀝니다)\nM: Where are you going?\nW: I\'m going to the library.' });
    const lPreview = h('button', { class: 'btn small', text: '▶ 미리 듣기', onclick: async () => {
      const { playScript, stopSpeaking } = await import('./speech.js');
      if (lPreview.dataset.on) { stopSpeaking(); delete lPreview.dataset.on; lPreview.textContent = '▶ 미리 듣기'; return; }
      lPreview.dataset.on = '1'; lPreview.textContent = '⏹ 멈추기';
      await playScript(lScript.value, { lang: lLang.value, isStopped: () => !lPreview.dataset.on });
      delete lPreview.dataset.on; lPreview.textContent = '▶ 미리 듣기';
    } });
    form.append(h('details', { class: 'ed-listen', open: !!L.script },
      h('summary', { text: '🎧 듣기 (선택) — 대본을 읽어 주는 듣기 문제' }),
      h('div', { class: 'row wrap' }, h('label', { class: 'field' }, '언어', lLang), item.kind === 'problem' ? h('label', { class: 'field' }, '들을 수 있는 횟수', lPlays) : null, lPreview),
      h('label', { class: 'field' }, '대본 (학생에게는 답을 낸 뒤에 보여요)', lScript)));
    const getListen = () => ({ listen: lScript.value.trim() ? { lang: lLang.value, plays: Number(lPlays.value), script: lScript.value, audio: L.audio || '' } : (L.audio ? L : null) });

    let getProblem = () => ({});
    if (item.kind === 'problem') {
      const type = h('select', {}, [['choice', '객관식'], ['short', '단답형'], ['essay', '✍️ 서술형·논술 (AI 채점)'], ['speak', '🎤 읽기 (소리 내어 읽고 발음 확인)'], ['dictation', '✏️ 받아쓰기 (불러 주면 칸에 쓰고 AI 채점)']].map(([v, l]) => h('option', { value: v, text: l, selected: item.type === v })));
      const D = item.dictation || {};
      const dText = h('textarea', { rows: 10, value: (D.sentences || []).join('\n'), placeholder: '한 줄에 문장 하나 (최대 10개)\n예)\n나는 학교에 갑니다.\n꽃이 활짝 피었어요.' });
      const dCount = h('span', { class: 'muted small' });
      const countD = () => { const n = dText.value.split('\n').filter((x) => x.trim()).length; dCount.textContent = `${n} / 10문장${n > 10 ? ' — 10개까지만 저장돼요' : ''}`; };
      dText.addEventListener('input', countD); countD();
      const dLang = h('select', {}, [['ko', '한국어'], ['en', '영어']].map(([v, l]) => h('option', { value: v, text: l, selected: (D.lang || 'ko') === v })));
      const dRepeat = h('select', {}, [1, 2, 3, 4, 5, 6, 7, 8, 10].map((v) => h('option', { value: String(v), text: `${v}번`, selected: (D.repeat || 5) === v })));
      const dGap = h('select', {}, [1, 2, 3, 4, 5, 7, 10, 15, 20].map((v) => h('option', { value: String(v), text: `${v}초`, selected: (D.gap || 3) === v })));
      const rubric = h('textarea', { rows: 4, value: item.rubric || '', placeholder: '채점 기준 (예)\n- 주장이 분명하다 (3점)\n- 근거를 두 가지 이상 들었다 (4점)\n- 맞춤법·문장이 바르다 (3점)' });
      const maxScore = h('input', { type: 'number', min: 1, max: 1000, value: item.maxScore || 10, style: 'width:6em' });
      const S = item.speak || {};
      const sText = h('textarea', { rows: 3, value: S.text || '', placeholder: '소리 내어 읽을 글 (예: I usually get up at seven.)' });
      const sLang = h('select', {}, [['en', '영어'], ['ko', '한국어']].map(([v, l]) => h('option', { value: v, text: l, selected: (S.lang || 'en') === v })));
      const sHide = h('input', { type: 'checkbox', checked: !!S.hide });
      const sPass = h('select', {}, [['0.6', '60%'], ['0.7', '70%'], ['0.8', '80%'], ['0.9', '90%']].map(([v, l]) => h('option', { value: v, text: l, selected: Number(v) === (S.pass || 0.8) })));
      const choiceBox = h('div', { class: 'ed-choices' });
      let choices = [...(item.choices || [])];
      const answerBox = h('div');
      let answerEl;
      const explanation = h('textarea', { rows: 5, value: item.explanation || '', placeholder: '풀이 과정 (마크다운·수식)' });
      const hints = h('textarea', { rows: 3, value: (item.hints || []).join('\n'), placeholder: '한 줄에 힌트 하나' });
      const drawChoices = () => {
        clear(choiceBox);
        if (type.value !== 'choice') return;
        choices.forEach((c, i) => choiceBox.append(h('div', { class: 'row' }, h('span', { text: '①②③④⑤⑥⑦⑧⑨⑩'[i] }),
          h('input', { class: 'grow', value: c, oninput: (e) => { choices[i] = e.target.value; } }),
          h('button', { class: 'icon-btn', text: '✕', onclick: () => { choices.splice(i, 1); drawChoices(); drawAnswer(); } }))));
        if (choices.length < 10) choiceBox.append(h('button', { class: 'btn small', text: '+ 보기', onclick: () => { choices.push(''); drawChoices(); drawAnswer(); } }));
      };
      const drawAnswer = () => {
        const prev = answerEl ? answerEl.value : item.answer;
        clear(answerBox);
        if (type.value === 'choice') answerEl = h('select', {}, choices.map((_, i) => h('option', { value: String(i + 1), text: `${'①②③④⑤⑥⑦⑧⑨⑩'[i]} 번`, selected: String(i + 1) === String(prev) })));
        else if (type.value === 'speak') {
          answerEl = sText;
          answerBox.append(h('label', { class: 'field' }, '읽을 글', sText),
            h('div', { class: 'row wrap' }, h('label', { class: 'field' }, '언어', sLang), h('label', { class: 'field' }, '맞힌 낱말이 이만큼이면 통과', sPass)),
            h('label', { class: 'check' }, sHide, '글을 숨기고 듣고 따라 말하기'));
          return;
        } else if (type.value === 'dictation') {
          answerEl = dText;
          answerBox.append(h('label', { class: 'field' }, h('span', {}, '불러 줄 문장 ', dCount), dText),
            h('div', { class: 'row wrap' }, h('label', { class: 'field' }, '언어', dLang), h('label', { class: 'field' }, '문장마다 읽는 횟수', dRepeat), h('label', { class: 'field' }, '다시 읽기 사이 쉬는 시간', dGap)),
            h('p', { class: 'muted small', text: '학생이 문장을 듣고 칸 공책에 손으로 쓰면, AI 가 글씨를 읽어 맞춤법·띄어쓰기를 채점합니다 (100점 만점). 여러 회차는 문제를 여러 개 만드세요.' }));
          return;
        } else if (type.value === 'short') answerEl = h('input', { value: prev || '', placeholder: '정답 (여러 표현을 인정하려면 | 로: 3|셋|3개)' });
        else answerEl = h('textarea', { rows: 3, value: prev || '', placeholder: '모범 답안' });
        answerBox.append(h('label', { class: 'field' }, type.value === 'essay' ? '모범 답안' : '정답', answerEl));
        if (type.value === 'essay') answerBox.append(h('label', { class: 'field' }, '채점 기준 (AI 가 이 기준으로 채점)', rubric), h('label', { class: 'field' }, '배점 ', maxScore));
      };
      type.addEventListener('change', () => { drawChoices(); drawAnswer(); });
      drawChoices();
      drawAnswer();
      form.append(h('label', { class: 'field' }, '유형', type), choiceBox, answerBox,
        h('label', { class: 'field' }, '해설', explanation), h('label', { class: 'field' }, '힌트', hints));
      getProblem = () => ({
        ...(type.value === 'speak' ? { speak: { text: sText.value, lang: sLang.value, hide: sHide.checked, pass: Number(sPass.value) } } : { speak: null }),
        ...(type.value === 'dictation' ? { dictation: { sentences: dText.value.split('\n'), lang: dLang.value, repeat: Number(dRepeat.value), gap: Number(dGap.value) } } : { dictation: null }),
        ...(type.value === 'essay' ? { rubric: rubric.value, maxScore: Number(maxScore.value) } : {}),
        type: type.value, choices: type.value === 'choice' ? choices.map((c) => c.trim()).filter(Boolean) : [],
        answer: answerEl.value, explanation: explanation.value, hints: hints.value.split('\n').map((x) => x.trim()).filter(Boolean), section: section.value,
        passage: passageChk.checked,
      });
    }
    if (item.kind === 'passage') getProblem = () => ({ section: section.value });
    form.append(h('div', { class: 'row' }, h('button', { class: 'btn primary big', text: '저장', onclick: async () => {
      try {
        await patch(`/api/items/${item.id}`, { title: title.value, body: body.value, ...getListen(), ...getProblem() });
        toast('저장했어요');
        reload();
      } catch (e) { toast(e.message, { kind: 'error' }); }
    } })));
  }

  function uploadImage(textarea, upd) {
    const f = h('input', { type: 'file', accept: 'image/*' });
    f.onchange = async () => {
      const file = f.files[0];
      if (!file) return;
      try {
        const r = await api('POST', '/api/assets', file, { headers: { 'content-type': file.type } });
        const s = textarea.selectionStart;
        const tag = `\n![그림](${r.url})\n`;
        textarea.value = textarea.value.slice(0, s) + tag + textarea.value.slice(s);
        upd.flush();
      } catch (e) { toast(e.message, { kind: 'error' }); }
    };
    f.click();
  }

  function metaDialog() {
    const title = h('input', { value: wb.title });
    const subject = h('input', { value: wb.subject, placeholder: '예: 수학' });
    const grade = h('input', { value: wb.grade, placeholder: '예: 중1' });
    const cover = h('input', { value: wb.cover, maxlength: 4, class: 'emoji-input' });
    const desc = h('textarea', { rows: 4, value: wb.description });
    modal('문제집 정보', h('div', {}, h('label', { class: 'field' }, '제목', title),
      h('div', { class: 'row' }, h('label', { class: 'field grow' }, '과목', subject), h('label', { class: 'field grow' }, '학년', grade), h('label', { class: 'field' }, '표지', cover)),
      h('label', { class: 'field' }, '소개', desc)), [
      { label: '취소' },
      { label: '저장', kind: 'primary', onClick: async () => { await patch(`/api/workbooks/${wb.id}`, { title: title.value, subject: subject.value, grade: grade.value, cover: cover.value, description: desc.value }); reload(); toast('저장했어요'); } },
    ]);
  }

  // ----- AI 로 단원 문제 만들기 -----
  async function aiDialog(u) {
    const n = h('select', {}, [3, 5, 8].map((v) => h('option', { value: v, text: `${v}개`, selected: v === 5 })));
    const sec = h('select', {}, h('option', { value: 'main', text: '본문 문제' }), h('option', { value: 'test', text: '🏁 종합테스트' }));
    const req = h('textarea', { rows: 3, placeholder: '예: 개념마다 1~2문제, 객관식 위주, 마지막은 서술형' });
    const how = h('select', {}, apiOptions({ label: (a) => `⚡ ${a.name} API 로 바로 만들기 (내 키)` }), aiOptions({ make: true, selected: !aiConf.hasKey, label: (a) => `🤖 ${a.name} 앱·웹에 부탁 (커넥터)` }));
    if (!how.options.length) { toast(`${aiName()} 는 문제를 풀고에 넣을 수 없어요. 설정에서 API 키를 넣거나 AI 연결을 Claude 로 고르세요`, { kind: 'error', ms: 6000 }); return; }
    modal(`🤖 "${u.title}" 문제 만들기`, h('div', {},
      h('p', { class: 'muted', text: '이 단원의 개념 설명과 문제를 참고해서 새 문제를 만듭니다. 교재를 참고하려면 AI 앱에 교재 사진을 함께 올리고 "앱·웹에 부탁" 을 쓰세요.' }),
      h('div', { class: 'row' }, h('label', { class: 'field' }, '개수', n), h('label', { class: 'field' }, '넣을 곳', sec), h('label', { class: 'field grow' }, '방법', how)),
      h('label', { class: 'field' }, '요청', req)), [
      { label: '취소' },
      { label: '만들기', kind: 'primary', onClick: async (close) => {
        if (pickAi(how.value)) {
          toast(sendToClaude(connectorPrompt.unitProblems(u.id, n.value, [sec.value === 'test' ? '종합테스트(section "test")로' : '', req.value].filter(Boolean).join(', '))), { ms: 6000 });
          return;
        }
        const ap = pickApi(how.value);
        close();
        const wait = modal('문제를 만드는 중…', h('p', { text: `${API_AIS[ap].name} 가 문제를 만들고 있어요.` }), []);
        try {
          const source = u.items.filter((x) => !x.personal).map((x) => `[${x.kind === 'concept' ? '개념' : '문제'}] ${x.title}\n${x.body}${x.choices?.length ? `\n${x.choices.map((c, i) => `${i + 1}) ${c}`).join('\n')}` : ''}`).join('\n\n') || u.title;
          const probs = await makeProblemsWithApi({ p: ap, source: `단원: ${u.title}\n${u.summary || ''}\n\n${source}`, n: Number(n.value), request: req.value });
          wait.close();
          preview(u, probs, sec.value);
        } catch (e) { wait.close(); toast(e.message, { kind: 'error' }); }
        return false;
      } },
    ]);
  }

  function preview(u, probs, section) {
    const checks = probs.map(() => h('input', { type: 'checkbox', checked: true }));
    modal(`만든 문제 ${probs.length}개`, h('div', { class: 'ai-preview' }, probs.map((p, i) => h('div', { class: 'ai-prob' },
      h('label', { class: 'check' }, checks[i], h('strong', { text: p.title })),
      mdEl(p.body),
      p.choices?.length ? h('ol', {}, p.choices.map((c) => h('li', { html: md(c) }))) : null,
      h('p', { class: 'small' }, h('b', { text: '정답: ' }), p.answer),
      h('details', {}, h('summary', { text: '해설' }), mdEl(p.explanation || ''))))), [
      { label: '취소' },
      { label: '고른 문제 넣기', kind: 'primary', onClick: async () => {
        const items = probs.filter((_, i) => checks[i].checked).map((p) => ({ ...p, section }));
        if (!items.length) return;
        await post(`/api/units/${u.id}/items/bulk`, { items, author: 'ai', personal: false });
        toast(`${items.length}개를 넣었어요`);
        reload();
      } },
    ], { wide: true });
  }

  drawTree();
  return () => {};
}
