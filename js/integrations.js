// 외부 도구 연동: GitHub · Figma · Notion · Google 문서 · Discord (RQ-2, RQ-3, ONRQ-1, ONRQ-3)
// - 화면 맨 위 '연결 허브': 서비스마다 버튼 하나(계정으로 연결 → 대상 링크 붙여넣기). 토큰 붙여넣기는 '고급'으로 접어 둔다.
// - Discord는 브라우저가 직접 읽을 수 없어 프록시의 봇이 읽고, 내가 쓴 메시지만 돌려받는다 (worker/src/index.js).
// - 각자 본인 토큰으로 연결하고 '본인 작업만' 가져온다. (보안 규칙상 남의 이름으로는 기록을 만들 수 없다)
// - 세 서비스 모두 브라우저에서 공식 API를 바로 부를 수 있다(CORS 허용). 프록시(worker/)가 있으면 그쪽을 거쳐 한도·레이트리밋을 한곳에서 다룬다.
// - 카카오톡 단톡방은 API가 없어 내보낸 파일로 가져온다 (js/kakao.js). Google Meet 녹취는 js/meetimport.js.
// - 토큰은 이 브라우저(localStorage)에만 저장하고 팀·Firestore에는 올리지 않는다.
// - 무엇을 볼지(저장소·파일·페이지)는 방 공용 설정 state.links, 누구로 볼지(토큰·계정)는 각자 설정.
// 가져온 기록은 종류 'work'(🛠️ 작업 기록), id는 원본 기준이라 다시 가져와도 중복되지 않는다.

const INTEG_KEY = 'brainroom:integrations'; // { github: { token, login }, figma: { token, userId, handle }, notion: { token, userId, userName }, lastSync: { [방]: 시각 } }
const SYNC_EVERY_MS = 15 * 60 * 1000;      // LS-2: 새 활동은 15분 안에
const SYNC_DAYS = 30;                       // 최근 30일 작업만
const SOURCES = {
  github: { icon: '🐙', name: 'GitHub', decor: 'laptop' },
  figma: { icon: '🎨', name: 'Figma', decor: 'art' },
  notion: { icon: '📝', name: 'Notion', decor: 'papers' },
  gdocs: { icon: '📄', name: 'Google 문서', decor: 'books' },
  discord: { icon: '👾', name: 'Discord', decor: 'gamepad' },
};
const GDOCS_SCOPE = 'https://www.googleapis.com/auth/drive.readonly'; // 문서 수정 기록·댓글·본문 읽기 (쓰기 없음)

// 연동 정보는 계정별로 따로 둔다: 같은 브라우저에 다른 사람이 로그인해도 앞사람의 토큰을 쓸 수 없다. 샘플 체험은 보지 않는다.
function integKey() {
  if (guestMode) return `${INTEG_KEY}:guest`;
  return authUser?.uid ? `${INTEG_KEY}:${authUser.uid}` : INTEG_KEY;
}

function loadInteg() {
  try {
    const key = integKey();
    // 계정별로 나누기 전의 값은 먼저 로그인한 계정으로 옮기고 지운다
    if (authUser?.uid && !guestMode && localStorage.getItem(key) === null && localStorage.getItem(INTEG_KEY) !== null) {
      localStorage.setItem(key, localStorage.getItem(INTEG_KEY));
      localStorage.removeItem(INTEG_KEY);
    }
    return JSON.parse(localStorage.getItem(key)) || {};
  } catch (e) { return {}; }
}

// 로그아웃할 때 연결된 도구가 있으면 물어본다 (공용 PC에 토큰을 남기지 않게)
async function forgetIntegOnLogout() {
  const c = loadInteg();
  if (!c.github?.token && !c.figma?.token && !c.notion?.token && !c.discord?.token) return;
  const wipe = await uiConfirm('연동 토큰도 지울까요?', '이 브라우저에 내 GitHub·Figma·Notion·Discord 토큰이 남아 있어요. 공용 PC라면 지우세요. 다음에 다시 연결하면 돼요.', { ok: '토큰 지우기', cancel: '남겨 두기' });
  if (wipe) try { localStorage.removeItem(integKey()); } catch (e) { /* 무시 */ }
}

function saveInteg(next) {
  try { localStorage.setItem(integKey(), JSON.stringify(next)); } catch (e) { /* 무시 */ }
}

function syncKey() {
  return state?.teamId || 'local';
}

// ---------- 링크 해석 ----------

