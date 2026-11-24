// 설치형 앱(PWA): 서비스 워커 등록과 '홈 화면에 추가' 안내.
// 시험 서버(127.0.0.1)에서는 등록하지 않는다 — 시험이 캐시된 파일을 볼 위험을 없애기 위해.
(function () {
  if (!('serviceWorker' in navigator)) return;
  if (location.protocol === 'file:' || location.hostname === '127.0.0.1') return;
  addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js', { scope: './' }).catch(() => { /* 설치형 기능만 꺼진다 */ });
  });
  // 브라우저가 설치를 제안할 수 있을 때 계정 메뉴에 '앱으로 설치' 단추를 보여 준다
  let deferred = null;
  addEventListener('beforeinstallprompt', e => {
    e.preventDefault();
    deferred = e;
    const btn = document.getElementById('installBtn');
    if (btn) btn.hidden = false;
  });
  document.addEventListener('click', async e => {
    if (!e.target.closest?.('#installBtn') || !deferred) return;
    deferred.prompt();
    const { outcome } = await deferred.userChoice;
    deferred = null;
    const btn = document.getElementById('installBtn');
    if (btn) btn.hidden = true;
    if (outcome === 'accepted' && typeof toast === 'function') toast('홈 화면에 BrainRoom이 설치됐어요', { icon: '📲' });
  });
})();
