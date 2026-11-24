// 요금제·체험·라이선스·학기 리포트 PDF. 돈을 내는 사람은 학생이 아니라 교수자(수업 플랜)와 팀(팀 플랜)이다.
// 서버 없이 동작한다: 플랜 상태는 이 브라우저(localStorage)에만 저장되고, 결제는 결제 링크(js/billing-config.js)로,
// 활성화는 라이선스 코드(tools/license.mjs)로 한다. 학생이 쓰는 기능은 모두 무료 그대로다.

const PLAN_KEY = 'brainroom:plan';
const PLANS = {
  free: { id: 'free', name: '학생 무료', tagline: '팀플을 하는 학생은 언제나 무료', price: 0, unit: '', note: '팀 하나 · 팀원 8명까지',
    features: ['활동 피드 · 마일스톤 · 산출물 · 기여도 (팀원 8명까지)', 'GitHub · Figma · Notion · Google 문서 · 카카오톡 연동', '회의 녹취 · 결정 기록 · 타임라인', '2.5D 팀 공간', '내 데이터 내려받기 · 계정 삭제'] },
  class: { id: 'class', name: '수업 플랜', tagline: '조별과제 분쟁을 줄이는 교수자용', days: 180,
    features: ['교수자 보기: 수업의 모든 팀을 한 화면에', '팀별 기록 횟수 · 결정 수 · 참여 편중 지표', '학기 리포트 PDF: 팀마다 근거가 붙은 1장 요약', '학생이 허락한 기록만 열람 (공유 범위 서버 강제)', '교수자 초대 링크 · 팀 제출 파일 비교'] },
  team: { id: 'team', name: '팀 플랜', tagline: '스타트업·동아리·사이드 프로젝트', days: 31,
    features: ['학생 무료의 모든 기능', '팀원 수 제한 없음', '학기 리포트 PDF를 팀 보고서로', 'AI 정리(회의 요약 · 키워드) 하루 한도 3배', '우선 지원'] },
};
const PLAN_FREE_MEMBERS = 8; // 학생 무료 팀의 팀원 수 (팀 플랜·수업 플랜은 제한 없음)
const PLAN_AI_MULTIPLIER = 3; // 유료 플랜의 AI 정리 하루 한도 배수 (worker/src/index.js dailyLimitFor와 같은 값)
const PLAN_CHECK_ALPHABET = /^BR-(CLASS|TEAM)-[A-Z2-9]{5}-\d{2}$/;

function planFmtWon(n) { return '₩' + Number(n).toLocaleString('ko-KR'); }
function planContact() { return (BILLING.contactEmail || (typeof LEGAL !== 'undefined' && LEGAL.contactEmail) || '').trim(); }

function planLoad() {
  try { return JSON.parse(localStorage.getItem(PLAN_KEY) || 'null') || {}; } catch { return {}; }
}
function planSave(p) { try { localStorage.setItem(PLAN_KEY, JSON.stringify(p)); } catch { /* 무시 */ } }

// 지금 이 브라우저의 플랜 상태. 체험은 교수자 보기를 처음 연 날부터 trialDays 동안.
function planStatus() {
  const p = planLoad();
  const now = Date.now();
  if (p.plan && p.expiresAt > now) return { plan: p.plan, source: 'license', expiresAt: p.expiresAt, daysLeft: Math.ceil((p.expiresAt - now) / 864e5) };
  if (p.trialStart) {
    const end = p.trialStart + BILLING.trialDays * 864e5;
    if (end > now) return { plan: 'class', source: 'trial', expiresAt: end, daysLeft: Math.ceil((end - now) / 864e5) };
    return { plan: 'free', source: 'expired', expiresAt: end, daysLeft: 0 };
  }
  return { plan: 'free', source: 'none', expiresAt: 0, daysLeft: 0 };
}

// 체험 시작(처음 교수자 기능을 쓰는 순간). 이미 시작했으면 그대로
function planStartTrial() {
  const p = planLoad();
  if (!p.trialStart && !p.plan) { p.trialStart = Date.now(); planSave(p); }
  return planStatus();
}

// 이 기능을 지금 쓸 수 있나. 수업 플랜 기능은 체험 중이거나 코드로 켠 경우, 팀 플랜 기능은 팀 코드로 켠 경우
function planAllows(need) {
  const s = planStatus();
  if (need === 'free') return true;
  if (s.plan === need) return true;
  if (need === 'class' && s.plan === 'team') return false;
  return false;
}

// 프록시(AI 정리·연동)에 보내는 라이선스 헤더: 코드로 켠 플랜이면 서버가 하루 한도를 3배로 준다
function planLicenseHeader() {
  const s = planStatus();
  const code = s.source === 'license' ? planLoad().code : '';
  return code ? { 'X-BR-License': code } : {};
}
// 팀원을 더 받을 수 있나 (학생 무료 팀은 8명까지). 초대 링크로 들어오는 학생은 막지 않고, 팀장이 직접 추가할 때만 묻는다
function planMemberRoom(ws = state) {
  if (!ws) return true;
  if (planAllows('team') || planAllows('class')) return true;
  return (ws.members || []).length < PLAN_FREE_MEMBERS;
}

// 라이선스 코드: 검사합만 확인한다 (서버 없음). tools/license.mjs와 같은 규칙.
// 메일에서 붙여넣은 그대로("코드: br-class ab3cd 17")도 받도록, 먼저 글자를 고른 뒤 검사한다
function planNormalizeCode(raw) {
  const up = String(raw || '').toUpperCase();
  const m = up.match(/BR[\s-]*(CLASS|TEAM)[\s-]*([A-Z0-9]{5})[\s-]*(\d{2})/);
  return m ? `BR-${m[1]}-${m[2]}-${m[3]}` : up.replace(/\s+/g, '');
}
// null이면 맞는 코드가 아니다. reason: 'format'(모양이 다름) | 'checksum'(글자 하나가 다름)
function planCodeCheck(code) {
  const c = planNormalizeCode(code);
  if (!PLAN_CHECK_ALPHABET.test(c)) return { reason: 'format', code: c };
  const base = c.slice(0, -3), sum = c.slice(-2);
  const want = String([...base].reduce((a, ch) => a + ch.charCodeAt(0), 0) % 97).padStart(2, '0');
  if (sum !== want) return { reason: 'checksum', code: c };
  return { code: c, plan: c.includes('-CLASS-') ? 'class' : 'team' };
}
function planCodeValid(code) { const r = planCodeCheck(code); return r.plan ? { code: r.code, plan: r.plan } : null; }