function parseRepo(text) {
  const m = (text || '').trim().match(/(?:github\.com\/)?([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:[/?#].*)?$/);
  return m ? `${m[1]}/${m[2]}` : '';
}

function parseFigmaKey(text) {
  const m = (text || '').match(/figma\.com\/(?:file|design|proto|board)\/([A-Za-z0-9]+)/);
  return m ? m[1] : /^[A-Za-z0-9]{15,}$/.test((text || '').trim()) ? text.trim() : '';
}

// Docs·Sheets·Slides·Drive 링크 → 파일 id
function parseGdocId(text) {
  const t = String(text || '').trim();
  const m = t.match(/docs\.google\.com\/(?:document|spreadsheets|presentation|forms)\/d\/([\w-]{10,})/) || t.match(/drive\.google\.com\/file\/d\/([\w-]{10,})/) || t.match(/drive\.google\.com\/open\?id=([\w-]{10,})/);
  return m ? m[1] : /^[\w-]{20,}$/.test(t) ? t : '';
}

function parseNotionId(text) {
  const hex = (text || '').replace(/-/g, '').match(/[0-9a-f]{32}(?=[^0-9a-f]*$|\?|#)/i)?.[0] || (text || '').replace(/-/g, '').match(/[0-9a-f]{32}/i)?.[0];
  return hex ? `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`.toLowerCase() : '';
}

// Discord 채널 링크(채널 우클릭 → 링크 복사) → "서버id/채널id"
function parseDiscordChannel(text) {
  const m = String(text || '').match(/discord(?:app)?\.com\/channels\/(\d{17,20})\/(\d{17,20})/);
  return m ? `${m[1]}/${m[2]}` : '';
}

// ---------- API ----------

class ApiError extends Error {
  constructor(source, status, detail) {
    super(`${SOURCES[source].name} ${status}${detail ? `: ${detail}` : ''}`);
    this.source = source;
    this.status = status;
  }
}

// 실모드에서 프록시가 이 소스를 중계할 수 있는지 (PROXY_URL + 로그인 + /v1/config.proxy[source])
async function proxyCovers(source) {
  if (guestMode || typeof proxyReady !== 'function' || !proxyReady()) return false;
  const cfg = typeof proxyConfig === 'function' ? await proxyConfig() : null;
  return Boolean(cfg && cfg.proxy && cfg.proxy[source]);
}

// 원 API URL을 Worker 프록시 경로로 바꿔 호출한다. 그 서비스의 토큰은 X-BR-Token으로만 보내고(무상태),
// Worker가 그 서비스 형식(Bearer·X-Figma-Token·Notion-Version)으로 바꿔 전달한다. Worker 인증은 Firebase ID 토큰.
// 조회용 POST(Notion 검색·데이터베이스 조회)는 JSON 본문을 그대로 넘긴다.
const API_BASES = { github: 'https://api.github.com/', figma: 'https://api.figma.com/', notion: 'https://api.notion.com/' };
async function apiGetViaProxy(source, url, token, init = {}) {
  const base = API_BASES[source];
  const path = url.startsWith(base) ? url.slice(base.length) : url.replace(/^https?:\/\/[^/]+\//, '');
  const idToken = await firebase.auth().currentUser.getIdToken();
  return fetch(`${PROXY_URL}/v1/proxy/${source}/${path}`, {
    method: init.method || 'GET',
    body: init.body,
    headers: { Authorization: `Bearer ${idToken}`, 'X-BR-Token': token || '', ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...(typeof planLicenseHeader === 'function' ? planLicenseHeader() : {}) },
  });
}

async function apiGet(source, url, token, init = {}) {
  const headers = {
    github: { Accept: 'application/vnd.github+json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    figma: String(token).startsWith('Bearer ') ? { Authorization: token } : { 'X-Figma-Token': token }, // OAuth 토큰은 'Bearer …'로 보관
    notion: { Authorization: `Bearer ${token}`, 'Notion-Version': '2022-06-28', 'Content-Type': 'application/json' },
    gdocs: { Authorization: `Bearer ${token}` },
  }[source];
  // 샘플 체험에서는 밖으로 나가지 않고 가상 응답을 쓴다 (js/sampleapi.js).
  // 실모드에서 프록시가 이 소스를 중계하면 레이트리밋·사용량 한도를 위해 프록시를 타고,
  // 없으면 직접 호출한다 (세 서비스 모두 CORS가 열려 있어 프록시 없이도 동작).
  const res = guestMode && typeof sampleFetch === 'function' ? await sampleFetch(url, init)
    : await proxyCovers(source) ? await apiGetViaProxy(source, url, token, init)
    : await fetch(url, { ...init, headers });
  if (!res.ok) {
    let detail = '';
    try { detail = (await res.json()).message || ''; } catch (e) { /* 무시 */ }
    throw new ApiError(source, res.status, detail);
  }
  return init.as === 'text' ? res.text() : res.json();
}

const gh = (path, token) => apiGet('github', `https://api.github.com${path}`, token);
const fg = (path, token) => apiGet('figma', `https://api.figma.com/v1${path}`, token);
const gd = (path, token, init) => apiGet('gdocs', `https://www.googleapis.com/drive/v3${path}`, token, init);
const nt = (path, token, body) => apiGet('notion', `https://api.notion.com/v1${path}`, token, body ? { method: 'POST', body: JSON.stringify(body) } : {});

// ---------- 기록 만들기 ----------

// 하루 단위 묶음은 사용자 현지 날짜로 (UTC로 자르면 한국 시간 오전 9시 전 작업이 전날로 묶인다)
const dayKey = ts => {
  const d = new Date(ts);
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
};

// 작업 기록의 핵심 키워드: 안내 문구·커밋 머리말 같은 군더더기를 뺀 '핵심 글'에서 뽑는다
const WORK_NOISE = new Set(['feat', 'fix', 'chore', 'refactor', 'style', 'docs', 'test', 'merge', 'pull', 'request', 'branch',
  'add', 'added', 'update', 'updated', 'remove', 'removed', 'change', 'changed', 'commit', 'main', 'master', 'wip',
  '수정', '추가', '변경', '삭제', '업데이트', '반영', '작업', '버전', '댓글', '페이지', '자동', '저장',
  // Figma 컴포넌트 이름에 흔한 UI 용어
  'button', 'primary', 'secondary', 'default', 'hover', 'pressed', 'disabled', 'container', 'wrapper', 'variant', 'property', 'size', 'large', 'small', 'medium']);

function coreKeywords(text, n = 6) {
  const clean = String(text || '')
    .replace(/^\s*co-authored-by:.*$/gim, '')
    .replace(/^\s*(feat|fix|chore|refactor|style|docs|test|perf|build|ci)(\([^)]*\))?!?:\s*/gim, '')
    .replace(/🤖.*$/gm, '');
  // 영어 머리말(fix 등)도 물품(공구함)과 이어지게 머리말 단어 자체는 남겨서 한 번 센다
  const prefix = (String(text || '').match(/^\s*(fix|docs|test)\b/i) || [])[1];
  // 댓글은 말투가 섞여서 "~해요", "~했어요" 같은 말끝은 뺀다
  const kws = extractKeywords(clean, 20).filter(k => !WORK_NOISE.has(k) && !/(요|니다|습니다|죠|네|해서|하고)$/.test(k));
  return [...new Set([...(prefix ? [prefix.toLowerCase()] : []), ...kws])].slice(0, n);
}

// 저장된 키워드가 없으면(이 기능 전에 가져온 작업) 제목에서 다시 뽑는다
function workKeywords(item) {
  return item.work?.keywords || coreKeywords(item.title);
}

// 같은 id가 있으면(내 것일 때만) 내용을 고치고, 없으면 새로 담는다. 바뀐 게 있으면 true
// core: 키워드를 뽑을 핵심 글 (커밋 메시지, 파일·버전 이름, 페이지 제목, 댓글)
const WORK_DISMISSED_KEY = 'brainroom:work-dismissed';

function dismissedWork() {
  try { return new Set(JSON.parse(localStorage.getItem(WORK_DISMISSED_KEY)) || []); } catch (e) { return new Set(); }
}

// 사용자가 지운 작업 기록 id (이 브라우저에서 가져오는 사람 본인만 다시 가져오므로 여기 기억하면 된다)
function rememberDismissedWork(id) {
  const ids = [...dismissedWork(), id].slice(-1000);
  try { localStorage.setItem(WORK_DISMISSED_KEY, JSON.stringify(ids)); } catch (e) { /* 무시 */ }
}

function upsertWork({ core, coreN = 6, ...item }) {
  if (dismissedWork().has(item.id)) return false; // 지운 작업은 다시 가져오지 않는다
  item.work = { ...item.work, keywords: coreKeywords(maskPII(core ?? item.title), coreN) };
  const ex = itemById(item.id);
  if (ex) {
    if (ex.memberId !== state.meId || ex._stub) return false;
    if (ex.title === item.title && ex.content === item.content && ex.createdAt === item.createdAt) return false;
    Object.assign(ex, { title: item.title, content: item.content, createdAt: item.createdAt, url: item.url, work: item.work });
    analyze(ex);
    ex.keywords = item.work.keywords;
    return true;
  }
  const fresh = analyze({ visibility: 'team', table: null, votes: [], memberId: state.meId, ...item, title: maskPII(item.title), content: maskPII(item.content) });
  fresh.keywords = item.work.keywords; // 안내 문구가 아니라 작업 내용의 핵심 키워드
  state.items.push(fresh);
  return true;
}

// 하루 단위로 묶는 기록의 id에는 '누구'도 넣는다: 같은 날 같은 파일에 두 사람이 댓글을 달면 팀 DB에서 id가 겹치기 때문
const whoKey = who => String(who || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 12) || 'me';

const AI_TRAILER = /co-authored-by:[^\n]*(claude|copilot|chatgpt|openai|gemini|anthropic|cursor|codex)|generated with \[?(claude|copilot|chatgpt|cursor|codex)/i;

async function syncGithub(conf, repo, since) {
  if (!conf.login) return 0;
  let n = 0;
  const commits = await gh(`/repos/${repo}/commits?author=${encodeURIComponent(conf.login)}&since=${new Date(since).toISOString()}&per_page=100`, conf.token);
  for (const c of commits) {
    const [first, ...rest] = c.commit.message.split('\n');
    const ai = AI_TRAILER.test(c.commit.message);
    if (upsertWork({
      id: `gh_${c.sha.slice(0, 16)}`, type: 'work', title: first.slice(0, 80) || '(메시지 없음)', core: c.commit.message,
      content: `커밋 · ${repo}${ai ? ' · 🤖 AI와 함께 작성' : ''}\n${rest.join('\n').replace(/^\s*co-authored-by:.*$/gim, '').trim().slice(0, 400)}`.trim(),
      url: c.html_url, createdAt: Date.parse(c.commit.author.date),
      work: { source: 'github', kind: 'commit', repo, ai },
    })) n++;
  }
  const pulls = await gh(`/repos/${repo}/pulls?state=all&sort=created&direction=desc&per_page=50`, conf.token);
  for (const p of pulls) {
    if (p.user?.login?.toLowerCase() !== conf.login.toLowerCase() || Date.parse(p.created_at) < since) continue;
    if (upsertWork({
      id: `ghpr_${repo.replace('/', '_')}_${p.number}`, type: 'work', title: `PR #${p.number} ${p.title}`.slice(0, 80), core: `${p.title}\n${p.body || ''}`,
      content: `풀 리퀘스트 · ${repo} · ${p.merged_at ? '병합됨' : p.state === 'open' ? '열림' : '닫힘'}`,
      url: p.html_url, createdAt: Date.parse(p.created_at), work: { source: 'github', kind: 'pr', repo },
    })) n++;
  }
  // 이슈: 내가 연 것 (이슈 목록에는 PR도 섞여 오므로 PR은 위에서만 센다)
  const issues = await gh(`/repos/${repo}/issues?creator=${encodeURIComponent(conf.login)}&state=all&since=${new Date(since).toISOString()}&per_page=50`, conf.token);
  for (const i of issues) {
    if (i.pull_request || Date.parse(i.created_at) < since) continue;
    if (upsertWork({
      id: `ghis_${repo.replace('/', '_')}_${i.number}`, type: 'work', title: `이슈 #${i.number} ${i.title}`.slice(0, 80), core: `${i.title}\n${i.body || ''}`,
      content: `이슈 · ${repo} · ${i.state === 'open' ? '열림' : '닫힘'}${i.comments ? ` · 댓글 ${i.comments}개` : ''}\n${(i.body || '').trim().slice(0, 300)}`.trim(),
      url: i.html_url, createdAt: Date.parse(i.created_at), work: { source: 'github', kind: 'issue', repo },
    })) n++;
  }
  // 이슈 댓글: 저장소 전체 댓글 중 내 것만, 하루 단위로 묶는다 (코드 리뷰·논의 참여 기록)
  const comments = await gh(`/repos/${repo}/issues/comments?since=${new Date(since).toISOString()}&per_page=100`, conf.token);
  const byDay = new Map();
  for (const c of comments) {
    if (c.user?.login?.toLowerCase() !== conf.login.toLowerCase() || Date.parse(c.created_at) < since) continue;
    const d = dayKey(Date.parse(c.created_at));
    const g = byDay.get(d) || { at: 0, msgs: [], url: c.html_url, issues: new Set() };
    g.at = Math.max(g.at, Date.parse(c.created_at));
    g.msgs.push(c.body || '');
    g.issues.add((c.issue_url || '').split('/').pop());
    byDay.set(d, g);
  }
  for (const [d, g] of byDay) {
    if (upsertWork({
      id: `ghic_${repo.replace('/', '_')}_${whoKey(conf.login)}_${d}`, type: 'work', title: `이슈 댓글 ${g.msgs.length}개 · ${repo.split('/')[1]}`.slice(0, 80), core: g.msgs.join('\n'),
      content: `GitHub 이슈 댓글 · #${[...g.issues].filter(Boolean).join(', #')}\n${g.msgs.map(m => `- ${m.replace(/\s+/g, ' ').trim().slice(0, 160)}`).join('\n').slice(0, 500)}`,
      url: g.url, createdAt: g.at, work: { source: 'github', kind: 'issue_comment', repo, count: g.msgs.length },
    })) n++;
  }
  return n;
}

async function syncFigma(conf, keys, since) {
  if (!conf.userId) return 0;
  let n = 0;
  for (const key of keys) {
    const [file, versions, comments] = await Promise.all([
      fg(`/files/${key}?depth=1`, conf.token), fg(`/files/${key}/versions`, conf.token), fg(`/files/${key}/comments`, conf.token),
    ]);
    const url = `https://www.figma.com/design/${key}`;
    // 자동 저장이 많아서 하루 단위로 묶는다 (내가 만든 버전이 있을 때만 디자인 내용을 읽는다)
    const byDay = new Map();
    (versions.versions || []).filter(v => v.user?.id === conf.userId && Date.parse(v.created_at) >= since).forEach(v => {
      const d = dayKey(Date.parse(v.created_at));
      const g = byDay.get(d) || { at: 0, count: 0, labels: [] };
      g.count++;
      g.at = Math.max(g.at, Date.parse(v.created_at));
      if (v.label) g.labels.push(v.label);
      byDay.set(d, g);
    });
    const designText = byDay.size ? await figmaDesignText(key, conf.token, file.version).catch(e => { console.error(e); return ''; }) : '';
    for (const [d, g] of byDay) {
      if (upsertWork({
        id: `fg_${key}_${d}`, type: 'work', title: `${file.name} 디자인 작업`.slice(0, 80),
        core: `${file.name} design ${g.labels.join(' ')}\n${designText}`, coreN: 8,
        content: `Figma · 버전 ${g.count}개${g.labels.length ? ` · ${g.labels.join(', ')}` : ''}`,
        url, createdAt: g.at, work: { source: 'figma', kind: 'version', file: key, count: g.count },
      })) n++;
    }
    const cByDay = new Map();
    (comments.comments || []).filter(c => c.user?.id === conf.userId && Date.parse(c.created_at) >= since).forEach(c => {
      const d = dayKey(Date.parse(c.created_at));
      const g = cByDay.get(d) || { at: 0, msgs: [] };
      g.at = Math.max(g.at, Date.parse(c.created_at));
      g.msgs.push(c.message);
      cByDay.set(d, g);
    });
    for (const [d, g] of cByDay) {
      if (upsertWork({
        id: `fgc_${key}_${whoKey(conf.userId)}_${d}`, type: 'work', title: `${file.name} 댓글 ${g.msgs.length}개`.slice(0, 80), core: `${file.name}\n${g.msgs.join('\n')}`,
        content: `Figma 댓글\n${g.msgs.map(m => `- ${m}`).join('\n').slice(0, 500)}`,
        url, createdAt: g.at, work: { source: 'figma', kind: 'comment', file: key },
      })) n++;
    }
  }
  return n;
}

// Figma 디자인 속 화면(프레임)·컴포넌트·페이지 이름과 글자 → 키워드용 핵심 글
// 파일 전체를 읽으므로 무겁다 → 파일 버전이 바뀌었을 때만 다시 읽고 이 브라우저에 보관한다
const FIGMA_TEXT_KEY = 'brainroom:figma-text';
const FIGMA_DEFAULT_NAME = /^(frame|group|rectangle|ellipse|vector|line|polygon|star|text|image|component|instance|section|union|subtract|intersect|exclude|layer|slice|arrow|page|copy|untitled|프레임|그룹|사각형|타원|벡터|텍스트|이미지|컴포넌트|섹션|페이지)(\s*\d+)*(\s*copy)?$/i;
const FIGMA_NAMED_TYPES = new Set(['CANVAS', 'FRAME', 'COMPONENT', 'COMPONENT_SET', 'SECTION']);

function figmaTextFromDocument(doc) {
  const names = [];
  const texts = [];
  const walk = n => {
    if (!n) return;
    if (n.type === 'TEXT' && n.characters) texts.push(n.characters);
    else if (FIGMA_NAMED_TYPES.has(n.type) && n.name && !FIGMA_DEFAULT_NAME.test(n.name.trim())) names.push(n.name);
    (n.children || []).forEach(walk);
  };
  walk(doc);
  // 화면 이름은 핵심이라 두 번 넣어 가중치를 준다
  return [...names, ...names, ...texts].join('\n').slice(0, 8000);
}

// 첫 페이지의 맨 위 화면(프레임) id 몇 개
function figmaTopFrames(doc, n) {
  const page = (doc?.children || [])[0];
  return (page?.children || []).filter(c => c.type === 'FRAME').slice(0, n).map(c => c.id);
}

async function figmaDesignText(key, token, version) {
  let cache = {};
  try { cache = JSON.parse(localStorage.getItem(FIGMA_TEXT_KEY)) || {}; } catch (e) { /* 무시 */ }
  if (version && cache[key]?.version === version) return cache[key].text;
  const file = await fg(`/files/${key}`, token);
  let text = figmaTextFromDocument(file.document);
  // 프록시가 있으면 첫 화면 몇 장을 그림으로 뽑아 AI가 주제 키워드를 본다 (글자 없는 화면 보완)
  const frames = figmaTopFrames(file.document, 3);
  if (frames.length && await aiFeature('vision')) {
    try {
      const imgs = await fg(`/images/${key}?ids=${encodeURIComponent(frames.join(','))}&format=png&scale=0.5`, token);
      const seen = await aiVision(Object.values(imgs.images || {}).filter(Boolean));
      if (seen?.length) text = `${seen.join('\n')}\n${seen.join('\n')}\n${text}`; // 그림에서 본 주제도 화면 이름만큼 무게를 준다
    } catch (e) { console.warn('Figma 화면 그림을 읽지 못했어요', e); }
  }
  cache[key] = { version: file.version || version, text, at: Date.now() };
  const keep = Object.entries(cache).sort((a, b) => b[1].at - a[1].at).slice(0, 20);
  if (!guestMode) try { localStorage.setItem(FIGMA_TEXT_KEY, JSON.stringify(Object.fromEntries(keep))); } catch (e) { /* 무시 */ }
  return text;
}

function notionTitle(page) {
  const prop = Object.values(page.properties || {}).find(p => p.type === 'title');
  return prop?.title?.map(t => t.plain_text).join('') || '제목 없음';
}

const notionId = id => String(id || '').replace(/-/g, '').toLowerCase();

// 통합에 공유된 페이지를 마지막 수정 시각 순으로 찾는다 (하위 페이지도 다 나온다). since보다 오래된 것이 나오면 멈춘다
async function notionSearch(token, since, maxPages = 3) {
  const out = [];
  let cursor;
  for (let i = 0; i < maxPages; i++) {
    const res = await nt('/search', token, {
      filter: { property: 'object', value: 'page' }, sort: { direction: 'descending', timestamp: 'last_edited_time' }, page_size: 100,
      ...(cursor ? { start_cursor: cursor } : {}),
    });
    let stale = false;
    for (const p of res.results || []) {
      if (Date.parse(p.last_edited_time) < since) { stale = true; break; }
      out.push(p);
    }
    if (stale || !res.has_more || !res.next_cursor) break;
    cursor = res.next_cursor;
  }
  return out;
}

// 페이지 본문 글자 (문단·제목·목록·할 일·인용 등의 글) → 키워드용. 수정 시각이 같으면 이 브라우저의 캐시를 쓴다
const NOTION_TEXT_KEY = 'brainroom:notion-text';
function notionBlockText(block) {
  const body = block?.[block.type];
  const rich = body?.rich_text || body?.title || [];
  return Array.isArray(rich) ? rich.map(r => r.plain_text).join('') : '';
}

async function notionPageText(page, token) {
  let cache = {};
  try { cache = JSON.parse(localStorage.getItem(NOTION_TEXT_KEY)) || {}; } catch (e) { /* 무시 */ }
  const key = notionId(page.id);
  if (cache[key]?.edited === page.last_edited_time) return cache[key].text;
  let text = '';
  try {
    const res = await nt(`/blocks/${page.id}/children?page_size=100`, token);
    text = (res.results || []).map(notionBlockText).filter(Boolean).join('\n').slice(0, 3000);
  } catch (e) {
    console.warn('Notion 본문을 읽지 못했어요', e);
    return '';
  }
  cache[key] = { edited: page.last_edited_time, text, at: Date.now() };
  const keep = Object.entries(cache).sort((a, b) => b[1].at - a[1].at).slice(0, 60);
  if (!guestMode) try { localStorage.setItem(NOTION_TEXT_KEY, JSON.stringify(Object.fromEntries(keep))); } catch (e) { /* 무시 */ }
  return text;
}

// 방에 연결한 페이지·DB 아래에 있는지: 부모를 따라 올라간다 (한 번 본 조상은 기억, 조회는 sync마다 40번까지)
function notionAncestry(token, linked) {
  const known = new Map(); // id → 연결한 것 아래인가
  let lookups = 0;
  const parentOf = par => {
    const t = par?.type;
    const id = par?.page_id || par?.database_id || par?.block_id || par?.data_source_id;
    return t && t !== 'workspace' && id ? { type: t, id } : null;
  };
  const fetchParent = async ({ type, id }) => {
    if (lookups >= 40) return null;
    lookups++;
    const path = type === 'page_id' ? `/pages/${id}` : type === 'database_id' || type === 'data_source_id' ? `/databases/${id}` : `/blocks/${id}`;
    return nt(path, token).catch(() => null);
  };
  const under = async (obj, depth = 0) => {
    if (!obj) return false;
    const id = notionId(obj.id);
    if (linked.has(id)) return true;
    if (known.has(id)) return known.get(id);
    let result = false;
    const par = parentOf(obj.parent);
    if (par && depth < 8) {
      const pid = notionId(par.id);
      if (linked.has(pid)) result = true;
      else if (known.has(pid)) result = known.get(pid);
      else result = await under(await fetchParent(par), depth + 1);
    }
    known.set(id, result);
    return result;
  };
  return under;
}

async function syncNotion(conf, ids, since) {
  if (!conf.userId) return 0;
  let n = 0;
  const linked = new Set((ids || []).map(notionId));
  const seen = new Set();
  const mine = []; // 내가 마지막으로 고친 페이지들
  const notePage = async page => {
    const key = notionId(page.id);
    if (seen.has(key)) return;
    seen.add(key);
    const t = Date.parse(page.last_edited_time);
    if (page.last_edited_by?.id !== conf.userId || t < since) return;
    mine.push(page);
    const text = mine.length <= 25 ? await notionPageText(page, conf.token) : '';
    if (upsertWork({
      id: `nt_${key}_${dayKey(t)}`, type: 'work', title: `${notionTitle(page)} 수정`.slice(0, 80), core: `${notionTitle(page)}\n${notionTitle(page)}\n${text}`, coreN: 8,
      content: `Notion · 페이지 수정 (그날 마지막으로 고친 사람이 나일 때 기록돼요)${text ? `\n${text.replace(/\s+/g, ' ').slice(0, 200)}` : ''}`, url: page.url, createdAt: t,
      work: { source: 'notion', kind: 'edit', page: page.id },
    })) n++;
  };
  // 1) 방에 연결한 페이지·DB 자체
  for (const id of ids || []) {
    let page = null;
    try {
      page = await nt(`/pages/${id}`, conf.token);
    } catch (e) {
      if (e.status !== 400 && e.status !== 404) throw e;
    }
    if (page) {
      await notePage(page);
    } else {
      // 페이지가 아니면 데이터베이스로 보고 최근 수정된 항목들을 본다
      const res = await nt(`/databases/${id}/query`, conf.token, {
        filter: { timestamp: 'last_edited_time', last_edited_time: { on_or_after: new Date(since).toISOString() } }, page_size: 50,
      });
      for (const p of res.results || []) await notePage(p);
    }
  }
  // 2) 통합에 공유된 모든 페이지 중 최근 고친 것 (하위 페이지·손자 페이지까지). 연결한 것이 있으면 그 아래 것만
  let found = [];
  try {
    found = await notionSearch(conf.token, since);
  } catch (e) {
    console.warn('Notion 검색을 쓰지 못했어요 (연결한 페이지만 봅니다)', e);
  }
  const under = notionAncestry(conf.token, linked);
  for (const p of found) {
    if (p.last_edited_by?.id !== conf.userId) continue; // 남의 수정은 부모를 찾아볼 필요도 없다
    if (linked.size && !(await under(p))) continue;
    await notePage(p);
  }
  // 3) 댓글: 연결한 페이지 + 내가 고친 페이지(최근 10개)
  const commentTargets = [...new Set([...(ids || []), ...mine.slice(0, 10).map(p => p.id)])];
  for (const id of commentTargets) {
    const comments = await nt(`/comments?block_id=${id}`, conf.token).catch(() => ({ results: [] }));
    const my = (comments.results || []).filter(c => c.created_by?.id === conf.userId && Date.parse(c.created_time) >= since);
    const byDay = new Map();
    my.forEach(c => {
      const d = dayKey(Date.parse(c.created_time));
      const g = byDay.get(d) || { at: 0, msgs: [] };
      g.at = Math.max(g.at, Date.parse(c.created_time));
      g.msgs.push(c.rich_text.map(r => r.plain_text).join(''));
      byDay.set(d, g);
    });
    for (const [d, g] of byDay) {
      if (upsertWork({
        id: `ntc_${notionId(id)}_${whoKey(conf.userId)}_${d}`, type: 'work', title: `Notion 댓글 ${g.msgs.length}개`, core: g.msgs.join('\n'),
        content: `Notion 댓글\n${g.msgs.map(m => `- ${m}`).join('\n').slice(0, 500)}`,
        url: `https://www.notion.so/${notionId(id)}`, createdAt: g.at, work: { source: 'notion', kind: 'comment', page: id },
      })) n++;
    }
  }
  return n;
}

// ---------- Google 문서 (Docs·Sheets·Slides): 내가 고친 날(수정 기록)·내 댓글 ----------
// Drive API의 수정 기록(revisions)에는 '누가 고쳤는지'가 붙어 있고, lastModifyingUser.me 가 나인지 알려 준다.
const GDOCS_TEXT_KEY = 'brainroom:gdocs-text';
const GDOCS_EXPORT = { 'application/vnd.google-apps.document': 'text/plain', 'application/vnd.google-apps.presentation': 'text/plain', 'application/vnd.google-apps.spreadsheet': 'text/csv' };
const isMeGoogle = (u, conf) => Boolean(u && (u.me === true || (conf.email && u.emailAddress && u.emailAddress.toLowerCase() === conf.email.toLowerCase())));

async function gdocText(file, token) {
  const mime = GDOCS_EXPORT[file.mimeType];
  if (!mime) return '';
  let cache = {};
  try { cache = JSON.parse(localStorage.getItem(GDOCS_TEXT_KEY)) || {}; } catch (e) { /* 무시 */ }
  if (cache[file.id]?.modified === file.modifiedTime) return cache[file.id].text;
  let text = '';
  try {
    text = String(await gd(`/files/${file.id}/export?mimeType=${encodeURIComponent(mime)}`, token, { as: 'text' })).slice(0, 4000);
  } catch (e) {
    console.warn('Google 문서 본문을 읽지 못했어요', e);
    return '';
  }
  cache[file.id] = { modified: file.modifiedTime, text, at: Date.now() };
  const keep = Object.entries(cache).sort((a, b) => b[1].at - a[1].at).slice(0, 40);
  if (!guestMode) try { localStorage.setItem(GDOCS_TEXT_KEY, JSON.stringify(Object.fromEntries(keep))); } catch (e) { /* 무시 */ }
  return text;
}

async function syncGdocs(conf, ids, since) {
  if (!conf?.token) return 0;
  let n = 0;
  for (const id of ids || []) {
    const file = await gd(`/files/${encodeURIComponent(id)}?fields=id,name,mimeType,modifiedTime,webViewLink`, conf.token);
    const url = file.webViewLink || `https://drive.google.com/open?id=${id}`;
    const rev = await gd(`/files/${encodeURIComponent(id)}/revisions?pageSize=200&fields=revisions(id,modifiedTime,lastModifyingUser(displayName,emailAddress,me))`, conf.token).catch(e => { console.warn(e); return { revisions: [] }; });
    const byDay = new Map();
    for (const r of rev.revisions || []) {
      const t = Date.parse(r.modifiedTime);
      if (t < since || !isMeGoogle(r.lastModifyingUser, conf)) continue;
      const d = dayKey(t);
      const g = byDay.get(d) || { at: 0, count: 0 };
      g.count++;
      g.at = Math.max(g.at, t);
      byDay.set(d, g);
    }
    const text = byDay.size ? await gdocText(file, conf.token) : '';
    const kindName = { 'application/vnd.google-apps.spreadsheet': 'Google 시트', 'application/vnd.google-apps.presentation': 'Google 슬라이드' }[file.mimeType] || 'Google 문서';
    for (const [d, g] of byDay) {
      if (upsertWork({
        id: `gd_${id.slice(0, 24)}_${d}`, type: 'work', title: `${file.name} 편집`.slice(0, 80), core: `${file.name}\n${file.name}\n${text}`, coreN: 8,
        content: `${kindName} · 수정 ${g.count}번${text ? `\n${text.replace(/\s+/g, ' ').slice(0, 200)}` : ''}`, url, createdAt: g.at,
        work: { source: 'gdocs', kind: 'edit', file: id, count: g.count },
      })) n++;
    }
    const com = await gd(`/files/${encodeURIComponent(id)}/comments?pageSize=100&fields=comments(id,createdTime,content,author(displayName,emailAddress,me))`, conf.token).catch(() => ({ comments: [] }));
    const cByDay = new Map();
    for (const c of com.comments || []) {
      const t = Date.parse(c.createdTime);
      if (t < since || !isMeGoogle(c.author, conf)) continue;
      const d = dayKey(t);
      const g = cByDay.get(d) || { at: 0, msgs: [] };
      g.at = Math.max(g.at, t);
      g.msgs.push(c.content || '');
      cByDay.set(d, g);
    }
    for (const [d, g] of cByDay) {
      if (upsertWork({
        id: `gdc_${id.slice(0, 24)}_${whoKey(conf.email)}_${d}`, type: 'work', title: `${file.name} 댓글 ${g.msgs.length}개`.slice(0, 80), core: `${file.name}\n${g.msgs.join('\n')}`,
        content: `${kindName} 댓글\n${g.msgs.map(m => `- ${m.replace(/\s+/g, ' ').trim().slice(0, 160)}`).join('\n').slice(0, 500)}`, url, createdAt: g.at,
        work: { source: 'gdocs', kind: 'comment', file: id },
      })) n++;
    }
  }
  return n;
}

// Google 문서는 토큰을 저장하지 않고 쓸 때마다 Google에서 받는다 (자동 가져오기에서는 기억해 둔 토큰이 있을 때만)
async function gdocsConf(interactive) {
  if (typeof googleToken !== 'function' || !AUTH_ENABLED || !authUser) return null;
  const token = await googleToken(GDOCS_SCOPE, { interactive });
  return token ? { token, email: authUser.email } : null;
}

// ---------- Discord (프록시의 봇이 읽고, 내가 쓴 메시지만 받는다) ----------

async function discordFetch(token, guildId, channelId, since) {
  if (guestMode && typeof sampleDiscord === 'function') return sampleDiscord(token, guildId, channelId, since);
  if (typeof proxyReady !== 'function' || !proxyReady()) throw new ApiError('discord', 0, 'Google 로그인한 온라인 방에서 쓸 수 있어요');
  const idToken = await firebase.auth().currentUser.getIdToken();
  const res = await fetch(`${PROXY_URL}/v1/discord/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${idToken}`, 'Content-Type': 'application/json', 'X-BR-Token': token || '', ...(typeof planLicenseHeader === 'function' ? planLicenseHeader() : {}) },
    body: JSON.stringify({ guildId, channelId, since }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError('discord', res.status, data.message || data.error || '');
  return data;
}

// 채널마다 내가 쓴 메시지를 하루 단위로 묶어 작업 기록 한 개로 (대화 참여 흔적)
async function syncDiscord(conf, links, since) {
  let n = 0;
  for (const link of links) {
    const [guildId, channelId] = String(link).split('/');
    const data = await discordFetch(conf.token, guildId, channelId, since);
    const ch = data.channel?.name || '채널';
    const byDay = new Map();
    for (const m of data.messages || []) {
      if (!(m.at >= since)) continue;
      const d = dayKey(m.at);
      const g = byDay.get(d) || { at: 0, msgs: [] };
      g.at = Math.max(g.at, m.at);
      g.msgs.push(String(m.text || ''));
      byDay.set(d, g);
    }
    for (const [d, g] of byDay) {
      if (upsertWork({
        id: `dc_${channelId}_${whoKey(conf.userId || data.me?.id)}_${d}`, type: 'work', title: `#${ch}에서 메시지 ${g.msgs.length}개`.slice(0, 80), core: g.msgs.join('\n'),
        content: `Discord · #${ch}\n${g.msgs.map(t => `- ${t.replace(/\s+/g, ' ').trim().slice(0, 160)}`).join('\n').slice(0, 500)}`,
        url: `https://discord.com/channels/${guildId}/${channelId}`, createdAt: g.at, work: { source: 'discord', kind: 'message', page: ch, count: g.msgs.length },
      })) n++;
    }
  }
  return n;
}

// ---------- 가져오기 ----------

let workTimer = null;
let workRunning = false;

function scheduleWorkSync() {
  clearTimeout(workTimer);
  workTimer = setTimeout(() => syncAllWork(false), 4000);
}

// 연결 상태를 명단의 내 칸에 남긴다 → 리포트에서 '연동 안 됨'(ONRQ-3), '재연결 필요'(ONRQ-1) 표시
function setMyConnection(source, status) {
  const me = member(state.meId);
  if (!me) return;
  me.connections = { ...(me.connections || {}), [source]: status };
  if (!status) delete me.connections[source];
}

async function syncAllWork(manual) {
  if (guestMode) return manual ? loadSampleApi(true) : undefined;
  if (workRunning || !state?.meId || isProfView() || guestMode || (state.teamId && !cloud.loaded)) return;
  const conf = loadInteg();
  const last = conf.lastSync?.[syncKey()] || 0;
  if (!manual && Date.now() - last < SYNC_EVERY_MS) return;
  const links = state.links || {};
  const since = Date.now() - SYNC_DAYS * 864e5;
  const jobs = [];
  // 암호화된 토큰은 쓸 때만 푼다. OAuth 토큰은 만료가 가까우면 먼저 갱신한다 (ONRQ-1)
  const opened = async key => {
    if (oauthExpiring(loadInteg()[key])) await refreshOAuth(key);
    const c = loadInteg()[key];
    return { ...c, token: await openToken(c?.token) };
  };
  if (links.github && conf.github?.login) jobs.push(['github', async () => syncGithub(await opened('github'), links.github, since)]);
  if (links.figma?.length && conf.figma?.token) jobs.push(['figma', async () => syncFigma(await opened('figma'), links.figma, since)]);
  if (conf.notion?.token && conf.notion?.userId) jobs.push(['notion', async () => syncNotion(await opened('notion'), links.notion || [], since)]); // 페이지를 안 정했으면 통합에 공유된 전부
  if (links.discord?.length && conf.discord?.token) jobs.push(['discord', async () => syncDiscord(await opened('discord'), links.discord, since)]);
  if (links.gdocs?.length && conf.gdocs) jobs.push(['gdocs', async () => { const c = await gdocsConf(manual); return c ? syncGdocs(c, links.gdocs, since) : 0; }]);
  if (!jobs.length) { if (manual) toast('연결된 도구가 없어요. 방 설정과 내 연결을 확인해 주세요'); return; }
  workRunning = true;
  const results = [];
  for (const [source, run] of jobs) {
    try {
      const n = await run().catch(async e => {
        // 만료 시각을 몰랐거나 다른 곳에서 무효가 된 토큰: 한 번만 갱신해 다시 시도한다
        if (e.status === 401 && await refreshOAuth(source)) return run();
        throw e;
      });
      setMyConnection(source, 'ok');
      results.push(`${SOURCES[source].name} ${n}개`);
    } catch (e) {
      console.error(e);
      const auth = e.status === 401 || e.status === 403;
      setMyConnection(source, auth ? 'error' : 'ok');
      results.push(`${SOURCES[source].name} ${auth ? '재연결 필요' : '실패'}`);
      if (auth) toast(`${SOURCES[source].icon} ${SOURCES[source].name} 연결이 끊겼어요. 🔌 연동에서 다시 연결해 주세요`);
    }
  }
  saveInteg({ ...loadInteg(), lastSync: { ...(loadInteg().lastSync || {}), [syncKey()]: Date.now() } });
  saveState();
  workRunning = false;
  if (manual || results.some(r => !/ 0개$/.test(r))) toast(`🔌 가져오기: ${results.join(' · ')}`);
  render();
}

// ---------- 방에 놓기 (decor.js의 사물 재사용: GitHub → 노트북, Figma → 그림 이젤, Notion → 서류 더미) ----------

function roomWorkDecor(works) {
  const out = [];
  for (const [source, s] of Object.entries(SOURCES)) {
    const items = works.filter(w => w.work?.source === source);
    if (items.length) out.push({ decor: DECOR_BY_ID[s.decor], words: [`${s.name} 작업`], count: 1000 + items.length, items });
  }
  return out;
}

// ---------- 🔌 연동 화면 ----------

function connectionBadge(status) {
  return { ok: '<span class="vis-badge vis-prof">✅ 연결됨</span>', error: '<span class="vis-badge" style="background:#fee2e2;color:#991b1b">⚠️ 재연결 필요</span>' }[status]
    || '<span class="vis-badge vis-me">연동 안 됨</span>';
}

// 온라인 방에서는 팀장만 연동 대상을 정한다: 각자 자기 토큰으로 그 대상을 읽어 가져오기 때문이다
function canEditLinks() {
  return !cloudOn() || cloud.owner;
}

// 카드마다 '계정으로 연결(원클릭)' 버튼. 프록시에 그 서비스의 OAuth 앱이 설정돼 있을 때만 켜진다
function oauthButtonHTML(key) {
  const s = SOURCES[key];
  if (!PROXY_URL) return `<p class="muted sm">원클릭 연결(계정으로 연결)은 프록시를 배포하고 ${s.name} OAuth 앱을 등록하면 켜져요 → <code>docs/backend.md</code></p>`;
  if (!aiCardCfg) return '';
  if (!aiCardCfg.features?.oauth?.[key]) return `<p class="muted sm">프록시에 ${s.name} OAuth 앱(client id·secret)이 아직 없어요 → <code>docs/backend.md</code></p>`;
  if (!proxyReady()) return '<p class="muted sm">계정으로 연결은 Google 로그인 후 온라인 방에서 쓸 수 있어요.</p>';
  return `<div class="modal-actions" style="justify-content:flex-start"><button type="button" class="btn primary sm" data-ig="oauth:${key}">${s.icon} ${s.name} 계정으로 연결 (원클릭)</button><span class="muted sm">토큰 붙여넣기 대신 ${s.name} 승인 화면에서 허용만 누르면 돼요</span></div>`;
}

function gdocsCardHTML(conf, links, my) {
  const list = (links.gdocs || []).map((v, i) => `<li><code>${esc(v)}</code> <button class="btn icon" data-ig="unlink:gdocs:${i}" title="빼기">✕</button></li>`).join('') || '<li class="muted sm">아직 없어요</li>';
  const can = AUTH_ENABLED && authUser && !guestMode;
  return `
      <article class="card integ" id="integ-gdocs">
        <header><h2>📄 Google 문서</h2>${connectionBadge(my.gdocs)}</header>
        <p class="muted sm">Docs·Sheets·Slides 문서에서 <b>내가 고친 날</b>(수정 기록)과 내 댓글, 본문 키워드를 가져와요. 문서 링크만 붙여넣으면 돼요. 토큰은 저장하지 않고 Google에서 그때그때 받아요(읽기만).</p>
        <h3>방 공용 · 문서</h3>
        <ul class="integ-list">${list}</ul>
        <form class="inline-form" data-ig-form="gdocs-doc"><input name="v" placeholder="Google Docs·Sheets·Slides 링크 붙여넣기"><button class="btn">추가</button></form>
        <h3>내 연결</h3>
        ${guestMode ? '<p class="muted sm">샘플 체험에서는 가상 문서로 보여 줘요.</p>'
    : can ? `<div class="modal-actions" style="justify-content:flex-start">${conf.gdocs ? `<span class="sm">연결된 계정: <b>${esc(conf.gdocs.email || authUser.email)}</b></span><button type="button" class="btn ghost sm" data-ig="disconnect:gdocs">연결 해제</button>` : '<button type="button" class="btn primary sm" data-ig="gdocs-connect">📄 Google 계정으로 연결 (읽기 권한 허용)</button>'}</div>`
      : '<p class="notice sm">Google 로그인한 온라인 방에서 쓸 수 있어요. (배포한 BrainRoom 주소에서 로그인하세요)</p>'}
        <details class="sm"><summary>어떻게 가져오나요</summary>
          <p>"연결"을 누르면 Google이 <b>드라이브 읽기 권한</b>을 물어요(쓰기 없음). 문서의 <b>수정 기록</b>에서 내가 고친 날짜와 횟수, 내 댓글만 가져오고 다른 팀원 것은 각자 가져와요. 공유 문서는 내가 볼 수 있는 문서만 읽혀요.</p></details>
      </article>`;
}

// ---------- 연결 허브: 서비스마다 버튼 하나 (계정으로 연결 → 대상 링크 붙여넣기) ----------

function hubOAuthReady(key) {
  return Boolean(aiCardCfg?.features?.oauth?.[key]) && typeof proxyReady === 'function' && proxyReady();
}

function hubTiles(conf, links) {
  const n = v => (Array.isArray(v) ? v.length : v ? 1 : 0);
  return [
    { key: 'github', what: '커밋·PR·이슈가 내 기록으로', connected: Boolean(conf.github?.login), who: conf.github?.login, targets: n(links.github), form: 'github-repo', ph: 'github.com/팀/저장소 붙여넣기', need: '저장소' },
    { key: 'figma', what: '디자인 버전·댓글이 내 기록으로', connected: Boolean(conf.figma?.token), who: conf.figma?.handle, targets: n(links.figma), form: 'figma-file', ph: 'Figma 파일 링크 붙여넣기', need: '파일' },
    { key: 'notion', what: '페이지 수정·댓글이 내 기록으로', connected: Boolean(conf.notion?.token && conf.notion?.userId), who: conf.notion?.userName, targets: n(links.notion), optional: true, form: 'notion-page', ph: 'Notion 페이지 링크 (비우면 공유된 전부)', need: '페이지' },
    { key: 'gdocs', what: '문서 수정 기록·댓글이 내 기록으로', connected: Boolean(conf.gdocs), who: conf.gdocs?.email, targets: n(links.gdocs), form: 'gdocs-doc', ph: 'Google 문서 링크 붙여넣기', need: '문서' },
    { key: 'discord', what: '채널에서 내가 쓴 메시지가 내 기록으로', connected: Boolean(conf.discord?.token), who: conf.discord?.name, targets: n(links.discord), form: 'discord-channel', ph: 'Discord 채널 링크 (채널 우클릭 → 링크 복사하기)', need: '채널' },
  ];
}

function hubConnectHTML(key) {
  const s = SOURCES[key];
  if (guestMode) return `<button class="btn primary" data-ig="sync">체험 데이터로 연결해 보기</button>`;
  if (key === 'gdocs') {
    return AUTH_ENABLED && authUser
      ? `<button class="btn primary" data-ig="gdocs-connect">Google로 연결</button><p class="muted sm">읽기 권한만 물어요</p>`
      : '<button class="btn" data-ig="open:gdocs">연결하기</button><p class="muted sm">Google 로그인한 온라인 방에서 돼요</p>';
  }
  if (key === 'discord' && !aiCardCfg?.features?.discord?.bot) {
    return `<button class="btn" disabled>준비 중</button><p class="muted sm">운영자가 Discord 앱·봇을 등록하면 켜져요 <span class="hub-doc">docs/연동-설정.md</span></p>`;
  }
  if (hubOAuthReady(key)) return `<button class="btn primary" data-ig="oauth:${key}">${s.name}로 연결</button><p class="muted sm">승인 화면에서 '허용'만 누르면 끝</p>`;
  if (key === 'discord') return '<button class="btn" disabled>로그인 필요</button><p class="muted sm">Google 로그인한 온라인 방에서 돼요</p>';
  return `<button class="btn primary" data-ig="open:${key}">연결하기</button><p class="muted sm">${PROXY_URL && aiCardCfg ? '토큰 붙여넣기로 1분' : '원클릭 준비 중 · 지금은 토큰으로 1분'}</p>`;
}

function hubTileHTML(t, my) {
  const s = SOURCES[t.key];
  const on = t.connected || my[t.key] === 'ok';
  const broken = my[t.key] === 'error';
  const ready = on && !broken && (t.targets > 0 || t.optional);
  const st = broken ? 'broken' : ready ? 'ready' : on ? 'half' : 'off';
  const badge = { broken: '⚠️ 다시 연결', ready: '✅ 연결됨', half: '거의 다 됐어요', off: '연결 안 됨' }[st];
  const invite = t.key === 'discord' && aiCardCfg?.features?.discord?.invite;
  let action;
  if (broken || !on) action = hubConnectHTML(t.key);
  else if (!ready) {
    action = canEditLinks()
      ? `<form class="hub-form" data-ig-form="${t.form}"><input name="v" placeholder="${t.ph}" aria-label="${s.name} ${t.need} 링크"><button class="btn primary sm">추가</button></form>
         ${invite ? `<a class="hub-invite sm" href="${esc(invite)}" target="_blank" rel="noopener noreferrer">🤖 서버에 BrainRoom 봇 초대 (관리자가 한 번)</a>` : ''}`
      : `<p class="muted sm">팀장이 ${t.need}를 정하면 바로 가져와요</p>`;
  } else {
    action = `<p class="hub-who sm">${t.who ? `<b>${esc(t.who)}</b> · ` : ''}${t.targets ? `${t.need} ${t.targets}개` : '공유된 전부'}에서 15분마다 가져와요</p>
      <div class="hub-row"><button class="btn sm" data-ig="sync">지금 가져오기</button><button class="btn ghost sm" data-ig="open:${t.key}">설정</button></div>
      ${invite ? `<a class="hub-invite sm" href="${esc(invite)}" target="_blank" rel="noopener noreferrer">🤖 다른 서버에도 봇 초대</a>` : ''}`;
  }
  return `
    <article class="hub-tile ${st}" data-hub="${t.key}">
      <div class="hub-top"><span class="hub-ico" aria-hidden="true">${s.icon}</span><div class="hub-name"><h3>${s.name}</h3><p class="muted sm">${t.what}</p></div><span class="hub-badge">${badge}</span></div>
      <ol class="hub-steps" aria-label="연결 단계"><li class="${on && !broken ? 'done' : ''}">계정 연결</li><li class="${ready ? 'done' : ''}">${t.need} ${t.optional ? '(선택)' : '붙여넣기'}</li></ol>
      ${action}
    </article>`;
}

function hubKakaoHTML() {
  const done = (state.calls || []).some(c => c.source === 'kakao') || state.items.some(i => i.talk?.callId?.startsWith('kakao_'));
  return `
    <article class="hub-tile ${done ? 'ready' : 'off'}" data-hub="kakao" data-drop="kakao">
      <div class="hub-top"><span class="hub-ico" aria-hidden="true">💬</span><div class="hub-name"><h3>카카오톡 단톡방</h3><p class="muted sm">대화 파일을 놓으면 내가 한 말·정한 것이 정리돼요</p></div><span class="hub-badge">${done ? '✅ 가져옴' : '파일로'}</span></div>
      <div class="hub-row"><label class="btn primary file-btn">대화 파일 올리기<input type="file" data-kakao-file accept=".txt,.csv,text/plain,text/csv" hidden></label>${guestMode ? '<button type="button" class="btn sm" data-kakao="sample">샘플 단톡방</button>' : ''}</div>
      <p class="muted sm hub-drop">또는 이 칸에 파일을 끌어다 놓기 · 카카오톡은 공식 API가 없어 파일로만 가져와요</p>
      <details class="sm"><summary>휴대폰에서 내보내는 법 (3단계)</summary>
        <ol class="hub-howto"><li>단톡방 오른쪽 위 <b>≡</b> → <b>⚙ 설정</b></li><li><b>대화 내용 내보내기</b> → <b>텍스트만 보내기</b></li><li>나에게 보내기·메일로 받아 PC에서 이 칸에 놓기</li></ol></details>
    </article>`;
}

function hubMeetHTML() {
  return `
    <article class="hub-tile" data-hub="meet">
      <div class="hub-top"><span class="hub-ico" aria-hidden="true">🎥</span><div class="hub-name"><h3>회의 · Google Meet 녹취</h3><p class="muted sm">BrainRoom 안에서 회의하면 회의록이 저절로, Meet 녹취는 파일로</p></div><span class="hub-badge">바로 사용</span></div>
      <div class="hub-row"><button class="btn primary" data-go="calls">회의 화면으로</button></div>
    </article>`;
}

function hubHTML(conf, links, my) {
  const tiles = hubTiles(conf, links);
  const done = tiles.filter(t => (t.connected || my[t.key] === 'ok') && my[t.key] !== 'error' && (t.targets > 0 || t.optional)).length
    + ((state.calls || []).some(c => c.source === 'kakao') || state.items.some(i => i.talk?.callId?.startsWith('kakao_')) ? 1 : 0);
  const total = tiles.length + 1;
  return `
    <div class="hub-head">
      <p><b>연결 ${done}/${total}</b> <span class="muted sm">연결할수록 리포트의 기여 기록이 정확해져요. 각자 <b>본인 것만</b> 가져와요.</span></p>
      <div class="hub-bar" role="progressbar" aria-label="연결한 도구" aria-valuemin="0" aria-valuemax="${total}" aria-valuenow="${done}"><i style="width:${Math.round(done / total * 100)}%"></i></div>
    </div>
    <h2 class="sr-only">연결 허브</h2>
    <div class="hub-grid">${tiles.map(t => hubTileHTML(t, my)).join('')}${hubKakaoHTML()}${hubMeetHTML()}</div>`;
}

function discordCardHTML(conf, links, my) {
  const list = (links.discord || []).map((v, i) => `<li><code>${esc(v)}</code> <button class="btn icon" data-ig="unlink:discord:${i}" title="빼기">✕</button></li>`).join('') || '<li class="muted sm">아직 없어요</li>';
  const invite = aiCardCfg?.features?.discord?.invite;
  return `
      <article class="card integ" id="integ-discord">
        <header><h2>👾 Discord</h2>${connectionBadge(my.discord)}</header>
        <p class="muted sm">지정한 채널에서 <b>내가 쓴 메시지만</b> 하루 단위로 묶어 가져와요. 다른 사람의 메시지는 프록시 밖으로 나오지 않아요. Discord는 브라우저가 직접 읽을 수 없어 <b>BrainRoom 봇</b>이 읽어요(보기·기록 보기 권한만, 쓰기 없음).</p>
        <h3>방 공용 · 채널</h3>
        <ul class="integ-list">${list}</ul>
        <form class="inline-form" data-ig-form="discord-channel"><input name="v" placeholder="Discord 채널 링크 붙여넣기" aria-label="Discord 채널 링크"><button class="btn">추가</button></form>
        <h3>내 연결</h3>
        ${conf.discord ? `<div class="modal-actions" style="justify-content:flex-start"><span class="sm">연결된 계정: <b>${esc(conf.discord.name || 'Discord')}</b></span><button type="button" class="btn ghost sm" data-ig="disconnect:discord">연결 해제</button></div>`
          : hubOAuthReady('discord') ? '<div class="modal-actions" style="justify-content:flex-start"><button type="button" class="btn primary sm" data-ig="oauth:discord">👾 Discord 계정으로 연결</button></div>'
          : '<p class="muted sm">Discord 연결은 프록시에 Discord 앱·봇이 등록되고 Google 로그인한 온라인 방에서 켜져요 → <code>docs/연동-설정.md</code></p>'}
        ${invite ? `<p class="sm"><a href="${esc(invite)}" target="_blank" rel="noopener noreferrer">🤖 BrainRoom 봇을 서버에 초대</a> — 서버 관리자가 한 번만 하면 돼요</p>` : ''}
        <details class="sm"><summary>채널 링크 찾는 법</summary>
          <p>Discord에서 채널 이름을 <b>우클릭</b>(휴대폰은 길게 누르기) → <b>링크 복사하기</b>. <code>discord.com/channels/숫자/숫자</code> 모양이에요. 봇이 그 채널을 볼 수 있어야 해요.</p></details>
      </article>`;
}

function renderIntegrations() {
  const conf = loadInteg();
  const links = state.links || {};
  const me = member(state.meId);
  const my = me?.connections || {};
  const last = conf.lastSync?.[syncKey()];
  const list = (kind, items, label) => (items || []).map((v, i) => `
    <li><code>${esc(label(v))}</code> <button class="btn icon" data-ig="unlink:${kind}:${i}" title="빼기">✕</button></li>`).join('') || '<li class="muted sm">아직 없어요</li>';

  const ai = aiProxyCardHTML();
  app.innerHTML = `
  <section>
    <div class="page-head">
      <div>
        <p class="eyebrow">CONNECT · 연결하고</p>
        <h1>연동</h1>
        <p class="muted">버튼 하나로 연결하면, 팀원 각자 한 일이 알아서 각자의 방에 쌓여요. 토큰은 이 브라우저에만 <b>암호화해서</b> 저장되고 팀 데이터에 올라가지 않아요. 최근 ${SYNC_DAYS}일 작업을 15분마다 가져와요.</p>
      </div>
      <div class="filters">
        <span class="muted sm">${guestMode ? '샘플 데이터를 보여 주는 중이에요' : last ? `마지막으로 가져온 시각 ${fmtDate(last)}` : '아직 가져온 적 없어요'}</span>
        <button class="btn primary" data-ig="sync">지금 가져오기</button>
      </div>
    </div>

    ${canEditLinks() ? '' : '<p class="notice">🔒 <b>방 공용</b> 저장소·파일·페이지·채널은 팀장만 정할 수 있어요. 내 토큰으로 무엇을 읽을지 다른 사람이 마음대로 바꾸지 못하게 하기 위해서예요.</p>'}
    ${guestMode ? `<p class="notice">🎲 <b>샘플 체험 중이에요.</b> 연결 상태와 방의 작업 기록은 각 서비스 API 응답 형식으로 만든 <b>가상 데이터</b>이고, 실제 서비스로 요청을 보내지 않아요. 실제로 연결하려면 로그인하세요.</p>` : ''}
    ${hubHTML(conf, links, my)}
    ${ai ? `<div class="integ-grid integ-ai">${ai}</div>` : ''}

    <details class="integ-advanced" id="integAdvanced">
      <summary>고급 · 토큰으로 직접 연결하기, 가져올 대상 관리</summary>
    <div class="integ-grid">
      ${typeof kakaoCardHTML === 'function' ? kakaoCardHTML() : ''}
      <article class="card integ" id="integ-github">
        <header><h2>🐙 GitHub</h2>${connectionBadge(my.github)}</header>
        <p class="muted sm">내 커밋·풀 리퀘스트·이슈·이슈 댓글을 가져와요. 커밋에 AI 공동 작성 표시(Co-Authored-By: Claude 등)가 있으면 🤖로 알려줘요.</p>
        <h3>방 공용 · 저장소</h3>
        <form class="inline-form" data-ig-form="github-repo"><input name="v" placeholder="github.com/팀/저장소 또는 팀/저장소" value="${esc(links.github || '')}"><button class="btn">저장</button></form>
        <h3>내 연결</h3>
        <form class="add-form" data-ig-form="github-me">
          <input name="login" placeholder="내 GitHub 아이디 (토큰을 넣으면 자동)" value="${esc(conf.github?.login || '')}">
          <input name="token" type="password" autocomplete="off" placeholder="토큰 (비공개 저장소일 때만, 읽기 전용)" value="${conf.github?.token ? '••••••••' : ''}">
          <div class="modal-actions">${conf.github ? '<button type="button" class="btn ghost sm" data-ig="disconnect:github">연결 해제</button>' : ''}<button class="btn primary">연결</button></div>
        </form>
        ${oauthButtonHTML('github')}
        <details class="sm"><summary>토큰 만드는 법</summary>
          <p>계정으로 연결은 공개 저장소만 읽어요 (쓰기 권한을 달라고 하지 않아요). 공개 저장소는 토큰 없이 아이디만 넣으면 돼요. 비공개 저장소는 <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener noreferrer">GitHub → Fine-grained token</a>에서 그 저장소만 고르고, 권한은 <b>Contents · Pull requests · Metadata 읽기</b>만 주세요.</p></details>
      </article>

      <article class="card integ" id="integ-figma">
        <header><h2>🎨 Figma</h2>${connectionBadge(my.figma)}</header>
        <p class="muted sm">지정한 파일에서 내가 만든 버전(하루 단위로 묶음)과 내 댓글을 가져와요.</p>
        <h3>방 공용 · 파일</h3>
        <ul class="integ-list">${list('figma', links.figma, v => v)}</ul>
        <form class="inline-form" data-ig-form="figma-file"><input name="v" placeholder="Figma 파일 링크 붙여넣기"><button class="btn">추가</button></form>
        <h3>내 연결</h3>
        <form class="add-form" data-ig-form="figma-me">
          <input name="token" type="password" autocomplete="off" placeholder="Figma 개인 액세스 토큰" value="${conf.figma?.token ? '••••••••' : ''}">
          ${conf.figma?.handle ? `<p class="sm">연결된 계정: <b>${esc(conf.figma.handle)}</b></p>` : ''}
          <div class="modal-actions">${conf.figma ? '<button type="button" class="btn ghost sm" data-ig="disconnect:figma">연결 해제</button>' : ''}<button class="btn primary">연결</button></div>
        </form>
        ${oauthButtonHTML('figma')}
        <details class="sm"><summary>토큰 만드는 법</summary>
          <p>Figma → 왼쪽 위 계정 메뉴 → <b>Settings → Security → Personal access tokens</b>에서 만들어요. 권한은 <b>current_user, file_content, file_versions, file_comments 읽기</b>만 주세요.</p></details>
      </article>

      <article class="card integ" id="integ-notion">
        <header><h2>📝 Notion</h2>${connectionBadge(my.notion)}</header>
        <p class="muted sm">통합에 공유된 페이지(하위 페이지까지 전부)에서 <b>내가 마지막으로 고친 날</b>과 본문 키워드, 내 댓글을 가져와요. 아래에 페이지를 넣으면 그 아래 것만 봐요. (Notion API는 수정한 사람을 '마지막 수정자'만 알려줘요)</p>
        <h3>방 공용 · 페이지 <span class="muted">(비우면 통합에 공유된 전부)</span></h3>
        <ul class="integ-list">${list('notion', links.notion, v => v)}</ul>
        <form class="inline-form" data-ig-form="notion-page"><input name="v" placeholder="Notion 페이지·DB 링크 붙여넣기"><button class="btn">추가</button></form>
        <h3>내 연결</h3>
        <form class="add-form" data-ig-form="notion-me">
          <input name="token" type="password" autocomplete="off" placeholder="Notion 통합 시크릿 (ntn_… / secret_…)" value="${conf.notion?.token ? '••••••••' : ''}">
          ${conf.notion?.users ? `<label class="sm">Notion에서 나는 누구인가요?
            <select name="user">${conf.notion.users.map(u => `<option value="${u.id}" ${u.id === conf.notion.userId ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}</select></label>` : ''}
          <div class="modal-actions">${conf.notion ? '<button type="button" class="btn ghost sm" data-ig="disconnect:notion">연결 해제</button>' : ''}<button class="btn primary">${conf.notion?.users ? '저장' : '연결'}</button></div>
        </form>
        ${oauthButtonHTML('notion')}
        <details class="sm"><summary>직접 연결하는 법 (시크릿 붙여넣기)</summary>
          <p>1) <a href="https://www.notion.so/profile/integrations" target="_blank" rel="noopener noreferrer">Notion 통합</a>에서 <b>새 내부 통합</b>을 만들고, 기능은 <b>콘텐츠 읽기 · 댓글 읽기 · 사용자 정보 읽기</b>만 켜요.<br>
          2) 팀 페이지에서 오른쪽 위 <b>••• → 연결 → 방금 만든 통합</b>을 추가해요.<br>3) 시크릿을 붙여넣고 연결한 뒤 '나는 누구'를 골라요.</p></details>
      </article>
      ${gdocsCardHTML(conf, links, my)}
      ${discordCardHTML(conf, links, my)}
    </div>
    </details>

    <div class="card">
      <h3>팀원 연결 상태 <span class="muted sm">연동 안 된 팀원은 리포트에서 "기여 없음"이 아니라 "연동 안 됨"으로 보여요</span></h3>
      <div class="integ-status">${state.members.map(m => `
        <div><b>${esc(m.name)}</b> ${Object.entries(SOURCES).map(([k, s]) => `<span class="sm">${s.icon} ${s.name} ${connectionBadge(m.connections?.[k])}</span>`).join(' ')}</div>`).join('')}</div>
    </div>
  </section>`;
}

// ---------- 이벤트 ----------

document.addEventListener('submit', async e => {
  const form = e.target;
  const kind = form.dataset.igForm;
  if (!kind) return;
  e.preventDefault();
  const data = new FormData(form);
  const v = (data.get('v') || '').trim();
  const conf = loadInteg();
  // 새로 입력한 토큰이면 그것을, 아니면 저장돼 있던(암호화된) 토큰을 풀어서 쓴다
  const typedToken = async (old, typed) => (typed && !/^•+$/.test(typed) ? typed.trim() : openToken(old));
  state.links ||= {};
  if (['github-repo', 'figma-file', 'notion-page', 'gdocs-doc', 'discord-channel'].includes(kind) && !canEditLinks()) return toast('연동 대상은 방을 만든 사람(팀장)만 정할 수 있어요');
  try {
    if (kind === 'github-repo') {
      const repo = parseRepo(v);
      if (v && !repo) return toast('저장소를 "팀/저장소" 형태로 넣어 주세요');
      state.links.github = repo;
      saveState();
      toast(repo ? `🐙 저장소 ${repo} 를 방에 연결했어요` : '저장소 연결을 뺐어요');
    } else if (kind === 'figma-file' || kind === 'notion-page' || kind === 'gdocs-doc' || kind === 'discord-channel') {
      const key = { 'figma-file': 'figma', 'notion-page': 'notion', 'gdocs-doc': 'gdocs', 'discord-channel': 'discord' }[kind];
      const id = key === 'figma' ? parseFigmaKey(v) : key === 'notion' ? parseNotionId(v) : key === 'discord' ? parseDiscordChannel(v) : parseGdocId(v);
      if (!id) return toast({ figma: 'Figma 파일 링크를 확인해 주세요', notion: 'Notion 페이지 링크를 확인해 주세요', gdocs: 'Google 문서 링크를 확인해 주세요', discord: 'Discord 채널 링크를 확인해 주세요 (채널 이름 우클릭 → 링크 복사하기)' }[key]);
      state.links[key] = [...new Set([...(state.links[key] || []), id])];
      saveState();
      toast('방에 추가했어요');
    } else if (kind === 'github-me') {
      const token = await typedToken(conf.github?.token, data.get('token'));
      let login = (data.get('login') || '').trim();
      if (token) login = (await gh('/user', token)).login;
      if (!login) return toast('GitHub 아이디를 넣어 주세요');
      conf.github = { token: await sealToken(token), login };
      saveInteg(conf);
      setMyConnection('github', 'ok');
      saveState();
      toast(`🐙 ${login} 로 연결했어요`);
    } else if (kind === 'figma-me') {
      const token = await typedToken(conf.figma?.token, data.get('token'));
      if (!token) return toast('Figma 토큰을 넣어 주세요');
      const meF = await fg('/me', token);
      conf.figma = { token: await sealToken(token), userId: meF.id, handle: meF.handle };
      saveInteg(conf);
      setMyConnection('figma', 'ok');
      saveState();
      toast(`🎨 ${meF.handle} 로 연결했어요`);
    } else if (kind === 'notion-me') {
      const token = await typedToken(conf.notion?.token, data.get('token'));
      if (!token) return toast('Notion 시크릿을 넣어 주세요');
      const users = (await nt('/users?page_size=100', token)).results.filter(u => u.type === 'person').map(u => ({ id: u.id, name: u.name || u.person?.email || u.id }));
      const userId = data.get('user') || conf.notion?.userId || (users.length === 1 ? users[0].id : '');
      conf.notion = { token: await sealToken(token), users, userId, userName: users.find(u => u.id === userId)?.name || '' };
      saveInteg(conf);
      if (userId) { setMyConnection('notion', 'ok'); saveState(); }
      toast(userId ? `📝 ${conf.notion.userName} 로 연결했어요` : '📝 연결했어요. 아래에서 Notion의 나를 골라 주세요');
    }
  } catch (err) {
    console.error(err);
    toast(err instanceof ApiError
      ? `${err.message} — ${err.status === 401 || err.status === 403 ? '토큰이나 권한을 확인해 주세요' : '링크와 권한(통합 연결)을 확인해 주세요'}`
      : '연결하지 못했어요. 인터넷 연결을 확인해 주세요');
  }
  render();
});

document.addEventListener('click', e => {
  const btn = e.target.closest('[data-ig]');
  if (!btn) return;
  const [act, a, b] = btn.dataset.ig.split(':');
  if (act === 'sync') return syncAllWork(true);
  if (act === 'open') { // 허브에서 '연결하기'·'설정' → 고급 카드를 펼쳐 보여 준다
    const adv = document.getElementById('integAdvanced');
    if (adv) adv.open = true;
    const card = document.getElementById(`integ-${a}`);
    if (!card) return;
    card.scrollIntoView({ behavior: 'smooth', block: 'center' });
    card.classList.remove('flash');
    void card.offsetWidth;
    card.classList.add('flash');
    card.querySelector('input:not([type=hidden]):not([type=file]), button.primary')?.focus({ preventScroll: true });
    return;
  }
  if (act === 'gdocs-connect') {
    gdocsConf(true).then(c => {
      if (!c) return toast('Google 로그인 후 쓸 수 있어요');
      saveInteg({ ...loadInteg(), gdocs: { email: c.email, at: Date.now() } });
      setMyConnection('gdocs', 'ok');
      saveState();
      toast(`📄 ${c.email} 로 연결했어요`);
      render();
      if (state.links?.gdocs?.length) syncAllWork(true);
    }).catch(e => { console.error(e); toast('Google 권한을 받지 못했어요. 팝업을 허용하고 다시 눌러 주세요'); });
    return;
  }
  if (act === 'unlink') {
    if (!canEditLinks()) return toast('연동 대상은 방을 만든 사람(팀장)만 정할 수 있어요');
    state.links[a] = (state.links[a] || []).filter((_, i) => i !== +b);
    saveState();
  } else if (act === 'disconnect') {
    const conf = loadInteg();
    delete conf[a];
    saveInteg(conf);
    setMyConnection(a, null);
    saveState();
    toast(`${SOURCES[a].name} 연결을 해제했어요 (이미 가져온 기록은 남아요)`);
  }
  render();
});

// ---------- OAuth로 연결 (프록시가 client secret을 쥐고 토큰을 바꿔 준다) ----------
// 토큰 붙여넣기 대신 "Notion·Figma·GitHub 계정으로 연결"을 누르면 그 서비스 승인 화면을 거쳐 돌아온다.
// 돌아올 주소(redirect URI)는 지금 BrainRoom 주소 그대로이며, 각 서비스의 OAuth 앱에 등록돼 있어야 한다.
const OAUTH_PENDING_KEY = 'brainroom:oauth-pending';
const OAUTH_CODE_KEY = 'brainroom:oauth-code';
const OAUTH_AUTHORIZE = {
  notion: (id, redirect, st) => `https://api.notion.com/v1/oauth/authorize?client_id=${encodeURIComponent(id)}&response_type=code&owner=user&redirect_uri=${encodeURIComponent(redirect)}&state=${st}`,
  figma: (id, redirect, st) => `https://www.figma.com/oauth?client_id=${encodeURIComponent(id)}&redirect_uri=${encodeURIComponent(redirect)}&scope=${encodeURIComponent('current_user:read,file_content:read,file_versions:read,file_comments:read')}&state=${st}&response_type=code`,
  github: (id, redirect, st) => `https://github.com/login/oauth/authorize?client_id=${encodeURIComponent(id)}&redirect_uri=${encodeURIComponent(redirect)}&scope=${encodeURIComponent('read:user')}&state=${st}`,
  // 누구인지·어느 서버에 있는지만 (메시지는 봇이 읽는다)
  discord: (id, redirect, st) => `https://discord.com/oauth2/authorize?client_id=${encodeURIComponent(id)}&response_type=code&scope=${encodeURIComponent('identify guilds')}&redirect_uri=${encodeURIComponent(redirect)}&state=${st}&prompt=none`,
};
const oauthRedirect = () => `${location.origin}${location.pathname}`;

async function startOAuth(provider) {
  const cfg = await proxyConfig();
  const clientId = cfg?.features?.oauth?.[provider];
  if (!clientId || !OAUTH_AUTHORIZE[provider]) return toast('이 서비스는 아직 OAuth 연결이 설정되지 않았어요');
  const st = crypto.getRandomValues(new Uint32Array(4)).join('');
  try { sessionStorage.setItem(OAUTH_PENDING_KEY, JSON.stringify({ provider, state: st, at: Date.now() })); } catch (e) { /* 무시 */ }
  location.href = OAUTH_AUTHORIZE[provider](clientId, oauthRedirect(), st);
}

// 승인 화면에서 돌아오면 주소의 code를 바로 지우고(새로고침해도 다시 쓰이지 않게) 로그인 뒤 교환한다
(function captureOAuthReturn() {
  if (typeof location === 'undefined' || typeof sessionStorage === 'undefined') return;
  const params = new URLSearchParams(location.search);
  const code = params.get('code'), st = params.get('state');
  if (!code || !st || params.get('team')) return; // ?team=…&code=… 는 방 초대 링크
  let pending = null;
  try { pending = JSON.parse(sessionStorage.getItem(OAUTH_PENDING_KEY)); } catch (e) { /* 무시 */ }
  if (!pending || pending.state !== st) return; // 내가 시작한 연결이 아니면 무시 (CSRF 방지)
  try {
    sessionStorage.removeItem(OAUTH_PENDING_KEY);
    sessionStorage.setItem(OAUTH_CODE_KEY, JSON.stringify({ provider: pending.provider, code }));
  } catch (e) { /* 무시 */ }
  history.replaceState(null, '', location.pathname);
})();

let oauthFinishing = false;
async function finishOAuthIfPending() {
  if (oauthFinishing || !proxyReady() || !state?.meId) return;
  let job = null;
  try { job = JSON.parse(sessionStorage.getItem(OAUTH_CODE_KEY)); } catch (e) { /* 무시 */ }
  if (!job) return;
  oauthFinishing = true;
  try { sessionStorage.removeItem(OAUTH_CODE_KEY); } catch (e) { /* 무시 */ }
  try {
    const res = await proxyCall(`/v1/oauth/${job.provider}`, { code: job.code, redirectUri: oauthRedirect() });
    const conf = loadInteg();
    const expiry = {
      refresh: res.refresh_token ? await sealToken(res.refresh_token) : null,
      expiresAt: res.expires_in ? Date.now() + res.expires_in * 1000 : null,
      lifetime: res.expires_in ? res.expires_in * 1000 : null,
    };
    if (job.provider === 'notion') {
      conf.notion = { token: await sealToken(res.access_token), oauth: true, userId: res.user?.id || '', userName: res.user?.name || '', users: res.user?.id ? [{ id: res.user.id, name: res.user.name }] : [], ...expiry };
    } else if (job.provider === 'figma') {
      const bearer = `Bearer ${res.access_token}`;
      const meF = await fg('/me', bearer);
      conf.figma = { token: await sealToken(bearer), oauth: true, userId: meF.id, handle: meF.handle, ...expiry };
    } else if (job.provider === 'github') {
      const login = (await gh('/user', res.access_token)).login;
      conf.github = { token: await sealToken(res.access_token), oauth: true, login, ...expiry };
    } else if (job.provider === 'discord') {
      conf.discord = { token: await sealToken(res.access_token), oauth: true, userId: res.user?.id || '', name: res.user?.name || '', ...expiry };
    }
    saveInteg(conf);
    setMyConnection(job.provider, 'ok');
    state.view = 'integrations';
    saveState();
    toast(`${SOURCES[job.provider].icon} ${SOURCES[job.provider].name} 계정으로 연결했어요`);
  } catch (e) {
    console.error(e);
    toast(`${SOURCES[job.provider]?.name || ''} 연결을 마치지 못했어요 (${e.message})`);
  }
  oauthFinishing = false;
  render();
}

// 만료가 일주일 안으로 다가왔는지 (Figma 토큰은 90일)
const OAUTH_REFRESH_MARGIN_MS = 7 * 864e5;
function oauthExpiring(c) {
  return Boolean(c?.oauth && c.refresh && c.expiresAt && Date.now() > c.expiresAt - Math.min(OAUTH_REFRESH_MARGIN_MS, (c.lifetime || Infinity) / 2));
}

// 토큰 갱신: 성공하면 true. 실패해도 지금 토큰은 그대로 두어, 아직 유효하면 계속 쓴다
async function refreshOAuth(key) {
  const c = loadInteg()[key];
  if (!c?.oauth || !c.refresh || !proxyReady()) return false;
  try {
    const res = await proxyCall(`/v1/oauth/${key}/refresh`, { refreshToken: await openToken(c.refresh) });
    const conf = loadInteg();
    conf[key] = {
      ...conf[key],
      token: await sealToken(key === 'figma' ? `Bearer ${res.access_token}` : res.access_token),
      refresh: res.refresh_token ? await sealToken(res.refresh_token) : c.refresh, // Figma는 refresh 토큰을 다시 쓴다
      expiresAt: res.expires_in ? Date.now() + res.expires_in * 1000 : null,
      lifetime: res.expires_in ? res.expires_in * 1000 : null,
    };
    saveInteg(conf);
    return true;
  } catch (e) {
    console.warn(`${key} 토큰을 갱신하지 못했어요`, e);
    return false;
  }
}

// 연동 화면 위쪽: AI 요약·OAuth 상태 (프록시가 있을 때만)
let aiCardCfg = null;
function aiProxyCardHTML() {
  if (!PROXY_URL) return '';
  if (!aiCardCfg) { proxyConfig().then(c => { aiCardCfg = c || {}; if (state?.view === 'integrations') render(); }); return ''; }
  const f = aiCardCfg.features || {};
  const oauthBtns = Object.entries(SOURCES).filter(([k]) => f.oauth?.[k])
    .map(([k, s]) => `<button class="btn sm" data-ig="oauth:${k}">${s.icon} ${s.name} 계정으로 연결</button>`).join('');
  return `
    <article class="card integ ai-card">
      <header><h2>🤖 AI 정리</h2>${f.summarize ? '<span class="vis-badge vis-prof">켜짐</span>' : '<span class="vis-badge vis-me">프록시에 키 없음</span>'}</header>
      <p class="muted sm">회의·AI 대화·내 발언을 소형 AI 모델(${esc(aiCardCfg.model || '')})로 요약하고 키워드를 뽑아요. 쓰면 내용이 Anthropic API로 전송돼요 (이메일·전화번호 형태는 가린 뒤). 한도(하루 ${aiCardCfg.limits?.dailyRequestsPerUser ?? '-'}회, 월 ${(aiCardCfg.limits?.monthlyBudgetKRW ?? 0).toLocaleString()}원)를 넘거나 꺼 두면 규칙 기반으로 정리해요.${f.vision ? ' Figma 화면 그림도 읽어요.' : ''}${f.turn ? ' 회의 중계 서버도 켜져 있어요.' : ''}</p>
      <label class="check sm"><input type="checkbox" data-ig="aiswitch" ${aiSwitchOn() ? 'checked' : ''} ${f.summarize ? '' : 'disabled'}> AI 정리 쓰기 (이 브라우저)</label>
      ${f.summarize && proxyReady() ? '<p class="muted sm" id="aiUsage"></p>' : ''}
      ${oauthBtns ? `<h3>계정으로 연결 (토큰 붙여넣기 대신)</h3><div class="modal-actions" style="justify-content:flex-start">${oauthBtns}</div>` : ''}
      ${proxyReady() ? '' : '<p class="notice sm">AI 정리와 계정 연결은 Google 로그인 후 온라인 방에서 쓸 수 있어요.</p>'}
    </article>`;
}

// 오늘 쓴 양 (연동 화면이 그려진 뒤 채운다)
function fillAiUsage() {
  const box = document.getElementById('aiUsage');
  if (!box || box.textContent) return;
  box.textContent = ' ';
  proxyCall('/v1/usage', null, 'GET')
    .then(u => { box.textContent = `오늘 ${u.today}/${u.dailyLimit}회 사용 · 이번 달 ${u.monthKRW.toLocaleString()}원 / ${u.monthlyBudgetKRW.toLocaleString()}원`; })
    .catch(() => { box.textContent = ''; });
}

document.addEventListener('click', e => {
  const btn = e.target.closest('[data-ig^="oauth:"]');
  if (btn) startOAuth(btn.dataset.ig.slice(6));
});
document.addEventListener('change', e => {
  if (e.target.matches?.('[data-ig="aiswitch"]')) {
    setAiSwitch(e.target.checked);
    toast(e.target.checked ? '🤖 AI 정리를 켰어요' : 'AI 정리를 껐어요. 규칙 기반으로 정리해요');
  }
});

// 카카오톡 칸: 파일 고르기 또는 끌어다 놓기 → 가져오기 창 (파일은 이 브라우저에서만 읽는다)
function hubReadKakao(file) {
  if (!file || typeof openKakaoImport !== 'function') return;
  if (file.size > 20 * 1024 * 1024) return toast('파일이 너무 커요 (20MB까지)');
  const reader = new FileReader();
  reader.onload = () => openKakaoImport(reader.result, file.name);
  reader.readAsText(file);
}
document.addEventListener('change', e => {
  if (!e.target.matches?.('[data-kakao-file]') || !e.target.files[0]) return;
  hubReadKakao(e.target.files[0]);
  e.target.value = '';
});
document.addEventListener('dragover', e => {
  const zone = e.target.closest?.('[data-drop="kakao"]');
  if (!zone) return;
  e.preventDefault();
  zone.classList.add('dragging');
});
document.addEventListener('dragleave', e => { e.target.closest?.('[data-drop="kakao"]')?.classList.remove('dragging'); });
document.addEventListener('drop', e => {
  const zone = e.target.closest?.('[data-drop="kakao"]');
  if (!zone) return;
  e.preventDefault();
  zone.classList.remove('dragging');
  hubReadKakao(e.dataTransfer?.files?.[0]);
});
