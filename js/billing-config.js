// 결제 설정. 결제 서버 없이도 돈을 받을 수 있게 만든다. 셋 중 하나만 채워도 결제가 열린다:
//   1) checkout — 결제 링크(Stripe Payment Link·토스페이먼츠 결제링크 등). 있으면 '결제하기'가 새 창으로 연다.
//   2) bank — 계좌이체(무통장 입금). 한국 대학·학과는 카드보다 견적서 → 계좌이체로 사는 경우가 많다.
//      계좌가 있으면 앱이 '입금 안내'와 '견적서 PDF'를 만들어 준다 (결제 링크가 없어도 된다).
//   3) contactEmail — 둘 다 없으면 '문의하기'(파일럿 신청 메일)만 보인다.
// 라이선스 코드는 tools/license.mjs 로 만든다 (입금·결제 확인 뒤 메일로 보내면 교수자가 코드를 넣어 켠다).
const BILLING = {
  checkout: {
    class: '',   // 예: https://buy.stripe.com/xxxx  (수업 플랜 · 학기 결제)
    team: '',    // 예: https://buy.stripe.com/yyyy  (팀 플랜 · 월 결제)
  },
  bank: {
    name: '',      // 은행 이름 (예: 카카오뱅크)
    account: '',   // 계좌번호 (예: 3333-01-1234567)
    holder: '',    // 예금주
  },
  contactEmail: '',          // 파일럿·세금계산서·견적 문의를 받을 이메일 (비어 있으면 LEGAL.contactEmail을 쓴다)
  trialDays: 14,             // 교수자 보기·학기 리포트 무료 체험 기간
  pilotFree: true,           // 파일럿 기간: 요금표에 '파일럿 신청 시 한 학기 무료' 배지를 붙인다
  quoteValidDays: 30,        // 견적서 유효 기간
  prices: {
    class: { amount: 99000, unit: '수업 · 학기', note: '교수 1명 + 팀 수 무제한' },
    team: { amount: 9900, unit: '팀 · 월', note: '스타트업·동아리 팀 하나' },
  },
};