function planActivate(code) {
  const v = planCodeValid(code);
  if (!v) return null;
  const p = planLoad();
  const days = PLANS[v.plan].days;
  const from = p.plan === v.plan && p.expiresAt > Date.now() ? p.expiresAt : Date.now(); // 연장이면 남은 기간 뒤에 붙인다
  Object.assign(p, { plan: v.plan, code: v.code, activatedAt: Date.now(), expiresAt: from + days * 864e5 });
  planSave(p);
  return planStatus();
}

// ---------- 결제·문의 동선 ----------
function planCheckoutURL(plan) { return (BILLING.checkout[plan] || '').trim(); }
function planBank() { const b = BILLING.bank || {}; return b.account && b.holder ? { name: (b.name || '').trim(), account: b.account.trim(), holder: b.holder.trim() } : null; }
// 돈을 낼 수 있는 길이 하나라도 열려 있나 (결제 링크·계좌·연락처)
function planPayable(plan) { return !!(planCheckoutURL(plan) || planBank() || planContact()); }

function planMailto(plan, subjectExtra = '', bodyText = '') {
  const to = planContact();
  const subject = encodeURIComponent(`[BrainRoom] ${PLANS[plan].name} ${BILLING.pilotFree && plan === 'class' ? '파일럿 신청' : '결제 문의'}${subjectExtra}`);
  const body = encodeURIComponent(bodyText || (plan === 'class'
    ? '학교·학과:\n수업명과 학기:\n팀 수(대략):\n교수자 성함:\n연락처:\n\n(파일럿 기간에는 한 학기 무료로 열어 드려요. 결제 뒤에는 라이선스 코드를 보내 드립니다)'
    : '팀 이름:\n팀원 수:\n연락처:\n\n(결제 확인 뒤 라이선스 코드를 보내 드립니다)'));
  return to ? `mailto:${to}?subject=${subject}&body=${body}` : '';
}

// 주 단추의 글: 결제 링크가 있으면 결제, 파일럿 중이면 신청, 아니면 결제 방법
function planBuyLabel(plan) {
  if (planCheckoutURL(plan)) return '결제하기';
  if (plan === 'class' && BILLING.pilotFree) return '파일럿 신청하기';
  return planBank() ? '결제 방법 보기' : '문의하기';
}

// 결제 단추의 동작: 결제 링크 → 새 창. 파일럿 중인 수업 플랜 → 신청 폼. 그 외 → 결제 방법 창(계좌이체·견적서·문의)
function planBuy(plan) {
  const url = planCheckoutURL(plan);
  if (url) { window.open(url, '_blank', 'noopener'); return; }
  if (plan === 'class' && BILLING.pilotFree) { openPilotForm(plan); return; }
  openPayModal(plan);
}

// 입금자명 규칙: 입금 확인을 사람이 하므로, 메일과 입금 내역을 잇는 열쇠가 된다
function planDepositorHint(plan) { return plan === 'class' ? '학교명+성함 (예: 한국대김교수)' : '팀 이름'; }

// 결제 방법 창: 계좌이체(있으면) · 견적서 PDF · 문의. 결제 링크가 없을 때의 결제 허브
function openPayModal(plan, { qty = 1 } = {}) {
  const p = PLANS[plan], pr = BILLING.prices[plan], bank = planBank(), mail = planContact();
  const total = pr.amount * qty;
  openModal(`
    <div class="upgrade pay">
      <p class="eyebrow">${esc(p.name)} · 결제 방법</p>
      <h2>${planFmtWon(total)}<span class="pay-unit"> / ${esc(pr.unit)}${qty > 1 ? ` × ${qty}` : ''}</span></h2>
      <p class="muted">${plan === 'class' ? '학과 예산으로 사시면 견적서를 먼저 받으시고, 개인 결제는 계좌이체가 가장 빨라요.' : '팀 하나 기준 월 요금이에요. 입금 확인 뒤 코드를 보내 드려요.'} 코드를 넣으면 바로 켜집니다.</p>
      ${bank ? `
      <section class="pay-block">
        <h3>1 · 계좌이체</h3>
        <dl class="pay-bank">
          <div><dt>은행</dt><dd>${esc(bank.name || '—')}</dd></div>
          <div><dt>계좌번호</dt><dd><b id="payAccount">${esc(bank.account)}</b> <button class="btn sm" type="button" data-copy-text="${esc(bank.account)}">복사</button></dd></div>
          <div><dt>예금주</dt><dd>${esc(bank.holder)}</dd></div>
          <div><dt>입금액</dt><dd><b>${planFmtWon(total)}</b></dd></div>
          <div><dt>입금자명</dt><dd>${esc(planDepositorHint(plan))}</dd></div>
        </dl>
        <p class="muted sm">입금 뒤 아래 단추로 알려 주시면 영업일 1일 안에 라이선스 코드를 메일로 보내 드려요.</p>
        <div class="modal-actions upgrade-actions">
          <button class="btn primary" type="button" data-plan-paid="${plan}" data-qty="${qty}">입금했어요 · 코드 요청</button>
        </div>
      </section>` : ''}
      <section class="pay-block">
        <h3>${bank ? '2' : '1'} · 견적서 PDF</h3>
        <p class="muted sm">학과·학교 예산으로 결제하실 때 쓰는 견적서예요. 기관명과 수업명을 넣으면 PDF로 저장됩니다.${(typeof LEGAL !== 'undefined' && LEGAL.businessNumber) ? ' 세금계산서 발행 가능.' : ' 현금영수증 요청 가능.'}</p>
        <div class="modal-actions upgrade-actions">
          <button class="btn" type="button" data-plan-quote="${plan}">견적서 만들기</button>
        </div>
      </section>
      <section class="pay-block">
        <h3>${bank ? '3' : '2'} · 문의</h3>
        <p class="muted sm">${plan === 'class' ? '여러 수업·학과 단위 도입, 세금계산서, 파일럿은 메일로 주세요.' : '단체 할인·장기 결제는 메일로 주세요.'}</p>
        <div class="modal-actions upgrade-actions">
          ${mail ? `<a class="btn" href="${planMailto(plan)}">메일 보내기</a>` : '<span class="muted sm">운영자 연락처가 아직 없어요 (js/billing-config.js의 contactEmail)</span>'}
          <button class="btn" type="button" data-plan-code="${plan}">코드 입력</button>
          <button class="btn ghost" type="button" data-close>닫기</button>
        </div>
      </section>
    </div>`);
}

