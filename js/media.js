// 카메라·마이크: 권한 확인, 실패 원인별 안내, 회의 중 켜기·끄기, 기기 고르기, 소리 크기 표시.
// 한쪽(카메라)이 안 돼도 다른 쪽(마이크)은 쓰고, 둘 다 안 되면 듣기·글로 적기로라도 회의에 들어간다.

const MEDIA_EMBEDDED = typeof navigator !== 'undefined' && /\bClaude\/|Electron\//.test(navigator.userAgent || '');

async function mediaPermission(name) {
  try { return (await navigator.permissions.query({ name })).state; } catch (e) { return 'unknown'; }
}

const MEDIA_VIDEO = { width: { ideal: 1280 }, height: { ideal: 720 } };
const MEDIA_AUDIO = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };

// 카메라와 마이크를 따로 받아 한쪽 실패가 다른 쪽을 막지 않게 한다 → { stream, errors: { audio, video } }
async function getMedia({ audio = false, video = false, audioId = '', videoId = '' } = {}) {
  const stream = new MediaStream();
  const errors = {};
  if (!navigator.mediaDevices?.getUserMedia) {
    if (audio) errors.audio = 'Unsupported';
    if (video) errors.video = 'Unsupported';
    return { stream, errors };
  }
  const grab = async (kind, constraints) => {
    try {
      const s = await navigator.mediaDevices.getUserMedia({ [kind]: constraints });
      s.getTracks().forEach(t => stream.addTrack(t));
    } catch (e) {
      console.warn(`${kind} 장치를 쓰지 못했어요`, e);
      errors[kind] = e.name || 'Error';
    }
  };
  if (audio) await grab('audio', audioId ? { ...MEDIA_AUDIO, deviceId: { exact: audioId } } : MEDIA_AUDIO);
  if (video) await grab('video', videoId ? { ...MEDIA_VIDEO, deviceId: { exact: videoId } } : MEDIA_VIDEO);
  return { stream, errors };
}

function mediaWhy(name) {
  if (MEDIA_EMBEDDED) return '이 창이 막고 있어요';
  return {
    NotAllowedError: '권한이 꺼져 있어요', SecurityError: '권한이 꺼져 있어요',
    NotFoundError: '장치를 찾지 못했어요', OverconstrainedError: '고른 장치를 찾지 못했어요',
    NotReadableError: '다른 앱이 쓰는 중이에요', AbortError: '다른 앱이 쓰는 중이에요',
    Unsupported: '이 브라우저는 지원하지 않아요',
  }[name] || '켜지 못했어요';
}

// 토스트 한 줄 + '해결 방법' 단추
function mediaNotice(errors, retry) {
  const kinds = [errors.video && '카메라', errors.audio && '마이크'].filter(Boolean);
  if (!kinds.length) return;
  const name = errors.audio || errors.video;
  toast(`📷 ${kinds.join('·')}: ${mediaWhy(name)}. ${errors.audio ? '듣기와 글로 적기로 계속해요' : '마이크로 계속해요'}`, {
    action: { label: '해결 방법', fn: () => showMediaHelp(errors, retry) }, ms: 12000,
  });
}

