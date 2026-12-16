// 회의록 자동 작성 + 이 기기에서 바로 하는 카메라 회의 (서버 없이도 된다)
// - buildMinutes: 녹취 줄 → 회의록 (안건·결정·할 일(담당·기한)·남은 질문·다음 회의·발언 비중). 규칙 기반이라 오프라인에서도 바로 나온다.
//   AI 프록시가 켜져 있으면 요약 문단만 AI가 다시 쓴다 (사실 항목은 규칙 결과 그대로).
// - 바로 회의: 내 카메라 + 브라우저 받아쓰기. 한 대의 노트북 앞에 모여 회의할 때 '지금 말하는 사람'을 눌러 발언자를 바꾼다.
//   받아쓰기가 안 되는 브라우저(사파리·파이어폭스)는 직접 적어도 된다. 녹취는 이 브라우저 밖으로 나가지 않는다(받아쓰기 엔진 제외).
// - 회의록은 버튼 하나로 결정 기록·이번 주 할 일·내 방 기록으로 보낸다. 온라인 방의 지난 회의도 녹취에서 같은 회의록을 만든다.

const MIN_FILLER = /^(그럼|그러면|그러니까|네|넵|예|좋아요|좋습니다|오케이|ok|음+|아+|자|일단|그래서|저도|제가|저는|내가|나는)[,.!~\s]+/i;
const MIN_DUE = /(오늘|내일|모레|이번\s?주\s?[월화수목금토일]요일|다음\s?주\s?[월화수목금토일]요일|이번\s?주(말)?|다음\s?주(말)?|주말|[월화수목금토일]요일|\d{1,2}\s?월\s?\d{1,2}\s?일|\d{1,2}\/\d{1,2}|\d{1,2}일)(\s?(오전|오후|저녁|밤|아침)?\s?\d{1,2}시)?/;
const MIN_REQUEST = /(해\s?주세요|해\s?줄래요?|해\s?줘요?|맡아\s?주세요|맡아\s?줄래요?|부탁(해요|드려요|합니다))/;
const MIN_AGENDA = /(얘기|이야기|논의|시작|정해\s?볼|점검|회고|살펴\s?볼|회의를|안건|주제를)/;
const MIN_QUESTION = /(\?|까요|나요|을지|는지|할지|죠)\s*[?？]?\s*$/;
const MIN_NEXT = /다음\s?(회의|미팅|모임)/;
const MIN_JOSA = /(은|는|이|가|을|를|에|에서|로|으로|와|과|도|만|랑|이랑|까지|부터)$/;

// "~할게요·만들게요·볼게요"처럼 받침 ㄹ 뒤에 붙는 '게요' 또는 '~겠습니다' = 내가 하겠다는 말
function isCommitment(s) {
  if (/겠습니다/.test(s) && !/(좋겠|같겠|되겠)습니다/.test(s)) return true;
  const re = /([가-힣])\s?(게요|께요|게$|게[.!~\s])/g; // 한글에는 \b가 안 먹어서 끝·문장부호로 본다
  let m;
  while ((m = re.exec(s))) {
    const code = m[1].charCodeAt(0) - 0xac00;
    if (code >= 0 && code % 28 === 8) return true; // 받침 ㄹ
  }
  return false;
}

function minClean(s) {
  let t = String(s || '').replace(/\s+/g, ' ').trim();
  for (let i = 0; i < 3; i++) t = t.replace(MIN_FILLER, '');
  t = t.replace(/[.。]+$/, '');
  return t.length > 80 ? `${t.slice(0, 78)}…` : t;
}

function minTokens(s) {
  return String(s).split(/[\s,.?!~]+/).map(w => w.replace(MIN_JOSA, '')).filter(w => w.length >= 2);
}

function minKeywords(lines, n) {
  if (typeof extractKeywords !== 'function') return [];
  return extractKeywords(lines.map(l => l.text).join('\n'), 30)
    .filter(k => !/(요|다|니다|까지|게|죠|네|고|서|함|하기|하자|해서)$/.test(k) && !['이메일', '전화번호', '주민등록번호'].includes(k))
    .slice(0, n);
}