// '입금했어요' → 입금 정보가 채워진 메일. 연락처가 없으면 문구를 복사해 둔다
async function planNotifyPaid(plan, qty = 1) {
  const pr = BILLING.prices[plan];
  const name = await uiDialog({ title: '입금자명', message: `입금할 때 쓴 입금자명을 적어 주세요 (${planDepositorHint(plan)}). 입금 내역과 맞춰 보고 코드를 보내 드려요.`, input: { placeholder: planDepositorHint(plan), maxLength: 40 }, buttons: [{ label: '취소', value: null }, { label: '다음', value: 'ok', kind: 'primary' }] });
  if (!name) return;
  const body = `플랜: ${PLANS[plan].name} × ${qty}\n입금액: ${planFmtWon(pr.amount * qty)}\n입금자명: ${name}\n입금일: ${new Date().toLocaleDateString('ko-KR')}\n코드 받을 이메일: \n${plan === 'class' ? '학교·수업명: \n' : '팀 이름: \n'}\n(입금 확인 뒤 라이선스 코드를 이 메일로 보내 드려요)`;
  const mail = planMailto(plan, ' · 입금 확인 요청', body);
  try { localStorage.setItem(PLAN_KEY + ':paid', JSON.stringify({ plan, qty, name, at: Date.now() })); } catch { /* 무시 */ }
  if (mail) { location.href = mail; toast('메일 앱이 열려요. 코드를 받을 이메일을 적어 보내 주세요', { icon: '✉️' }); return; }
  try { await navigator.clipboard.writeText(body); toast('입금 확인 요청 문구를 복사했어요. 운영자에게 보내 주세요', { icon: '📋' }); }
  catch { toast('운영자 연락처가 아직 설정되지 않았어요', { kind: 'error' }); }
}

// 파일럿 신청 폼: 빈 메일 대신 채워진 메일. 보낸 사실은 이 브라우저에 남겨 '신청 완료'로 보여 준다
function pilotApplied() { try { return JSON.parse(localStorage.getItem(PLAN_KEY + ':pilot') || 'null'); } catch { return null; } }
function openPilotForm(plan = 'class') {
  const prev = pilotApplied() || {};
  const mail = planContact();
  openModal(`
    <form class="upgrade pilot" id="pilotForm" novalidate>
      <p class="eyebrow">${esc(PLANS[plan].name)} · 파일럿 신청</p>
      <h2>이번 학기 한 수업, 무료로 열어 드려요</h2>
      <p class="muted">학생은 무료, 교수님은 한 학기 동안 수업 플랜 전체를 쓰실 수 있어요. 아래 내용을 보내 주시면 영업일 1일 안에 라이선스 코드를 드립니다.</p>
      <div class="pilot-grid">
        <label>학교 · 학과<input name="org" required maxlength="80" value="${esc(prev.org || '')}" placeholder="한국대학교 경영학과"></label>
        <label>수업명 · 학기<input name="course" required maxlength="80" value="${esc(prev.course || '')}" placeholder="마케팅 원론 · 2026-2"></label>
        <label>팀 수 (대략)<input name="teams" type="number" min="1" max="200" value="${esc(prev.teams || '')}" placeholder="8"></label>
        <label>성함<input name="name" required maxlength="40" value="${esc(prev.name || '')}" placeholder="김교수"></label>
        <label class="pilot-wide">코드 받을 이메일<input name="email" type="email" required maxlength="120" value="${esc(prev.email || '')}" placeholder="prof@univ.ac.kr"></label>
      </div>
      <p class="muted sm">교수님이 직접 쓰지 않으셔도 돼요. 팀장 학생이 교수님 대신 신청해도 됩니다 (교수님 메일로 코드를 보내 드려요).</p>
      <div class="modal-actions upgrade-actions">
        <button class="btn primary" type="submit">${mail ? '신청 메일 보내기' : '신청 문구 복사'}</button>
        <button class="btn" type="button" data-plan-pay="${plan}">바로 결제할게요</button>
        <button class="btn ghost" type="button" data-close>닫기</button>
      </div>
    </form>`);
  const form = document.getElementById('pilotForm');
  form.onsubmit = async e => {
    e.preventDefault();
    if (!form.reportValidity()) return;
    const f = Object.fromEntries(new FormData(form).entries());
    const body = `학교·학과: ${f.org}\n수업명·학기: ${f.course}\n팀 수(대략): ${f.teams || '-'}\n교수자 성함: ${f.name}\n코드 받을 이메일: ${f.email}\n\n(파일럿 기간에는 한 학기 무료로 열어 드려요)`;
    try { localStorage.setItem(PLAN_KEY + ':pilot', JSON.stringify({ ...f, at: Date.now() })); } catch { /* 무시 */ }
    const href = planMailto(plan, '', body);
    closeModal();
    if (href) { location.href = href; toast('메일 앱이 열려요. 그대로 보내 주시면 돼요', { icon: '✉️' }); }
    else { try { await navigator.clipboard.writeText(body); toast('신청 문구를 복사했어요. 운영자에게 보내 주세요', { icon: '📋' }); } catch { toast('운영자 연락처가 아직 설정되지 않았어요', { kind: 'error' }); } }
    if (typeof render === 'function') render();
  };
  form.querySelector('input')?.focus();
}

// ---------- 견적서 PDF (학과 예산으로 살 때 필요한 서류) ----------
function quoteNo() { const d = new Date(); return `BR-Q-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}-${String(Math.floor(Math.random() * 9000) + 1000)}`; }

