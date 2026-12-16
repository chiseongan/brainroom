// 개인 방 보기 3가지. 개인 방 위쪽 탭에서 바꾼다.
// 방: 방 그림에 테마(js/iso.js ROOM_THEMES)를 골라 입힌다
// 작업: 방 그림 대신 그 사람이 지금까지 한 작업을 나열한다
// 취향 맵: 좋아하는 것(분야·작업 스타일·역할·도구)을 고르면 기록의 키워드와 이어 그 사람의 지도를 그린다
// 고른 보기·테마·취향은 이 브라우저(localStorage)에 저장한다. 팀원과 나누는 저장은 다음 단계(SSRD EV-6)로 둔다.

const ROOM_VARIANTS = [
  { id: 'theme', name: '방' },
  { id: 'profile', name: '작업' },
  { id: 'taste', name: '취향 맵' },
];
let pfFilter = 'all';

function lsGet(key, fallback) {
  try { const v = localStorage.getItem(key); return v == null ? fallback : JSON.parse(v); } catch (e) { return fallback; }
}
function lsSet(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* 저장소를 못 쓰면 이번 화면에서만 */ }
}

function roomVariant() {
  const v = lsGet('br-room-variant', 'theme');
  return ROOM_VARIANTS.some(x => x.id === v) ? v : 'theme';
}

function roomVariantBarHTML() {
  const cur = roomVariant();
  return `<div class="rv-bar" role="group" aria-label="개인 방 보기">
    ${ROOM_VARIANTS.map(v => `<button class="rv-tab${v.id === cur ? ' on' : ''}" data-room-variant="${v.id}" aria-pressed="${v.id === cur}">${v.name}</button>`).join('')}
  </div>`;
}

function fmtDay(ts) {
  return new Date(ts).toLocaleDateString('ko-KR', { month: 'long', day: 'numeric' });
}

// ---------- A. 작업 프로필 ----------

// 최근 12주 활동: 하루 한 칸, 그날 담은 기록 수만큼 진하게
function activityGridHTML(items) {
  const DAY = 86400000;
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const start = today.getTime() - (7 * 12 - 1 + today.getDay()) * DAY; // 12주 전 일요일부터
  const counts = new Map();
  items.forEach(i => { const d = new Date(i.createdAt); d.setHours(0, 0, 0, 0); counts.set(d.getTime(), (counts.get(d.getTime()) || 0) + 1); });
  const cells = [];
  for (let t = start; t <= today.getTime(); t += DAY) {
    const n = counts.get(t) || 0;
    const lv = n === 0 ? 0 : n === 1 ? 1 : n <= 3 ? 2 : 3;
    cells.push(`<i class="lv${lv}" title="${fmtDay(t)} · 기록 ${n}개"></i>`);
  }
  const days = [...counts.keys()].filter(t => t >= start).length;
  const week = items.filter(i => i.createdAt >= today.getTime() - 6 * DAY).length;
  const byType = {};
  items.forEach(i => { byType[i.type] = (byType[i.type] || 0) + 1; });
  const topType = Object.entries(byType).sort((a, b) => b[1] - a[1])[0];
  return `<div class="pf-activity">
    <div>
      <div class="pf-grid" aria-hidden="true">${cells.join('')}</div>
      <p class="pf-note">최근 12주 중 <b>${days}일</b> 기록했어요</p>
    </div>
    <dl class="pf-sum">
      <div><dt>전체 기록</dt><dd>${items.length}</dd></div>
      <div><dt>최근 7일</dt><dd>${week}</dd></div>
      <div><dt>가장 많이 담은 것</dt><dd class="txt">${topType ? esc((TYPE_META[topType[0]] || {}).label || topType[0]) : '-'}</dd></div>
      <div><dt>마지막 기록</dt><dd class="txt">${items[0] ? (typeof timeAgo === 'function' ? timeAgo(items[0].createdAt) : fmtDay(items[0].createdAt)) : '-'}</dd></div>
    </dl>
  </div>`;
}