// lines: [{ name, text, at, memberId? }], meta: { title, startedAt, endedAt, attendees, members }
function buildMinutes(lines, meta = {}) {
  const members = meta.members || [];
  const said = lines.map(l => ({ ...l, s: String(l.text || '').trim() })).filter(l => l.s);
  const names = meta.attendees?.length ? meta.attendees : [...new Set(said.map(l => l.name))];
  const t0 = meta.startedAt || said[0]?.at || Date.now();
  const t1 = meta.endedAt || said.at(-1)?.at || t0;
  const counts = {};
  said.forEach(l => { counts[l.name] = (counts[l.name] || 0) + 1; });
  const total = said.length || 1;
  const share = Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([name, count]) => ({
    name, count, pct: Math.round(count / total * 100), color: members.find(m => m.name === name)?.color || '#9c431d',
  }));

  const agenda = [], decisions = [], actions = [], questions = [], next = [];
  said.forEach((l, i) => {
    // 한 줄에 여러 문장이 들어오면(받아쓰기) 문장마다 본다. 기한은 이어지는 짧은 문장("금요일까지요")에서도 찾는다.
    const parts = l.s.split(/(?<=[.!?。])\s+/).filter(Boolean);
    parts.forEach((p, j) => {
      const tail = parts.slice(j + 1).join(' ');
      if (MIN_NEXT.test(p)) { next.push(minClean(p.replace(/^.*?다음\s?(회의|미팅|모임)(은|는)?\s?/, ''))); return; }
      if (typeof DECISION_PATTERN !== 'undefined' && DECISION_PATTERN.test(p)) { decisions.push({ text: minClean(p), by: l.name }); return; }
      if (i < 3 && j === 0 && MIN_AGENDA.test(p) && isCommitment(p)) { agenda.push(minClean(p)); return; }
      const named = members.find(m => m.name !== l.name && p.includes(m.name));
      if (named && MIN_REQUEST.test(p)) {
        actions.push({ who: named.name, what: minClean(p.replace(new RegExp(`${named.name}\\s?(님|씨)?(이|가|은|는|께서)?\\s?`), '')), due: (p.match(MIN_DUE) || tail.match(MIN_DUE) || [''])[0] });
        return;
      }
      if (isCommitment(p) && !MIN_QUESTION.test(p) && !MIN_AGENDA.test(p)) {
        actions.push({ who: l.name, what: minClean(p), due: (p.match(MIN_DUE) || (tail.length < 30 ? tail.match(MIN_DUE) : null) || [''])[0] });
        return;
      }
      if (MIN_QUESTION.test(p) && p.length >= 6) questions.push({ text: minClean(p), by: l.name, after: i });
    });
  });
  // 뒤에서 결정되거나 담당이 정해진 질문은 뺀다 (같은 낱말이 결정·할 일에 나오면 풀린 것으로 본다)
  const decidedText = [...decisions.map(d => d.text), ...actions.map(a => a.what)].join(' ');
  const open = questions.filter(q => !minTokens(q.text).some(w => w.length >= 2 && decidedText.includes(w) && !/^(그럼|이거|그거|저희|우리|아직|얼마|어디|언제|누가|어떻게)/.test(w)));
  // 기한 표기 다듬기 ("금요일까지요" → "금요일")
  actions.forEach(a => { a.due = a.due.replace(/\s+/g, ' ').trim(); });

  const keywords = minKeywords(said, 6);
  const minutes = Math.max(1, Math.round((t1 - t0) / 60000));
  const summary = said.length
    ? `${names.slice(0, 3).join(', ')}${names.length > 3 ? ` 외 ${names.length - 3}명` : ''}이 약 ${minutes}분 동안 ${keywords.slice(0, 3).map(k => `'${k}'`).join(', ') || '여러 주제'}에 대해 이야기했어요. 결정 ${decisions.length}건, 할 일 ${actions.length}건이 나왔어요.`
    : '녹취된 발언이 없어요.';
  return {
    title: meta.title || '회의', startedAt: t0, endedAt: t1, minutes, attendees: names, share, keywords, summary, summaryBy: 'rule',
    agenda: agenda.slice(0, 3), decisions: decisions.slice(0, 8), actions: actions.slice(0, 10), questions: open.slice(0, 5).map(({ text, by }) => ({ text, by })),
    next: next[0] || '', highlights: said.filter(l => l.s.length >= 12).slice(0, 4).map(l => ({ name: l.name, text: minClean(l.s) })),
    lineCount: said.length,
  };
}