function quoteHTML(plan, { org = '', course = '', qty = 1 } = {}) {
  const p = PLANS[plan], pr = BILLING.prices[plan], bank = planBank();
  const legal = typeof LEGAL !== 'undefined' ? LEGAL : {};
  const total = pr.amount * qty;
  const today = new Date(), until = new Date(Date.now() + (BILLING.quoteValidDays || 30) * 864e5);
  const row = (k, v) => v ? `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>` : '';
  return `
    <header class="pr-head">
      <div><p class="pr-eyebrow">BRAINROOM · 견적서</p><h1>견적서</h1><p class="pr-sub">견적번호 ${quoteNo()} · 발행일 ${today.toLocaleDateString('ko-KR')} · 유효기간 ${until.toLocaleDateString('ko-KR')}까지</p></div>
      <div class="pr-kpis"><div><b>${planFmtWon(total)}</b><span>합계 (부가세 포함)</span></div></div>
    </header>
    <div class="pr-two pr-parties">
      <section><h2>수신</h2><dl class="pr-dl">${row('기관', org || '(기관명)')}${row('수업', course)}</dl></section>
      <section><h2>공급자</h2><dl class="pr-dl">${row('상호', legal.operator || 'BrainRoom')}${row('사업자등록번호', legal.businessNumber)}${row('주소', legal.address)}${row('연락처', planContact())}</dl></section>
    </div>
    <h2>품목</h2>
    <table class="pr-table"><thead><tr><th>품목</th><th>내용</th><th class="n">수량</th><th class="n">단가</th><th class="n">금액</th></tr></thead>
      <tbody><tr><td>BrainRoom ${esc(p.name)}</td><td>${esc(p.tagline)} · ${p.days}일 (${esc(pr.unit)}) · ${esc(pr.note)}</td><td class="n">${qty}</td><td class="n">${planFmtWon(pr.amount)}</td><td class="n">${planFmtWon(total)}</td></tr></tbody>
      <tfoot><tr><td colspan="4" class="n"><b>합계</b></td><td class="n"><b>${planFmtWon(total)}</b></td></tr></tfoot></table>
    <h2>포함 내용</h2>
    <ul class="pr-list">${p.features.map(f => `<li>${esc(f)}</li>`).join('')}</ul>
    <h2>결제·납품</h2>
    <ul class="pr-list">
      ${bank ? `<li>입금 계좌: ${esc(bank.name)} ${esc(bank.account)} (예금주 ${esc(bank.holder)}) · 입금자명은 ${esc(planDepositorHint(plan))}</li>` : '<li>결제 방법: 계좌이체 또는 결제 링크 (문의 시 안내)</li>'}
      <li>납품: 입금 확인 뒤 영업일 1일 안에 라이선스 코드를 이메일로 보내 드립니다. 코드를 BrainRoom 교수자 보기에 넣으면 ${p.days}일 동안 켜집니다.</li>
      <li>${legal.businessNumber ? '세금계산서 발행 가능 (사업자 정보를 알려 주세요).' : '현금영수증 발행 가능. 세금계산서가 필요하시면 문의해 주세요.'}</li>
      <li>학생 사용은 수량과 무관하게 무료입니다.</li>
    </ul>
    <footer class="pr-foot"><span>BrainRoom · ${today.toLocaleDateString('ko-KR')} 생성</span><span>${esc(legal.operator || '')}</span></footer>`;
}

// 기관명·수업명·수량을 물은 뒤 인쇄(PDF 저장)
async function promptQuote(plan = 'class') {
  const prev = pilotApplied() || {};
  const org = await uiDialog({ title: '견적서 · 수신 기관', message: '견적서 수신란에 들어갈 기관명이에요 (학교·학과 또는 회사).', input: { value: prev.org || '', placeholder: '한국대학교 경영학과', maxLength: 80 }, buttons: [{ label: '취소', value: null }, { label: '다음', value: 'ok', kind: 'primary' }] });
  if (org === null) return;
  const course = plan === 'class'
    ? await uiDialog({ title: '견적서 · 수업', message: '수업명과 학기 (비워도 돼요).', input: { value: prev.course || '', placeholder: '마케팅 원론 · 2026-2', maxLength: 80 }, buttons: [{ label: '취소', value: null }, { label: '다음', value: 'ok', kind: 'primary' }] })
    : '';
  if (course === null) return;
  const qtyRaw = await uiDialog({ title: '견적서 · 수량', message: plan === 'class' ? '수업 수 (교수 한 분이 여러 수업을 쓰면 수업마다 1).' : '팀 수.', input: { value: '1', placeholder: '1', maxLength: 3 }, buttons: [{ label: '취소', value: null }, { label: 'PDF 만들기', value: 'ok', kind: 'primary' }] });
  if (qtyRaw === null) return;
  const qty = Math.min(200, Math.max(1, parseInt(qtyRaw, 10) || 1));
  closeModal();
  printSheet(quoteHTML(plan, { org: String(org).trim(), course: String(course || '').trim(), qty }), 'quote');
  toast('인쇄 창에서 "PDF로 저장"을 고르면 견적서가 저장돼요', { icon: '📄' });
}

function planPriceHTML(plan) {
  if (plan === 'free') return `<div class="plan-price"><b>무료</b></div>`;
  const pr = BILLING.prices[plan];
  return `<div class="plan-price"><b>${planFmtWon(pr.amount)}</b><span>/ ${esc(pr.unit)}</span></div><p class="plan-note">${esc(pr.note)}</p>`;
}

function planCardHTML(id, { landing = false } = {}) {
  const p = PLANS[id];
  const s = planStatus();
  const mine = s.plan === id && s.source !== 'none' && s.source !== 'expired';
  const badge = id === 'class' && BILLING.pilotFree ? '<span class="plan-badge">파일럿: 한 학기 무료</span>' : id === 'class' ? '<span class="plan-badge">추천</span>' : '';
  const cta = id === 'free'
    ? (landing ? '<button class="lp-button dark" data-lp-scroll="lpStart">무료로 시작하기 <span aria-hidden="true">↗</span></button>' : '<button class="btn" data-go="workspace">워크스페이스로</button>')
    : `<button class="${landing ? 'lp-button dark' : 'btn primary'}" data-plan-buy="${id}">${planBuyLabel(id)} <span aria-hidden="true">↗</span></button>
       ${id === 'class' && BILLING.pilotFree && (planBank() || planCheckoutURL(id)) ? `<button class="${landing ? 'lp-button' : 'btn'}" data-plan-pay="${id}">바로 결제</button>` : ''}
       <button class="${landing ? 'lp-button' : 'btn'}" data-plan-code="${id}">코드 입력</button>`;
  return `
    <article class="plan-card plan-${id} ${mine ? 'is-mine' : ''}">
      <header><p class="lp-eyebrow">${esc(p.name)}</p>${badge}</header>
      <h3>${esc(p.tagline)}</h3>
      ${planPriceHTML(id)}
      <ul class="plan-features">${p.features.map(f => `<li>${esc(f)}</li>`).join('')}</ul>
      <div class="plan-cta">${cta}</div>
      ${mine ? `<p class="plan-mine">${s.source === 'trial' ? `체험 중 · ${s.daysLeft}일 남음` : `사용 중 · ${s.daysLeft}일 남음`}</p>` : ''}
    </article>`;
}

function pricingHTML({ landing = false } = {}) {
  return `<div class="plan-grid">${['free', 'class', 'team'].map(id => planCardHTML(id, { landing })).join('')}</div>
    <p class="plan-fine muted sm">학생 기능은 계속 무료예요. 수업 플랜은 교수자 한 분의 수업 단위로, 한 학기(180일) 동안 쓸 수 있어요. 결제 뒤 받은 라이선스 코드를 넣으면 바로 켜지고, 세금계산서·단체 구매는 문의해 주세요.</p>
    ${planFaqHTML()}`;
}