function pfCardHTML(it) {
  const meta = TYPE_META[it.type] || {};
  const src = it.type === 'work' && it.work && typeof SOURCES !== 'undefined' ? SOURCES[it.work.source] : null;
  const body = String(it.content || '').replace(/\s+/g, ' ').trim();
  return `<button class="pf-card" data-item-open="${esc(it.id)}">
    <span class="pf-card-type">${esc(src ? src.name : meta.label || it.type)}</span>
    <b class="pf-card-title">${esc(it.title)}</b>
    ${body ? `<span class="pf-card-body">${esc(body.slice(0, 120))}</span>` : ''}
    <span class="pf-card-foot">${(it.keywords || []).slice(0, 2).map(k => `<em>${esc(k)}</em>`).join('')}<time>${fmtDay(it.createdAt)}</time></span>
  </button>`;
}

function profileViewHTML(m, p) {
  const types = Object.keys(TYPE_META).filter(t => p.items.some(i => i.type === t));
  const shown = pfFilter === 'all' ? p.items : p.items.filter(i => i.type === pfFilter);
  const maxTheme = Math.max(1, ...p.themes.map(t => t.score));
  return `<div class="pf">
    <div class="pf-main">
      <section class="pf-sec">
        <h2 class="pf-h">활동</h2>
        ${activityGridHTML(p.items)}
      </section>
      <section class="pf-sec">
        <div class="pf-head-row">
          <h2 class="pf-h">작업 <span>${p.items.length}</span></h2>
          <div class="pf-filters" role="group" aria-label="종류로 거르기">
            ${[['all', '전체', p.items.length], ...types.map(t => [t, TYPE_META[t].label, p.items.filter(i => i.type === t).length])].map(([id, label, n]) =>
              `<button class="pf-filter${pfFilter === id ? ' on' : ''}" data-pf-filter="${id}" aria-pressed="${pfFilter === id}">${label} <span>${n}</span></button>`).join('')}
          </div>
        </div>
        <div class="pf-cards">${shown.slice(0, 24).map(pfCardHTML).join('') || '<p class="muted">아직 담은 기록이 없어요. 아래 기록 담기에서 첫 기록을 남겨 보세요.</p>'}</div>
        ${shown.length > 24 ? `<p class="pf-note">최근 24개만 보여요 · 전체 ${shown.length}개는 타임라인에서 볼 수 있어요</p>` : ''}
      </section>
    </div>
    <aside class="pf-side">
      <section class="pf-sec">
        <h2 class="pf-h">관심 주제</h2>
        ${p.themes.length ? `<ul class="pf-bars">${p.themes.slice(0, 6).map(t => `<li><span>${esc(t.theme.name)}</span><i style="--w:${Math.round(t.score / maxTheme * 100)}%"></i><b>${t.score}</b></li>`).join('')}</ul>` : '<p class="muted sm">기록이 쌓이면 나타나요.</p>'}
      </section>
      <section class="pf-sec">
        <h2 class="pf-h">자주 쓴 말</h2>
        <div class="pf-words">${p.keywords.map(k => `<span>${esc(k)}</span>`).join('') || '<p class="muted sm">아직 없어요.</p>'}</div>
      </section>
      <section class="pf-sec pf-room">
        <h2 class="pf-h">방</h2>
        <button class="pf-room-btn" data-room-variant="theme" aria-label="${esc(m.name)}의 방 그림으로 보기">${roomHTML(m.id, { mini: true })}</button>
      </section>
    </aside>
  </div>`;
}

// ---------- B. 취향 맵 ----------

const TASTE_GROUPS = [
  { id: 'field', name: '관심 분야', options: THEMES.map(t => t.name) },
  { id: 'style', name: '작업 스타일', options: ['아침형', '밤형', '혼자 깊게', '같이 빠르게', '글로 정리', '말로 정리', '그림으로 생각', '마감 직전 몰입'] },
  { id: 'role', name: '맡고 싶은 일', options: ['아이디어 내기', '자료 조사', '정리·문서', '디자인', '개발', '발표', '일정 관리'] },
  { id: 'tool', name: '자주 쓰는 도구', options: ['Notion', 'Figma', 'GitHub', '카카오톡', 'ChatGPT', 'Claude', 'Google Docs', 'Miro'] },
];

// 고른 게 없으면 기록에서 찾은 관심 분야로 채운다 (picked: false)
function tasteOf(memberId, p) {
  const saved = lsGet(`br-taste:${memberId}`, null);
  if (saved) return { ...saved, picked: true };
  return { field: p.themes.slice(0, 3).map(t => t.theme.name), style: [], role: [], tool: [], picked: false };
}