function minDate(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}.${d.getMonth() + 1}.${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function minutesMarkdown(m) {
  return [
    `# 회의록 · ${m.title}`,
    `- 일시: ${minDate(m.startedAt)} · 약 ${m.minutes}분`,
    `- 참석: ${m.attendees.join(', ') || '-'}`,
    `- 발언 비중: ${m.share.map(s => `${s.name} ${s.pct}%`).join(' · ') || '-'}`,
    '', '## 요약', m.summary,
    ...(m.agenda.length ? ['', '## 안건', ...m.agenda.map(a => `- ${a}`)] : []),
    '', '## 결정 사항', ...(m.decisions.length ? m.decisions.map((d, i) => `${i + 1}. ${d.text} (${d.by})`) : ['- 없음']),
    '', '## 할 일', ...(m.actions.length ? m.actions.map(a => `- [ ] ${a.who} — ${a.what}${a.due ? ` (기한: ${a.due})` : ''}`) : ['- 없음']),
    ...(m.questions.length ? ['', '## 남은 질문', ...m.questions.map(q => `- ${q.text} (${q.by})`)] : []),
    ...(m.next ? ['', '## 다음 회의', m.next] : []),
  ].join('\n');
}

// 회의록 카드. actions=false면 보기 전용(인쇄용)
function minutesHTML(m, { actions = true } = {}) {
  const e = typeof esc === 'function' ? esc : s => String(s);
  return `
  <article class="minutes" aria-label="회의록">
    <header class="min-head">
      <p class="eyebrow">AUTO MINUTES · 자동 회의록${m.summaryBy === 'ai' ? ' · 🤖 AI 요약' : ''}</p>
      <h3>${e(m.title)}</h3>
      <p class="muted sm">${minDate(m.startedAt)} · 약 ${m.minutes}분 · 발언 ${m.lineCount}번 · 참석 ${e(m.attendees.join(', '))}</p>
      <div class="min-share" role="img" aria-label="발언 비중 ${e(m.share.map(s => `${s.name} ${s.pct}%`).join(', '))}">${m.share.map(s => `<i style="flex:${s.count};--mc:${s.color}" title="${e(s.name)} ${s.pct}%"></i>`).join('')}</div>
      <p class="min-legend">${m.share.map(s => `<span><i class="dot" style="--mc:${s.color}"></i>${e(s.name)} ${s.pct}%</span>`).join('')}</p>
    </header>
    <p class="min-summary">${e(m.summary)}</p>
    <div class="min-grid">
      <section><h4>✅ 결정 사항 <span class="muted sm">${m.decisions.length}</span></h4>
        ${m.decisions.length ? `<ol>${m.decisions.map(d => `<li>${e(d.text)} <span class="muted sm">${e(d.by)}</span></li>`).join('')}</ol>` : '<p class="muted sm">정한 것으로 보이는 말이 없었어요.</p>'}</section>
      <section><h4>📌 할 일 <span class="muted sm">${m.actions.length}</span></h4>
        ${m.actions.length ? `<ul class="min-actions">${m.actions.map(a => `<li><b>${e(a.who)}</b><span>${e(a.what)}</span>${a.due ? `<em>${e(a.due)}</em>` : ''}</li>`).join('')}</ul>` : '<p class="muted sm">"제가 ~할게요" 같은 말이 없었어요.</p>'}</section>
      ${m.questions.length ? `<section><h4>❓ 남은 질문</h4><ul>${m.questions.map(q => `<li>${e(q.text)} <span class="muted sm">${e(q.by)}</span></li>`).join('')}</ul></section>` : ''}
      ${m.next || m.agenda.length ? `<section><h4>🗓️ 안건·다음 회의</h4><ul>${m.agenda.map(a => `<li>${e(a)}</li>`).join('')}${m.next ? `<li><b>다음 회의</b> ${e(m.next)}</li>` : ''}</ul></section>` : ''}
    </div>
    ${actions ? `<div class="min-cta">
      ${m.decisions.length ? '<button class="btn primary sm" data-min="decide">✅ 결정 기록에 모두 추가</button>' : ''}
      ${m.actions.length ? '<button class="btn sm" data-min="quests">📌 할 일을 이번 주 퀘스트로</button>' : ''}
      <button class="btn sm" data-min="save">🗂️ 내 방에 회의록 담기</button>
      <button class="btn sm" data-min="copy">📋 복사</button>
      <button class="btn sm" data-min="print">🖨️ PDF</button>
    </div>` : ''}
  </article>`;
}

// ---------- 회의록을 앱 안으로 보내기 ----------

let minutesCur = null; // 지금 화면에 띄운 회의록
const minutesSent = new Set(); // 같은 회의록을 두 번 보내지 않게 (화면 안에서만)

function minutesKey(m, what) { return `${what}:${m.title}:${m.startedAt}`; }

function minutesAct(act) {
  const m = minutesCur;
  if (!m) return;
  const once = what => { const k = minutesKey(m, what); if (minutesSent.has(k)) { toast('이미 보냈어요'); return false; } minutesSent.add(k); return true; };
  if (act === 'decide') {
    if (!once('decide')) return;
    m.decisions.forEach(d => addDecision({ text: `${d.text} — 「${m.title}」 회의`, origin: 'minutes' }));
    toast(`✅ 결정 ${m.decisions.length}건을 결정 기록에 넣었어요. 근거 기록은 결정 화면에서 이어 주세요`);
  } else if (act === 'quests') {
    if (!once('quests')) return;
    m.actions.forEach(a => state.quests.push({ id: uid(), week: weekStart(), title: `${a.who} · ${a.what}${a.due ? ` (~${a.due})` : ''}`.slice(0, 200), target: 'manual', count: 1, done: false }));
    saveState();
    toast(`📌 할 일 ${m.actions.length}개를 이번 주 퀘스트에 넣었어요`);
  } else if (act === 'save') {
    if (!once('save')) return;
    addItem({ memberId: state.meId, type: 'memo', title: `📋 회의록 · ${m.title}`.slice(0, 80), url: '', content: minutesMarkdown(m).slice(0, 8000), visibility: 'team' });
    toast('🗂️ 내 방 포스트잇 보드에 회의록을 담았어요 (팀 공개)');
    render();
  } else if (act === 'copy') {
    const text = minutesMarkdown(m);
    (navigator.clipboard?.writeText(text) || Promise.reject()).then(() => toast('📋 회의록을 복사했어요 (노션·카톡에 붙여넣기)'), () => openModal(`<h2>회의록</h2><textarea rows="16" style="width:100%">${esc(text)}</textarea><div class="modal-actions"><button class="btn" data-close>닫기</button></div>`));
  } else if (act === 'print') {
    if (typeof planAllows === 'function' && !planAllows('team') && !planAllows('class')) return openUpgradeModal('team', '회의록 PDF는 팀 플랜 기능이에요. 복사는 무료로 계속 쓸 수 있어요');
    printSheet(`<div class="report-paper">${minutesHTML(m, { actions: false })}</div>`, 'minutes');
  }
}

// 회의록을 모달로 보여 준다 (AI가 켜져 있으면 요약 문단을 이어서 바꾼다)
function showMinutes(m) {
  minutesCur = m;
  openModal(`<div class="min-modal">${minutesHTML(m)}</div><div class="modal-actions"><button class="btn" data-close>닫기</button></div>`);
  if (typeof aiSummarize !== 'function' || !m.lineCount || !m.rawText) return;
  aiSummarize('meeting', m.rawText).then(ai => {
    if (!ai?.summary || minutesCur !== m) return;
    m.summary = ai.summary;
    m.summaryBy = 'ai';
    const known = new Set(m.decisions.map(d => d.text));
    (ai.decisions || []).forEach(d => { if (!known.has(d) && m.decisions.length < 8) m.decisions.push({ text: d, by: 'AI' }); });
    const box = document.querySelector('.min-modal');
    if (box) box.innerHTML = minutesHTML(m);
  }).catch(() => {});
}

function minutesFromLines(lines, meta) {
  const m = buildMinutes(lines, { members: state?.members || [], ...meta });
  m.rawText = lines.map(l => `${l.name}: ${l.text}`).join('\n');
  return m;
}

// ---------- 이 기기에서 바로 하는 회의 ----------
// 카메라·마이크는 회의 중에 언제든 켜고 끈다. 끄면 장치를 놓아 준다(카메라 불이 꺼진다). 장치가 막혀도 글로 적는 회의는 된다.
// 회의실 화면 안에서도, 회의 화면에서도 같은 무대가 보이고, 다른 화면으로 가면 아래에 '회의 중' 알림이 떠 있다.

const lm = {
  on: false, title: '', stream: null, cam: false, mic: false, stt: false, sttWant: false, rec: null,
  lines: [], interim: '', speaker: null, startedAt: 0, timer: null, camId: '', micId: '', devices: false, meterStop: null, connecting: false,
};

function lmSpeaker() { return member(lm.speaker) || member(state.meId) || state.members[0]; }
const lmHasVideo = () => Boolean(lm.stream?.getVideoTracks().length);
const lmHasAudio = () => Boolean(lm.stream?.getAudioTracks().length);

function localMeetingHTML() {
  if (lm.on) return lmStageHTML();
  const Rec = window.SpeechRecognition || window.webkitSpeechRecognition;
  return `
  <section class="lm-start card" aria-labelledby="lmStartTitle">
    <div class="lm-start-copy">
      <p class="eyebrow">LIVE MEETING · 바로 회의</p>
      <h2 id="lmStartTitle">카메라 켜고 회의하면, 회의록이 저절로 써져요</h2>
      <p class="muted">말하는 사람을 눌러 두면 누가 무슨 말을 했는지 받아써요. 끝내는 순간 <b>결정 사항·할 일(담당·기한)·남은 질문</b>이 정리된 회의록이 나오고, 버튼 하나로 결정 기록과 이번 주 할 일에 들어가요.</p>
      <ol class="lm-flow"><li>🎥 회의</li><li>📝 발언자별 받아쓰기</li><li>📋 회의록</li><li>✅ 결정·할 일</li><li>🎓 리포트</li></ol>
    </div>
    <form id="lmStartForm" class="lm-start-form">
      <input name="title" maxlength="40" placeholder="회의 제목 (예: 주제 정하기)" aria-label="회의 제목">
      <label class="check"><input type="checkbox" name="cam" checked> 📷 카메라 켜고 시작</label>
      <label class="check"><input type="checkbox" name="stt" ${Rec ? 'checked' : 'disabled'}> 🎤 마이크·받아쓰기 켜고 시작${Rec ? '' : ' (받아쓰기는 이 브라우저에서 안 돼요 · 직접 적기로)'}</label>
      <button class="btn primary">🎥 지금 회의 시작</button>
      <button type="button" class="btn ghost sm" data-lm="demo">샘플 회의로 회의록 먼저 보기</button>
      <p class="muted sm">카메라·마이크는 회의 중에도 켜고 끌 수 있어요. 녹취는 이 브라우저에만 있고, 받아쓰기를 켜면 브라우저의 음성 인식 서버로 소리가 가요.${MEDIA_EMBEDDED ? ' <b>지금 창(앱 안 미리보기)은 카메라·마이크를 막아요. Chrome에서 열면 돼요.</b>' : ''}</p>
    </form>
  </section>`;
}

function lmStageHTML() {
  const sp = lmSpeaker();
  const camOn = lm.cam && lmHasVideo();
  return `
  <section class="lm-stage" aria-label="진행 중인 회의">
    <div class="lm-video ${camOn ? '' : 'no-video'}">
      <video id="lmVideo" autoplay muted playsinline></video>
      <div class="lm-novideo" aria-hidden="true">${esc(sp?.name?.slice(0, 1) || '🎙️')}</div>
      ${lm.connecting ? '<p class="lm-connecting" role="status">카메라·마이크 연결 중… 브라우저가 물으면 "허용"을 눌러 주세요</p>' : ''}
      <p class="lm-rec"><i></i>REC <span id="lmClock">${lmClock()}</span></p>
      <p class="lm-title">${esc(lm.title)}</p>
      <div class="lm-dock" role="toolbar" aria-label="카메라·마이크">
        <button class="lm-round ${lm.mic ? '' : 'off'}" data-lm="mic" aria-pressed="${lm.mic}" title="${lm.mic ? '마이크 끄기' : '마이크 켜기'}">${lm.mic ? '🎤' : '🔇'}<span>${lm.mic ? '마이크 켜짐' : '마이크 꺼짐'}</span></button>
        <button class="lm-round ${camOn ? '' : 'off'}" data-lm="cam" aria-pressed="${camOn}" title="${camOn ? '카메라 끄기' : '카메라 켜기'}">${camOn ? '📷' : '🚫'}<span>${camOn ? '카메라 켜짐' : '카메라 꺼짐'}</span></button>
        <button class="lm-round ${lm.devices ? 'on' : ''}" data-lm="devices" aria-expanded="${lm.devices}" title="카메라·마이크 고르기">⚙<span>기기</span></button>
      </div>
      <div class="lm-level" aria-hidden="true" title="내 목소리 크기"><i></i></div>
    </div>
    <div class="lm-side">
      ${lm.devices ? '<div class="lm-devices" id="lmDevices"><p class="muted sm">장치 목록을 읽는 중…</p></div>' : ''}
      <p class="lm-k">지금 말하는 사람</p>
      <div class="lm-speakers">${state.members.map(m => `<button class="lm-sp ${m.id === sp?.id ? 'on' : ''}" data-lm-speaker="${m.id}" style="--mc:${m.color}" aria-pressed="${m.id === sp?.id}"><i class="dot"></i>${esc(m.name)}</button>`).join('')}</div>
      <div class="lm-transcript" id="lmTranscript" aria-live="polite">${lmTranscriptHTML()}</div>
      <form id="lmLineForm" class="lm-line"><input name="text" maxlength="300" autocomplete="off" placeholder="${lm.stt ? '받아쓰기가 놓친 말은 직접 적어도 돼요' : '말한 내용을 적고 Enter'}" aria-label="발언 직접 적기"><button class="btn sm">추가</button></form>
      <div class="lm-controls">
        <button class="btn sm ${lm.stt ? '' : 'off'}" data-lm="stt" aria-pressed="${lm.stt}">${lm.stt ? '📝 받아쓰기 켜짐' : '📝 받아쓰기 꺼짐'}</button>
        <button class="btn sm ghost danger" data-lm="cancel">취소</button>
        <button class="btn primary" data-lm="end">⏹ 끝내고 회의록 만들기</button>
      </div>
    </div>
  </section>`;
}

function lmClock() {
  const s = Math.max(0, Math.floor((Date.now() - (lm.startedAt || Date.now())) / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

function lmTranscriptHTML() {
  const rows = lm.lines.slice(-40).map(l => `<p><b style="--mc:${member(l.memberId)?.color || '#999'}">${esc(l.name)}</b> ${esc(l.text)}</p>`).join('');
  const interim = lm.interim ? `<p class="interim"><b>${esc(lmSpeaker()?.name || '')}</b> ${esc(lm.interim)}…</p>` : '';
  return rows + interim || `<p class="muted sm">${lm.stt ? '말하면 여기에 받아써져요. 말하는 사람이 바뀌면 위에서 이름을 눌러 주세요.' : lm.mic ? '받아쓰기가 꺼져 있어요. 아래에 직접 적을 수 있어요.' : '마이크가 꺼져 있어요. 아래에 직접 적으면 회의록에 들어가요.'}</p>`;
}

function lmRefresh() {
  const box = document.getElementById('lmTranscript');
  if (!box) return;
  box.innerHTML = lmTranscriptHTML();
  box.scrollTop = box.scrollHeight;
}

// 화면이 다시 그려질 때마다: 영상·소리 막대를 다시 잇고, 무대가 없는 화면이면 '회의 중' 알림을 띄운다 (app.js render 끝에서 부른다)
function lmAfterRender() {
  if (typeof document === 'undefined') return;
  const stage = document.querySelector('.lm-stage');
  let pill = document.getElementById('lmPill');
  if (lm.on && !stage) {
    if (!pill) { pill = document.createElement('div'); pill.id = 'lmPill'; pill.className = 'lm-pill'; document.body.appendChild(pill); }
    pill.innerHTML = `<i class="live-dot"></i><b>회의 중</b> <span id="lmClock">${lmClock()}</span> · ${lm.mic ? '🎤' : '🔇'} ${lm.cam && lmHasVideo() ? '📷' : '🚫'}<button class="btn sm" data-lm="back">회의로 돌아가기</button>`;
  } else pill?.remove();
  if (!stage) { lm.meterStop?.(); lm.meterStop = null; return; }
  const v = document.getElementById('lmVideo');
  if (v && v.srcObject !== lm.stream) v.srcObject = lm.stream;
  lm.meterStop?.();
  lm.meterStop = lm.mic && lmHasAudio() ? mediaMeter(lm.stream, stage.querySelector('.lm-level')) : null;
  if (lm.devices) lmFillDevices();
  lmRefresh();
}
function lmAttach() { lmAfterRender(); }

async function lmFillDevices() {
  const box = document.getElementById('lmDevices');
  if (!box) return;
  const { cams, mics } = await mediaDeviceList();
  const cur = kind => lm.stream?.getTracks().find(t => t.kind === kind)?.getSettings?.().deviceId || '';
  const sel = (kind, list, label) => `<label class="sm">${label}<select data-lm-dev="${kind}">${list.length
    ? list.map(d => `<option value="${esc(d.id)}" ${d.id === cur(kind === 'cam' ? 'video' : 'audio') ? 'selected' : ''}>${esc(d.name)}</option>`).join('')
    : '<option value="">찾은 장치가 없어요</option>'}</select></label>`;
  if (!document.getElementById('lmDevices')) return;
  box.innerHTML = `${sel('cam', cams, '📷 카메라')}${sel('mic', mics, '🎤 마이크')}
    <p class="muted sm">이름이 안 보이면 카메라·마이크를 한 번 켜 주세요. 소리가 막대에 안 잡히면 다른 마이크를 골라 보세요.</p>`;
}

function lmAddLine(text, { typed = false } = {}) {
  const t = (typeof maskPII === 'function' ? maskPII(text) : text).trim();
  if (!t || !lm.on || (!typed && !lm.mic)) return; // 마이크를 끈 동안 받아쓴 말은 남기지 않는다
  const sp = lmSpeaker();
  lm.lines.push({ memberId: sp?.id, name: sp?.name || '나', text: t, at: Date.now() });
  lmRefresh();
}

// kind의 트랙을 새것으로 바꾸거나(null이면 빼기) 장치를 놓아 준다
function lmPutTrack(kind, track) {
  if (!lm.stream) lm.stream = new MediaStream();
  lm.stream.getTracks().filter(t => t.kind === kind).forEach(t => { t.stop(); lm.stream.removeTrack(t); });
  if (track) lm.stream.addTrack(track);
  lm.stream = new MediaStream(lm.stream.getTracks()); // 영상이 새 트랙을 바로 그리게
}

async function lmSetCam(on) {
  if (on) {
    const got = await getMedia({ video: true, videoId: lm.camId });
    const track = got.stream.getVideoTracks()[0];
    if (!track) return showMediaHelp(got.errors, () => lmSetCam(true));
    lmPutTrack('video', track);
  } else lmPutTrack('video', null);
  lm.cam = on;
  render();
}

async function lmSetMic(on) {
  if (on && !lmHasAudio()) {
    const got = await getMedia({ audio: true, audioId: lm.micId });
    const track = got.stream.getAudioTracks()[0];
    if (!track) return showMediaHelp(got.errors, () => lmSetMic(true));
    lmPutTrack('audio', track);
  } else if (!on) lmPutTrack('audio', null); // 끄면 장치를 놓아 준다 (주소창의 마이크 표시도 꺼진다)
  lm.mic = on;
  if (!on && lm.stt) { lmSttStop(); lm.sttWant = true; }
  else if (on && lm.sttWant && !lm.stt) lmSttStart();
  render();
}

async function lmSwitchDevice(kind, id) {
  if (kind === 'cam') { lm.camId = id; if (lm.cam) { lmPutTrack('video', null); await lmSetCam(true); } }
  else { lm.micId = id; if (lm.mic) { lmPutTrack('audio', null); await lmSetMic(true); } }
}

async function lmStart(title, { cam, stt, home = 'calls' } = {}) {
  if (lm.on) return;
  Object.assign(lm, { on: true, home, title: title || `${fmtDate(Date.now(), false)} 회의`, lines: [], interim: '', speaker: state.meId, startedAt: Date.now(), cam: false, mic: false, stt: false, sttWant: Boolean(stt), stream: new MediaStream(), devices: false });
  // 무대부터 띄우고(연결 중 표시) 장치를 받는다. 둘 다 끄면 권한을 묻지 않고 글로 적는 회의. 한쪽이 막혀도 다른 쪽은 쓴다
  if (cam || stt) {
    lm.connecting = true;
    render();
    const got = await getMedia({ audio: Boolean(stt), video: Boolean(cam) });
    lm.connecting = false;
    if (!lm.on) { got.stream.getTracks().forEach(t => t.stop()); return; } // 기다리는 동안 취소했다
    lm.stream = got.stream;
    lm.cam = lmHasVideo();
    lm.mic = lmHasAudio();
    mediaNotice(got.errors, () => { if (got.errors.audio) lmSetMic(true); if (got.errors.video) lmSetCam(true); });
  }
  if (lm.sttWant && lm.mic) lmSttStart();
  clearInterval(lm.timer);
  lm.timer = setInterval(() => { document.querySelectorAll('#lmClock').forEach(el => { el.textContent = lmClock(); }); }, 1000);
  render();
}

function lmSttStart() {
  const Rec = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Rec) return toast('이 브라우저는 받아쓰기를 지원하지 않아요 (Chrome·Edge 권장)');
  const rec = new Rec();
  rec.lang = 'ko-KR';
  rec.continuous = true;
  rec.interimResults = true;
  rec.onresult = e => {
    let interim = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i];
      if (r.isFinal) lmAddLine(r[0].transcript);
      else interim += r[0].transcript;
    }
    lm.interim = lm.mic ? interim : '';
    lmRefresh();
  };
  rec.onend = () => { if (lm.stt && lm.on && lm.rec === rec) setTimeout(() => { try { rec.start(); } catch (e) { /* 이미 켜짐 */ } }, 300); };
  rec.onerror = e => {
    if (e.error === 'not-allowed' || e.error === 'service-not-allowed') { toast('받아쓰기를 쓸 수 없어요. 직접 적어 주세요'); lmSttStop(); lm.sttWant = false; render(); }
  };
  lm.rec = rec;
  lm.stt = true;
  try { rec.start(); } catch (e) { /* 이미 켜짐 */ }
}

function lmSttStop() {
  lm.stt = false;
  const rec = lm.rec;
  lm.rec = null;
  lm.interim = '';
  try { rec?.stop(); } catch (e) { /* 무시 */ }
}

function lmStop() {
  lmSttStop();
  clearInterval(lm.timer);
  lm.meterStop?.();
  lm.meterStop = null;
  lm.stream?.getTracks().forEach(t => t.stop());
  Object.assign(lm, { on: false, stream: null, cam: false, mic: false, devices: false });
  document.getElementById('lmPill')?.remove();
}

function lmEnd() {
  if (lm.interim) lmAddLine(lm.interim, { typed: true });
  const lines = lm.lines.slice();
  const meta = { title: lm.title, startedAt: lm.startedAt, endedAt: Date.now() };
  lmStop();
  render();
  if (!lines.length) return toast('기록된 발언이 없어서 회의록을 만들지 않았어요');
  showMinutes(minutesFromLines(lines, meta));
}

// 회의실 화면의 '여기서 회의 시작': 온라인 방이면 팀원과 화상회의(진행 중이면 참여), 아니면 이 기기에서 바로 회의
function meetHereStart() {
  if (!guestMode && typeof cloudOn === 'function' && cloudOn() && typeof startCall === 'function') { // 체험 중에는 실제 팀에 회의를 만들지 않는다
    if (call.id) return toast('이미 회의에 참여 중이에요. 오른쪽 아래 회의 창을 보세요');
    const live = liveCalls()[0];
    return live ? joinCall(live.id, { cam: true, stt: true }) : startCall(`${fmtDate(Date.now(), false)} 회의`, { cam: true, stt: true });
  }
  if (lm.on) return document.querySelector('.lm-stage')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  lmStart('', { cam: true, stt: Boolean(window.SpeechRecognition || window.webkitSpeechRecognition), home: 'meeting' })
    .then(() => document.querySelector('.lm-stage')?.scrollIntoView({ behavior: 'smooth', block: 'center' }));
}

// 샘플 회의: 마이크 없이도 회의록이 어떻게 나오는지 바로 본다 (팀원 이름은 지금 방 사람들로)
function lmDemoLines() {
  const n = state.members.map(m => m.name);
  const pick = i => n[i % n.length];
  const t = Date.now() - 14 * 60000;
  const raw = [
    [0, '오늘은 다회용기 순환 서비스 기획 방향을 정해 볼게요'],
    [1, '설문 결과를 보니까 배달 포장재 쓰레기가 제일 큰 불만이었어요'],
    [2, '그럼 타깃은 1인 가구 대학생으로 하는 게 좋겠어요'],
    [3, '동의해요. 학교 앞 식당 다섯 곳이랑 먼저 시범 운영하면 어떨까요?'],
    [0, '좋아요. 타깃은 1인 가구 대학생으로 하기로 했어요'],
    [1, '반납함 위치는 어디에 둘까요?'],
    [2, '학생회관이랑 기숙사 앞 두 곳이 좋을 것 같아요'],
    [0, '반납함은 학생회관과 기숙사 앞 두 곳으로 확정할게요'],
    [3, '제가 식당 다섯 곳에 연락해 볼게요. 이번 주 금요일까지요'],
    [1, '저는 설문 결과를 정리해서 다음 주 월요일까지 공유할게요'],
    [2, '피그마로 반납 앱 화면 초안을 만들게요'],
    [0, `${pick(2)}님이 발표 자료도 같이 맡아 주세요`],
    [2, '네 알겠어요'],
    [3, '보증금을 얼마로 할지는 아직 못 정했죠?'],
    [0, '다음 회의는 목요일 저녁 7시에 해요'],
  ];
  return raw.map(([i, text], k) => {
    const m = state.members[i % state.members.length];
    return { memberId: m.id, name: m.name, text, at: t + k * 55000 };
  });
}

// ---------- 이벤트 ----------

if (typeof document !== 'undefined' && document.addEventListener) {
  document.addEventListener('click', e => {
    const min = e.target.closest?.('[data-min]');
    if (min) return minutesAct(min.dataset.min);
    const sp = e.target.closest?.('[data-lm-speaker]');
    if (sp) {
      lm.speaker = sp.dataset.lmSpeaker;
      document.querySelectorAll('.lm-sp').forEach(b => { const on = b.dataset.lmSpeaker === lm.speaker; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
      const face = document.querySelector('.lm-novideo');
      if (face) face.textContent = lmSpeaker()?.name?.slice(0, 1) || '🎙️';
      return;
    }
    const b = e.target.closest?.('[data-lm]');
    if (!b) return;
    const act = b.dataset.lm;
    if (act === 'demo') {
      const lines = lmDemoLines();
      return showMinutes(minutesFromLines(lines, { title: '샘플 · 기획 방향 회의', startedAt: lines[0].at, endedAt: lines.at(-1).at + 40000 }));
    }
    if (act === 'stt') {
      if (lm.stt) { lmSttStop(); lm.sttWant = false; } else if (lm.mic) { lm.sttWant = true; lmSttStart(); } else { lm.sttWant = true; return lmSetMic(true); }
      return render();
    }
    if (act === 'mic') return lmSetMic(!lm.mic);
    if (act === 'cam') return lmSetCam(!(lm.cam && lmHasVideo()));
    if (act === 'devices') { lm.devices = !lm.devices; return render(); }
    if (act === 'here') return meetHereStart();
    if (act === 'back') return go(lm.home === 'meeting' ? 'meeting' : 'calls');
    if (act === 'cancel') {
      uiConfirm('회의를 취소할까요?', '받아쓴 내용은 회의록 없이 지워져요.', { ok: '취소하기', danger: true }).then(yes => { if (yes) { lmStop(); render(); } });
      return;
    }
    if (act === 'end') return lmEnd();
    if (act === 'past') {
      // 온라인 방의 지난 회의 녹취로 회의록 만들기
      const id = b.dataset.call;
      const c = (state.calls || []).find(x => x.id === id);
      if (!c) return;
      Promise.resolve(typeof loadPastLines === 'function' ? loadPastLines(id) : null).then(() => {
        const lines = (typeof pastLines !== 'undefined' && pastLines.get(id)) || [];
        if (!lines.length) return toast('녹취된 발언이 없어서 회의록을 만들 수 없어요');
        showMinutes(minutesFromLines(lines, { title: c.title, startedAt: c.startedAt, endedAt: c.endedAt, attendees: c.attendees || [] }));
      });
    }
  });

  document.addEventListener('change', e => {
    const sel = e.target.closest?.('[data-lm-dev]');
    if (sel && sel.value) lmSwitchDevice(sel.dataset.lmDev, sel.value);
  });

  document.addEventListener('submit', e => {
    const form = e.target;
    if (form.id === 'lmStartForm') {
      e.preventDefault();
      const d = new FormData(form);
      lmStart(String(d.get('title') || '').trim(), { cam: d.get('cam') === 'on', stt: d.get('stt') === 'on' });
    } else if (form.id === 'lmLineForm') {
      e.preventDefault();
      const input = form.elements.text;
      lmAddLine(input.value, { typed: true });
      input.value = '';
      input.focus();
    }
  });
}