// 교수가 결제 전에 묻는 것들. 답이 없으면 학과 사무실에서 멈춘다
function planFaqHTML() {
  const bank = planBank();
  const qa = [
    ['학과 예산으로 살 수 있나요?', `네. "견적서 만들기"로 기관명·수업명이 들어간 견적서 PDF를 받으시고, ${bank ? '계좌이체' : '안내받은 계좌로 이체'}하시면 영업일 1일 안에 코드를 보내 드려요.${(typeof LEGAL !== 'undefined' && LEGAL.businessNumber) ? ' 세금계산서 발행 가능.' : ' 현금영수증 발행 가능.'}`],
    ['학생도 돈을 내나요?', '아니요. 학생이 쓰는 기능은 전부 무료예요. 수업 플랜은 교수자 보기와 학기 리포트 PDF 값이에요.'],
    ['점수를 매기나요?', '아니요. 기록 횟수·결정 수·참여 편중 같은 근거만 보여 드려요. 평가는 교수님이 하세요.'],
    ['학생 기록이 다 보이나요?', '학생이 "교수자까지"로 공유한 기록만 내용이 보여요. 나머지는 횟수만 셉니다. 서버 규칙으로 강제돼요.'],
    ['환불은요?', '코드를 넣기 전이면 전액 환불해 드려요. 넣은 뒤에는 남은 일수만큼 일할 계산해요.'],
  ];
  return `<details class="plan-faq"><summary>결제 전에 자주 묻는 것</summary><dl>${qa.map(([q, a]) => `<div><dt>${esc(q)}</dt><dd>${esc(a)}</dd></div>`).join('')}</dl></details>`;
}

// 앱 안의 요금 화면
function renderPricing() {
  const s = planStatus();
  app.innerHTML = `
  <section class="pricing-view">
    <div class="page-head">
      <div>
        <p class="eyebrow">PLANS · 요금</p>
        <h1>요금제</h1>
        <p class="muted">${s.source === 'trial' ? `수업 플랜 체험 중 · ${s.daysLeft}일 남음.` : s.source === 'license' ? `${PLANS[s.plan].name} 사용 중 · ${s.daysLeft}일 남음.` : s.source === 'expired' ? '수업 플랜 체험이 끝났어요. 코드를 넣거나 결제하면 이어서 쓸 수 있어요.' : '학생은 무료, 교수자와 팀은 필요한 만큼만.'}</p>
      </div>
    </div>
    ${pricingHTML()}
  </section>`;
}

// 결제·코드 입력 창 (유료 기능을 눌렀을 때)
function openUpgradeModal(plan, why = '') {
  const p = PLANS[plan];
  const s = planStatus();
  openModal(`
    <div class="upgrade">
      <p class="eyebrow">${esc(p.name)}</p>
      <h2>${why ? esc(why) : `${esc(p.name)}이 필요해요`}</h2>
      <p class="muted">${s.source === 'expired' ? `${BILLING.trialDays}일 체험이 끝났어요. ` : ''}${esc(p.tagline)}. ${plan === 'class' ? '교수자 한 분 기준 한 학기 요금이고, 학생은 계속 무료예요.' : '팀 하나 기준 월 요금이에요.'}</p>
      ${planPriceHTML(plan)}
      <ul class="plan-features">${p.features.slice(0, 4).map(f => `<li>${esc(f)}</li>`).join('')}</ul>
      <div class="modal-actions upgrade-actions">
        <button class="btn primary" data-plan-buy="${plan}">${planBuyLabel(plan)}</button>
        ${plan === 'class' && BILLING.pilotFree && (planBank() || planCheckoutURL(plan)) ? `<button class="btn" data-plan-pay="${plan}">바로 결제</button>` : ''}
        <button class="btn" data-plan-code="${plan}">라이선스 코드 입력</button>
        <button class="btn ghost" data-close>닫기</button>
      </div>
    </div>`);
}

async function promptLicenseCode(plan, preset = '') {
  const code = await uiDialog({ title: '라이선스 코드', message: '결제 확인 메일이나 파일럿 승인 메일에 적힌 코드를 넣어 주세요 (예: BR-CLASS-AB3CD-17). 메일에서 그대로 붙여넣어도 돼요.', input: { value: preset, placeholder: 'BR-CLASS-XXXXX-NN', maxLength: 60 }, buttons: [{ label: '취소', value: null }, { label: '적용', value: 'ok', kind: 'primary' }] });
  if (!code) return;
  const r = planCodeCheck(code);
  if (!r.plan) {
    // 왜 안 되는지 말해 주고, 적은 것을 지우지 않은 채 다시 물어본다
    const why = r.reason === 'format'
      ? '코드는 BR-CLASS-○○○○○-○○ 모양이에요 (가운데 다섯 글자 + 숫자 두 자리). 메일의 코드 줄을 통째로 붙여넣어 보세요.'
      : '모양은 맞는데 글자 하나가 달라요. 0(숫자)과 O(알파벳), 1과 I는 코드에 쓰지 않아요. 메일에서 다시 복사해 보세요.';
    const again = await uiDialog({ title: '코드가 맞지 않아요', message: why, buttons: [{ label: '닫기', value: null }, { label: '다시 입력', value: 'again', kind: 'primary' }] });
    if (again) return promptLicenseCode(plan, r.code);
    return;
  }
  const s = planActivate(r.code);
  closeModal();
  render();
  openActivatedModal(s);
}