function toggleTaste(memberId, group, value) {
  const p = profile(memberId);
  const cur = tasteOf(memberId, p);
  const list = new Set(cur[group] || []);
  list.has(value) ? list.delete(value) : list.add(value);
  const next = { field: cur.field || [], style: cur.style || [], role: cur.role || [], tool: cur.tool || [], [group]: [...list] };
  lsSet(`br-taste:${memberId}`, next);
}

function tasteLine(t) {
  const field = t.field.slice(0, 2).join('·');
  const parts = [field && `${field}에 끌리는`, t.style[0], t.role[0] && `${t.role[0]} 담당`].filter(Boolean);
  return parts.length ? parts.join(' ') : '아직 고른 취향이 없어요';
}

// 지도: 가운데 사람 → 안쪽 고리는 고른 취향(분야는 위, 스타일은 오른쪽, 역할은 아래, 도구는 왼쪽)
// → 바깥 고리는 기록에서 많이 나온 말. 말이 고른 분야에 속하면 그 분야와 선으로 잇는다.
function tasteMapSVG(m, p, t) {
  const W = 1000, H = 560, cx = W / 2, cy = H / 2;
  const sectors = { field: -90, style: 0, role: 90, tool: 180 };
  const nodes = [];
  Object.entries(sectors).forEach(([g, mid]) => {
    const list = (t[g] || []).slice(0, 6);
    const span = Math.min(70, 16 * list.length);
    list.forEach((name, i) => {
      const a = (mid - span / 2 + (list.length > 1 ? span * i / (list.length - 1) : span / 2)) * Math.PI / 180;
      nodes.push({ g, name, x: cx + Math.cos(a) * 250, y: cy + Math.sin(a) * 150 });
    });
  });
  // 기록 키워드: 많이 나온 순, 그 말이 가장 자주 함께 나온 주제
  const kw = new Map();
  p.items.forEach(i => (i.keywords || []).forEach(k => {
    const e = kw.get(k) || { k, n: 0, th: {} };
    e.n++;
    (i.themes || []).forEach(id => { e.th[id] = (e.th[id] || 0) + 1; });
    kw.set(k, e);
  }));
  const words = [...kw.values()].sort((a, b) => b.n - a.n).slice(0, 12);
  const maxN = Math.max(1, ...words.map(w => w.n));
  const outer = words.map((w, i) => {
    const a = (-75 + i * (360 / Math.max(words.length, 1))) * Math.PI / 180;
    const top = Object.entries(w.th).sort((x, y) => y[1] - x[1])[0];
    const theme = top ? THEME_BY_ID[top[0]] : null;
    return { ...w, x: cx + Math.cos(a) * 420, y: cy + Math.sin(a) * 232, theme: theme && theme.name, r: 4 + 7 * w.n / maxN };
  });
  const pill = (x, y, text, cls) => {
    const w = [...text].length * 12.5 + 26;
    return `<g class="tm-pill ${cls}"><rect x="${x - w / 2}" y="${y - 15}" width="${w}" height="30" rx="15"/><text x="${x}" y="${y + 5}" text-anchor="middle">${esc(text)}</text></g>`;
  };
  const links = [
    ...nodes.map(n => `<line class="tm-l1" x1="${cx}" y1="${cy}" x2="${n.x}" y2="${n.y}"/>`),
    ...outer.flatMap(o => nodes.filter(n => n.g === 'field' && n.name === o.theme).map(n => `<line class="tm-l2" x1="${n.x}" y1="${n.y}" x2="${o.x}" y2="${o.y}"/>`)),
  ].join('');
  const labels = Object.entries(sectors).map(([g, mid]) => {
    if (!(t[g] || []).length) return '';
    const a = mid * Math.PI / 180;
    const name = TASTE_GROUPS.find(x => x.id === g).name;
    return `<text class="tm-cat" x="${cx + Math.cos(a) * 140}" y="${cy + Math.sin(a) * 92 + 4}" text-anchor="middle">${name}</text>`;
  }).join('');
  return `<svg class="tm-map" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(m.name)}의 취향 지도: ${esc(tasteLine(t))}" style="--mc:${m.color}">
    <ellipse class="tm-ring" cx="${cx}" cy="${cy}" rx="250" ry="150"/><ellipse class="tm-ring" cx="${cx}" cy="${cy}" rx="420" ry="232"/>
    ${links}${labels}
    ${outer.map(o => `<g class="tm-word"><title>${esc(o.k)} · 기록 ${o.n}개</title><circle cx="${o.x}" cy="${o.y}" r="${o.r}"/><text x="${o.x}" y="${o.y + o.r + 15}" text-anchor="middle">${esc(o.k)}</text></g>`).join('')}
    ${nodes.map(n => pill(n.x, n.y, n.name, `g-${n.g}`)).join('')}
    <circle class="tm-me" cx="${cx}" cy="${cy}" r="50"/><text class="tm-me-t" x="${cx}" y="${cy + 7}" text-anchor="middle">${esc(m.name)}</text>
  </svg>`;
}

