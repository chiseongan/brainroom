// 서비스 워커: 설치형 앱(PWA)을 위한 최소 캐시. 항상 네트워크를 먼저 쓰고, 끊겼을 때만 마지막으로 받아 둔 파일을 보여 준다.
// 설치할 때 index.html이 가리키는 같은 출처의 파일(스크립트·스타일·아이콘)을 전부 받아 둔다 — 그래야 두 번째 방문부터 오프라인에서도 앱이 뜬다.
// Firebase·외부 API·CDN 글꼴은 건드리지 않는다. 캐시 이름을 바꾸면 옛 캐시는 지운다.
const CACHE = 'brainroom-shell-v2';
const CORE = ['./', './index.html', './css/style.css', './manifest.webmanifest'];

// index.html에서 같은 출처의 src/href를 뽑는다 (캐시 깨기용 ?v= 까지 그대로, 그래야 페이지가 요청하는 URL과 같다)
async function shellFiles() {
  try {
    const html = await (await fetch('./index.html', { cache: 'no-cache' })).text();
    const urls = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map(m => m[1]).filter(u => !/^(https?:|data:|#|mailto:)/.test(u) && !u.startsWith('legal/'));
    return [...new Set([...CORE, ...urls.map(u => './' + u.replace(/^\.?\//, ''))])];
  } catch { return CORE; }
}

self.addEventListener('install', e => {
  e.waitUntil((async () => {
    const c = await caches.open(CACHE);
    const files = await shellFiles();
    await Promise.allSettled(files.map(f => c.add(f))); // 하나가 실패해도 나머지는 받는다
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // 바깥 서비스는 그대로
  e.respondWith(
    fetch(req).then(res => {
      if (res.ok && (req.mode === 'navigate' || /\.(css|js|png|svg|webmanifest|html|pdf)$/.test(url.pathname))) {
        const copy = res.clone();
        caches.open(CACHE).then(c => c.put(req, copy)).catch(() => {});
      }
      return res;
    }).catch(async () => (await caches.match(req, { ignoreSearch: req.mode === 'navigate' })) || (req.mode === 'navigate' ? caches.match('./index.html') : Response.error()))
  );
});