// 켜진 뒤 첫 화면: 무엇이 언제까지 켜졌는지, 지금 할 수 있는 것, 그리고 '이 브라우저에만 저장된다'는 사실
function openActivatedModal(s) {
  const p = PLANS[s.plan];
  const until = new Date(s.expiresAt).toLocaleDateString('ko-KR', { year: 'numeric', month: 'long', day: 'numeric' });
  openModal(`
    <div class="upgrade activated">
      <div class="activated-mark" aria-hidden="true">🎉</div>
      <p class="eyebrow">${esc(p.name)} · 켜졌어요</p>
      <h2>${esc(p.name)}이 ${s.daysLeft}일 동안 켜졌어요</h2>
      <p class="muted">${until}까지. ${s.plan === 'class' ? '교수자 보기와 학기 리포트 PDF를 바로 쓸 수 있어요. 학생은 계속 무료예요.' : '학기 리포트 PDF와 AI 정리 한도 확대가 바로 열려요.'}</p>
      <ul class="plan-features">
        <li>코드는 <b>이 브라우저</b>에 저장돼요. 다른 컴퓨터나 브라우저에서는 같은 코드를 한 번 더 넣으세요 (메일을 지우지 마세요).</li>
        <li>만료 3주 전부터 화면 위에 알려 드려요. 연장 코드를 넣으면 남은 기간 뒤에 이어 붙어요.</li>
      </ul>
      <div class="modal-actions upgrade-actions">
        ${s.plan === 'class' ? '<button class="btn primary" type="button" data-go-prof>교수자 보기 열기</button>' : '<button class="btn primary" type="button" data-print-report>📄 리포트 PDF 저장</button>'}
        <button class="btn ghost" type="button" data-close>닫기</button>
      </div>
    </div>`);
}

// ---------- 학기 리포트 PDF (교수자·팀이 돈을 내는 이유) ----------
function reportTypeLabel(t) { return (typeof TYPE_META !== 'undefined' && TYPE_META[t]?.label) || t; }

function semesterReportHTML(ws) {
  const items = ws.items || [];
  const dates = items.map(i => i.createdAt).filter(Boolean).sort((a, b) => a - b);
  const period = dates.length ? `${fmtDate(dates[0], false)} ~ ${fmtDate(dates[dates.length - 1], false)}` : '기록 없음';
  const decisions = (ws.decisions || []).filter(d => (d.sourceIds || []).length);
  const total = items.length || 1;
  const rows = ws.members.map(m => {
    const c = memberCounts(ws, m.id);
    const share = Math.round(c.total / total * 100);
    const purposes = Object.entries(c.purposes).map(([k, n]) => `${(typeof PURPOSE_BY_ID !== 'undefined' && PURPOSE_BY_ID[k]?.label) || k} ${n}`).join(', ');
    return `<tr><td><i class="dot" style="--mc:${esc(m.color)}"></i>${esc(m.name)}</td><td class="n">${c.total}</td><td class="n">${c.byType.link || 0}</td><td class="n">${c.byType.memo || 0}</td><td class="n">${c.byType.idea || 0}</td><td class="n">${c.byType.ai || 0}</td><td class="n">${c.decisionRefs}</td><td class="n">${share}%</td><td>${esc(purposes || '—')}</td></tr>`;
  }).join('');
  const weeks = {};
  items.forEach(i => { const d = new Date(i.createdAt); const k = `${d.getMonth() + 1}/${d.getDate() - d.getDay()}`; weeks[k] = (weeks[k] || 0) + 1; });
  const weekMax = Math.max(1, ...Object.values(weeks));
  const weekBars = Object.entries(weeks).slice(-12).map(([k, n]) => `<div class="pr-bar" title="${k} · ${n}건"><i style="height:${Math.round(n / weekMax * 100)}%"></i><span>${k}</span></div>`).join('');
  const stats = teamStats(ws);
  return `
    <header class="pr-head">
      <div><p class="pr-eyebrow">BRAINROOM · 학기 리포트</p><h1>${esc(ws.teamName)}</h1><p class="pr-sub">${esc(ws.course || '수업명 없음')} · ${period} · 팀원 ${ws.members.length}명</p></div>
      <div class="pr-kpis"><div><b>${items.length}</b><span>기록</span></div><div><b>${decisions.length}</b><span>근거 있는 결정</span></div><div><b>${esc(stats.bias)}</b><span>참여 편중</span></div></div>
    </header>
    <p class="pr-note">점수가 아니라 남긴 기록의 횟수와 근거입니다. 학생이 '교수자까지'로 공유한 기록만 내용이 포함되고, 나머지는 횟수만 셉니다. 기여가 적다는 뜻이 아니라 BrainRoom에 담긴 기록이 적다는 뜻일 수 있습니다.</p>
    <h2>팀원별 기록</h2>
    <table class="pr-table"><thead><tr><th>팀원</th><th class="n">전체</th><th class="n">자료</th><th class="n">메모</th><th class="n">아이디어</th><th class="n">AI 대화</th><th class="n">결정 근거</th><th class="n">비중</th><th>AI 활용 목적</th></tr></thead><tbody>${rows}</tbody></table>
    <div class="pr-two">
      <section><h2>주별 활동</h2><div class="pr-bars">${weekBars || '<p class="pr-empty">기록 없음</p>'}</div></section>
      <section><h2>확정한 결정 (${decisions.length})</h2><ol class="pr-decisions">${decisions.slice(0, 12).map(d => {
        const src = (d.sourceIds || []).map(id => items.find(i => i.id === id)).filter(Boolean);
        return `<li><b>${esc(d.text)}</b><span>${fmtDate(d.createdAt, false)} · 근거 ${src.length}건${src[0] ? ` · ${esc(src[0].title)}${src.length > 1 ? ' 외' : ''}` : ''}</span></li>`;
      }).join('') || '<li class="pr-empty">근거가 있는 결정이 아직 없어요</li>'}</ol></section>
    </div>
    <footer class="pr-foot"><span>BrainRoom · ${new Date().toLocaleDateString('ko-KR')} 생성</span><span>${esc((typeof LEGAL !== 'undefined' && LEGAL.operator) || '')}</span></footer>`;
}

// 인쇄용 종이 한 장을 body에 붙이고 인쇄 대화상자를 연다 (PDF로 저장). 끝나면 치운다
function printSheet(html, kind = 'report') {
  let host = document.getElementById('printReport');
  if (!host) { host = document.createElement('section'); host.id = 'printReport'; host.setAttribute('aria-hidden', 'true'); document.body.appendChild(host); }
  host.dataset.kind = kind;
  host.innerHTML = html;
  document.documentElement.classList.add('printing-report');
  const done = () => { document.documentElement.classList.remove('printing-report'); host.remove(); removeEventListener('afterprint', done); };
  addEventListener('afterprint', done);
  setTimeout(() => window.print(), 50);
}

// 학기 리포트 PDF. 수업 플랜·체험 중에만
function printSemesterReport(ws = state) {
  if (!planAllows('class') && !planAllows('team')) { const prof = ws?.cloudProf || ws?.viewer === 'prof'; openUpgradeModal(prof ? 'class' : 'team', prof ? '학기 리포트 PDF는 수업 플랜 기능이에요' : '팀 보고서 PDF는 팀 플랜 기능이에요'); return false; }
  printSheet(semesterReportHTML(ws), 'report');
  return true;
}