function tasteViewHTML(m, p, mine) {
  const t = tasteOf(m.id, p);
  const picker = TASTE_GROUPS.map(g => `<div class="tm-group">
      <h3>${g.name}</h3>
      <div class="tm-opts">${g.options.map(o => {
        const on = (t[g.id] || []).includes(o);
        return mine
          ? `<button class="tm-opt${on ? ' on' : ''}" data-taste-group="${g.id}" data-taste="${esc(o)}" aria-pressed="${on}">${esc(o)}</button>`
          : on ? `<span class="tm-opt on">${esc(o)}</span>` : '';
      }).join('')}</div>
    </div>`).join('');
  return `<div class="tm">
    <div class="tm-stage">
      <p class="tm-line"><span>${esc(m.name)}은(는)</span> ${esc(tasteLine(t))}</p>
      ${tasteMapSVG(m, p, t)}
      <p class="tm-legend"><span class="k1"></span>고른 취향 <span class="k2"></span>기록에서 많이 나온 말 (클수록 자주) ${t.picked ? '' : '· 아직 고르지 않아 기록에서 찾은 분야로 채웠어요'}</p>
    </div>
    <div class="tm-picker">
      <h2 class="pf-h">${mine ? '좋아하는 것 고르기' : `${esc(m.name)}님이 고른 취향`}</h2>
      ${mine ? '<p class="pf-note">고를 때마다 지도가 바로 바뀌어요. 여러 개 골라도 돼요.</p>' : ''}
      ${picker}
    </div>
  </div>`;
}

// ---------- C. 방 테마 ----------

function themePickerHTML(m, mine) {
  const cur = roomTheme(m.id);
  return `<div class="th-pick" role="group" aria-label="방 테마">
    <span class="rv-bar-label">방 테마</span>
    ${ROOM_THEMES.map(t => `<button class="th-opt${t.id === cur ? ' on' : ''}" data-room-theme="${t.id}" data-member="${esc(m.id)}" aria-pressed="${t.id === cur}" title="${esc(t.note)}" ${mine ? '' : 'disabled'}>
      <i class="th-swatch th-${t.id}" aria-hidden="true"></i>${t.name}</button>`).join('')}
  </div>`;
}

// ---------- 누르기 ----------

function roomViewsClick(t) {
  const v = t.closest('[data-room-variant]');
  if (v) { lsSet('br-room-variant', v.dataset.roomVariant); render(); return true; }
  const th = t.closest('[data-room-theme]');
  if (th) {
    try { localStorage.setItem(`br-room-theme:${th.dataset.member}`, th.dataset.roomTheme); } catch (e) { /* 이번 화면에서만 */ }
    render(); return true;
  }
  const id = state.roomId || state.meId;
  // 거르기·취향 고르기는 그 부분만 다시 그린다 (화면 전체가 깜빡이지 않게)
  const redraw = (sel, html) => { const el = document.querySelector(sel); if (el) el.outerHTML = html; else render(); };
  const f = t.closest('[data-pf-filter]');
  if (f) { pfFilter = f.dataset.pfFilter; redraw('.pf', profileViewHTML(member(id), profile(id))); return true; }
  const card = t.closest('[data-item-open]');
  if (card) { if (typeof openItemPanel === 'function') openItemPanel(card.dataset.itemOpen); return true; }
  const opt = t.closest('[data-taste]');
  if (opt) {
    toggleTaste(id, opt.dataset.tasteGroup, opt.dataset.taste);
    redraw('.tm', tasteViewHTML(member(id), profile(id), id === state.meId));
    document.querySelector(`[data-taste-group="${opt.dataset.tasteGroup}"][data-taste="${CSS.escape(opt.dataset.taste)}"]`)?.focus();
    return true;
  }
  return false;
}