let mediaRetry = null;
function showMediaHelp(errors = {}, retry = null) {
  mediaRetry = retry;
  const name = errors.audio || errors.video || 'NotAllowedError';
  const mac = /Mac/.test(navigator.platform || navigator.userAgent);
  const steps = MEDIA_EMBEDDED ? `
      <p><b>지금 보고 있는 창(앱 안 미리보기)은 카메라·마이크를 아예 쓸 수 없게 막혀 있어요.</b> 설정으로 풀리지 않아요.</p>
      <ol><li>아래 <b>주소 복사</b>를 눌러요</li><li><b>Chrome</b>(또는 Edge·Safari) 새 탭에 붙여넣어 열어요</li><li>"카메라·마이크 사용" 물음에 <b>허용</b>을 눌러요</li></ol>
      <div class="modal-actions" style="justify-content:flex-start"><button class="btn primary" data-media="copy">🔗 주소 복사</button></div>`
    : name === 'NotReadableError' || name === 'AbortError' ? `
      <p>Zoom·Google Meet·Teams·FaceTime·카메라 앱처럼 <b>카메라나 마이크를 쓰는 다른 프로그램</b>을 끄고 다시 시도해 주세요. 다른 브라우저 탭의 회의도 닫아 주세요.</p>`
    : name === 'NotFoundError' || name === 'OverconstrainedError' ? `
      <p>연결된 카메라·마이크를 찾지 못했어요. 이어폰·웹캠이 꽂혀 있는지 확인하고, 회의 화면의 <b>⚙ 기기</b>에서 다른 장치를 골라 보세요.</p>`
    : name === 'Unsupported' ? `
      <p>이 브라우저에서는 카메라·마이크를 쓸 수 없어요. <b>Chrome·Edge·Safari 최신 버전</b>에서 열어 주세요.</p>`
    : `
      <ol>
        <li>주소창 왼쪽 <b>🔒(사이트 정보)</b> → <b>카메라</b>·<b>마이크</b>를 <b>허용</b>으로 바꾸고 새로고침해요</li>
        <li>그래도 안 되면 ${mac
          ? '<b>시스템 설정 → 개인정보 보호 및 보안 → 카메라</b>(그리고 <b>마이크</b>)에서 쓰는 브라우저를 켜고, 브라우저를 껐다 켜요'
          : '<b>Windows 설정 → 개인 정보 → 카메라</b>(그리고 <b>마이크</b>)에서 "앱이 카메라에 접근 허용"과 쓰는 브라우저를 켜요'}</li>
        <li>회사·학교 컴퓨터는 관리자가 막아 두었을 수 있어요</li>
      </ol>`;
  openModal(`
    <h2>📷 카메라·마이크를 켜지 못했어요</h2>
    <p class="muted sm">${[errors.video && `카메라: ${mediaWhy(errors.video)}`, errors.audio && `마이크: ${mediaWhy(errors.audio)}`].filter(Boolean).join(' · ') || mediaWhy(name)}</p>
    ${steps}
    <p class="muted sm">카메라·마이크가 없어도 회의에는 들어가 있어요. 다른 사람 소리를 듣고, 할 말은 글로 적으면 회의록에 들어가요.</p>
    <div class="modal-actions">${retry ? '<button class="btn" data-media="retry">다시 시도</button>' : ''}<button class="btn primary" data-close>계속하기</button></div>`);
}

// 연결된 장치 목록 (권한을 받은 뒤에야 이름이 보인다)
async function mediaDeviceList() {
  try {
    const list = await navigator.mediaDevices.enumerateDevices();
    const name = (d, i, kind) => d.label || `${kind} ${i + 1}`;
    return {
      cams: list.filter(d => d.kind === 'videoinput').map((d, i) => ({ id: d.deviceId, name: name(d, i, '카메라') })),
      mics: list.filter(d => d.kind === 'audioinput').map((d, i) => ({ id: d.deviceId, name: name(d, i, '마이크') })),
    };
  } catch (e) { return { cams: [], mics: [] }; }
}

// 소리 크기 막대: 내 목소리가 들어가고 있는지 바로 보인다. 멈출 함수를 돌려준다
function mediaMeter(stream, el) {
  const track = stream?.getAudioTracks()[0];
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!track || !el || !Ctx) return () => {};
  let ctx;
  try { ctx = new Ctx(); } catch (e) { return () => {}; }
  const src = ctx.createMediaStreamSource(new MediaStream([track]));
  const an = ctx.createAnalyser();
  an.fftSize = 512;
  src.connect(an);
  const buf = new Uint8Array(an.fftSize);
  let raf = 0;
  const tick = () => {
    an.getByteTimeDomainData(buf);
    let peak = 0;
    for (const v of buf) peak = Math.max(peak, Math.abs(v - 128));
    const level = track.enabled ? Math.min(1, peak / 64) : 0;
    el.style.setProperty('--lv', level.toFixed(2));
    if (el.isConnected) raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
  return () => { cancelAnimationFrame(raf); try { ctx.close(); } catch (e) { /* 무시 */ } };
}

if (typeof document !== 'undefined' && document.addEventListener) {
  document.addEventListener('click', e => {
    const b = e.target.closest?.('[data-media]');
    if (!b) return;
    if (b.dataset.media === 'copy') {
      const url = location.href.split('#')[0];
      (navigator.clipboard?.writeText(url) || Promise.reject()).then(() => toast('🔗 주소를 복사했어요. Chrome에 붙여넣어 여세요'), () => toast(url));
    } else if (b.dataset.media === 'retry') {
      closeModal();
      mediaRetry?.();
    }
  });
}