// 체험 중 안내 띠: 남은 날수와 결제·코드 단추. 코드로 켠 경우에는 조용히 남은 날수만
// 교수가 처음 들어온 날의 환영 카드: 체험이 시작됐음을 알리고, 이 화면에서 할 일 세 가지와 '리포트를 바로 한 번 저장해 보기'를 권한다.
// 첫 결제는 "이걸 학기말에 받는다"는 감각에서 나온다. 닫으면 다시 보이지 않고, 체험 이틀째부터는 자동으로 사라진다.
function profWelcomeKey() { return PLAN_KEY + ':welcome'; }
function profWelcomeHTML({ teams = 0 } = {}) {
  const s = planStatus();
  if (s.source !== 'trial' || s.daysLeft < BILLING.trialDays - 1) return '';
  try { if (localStorage.getItem(profWelcomeKey())) return ''; } catch { /* 무시 */ }
  return `
    <aside class="prof-welcome" role="note" aria-label="교수자 보기 시작 안내">
      <button class="btn icon prof-nudge-x" type="button" data-welcome-dismiss aria-label="이 안내 닫기">✕</button>
      <p class="eyebrow">WELCOME · 교수자 보기 시작</p>
      <h2>환영합니다. ${BILLING.trialDays}일 체험이 오늘 시작됐어요</h2>
      <p class="muted">${teams ? `팀 ${teams}개가 이미 들어와 있어요. ` : '팀장이 보낸 교수자 초대 링크를 열면 그 팀이 여기에 생겨요. '}학생이 '교수자까지'로 공유한 기록만 보이고, 점수는 매기지 않아요. 체험이 끝나도 팀 기록은 그대로 남습니다.</p>
      <ol class="prof-welcome-steps">
        <li><b>팀 카드의 "자세히 보기"</b><span>기록 횟수 · 결정 수 · 참여 편중을 팀마다 확인해요.</span></li>
        <li><b>"학기 리포트 PDF"를 지금 한 번 저장해 보세요</b><span>학기말에 받는 1장 요약이 어떤 모습인지 미리 보여요.</span></li>
        <li><b>다른 수업 팀장에게 초대 링크를 부탁하세요</b><span>수업 플랜은 교수 한 분 기준이라, 팀 수는 제한이 없어요.</span></li>
      </ol>
      <div class="prof-nudge-actions">
        ${teams ? '<button class="btn primary sm" type="button" data-print-prof-report>📄 학기 리포트 PDF 미리 저장</button>' : '<a class="btn primary sm" href="assets/sample-report.pdf" target="_blank" rel="noopener">📄 리포트 샘플 보기</a>'}
        <button class="btn sm" type="button" data-plan-buy="class">${BILLING.pilotFree ? '한 학기 무료로 열기 (파일럿)' : planBuyLabel('class')}</button>
      </div>
    </aside>`;
}

function planBannerHTML(plan = 'class') {
  const s = planStatus();
  if (s.source === 'trial') return `<div class="plan-banner ${s.daysLeft <= 3 ? 'urgent' : ''}" role="status"><span><b>${esc(PLANS[plan].name)} 체험 중</b> · ${s.daysLeft}일 남음. ${s.daysLeft <= 3 ? '끝나면 교수자 보기와 리포트 PDF가 잠겨요 (팀 기록은 그대로 남아요).' : '결제하면 한 학기(180일) 동안 이어서 쓸 수 있어요.'}</span><span class="plan-banner-actions"><button class="btn sm primary" data-plan-buy="${plan}">${planBuyLabel(plan).replace('하기', '')}</button>${planBank() ? `<button class="btn sm" data-plan-quote="${plan}">견적서</button>` : ''}<button class="btn sm" data-plan-code="${plan}">코드 입력</button></span></div>`;
  if (s.source === 'license' && s.daysLeft <= 21) return `<div class="plan-banner" role="status"><span><b>${esc(PLANS[s.plan].name)}</b> · ${s.daysLeft}일 남음</span><span class="plan-banner-actions"><button class="btn sm" data-plan-code="${plan}">연장 코드 입력</button></span></div>`;
  return '';
}

// 유료 기능 벽 (교수자 보기). preview가 있으면 그 팀의 실제 리포트를 흐리게 뒤에 깔아 "결제하면 이게 열린다"를 보여 준다
function paywallHTML(plan, title, lead, { preview = null } = {}) {
  const s = planStatus();
  const stats = preview ? teamStats(preview) : null;
  return `
  <section class="setup paywall-wrap ${preview ? 'has-preview' : ''}">
    ${preview ? `<div class="paywall-preview" aria-hidden="true"><div class="report-paper">${semesterReportHTML(preview)}</div></div>` : ''}
    <div class="setup-card paywall">
      <p class="eyebrow">${esc(PLANS[plan].name)}</p>
      <h1>${esc(title)}</h1>
      <p class="lead">${esc(lead)}</p>
      ${s.source === 'expired' ? `<p class="paywall-expired"><b>${BILLING.trialDays}일 체험이 끝났어요.</b> ${preview ? `「${esc(preview.teamName)}」 팀의 기록 ${(preview.items || []).length}건과 결정 ${(preview.decisions || []).length}건은 그대로 있어요. ` : ''}코드를 넣거나 결제하면 바로 다시 열려요.</p>` : ''}
      ${stats ? `<ul class="paywall-locked"><li>📄 팀별 학기 리포트 PDF</li><li>📊 참여 편중 ${esc(stats.bias)} · 이번 주 기록 ${stats.weekItems}건</li><li>🎓 수업의 모든 팀 한 화면</li></ul>` : ''}
      ${planPriceHTML(plan)}
      <div class="plan-cta">
        <button class="btn primary" data-plan-buy="${plan}">${planBuyLabel(plan)}</button>
        ${plan === 'class' && BILLING.pilotFree && (planBank() || planCheckoutURL(plan)) ? `<button class="btn" data-plan-pay="${plan}">바로 결제</button>` : ''}
        <button class="btn" data-plan-code="${plan}">라이선스 코드 입력</button>
        <button class="btn ghost" data-go="pricing">요금제 보기</button>
      </div>
    </div>
  </section>`;
}

// ---------- 학생 쪽에서 교수를 끌어오는 넛지 ----------
// 팀이 보여 줄 만한 기록을 쌓은 순간(기록 5건 또는 근거 있는 결정 1건)에, 교수 초대를 한 번 권한다.
// 교수가 들어와야 체험이 시작되고, 체험이 있어야 결제가 있다. 닫으면 이 팀에서는 다시 보이지 않는다.
function profNudgeKey() { return `${PLAN_KEY}:nudge:${state?.id || state?.teamName || 'ws'}`; }
function profNudgeHTML() {
  if (!state || state.guestMode || state.cloudProf || state.viewer === 'prof') return '';
  const items = (state.items || []).length;
  const decisions = (state.decisions || []).filter(d => (d.sourceIds || []).length).length;
  if (items < 5 && decisions < 1) return '';
  try { if (localStorage.getItem(profNudgeKey())) return ''; } catch { /* 무시 */ }
  const online = typeof cloudOn === 'function' && cloudOn();
  return `
    <aside class="prof-nudge" role="note" aria-label="교수님 초대 안내">
      <button class="btn icon prof-nudge-x" type="button" data-nudge-dismiss aria-label="이 안내 닫기">✕</button>
      <p class="eyebrow">SHOW YOUR WORK · 교수님께</p>
      <h2>교수님께 보여 줄 준비가 됐어요</h2>
      <p class="muted">기록 ${items}건${decisions ? ` · 근거 있는 결정 ${decisions}건` : ''}. 교수자 초대 링크를 보내면 교수님이 기록 횟수와 결정 근거를 보고 평가에 쓸 수 있어요. 교수님께 보이는 건 '교수자까지'로 공유한 기록뿐이에요.</p>
      <div class="prof-nudge-actions">
        ${online
          ? '<button class="btn primary sm" type="button" data-nudge-invite>교수님께 보낼 문구 복사</button>'
          : '<button class="btn primary sm" type="button" data-cloud="new">온라인 방 만들고 초대하기</button>'}
        <a class="btn sm" href="assets/sample-report.pdf" target="_blank" rel="noopener">교수님이 받는 리포트 보기</a>
      </div>
    </aside>`;
}

// ---------- 학생 첫 사용 가이드 ----------
// 새 팀이 처음 5분 안에 "기록 → 연동 → 결정"까지 가도록 이끄는 가는 띠. 진행도는 저장하지 않고 지금 상태에서 계산한다.
// 기록이 5건 이상이거나 세 단계를 모두 마치면 사라지고, 닫으면 이 팀에서는 다시 보이지 않는다.
function firstStepsKey() { return `${PLAN_KEY}:firststeps:${state?.id || state?.teamName || 'ws'}`; }
function firstStepsHTML() {
  if (!state || state.guestMode || state.cloudProf || state.viewer === 'prof') return '';
  if ((state.items || []).length >= 5) return '';
  try { if (localStorage.getItem(firstStepsKey())) return ''; } catch { /* 무시 */ }
  const mine = (state.items || []).some(i => i.memberId === state.meId);
  const steps = [
    { done: mine, label: '내 방에 첫 기록 담기', go: 'room', member: state.meId },
    { done: (state.items || []).some(i => i.type === 'work'), label: 'GitHub·Figma·Notion 연결하기', go: 'integrations' },
    { done: (state.decisions || []).length > 0, label: '회의에서 정한 것 결정으로 남기기', go: 'decisions' },
  ];
  const n = steps.filter(x => x.done).length;
  if (n === steps.length) return '';
  const next = steps.findIndex(x => !x.done);
  return `
    <div class="first-steps" role="group" aria-label="첫 사용 가이드">
      <p class="first-steps-head"><b>첫 5분 가이드</b> · ${n}/${steps.length} 완료<button class="btn icon first-steps-x" type="button" data-firststeps-dismiss aria-label="가이드 닫기">✕</button></p>
      <ol class="first-steps-list">${steps.map((x, i) => `<li class="${x.done ? 'done' : i === next ? 'next' : ''}"><button type="button" data-go="${x.go}" ${x.member ? `data-member="${esc(x.member)}"` : ''} ${x.done ? 'aria-label="' + esc(x.label) + ' (완료)"' : ''}><span class="first-steps-dot" aria-hidden="true">${x.done ? '✓' : i + 1}</span>${esc(x.label)}</button></li>`).join('')}</ol>
    </div>`;
}

document.addEventListener('click', e => {
  const fsd = e.target.closest?.('[data-firststeps-dismiss]');
  if (fsd) { try { localStorage.setItem(firstStepsKey(), '1'); } catch { /* 무시 */ } fsd.closest('.first-steps')?.remove(); return; }
  const dismiss = e.target.closest?.('[data-nudge-dismiss]');
  if (dismiss) { try { localStorage.setItem(profNudgeKey(), '1'); } catch { /* 무시 */ } dismiss.closest('.prof-nudge')?.remove(); return; }
  if (e.target.closest?.('[data-nudge-invite]')) { if (typeof openInviteModal === 'function') openInviteModal(); return; }
  if (e.target.closest?.('[data-go-prof]')) { closeModal(); if (typeof setViewer === 'function' && state && !state.cloudProf) setViewer('prof'); else if (typeof go === 'function') go('prof'); return; }
  const wd = e.target.closest?.('[data-welcome-dismiss]');
  if (wd) { try { localStorage.setItem(profWelcomeKey(), '1'); } catch { /* 무시 */ } wd.closest('.prof-welcome')?.remove(); return; }
  const buy = e.target.closest?.('[data-plan-buy]');
  if (buy) { planBuy(buy.dataset.planBuy); return; }
  const code = e.target.closest?.('[data-plan-code]');
  if (code) { promptLicenseCode(code.dataset.planCode); return; }
  const pay = e.target.closest?.('[data-plan-pay]');
  if (pay) { openPayModal(pay.dataset.planPay); return; }
  const paid = e.target.closest?.('[data-plan-paid]');
  if (paid) { planNotifyPaid(paid.dataset.planPaid, +paid.dataset.qty || 1); return; }
  const quote = e.target.closest?.('[data-plan-quote]');
  if (quote) { promptQuote(quote.dataset.planQuote); return; }
  const copy = e.target.closest?.('[data-copy-text]');
  if (copy) { navigator.clipboard?.writeText(copy.dataset.copyText).then(() => toast('복사했어요'), () => toast('복사하지 못했어요', { kind: 'error' })); return; }
  if (e.target.closest?.('[data-print-report]')) { printSemesterReport(); return; }
  if (e.target.closest?.('[data-print-prof-report]')) { const all = typeof profTeams === 'function' ? profTeams() : []; const sel = all[typeof profSel === 'number' ? profSel : 0]; if (sel) printSemesterReport(sel.ws); return; }
  if (e.target.closest?.('#pricingBtn')) { closeModal?.(); go('pricing'); }
});
