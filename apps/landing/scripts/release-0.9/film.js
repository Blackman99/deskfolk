// The Deskfolk 0.9.0 release film: the reel's cast (Mochi, Pudding and the Reviewer) presents 0.9.0 on the native
// app's own surfaces, redrawn (apps/desktop-nsh). film.seek(t) poses everything from t alone and resolves once the
// sprites it chose have decoded.
// Timeline (120 BPM, a bar every 2 s, the 0.1.0 film's music edit):
//   0–4    0.8.0 turns over to 0.9.0, 17 updates, platform chips
//   4–10   Live pages on desktop: page head, metrics, chart, table, right-click Quote to composer, Reattach/Closed popover
//   10–14  Right-click Translate (breakdown, dusk): selected text -> right-click Translate -> floating card + model pill
//   14–19  Phone adaptive Live pages: cards + filter chips -> Sort & filter sheet -> row detail with form controls -> composer quote
//   19–24  Desktop memory overhaul & split-scroll sidebar: before/after footprint bars + Project message editing & TunePicker
//   24–26.5 And more (6 chips)
//   26.5–30.5 The mark and end card (URL on the 28.0 hit)
import { clamp, lerp, inv, E, css, h } from '/launch/lib.js';
import { STR } from './strings.js';

const LANG = new URLSearchParams(location.search).get('lang') === 'en' ? 'en' : 'zh';
const S = STR[LANG];
const P = S.platforms;
const DURATION = 30.5;
const FPS = 30;
const GY = 905;
let SP = null;
let FOLK = null;

const KD = 1.25, KPH = 0.88;
const DESK = { x: 96, y: 244, w: 1300, h: 780 }, WIN = { x: 34, y: 28, w: 1232, h: 724 };
const SIDE = 248;

const FILE = 'M14 3H7.5A2.5 2.5 0 0 0 5 5.5v13A2.5 2.5 0 0 0 7.5 21h9a2.5 2.5 0 0 0 2.5-2.5V8z';
const FOLDER = 'M3 7.5A2.5 2.5 0 0 1 5.5 5H9l2 2h7.5A2.5 2.5 0 0 1 21 9.5v7a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 16.5z';
const GEAR = 'M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z';
const ICONS = {
  x: [{ p: 'M6 6l12 12M18 6 6 18' }],
  check: [{ p: 'm5 12.5 4.5 4.5L19 7.5' }],
  'chevron-down': [{ p: 'm6 9 6 6 6-6' }],
  'chevron-left': [{ p: 'm15 6-6 6 6 6' }],
  'chevron-right': [{ p: 'm9 6 6 6-6 6' }],
  folder: [{ p: FOLDER }],
  file: [{ p: FILE }, { p: 'M14 3v5h5' }],
  inbox: [{ p: 'M3 13l2-7h14l2 7v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z' }, { p: 'M3 13h5l2 3h4l2-3h5' }],
  activity: [{ p: 'M22 12h-4l-3 9L9 3l-3 9H2' }],
  target: [{ c: [12, 12, 9] }, { c: [12, 12, 5] }, { c: [12, 12, 1.5] }],
  search: [{ c: [11, 11, 7] }, { p: 'm20 20-3.5-3.5' }],
  settings: [{ p: GEAR }, { c: [12, 12, 3] }],
  grid: [{ r: [3.5, 3.5, 7, 7, 1.5] }, { r: [13.5, 3.5, 7, 7, 1.5] }, { r: [3.5, 13.5, 7, 7, 1.5] }, { r: [13.5, 13.5, 7, 7, 1.5] }],
  'sidebar-close': [{ r: [3, 3, 18, 18, 2.5] }, { p: 'M9 3v18' }, { p: 'm16 15-3-3 3-3' }],
  gauge: [{ p: 'm12 14 4-4' }, { p: 'M3.3 19a10 10 0 1 1 17.4 0' }],
  'git-branch': [{ p: 'M6 3v12' }, { c: [18, 6, 3] }, { c: [6, 18, 3] }, { p: 'M18 9a9 9 0 0 1-9 9' }],
  bot: [{ r: [4, 8, 16, 12, 3] }, { p: 'M12 8V4' }, { c: [9, 14, 1], f: 1 }, { c: [15, 14, 1], f: 1 }],
  refresh: [{ p: 'M21 12a9 9 0 1 1-2.64-6.36' }, { p: 'M21 3v6h-6' }],
  sliders: [{ p: 'M4 7h16M4 17h16' }, { c: [9, 7, 2.2] }, { c: [15, 17, 2.2] }],
  sparkles: [{ p: 'M9.9 15.5a2 2 0 0 0-1.4-1.4l-6.1-1.6a.5.5 0 0 1 0-1l6.1-1.6a2 2 0 0 0 1.4-1.4l1.6-6.1a.5.5 0 0 1 1 0l1.6 6.1a2 2 0 0 0 1.4 1.4l6.1 1.6a.5.5 0 0 1 0 1l-6.1 1.6a2 2 0 0 0-1.4 1.4l-1.6 6.1a.5.5 0 0 1-1 0z' }, { p: 'M20 3v4M22 5h-4' }],
  layout: [{ r: [3, 3, 18, 18, 2.5] }, { p: 'M3 9h18M9 21V9' }],
  languages: [{ p: 'm5 8 6 6M4 14l6-6 2-3M2 5h12M7 2h1' }, { p: 'm22 22-5-10-5 10M14 18h6' }],
  quote: [{ p: 'M3 21c3 0 7-1 7-8V5c0-1.25-.756-2.017-2-2H4c-1.25 0-2 .75-2 1.972V11c0 1.25.75 2 2 2 1 0 1 0 1 1v1c0 1-1 2-2 2s-1 .008-1 1.031V20c0 1 0 1 1 1z' }, { p: 'M15 21c3 0 7-1 7-8V5c0-1.25-.757-2.017-2-2h-4c-1.25 0-2 .75-2 1.972V11c0 1.25.75 2 2 2h.75c0 2.25.25 4-2.75 4v3c0 1 0 1 1 1z' }],
  copy: [{ r: [9, 9, 12, 12, 2] }, { p: 'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1' }],
  expand: [{ p: 'M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7' }],
  send: [{ p: 'M12 19V5M5 12l7-7 7 7' }],
  code: [{ p: 'm16 18 6-6-6-6M8 6l-6 6 6 6' }],
  edit: [{ p: 'M12 20h9' }, { p: 'M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z' }]
};
function ic(name, role, k = 1, style = '') {
  const px = +(role * k).toFixed(2), fill = s => s.f ? ' fill="currentColor" stroke="none"' : '';
  const shapes = ICONS[name].map(s => s.p ? `<path d="${s.p}"${fill(s)}/>` : s.c ? `<circle cx="${s.c[0]}" cy="${s.c[1]}" r="${s.c[2]}"${fill(s)}/>`
    : `<rect x="${s.r[0]}" y="${s.r[1]}" width="${s.r[2]}" height="${s.r[3]}" rx="${s.r[4]}"${fill(s)}/>`).join('');
  return `<svg class="glyph" width="${px}" height="${px}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${(38.4 / role).toFixed(3)}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"${style ? ` style="${style}"` : ''}>${shapes}</svg>`;
}
const I = {
  cta: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5M5.5 11.5L12 5l6.5 6.5"/></svg>',
  pointer: '<svg viewBox="0 0 22 30" width="44" height="60"><path d="M2.5 2.2v21.6l5.6-5.5 3.6 8.7 3.6-1.5-3.5-8.6h7.8z" fill="#111" stroke="#fff" stroke-width="1.9" stroke-linejoin="round"/></svg>'
};
function markSVG(size) {
  return `<svg class="mark" width="${size}" height="${size}" viewBox="0 0 64 64"><path d="M22 6h20a16 16 0 0 1 16 16v14a16 16 0 0 1-16 16H24.5L11 61.5c-1.2 1-2.9.1-2.7-1.4L9.6 50A16 16 0 0 1 6 40V22A16 16 0 0 1 22 6Z" fill="#146a7c"/>` +
    `<circle class="mf" cx="25" cy="29" r="10.5" fill="#ffffff"/><circle class="mm" cx="39.5" cy="29" r="10.5" fill="#f0ab3d" stroke="#146a7c" stroke-width="3"/></svg>`;
}
const agentTile = (cls, letter, sm = false) => `<span class="atile${sm ? ' sm' : ''} ${cls}">${letter}</span>`;
const setText = (el, s) => { if (el.textContent !== s) el.textContent = s; };

// ---- folk avatars
const CHARACTERS = ['pudding', 'taro', 'sakura', 'matcha', 'caramel', 'sesame', 'blueberry'];
function hashCode(name) { let hh = 0; for (let i = 0; i < name.length; i++) { hh = ((hh << 5) - hh) + name.charCodeAt(i); hh &= hh; } return Math.abs(hh); }
function mixHash(hash) { let hh = hash >>> 0; hh ^= hh >>> 16; hh = Math.imul(hh, 0x85ebca6b); hh ^= hh >>> 13; hh = Math.imul(hh, 0xc2b2ae35); hh ^= hh >>> 16; return hh >>> 0; }
function folkLook(name) {
  const hash = hashCode(name);
  let hh = mixHash(hash);
  const pick = list => { const v = list[hh % list.length]; hh = Math.floor(hh / list.length); return v; };
  pick([0, 1, 2, 3, 4, 5, 6]);
  const eyes = pick(['dot', 'happy', 'wink']), mouth = pick(['smile', 'open', 'cat']);
  pick([null, 'sprout', 'antenna', 'bow', 'headphones']);
  const mirror = pick([false, true]); pick([true, false, false]);
  const character = pick(CHARACTERS);
  return { hash, eyes, mouth, mirror, character };
}
let layerURL = null;
function folk(name) {
  const look = folkLook(name), urls = layerURL;
  const el = h('div', 'folk');
  h('div', 'fsh', null, el);
  const mir = h('div', 'fl', null, el);
  if (look.mirror) mir.style.transform = 'scaleX(-1)';
  const fig = h('div', 'fl', null, mir);
  const img = (parent, layer) => {
    if (!urls[layer]) return null;
    const im = h('img', null, null, parent);
    im.src = urls[layer]; im.decoding = 'sync'; return im;
  };
  const part = p => `${look.character}-${p}`;
  img(fig, part('body')); img(fig, part('antenna'));
  const armL = h('div', 'fl', null, fig), armR = h('div', 'fl', null, fig);
  img(armL, part('arm-l')); img(armL, part('held-l')); img(armR, part('arm-r')); img(armR, part('held-r'));
  const eyes = img(fig, `eyes-${look.eyes}`), closed = img(fig, 'eyes-closed');
  img(fig, `mouth-${look.mouth}`); img(fig, part('front'));
  const blinkDelay = (look.hash % 52) * 100;
  return {
    el,
    set(t) {
      const ms = t * 1000, b = (((ms - blinkDelay) % 5200) + 5200) % 5200 / 5200, shut = b > 0.935 && b < 0.965;
      eyes.style.opacity = shut ? 0 : 1; closed.style.opacity = shut ? 1 : 0;
    }
  };
}
function folkBox(name, edge, k) {
  const box = h('span', null, null);
  Object.assign(box.style, { display: 'inline-block', position: 'relative', width: `${edge * k}px`, height: `${edge * k}px`, flex: 'none' });
  const f = folk(name); box.appendChild(f.el);
  return { box, f };
}

// ---- cast & timeline helpers
const stage = document.getElementById('stage');
let pending = [];
class Actor {
  constructor(who) {
    this.who = who;
    this.el = h('div', 'mascot', null, stage);
    this.shadow = h('div', 'shadow', null, this.el);
    this.img = h('img', null, null, this.el);
    this.img.decoding = 'sync';
    this.on = false;
  }
  pose({ clip, at, x, y = GY, air = 0, s = 460, flip = false, o = 1, loop = false }) {
    this.on = true;
    const n = SP[this.who][clip];
    let f = Math.floor(at * FPS + 1e-6);
    f = loop ? ((f % n) + n) % n : clamp(f, 0, n - 1);
    const src = `/sprites/${this.who}/${clip}/${String(f + 1).padStart(4, '0')}.png`;
    if (this.img.getAttribute('src') !== src) { this.img.setAttribute('src', src); pending.push(this.img.decode().catch(() => {})); }
    css(this.el, { x: x - s / 2, y: y - air - SP.feetY * s, width: s, height: s, opacity: o });
    this.img.style.transform = flip ? 'scaleX(-1)' : 'none';
    const k = clamp(1 - air / 700, 0.2, 1), sw = s * 0.4 * k;
    css(this.shadow, { left: (s - sw) / 2, top: SP.feetY * s - s * 0.035 * k + air, width: sw, height: s * 0.07 * k, opacity: 0.9 * k });
  }
}
function seq(t, list) { let cur = list[0]; for (const it of list) if (t >= it[0]) cur = it; return { clip: cur[1], at: t - cur[0], loop: !!cur[2] }; }
const hopX = (t, t0, a, b) => lerp(a, b, E.inOut(inv(t0 + 0.08, t0 + 0.44, t)));
const show = (el, on) => { el.style.visibility = on ? 'visible' : 'hidden'; return on; };
const shown = (el, on) => { el.style.display = on ? '' : 'none'; show(el, on); return on; };
function panel(el, t, a, b, x, y) {
  el.style.display = t >= a && t < b ? '' : 'none';
  if (!show(el, t >= a && t < b)) return false;
  const u = E.out4(inv(a, a + 0.4, t)), o = E.in(inv(b - 0.3, b, t));
  el.style.transformOrigin = '50% 50%';
  css(el, { x, y: y + lerp(40, 0, u) - 24 * o, s: lerp(0.97, 1, u), opacity: Math.min(u, 1 - o) });
  return true;
}

const R = {};
function deskWindow(k) {
  const desk = h('div', 'abs desk', null, stage);
  css(desk, { width: DESK.w, height: DESK.h });
  const wallHTML = `<div class="wall" style="width:${DESK.w}px;height:${DESK.h}px"></div>`;
  desk.insertAdjacentHTML('beforeend', wallHTML);
  const w = h('div', 'abs win', null, desk);
  css(w, { x: WIN.x, y: WIN.y, width: WIN.w, height: WIN.h });
  w.style.setProperty('--k', k);
  const blur = h('div', 'blur', wallHTML, w);
  css(blur, { left: -WIN.x, top: -WIN.y, width: DESK.w, height: DESK.h });
  h('div', 'wash', null, w); h('div', 'shellg', null, w);
  const frame = h('div', 'sframe', null, w); frame.style.width = `${SIDE * k}px`;
  const main = h('div', 'main', null, w); main.style.left = `${(SIDE * k).toFixed(2)}px`;
  h('div', 'lights', '<i></i><i></i><i></i>', w);
  return { desk, win: w, k, frame, main };
}

function sidebar(W, { gitBadge = '0 ↑15', activeProj = null, liveUnread = 2 } = {}) {
  const k = W.k, sb = h('div', 'sb', null, W.frame);
  sb.style.width = `${SIDE * k}px`;
  h('div', 'brand', `${markSVG(20 * k)}<span class="sp"></span><span class="tg">${ic('activity', 18, k)}</span><span class="tg">${ic('target', 18, k)}</span><span class="tg">${ic('sidebar-close', 18, k)}</span>`, sb);
  h('div', 'srch', `<span class="si">${ic('search', 14, k)}</span><span>${S.search}</span><kbd>⌘K</kbd>`, sb);
  const folks = [];
  const list = h('div', 'list', null, sb);
  // Collapsible live strip with unread badge (0.9.0)
  h('div', 'live-hd', `${ic('chevron-right', 11, k)}<span class="ldot"></span><span>${S.liveStrip}</span><span class="lcnt">${S.liveCount}</span>${liveUnread ? `<span class="ubadge">${liveUnread}</span>` : ''}`, list);
  h('div', 'ghead first', `${ic('chevron-down', 12, k)}<span>${S.botsTab}</span><span class="gadd">+</span>`, list);
  S.bots.forEach(b => {
    const row = h('div', 'row', null, list);
    const av = h('span', 'av', null, row);
    const fb = folkBox(b.name, 28, k); folks.push(fb.f); av.appendChild(fb.box);
    h('div', 'tx', `<div class="l1"><span class="t">${b.name}</span>${b.unread ? `<span class="ubadge">${b.unread}</span>` : `<span class="rt">${b.time}</span>`}</div><div class="l2"><span class="s">${b.prev}</span></div>`, row);
  });
  // Resizable split-scroll divider between Bots and Projects (0.9.0)
  h('div', 'split-seam', '<i></i>', list);
  h('div', 'ghead', `${ic('chevron-down', 12, k)}<span>${S.section}</span><span class="gadd">+</span>`, list);
  h('div', 'dirrow', `${ic('chevron-down', 12, k)}${ic('folder', 14, k)}<span>deskfolk</span><span class="git-pill">${ic('git-branch', 10, k)}${gitBadge}</span>`, list);
  const ps = h('div', 'psess', null, list);
  if (activeProj) {
    h('div', 'row on', `<span class="av">${agentTile(activeProj.cls, activeProj.letter)}</span><div class="tx"><div class="l1"><span class="t">${activeProj.title}</span><span class="rt">${activeProj.time}</span></div><div class="l2"><span class="s">${activeProj.sub}</span></div></div>`, ps);
  }
  h('div', 'foot', `<span class="fa">${ic('folder', 14, k)}<span>${S.workspace}</span></span><span class="fa">${ic('grid', 14, k)}<span>${S.tools}</span></span><span class="fa end">${ic('settings', 14, k)}</span>`, sb);
  return { sb, folks };
}

function build() {
  R.dim = document.getElementById('dusk');
  R.cast = { mochi: new Actor('mochi'), pudding: new Actor('pudding'), reviewer: new Actor('reviewer') };

  // ---- 0–4: 0.8.0 -> 0.9.0
  R.badge = h('div', 'abs', null, stage);
  R.bMark = h('div', 'abs', markSVG(200), R.badge);
  R.bWord = h('div', 'abs word', S.word, R.badge);
  const [major, minor, patch] = S.version.split('.'), [, fromMinor] = S.from.split('.');
  R.ver = h('div', 'abs ver', `<span>${major}.</span><span class="roll"><span class="col"><span>${fromMinor}</span><span>${minor}</span></span></span><span>.${patch}</span>`, R.badge);
  R.roll = R.ver.querySelector('.roll'); R.rollCol = R.ver.querySelector('.col');
  R.count = h('div', 'abs pill count', `${ic('check', 12, 1.5)}${S.count}`, R.badge);
  R.plat = P.chips.map(c => h('div', 'abs platform', `${ic(c.icon || 'check', 16, 1.5)}<span>${c.text}</span>${c.tail ? `<span class="tail">· ${c.tail}</span>` : ''}`, stage));

  // ---- 4–10: Live pages on desktop
  const Lv = S.live, Lw = R.Lw = deskWindow(KD);
  Lw.side = sidebar(Lw, { gitBadge: Lv.projGit, activeProj: { cls: 'a-claude', letter: 'C', title: Lv.projTitle, time: '11:02', sub: Lv.projGit } });
  const lleaf = h('div', 'leaf', null, Lw.main);
  const ltabs = h('div', 'tabs', `<span class="tab"><span class="tav">${ic('bot', 14, KD)}</span><span>${Lv.chatTab}</span></span>` +
    `<span class="tab on"><span class="tav">${ic('layout', 14, KD)}</span><span>${Lv.tabTitle}</span></span>`, lleaf);
  Lw.plusBtn = h('span', 'tab-plus', '+', ltabs);
  const lcard = h('div', 'card', null, lleaf);
  // Terminal-style live page head (ADR 0120 addendum 1)
  h('div', 'lp-top', `<span class="from">${ic('bot', 13, KD)}<span>${Lv.fromSession}</span></span><span class="sp"></span>` +
    `<span class="btn secondary sm">${ic('code', 12, KD)}<span>${Lv.sourceBtn}</span></span>` +
    `<span class="btn danger sm">${Lv.endBtn}</span>`, lcard);
  const lbody = h('div', 'lp-body', null, lcard);
  // Page head (ADR 0120 addendum 2)
  h('div', 'lp-head', `<span class="icbox">${ic('layout', 18, KD)}</span>` +
    `<div class="meta"><div class="trow"><b>${Lv.pageTitle}</b><span class="gbadge brand">${Lv.pageStatus}</span></div><small>${Lv.pageSub}</small></div>` +
    `<span class="btn secondary sm">${ic('refresh', 12, KD)}<span>${Lv.refreshBtn}</span></span>`, lbody);
  // Metrics strip
  h('div', 'lp-metrics', Lv.metrics.map(m => `<div class="lp-mcard"><span class="mlab">${m.label}</span><div class="mrow"><strong>${m.val}</strong><span class="mdelta ${m.tone}">${m.delta}</span></div></div>`).join(''), lbody);
  // Grid: chart + structured table
  const lgrid = h('div', 'lp-grid', null, lbody);
  h('div', 'lp-sec', `<div class="shd"><span>${Lv.chartTitle}</span><small>bar</small></div>` +
    `<div class="lp-bars">${Lv.chartBars.map(b => `<div class="lp-bar-row"><span>${b.name}</span><div class="track"><div class="fill" style="width:${b.pct}%"></div></div><em>${b.pct}%</em></div>`).join('')}</div>`, lgrid);
  const tsec = h('div', 'lp-sec', `<div class="shd"><span>${Lv.tableTitle}</span><small>${Lv.tableCount}</small></div>` +
    `<div class="lp-tbl"><div class="lp-tr hd"><span>${Lv.cols[0]}</span><span>${Lv.cols[1]}</span><span>${Lv.cols[2]}</span></div>` +
    Lv.rows.map((r, i) => `<div class="lp-tr" data-row="${i}"><span class="tname">${r.name}</span><span><span class="gbadge ${r.tone}">${r.tag}</span></span><span class="pbar"><i><b style="width:${r.pct}%"></b></i><small>${r.pct}%</small></span></div>`).join('') +
    `</div>`, lgrid);
  Lw.targetRow = tsec.querySelector('[data-row="2"]');
  // Context menu for Quote to composer
  Lw.ctxMenu = h('div', 'ctx-menu', `<div class="ctx-item on q-item">${ic('quote', 13, KD)}<span>${Lv.menuQuote}</span></div>` +
    `<div class="ctx-item">${ic('copy', 13, KD)}<span>${Lv.menuCopy}</span></div>`, lcard);
  css(Lw.ctxMenu, { left: 560 * KD, top: 270 * KD });
  Lw.quoteMenuBtn = Lw.ctxMenu.querySelector('.q-item');
  // Toast after quoting
  Lw.toast = h('div', 'lp-toast', `${ic('check', 13, KD)}<span>${Lv.quoteToast}</span>`, lcard);
  // Reattach / Closed popover on +
  Lw.pop = h('div', 'lp-pop', `<div class="ph"><span>${Lv.popTitle}</span><span class="gbadge brand">${Lv.popReattach}</span></div>` +
    `<div class="prow on"><span class="tav" style="color:var(--accent)">${ic('layout', 15, KD)}</span><div><b>${Lv.popRows[0].name}</b><small>${Lv.popRows[0].meta}</small></div></div>` +
    `<div class="sec-lbl"><span>${Lv.popClosed}</span><span style="color:var(--accent)">${Lv.popClear}</span></div>` +
    `<div class="prow"><span class="tav" style="color:var(--muted)">${ic('layout', 15, KD)}</span><div><b>${Lv.popRows[1].name}</b><small>${Lv.popRows[1].meta}</small></div></div>`, lcard);

  // ---- 10–14: Right-click Translate
  const Tr = S.trans, Tw = R.Tw = deskWindow(KD);
  Tw.side = sidebar(Tw, { gitBadge: '0 ↑15', activeProj: { cls: 'a-agy', letter: 'A', title: Tr.tabTitle, time: '11:04', sub: Tr.sessionMeta } });
  const tleaf = h('div', 'leaf', null, Tw.main);
  h('div', 'tabs', `<span class="tab on"><span class="tav">${ic('languages', 14, KD)}</span><span>${Tr.tabTitle}</span></span>`, tleaf);
  const tcard = h('div', 'card', null, tleaf);
  h('div', 'chat-hd', `${agentTile('a-claude', 'C')}<b>${Tr.tabTitle}</b><small>${Tr.sessionMeta}</small>`, tcard);
  const tbd = h('div', 'chat-body', `<div class="chat-msg">${Tr.msgLead}<span class="sel">${Tr.msgSel}</span>${Tr.msgTail}</div>`, tcard);
  Tw.ctx = h('div', 'ctx-menu', `<div class="ctx-item">${ic('copy', 13, KD)}<span>${Tr.menuCopy}</span></div>` +
    `<div class="ctx-item on tr-item">${ic('languages', 13, KD)}<span>${Tr.menuTranslate}</span></div>` +
    `<div class="ctx-item">${ic('edit', 13, KD)}<span>${Tr.menuEdit}</span></div>`, tbd);
  css(Tw.ctx, { left: 205 * KD, top: 96 * KD });
  Tw.trBtn = Tw.ctx.querySelector('.tr-item');
  Tw.trCard = h('div', 'tr-card', `<div class="th">${ic('languages', 15, KD)}<b>${Tr.cardTitle}</b><div class="acts"><span>${ic('expand', 12, KD)}</span><span>${ic('x', 12, KD)}</span></div></div>` +
    `<div class="tbody">${Tr.cardBody}</div>` +
    `<div class="tfoot"><small>${Tr.cardBy}</small><span class="btn primary sm copy-tr">${ic('copy', 12, KD)}<span>${Tr.copyBtn}</span></span></div>`, tbd);
  Tw.copyBtn = Tw.trCard.querySelector('.copy-tr');
  Tw.copyLabel = Tw.copyBtn.querySelector('span');
  Tw.pill = h('div', 'tr-pill', `${ic('sparkles', 13, KD)}<span>${Tr.settingsPill}</span>`, tbd);

  // ---- 14–19: Phone responsive live pages
  buildPhone();

  // ---- 19–24: Desktop memory overhaul & project/sidebar upgrades
  const Pf = S.perf, Pw = R.Pw = deskWindow(KD);
  Pw.side = sidebar(Pw, { gitBadge: '0 ↑15', activeProj: { cls: 'a-claude', letter: 'C', title: Lv.projTitle, time: '11:06', sub: 'main · 0 ↑15' } });
  const pleaf = h('div', 'leaf', null, Pw.main);
  const ptabs = h('div', 'tabs', null, pleaf);
  Pw.tabMem = h('span', 'tab on', `<span class="tav">${ic('gauge', 14, KD)}</span><span>${Pf.tabMem}</span>`, ptabs);
  Pw.tabMore = h('span', 'tab', `<span class="tav">${ic('sliders', 14, KD)}</span><span>${Pf.tabMore}</span>`, ptabs);
  const pcard = h('div', 'card', null, pleaf);

  // View 1: Memory & speed benchmarks
  Pw.vMem = h('div', 'pane-view', null, pcard);
  const pwrap = h('div', 'perf-wrap', `<div class="perf-head"><h4>${Pf.memTitle}</h4><small>${Pf.memSub}</small></div>`, Pw.vMem);
  Pw.barEls = Pf.bars.map(b => {
    const c = h('div', 'perf-card', `<div class="prow1"><span>${b.name}</span><span class="pnums"><span class="old">${b.before}</span><span>→</span><span class="new">${b.after}</span><span class="gbadge ok">${b.save}</span></span></div>` +
      `<div class="perf-bars"><div class="perf-bar old"><i style="width:${b.beforeW}%"></i></div><div class="perf-bar new"><i class="new-fill" style="width:${b.beforeW}%"></i></div></div>`, pwrap);
    return { fill: c.querySelector('.new-fill'), beforeW: b.beforeW, afterW: b.afterW };
  });
  h('div', 'perf-pills', Pf.pills.map(t => `<span class="perf-pill">${ic('check', 12, KD)}<span>${t}</span></span>`).join(''), pwrap);

  // View 2: Project message editing, cascading TunePicker, Antigravity cleanup
  Pw.vMore = h('div', 'pane-view', null, pcard);
  h('div', 'upg-grid', `<div class="upg-box accent"><div class="uh"><span>${Pf.editTitle}</span><span class="gbadge ok">${Pf.editBadge}</span></div>` +
    `<div class="upg-diff"><span class="del">${Pf.editOld}</span><span class="ins">${Pf.editNew}</span></div></div>` +
    `<div class="upg-box"><div class="uh"><span>${Pf.tuneTitle}</span><span class="gbadge brand">TunePicker</span></div><div class="upg-path">${ic('sliders', 13, KD)}<span>${Pf.tunePath}</span></div></div>` +
    `<div class="upg-box"><div class="uh"><span>${Pf.agyTitle}</span><span class="gbadge muted">agy</span></div><div class="upg-meta">${Pf.agyMeta}</div></div>`, Pw.vMore);

  // ---- 24–26.5: And more
  R.more = S.more.map(m => h('div', 'abs morechip', `<span class="dot" style="width:40px;height:40px;background:var(--accent)">${ic('check', 12, 1.5)}</span><span>${m}</span>`, stage));

  // headlines & sublines
  R.heads = {}; R.subs = {};
  for (const k in S.h) R.heads[k] = h('div', `headline ${LANG}`, S.h[k], stage);
  for (const k in S.sub) R.subs[k] = h('div', 'subline', S.sub[k], stage);

  // end card
  R.markG = h('div', 'abs', markSVG(360), stage);
  css(R.markG, { width: 360, height: 360 }); R.markG.style.transformOrigin = '180px 180px';
  R.mf = R.markG.querySelector('.mf'); R.mm = R.markG.querySelector('.mm');
  R.end = h('div', 'abs', null, stage); css(R.end, { width: 1920, height: 1080 }); R.end.style.transformOrigin = '960px 540px';
  R.word = h('div', 'abs word', [...S.word].map(c => `<span class="ch" style="display:inline-block">${c}</span>`).join(''), R.end);
  R.endVer = h('div', 'abs ver small', S.version, R.end);
  R.tag = h('div', 'abs tagline', S.tagline, R.end);
  R.ctaRow = h('div', 'abs', `<span class="cta"><span style="width:38px;height:38px;transform:rotate(180deg);display:inline-block">${I.cta}</span>${S.cta}</span><span class="url">${S.url}</span>`, R.end);
  css(R.ctaRow, { display: 'flex', alignItems: 'center', gap: '36px' });
  R.fine = h('div', 'abs fine', `${P.fine} · ${S.fineRest}`, R.end);
  R.finer = h('div', 'abs finer', S.finer, R.end);

  R.pointer = h('div', null, I.pointer, stage); R.pointer.id = 'pointer';
  R.ripple = h('div', null, null, stage); R.ripple.id = 'ripple';
  R.touch = h('div', null, null, stage); R.touch.id = 'touch';
}

const PH = { w: 412, h: 892 }, BEZ = 12, PHONE = { x: 640, y: 248 };
function buildPhone() {
  const k = KPH, X = S.phone;
  const sw = PH.w * k, sh = PH.h * k;
  const el = R.ph = h('div', 'abs phone', null, stage);
  css(el, { width: sw + 2 * BEZ, height: sh + 2 * BEZ });
  el.style.setProperty('--k', k);
  h('div', 'body', null, el);
  const scr = R.phScr = h('div', 'scr', null, el);
  css(scr, { left: BEZ, top: BEZ, width: sw, height: sh });
  const wifi = `<svg width="${16 * k}" height="${16 * k}" viewBox="0 0 24 24"><path d="M12 20.5 1.5 8.8a15 15 0 0 1 21 0z" fill="currentColor"/></svg>`;
  h('div', 'sbar', `<span>${X.clock}</span><span class="cam"></span><span class="ic">${wifi}<span class="bat"></span></span>`, scr);
  h('div', 'hdl', null, scr);

  // Page 1: Phone live page cards + finger-sized filter chips + Sort & filter
  const L = R.phList = h('div', 'pg', null, scr);
  h('div', 'ph-hd', `${ic('layout', 18, k)}<div class="id"><b>${X.pageTitle}</b><small>${X.pageSub}</small></div>`, L);
  const chips = h('div', 'ph-chips', X.chips.map((c, i) => `<span class="ph-chip${i === 0 ? ' on' : ''}">${c}</span>`).join('') +
    `<span class="ph-chip sort">${ic('sliders', 13, k)}<span>${X.sortBtn}</span></span>`, L);
  R.phSortBtn = chips.querySelector('.sort');
  const cards = h('div', 'ph-cards', X.cards.map((c, i) => `<div class="ph-card${i === 1 ? ' hi target-card' : ''}"><div class="top"><b>${c.title}</b><span class="gbadge ${c.tone}">${c.badge}</span></div><small>${c.meta}</small></div>`).join(''), L);
  R.phCardTap = cards.querySelector('.target-card');
  h('div', 'ph-bbar', `<span class="ph-btab on">${ic('bot', 18, k)}<span>${X.nav[0]}</span></span>` +
    `<span class="ph-btab">${ic('folder', 18, k)}<span>${X.nav[1]}</span></span>` +
    `<span class="ph-btab">${ic('inbox', 18, k)}<span>${X.nav[2]}</span></span>` +
    `<span class="ph-btab">${ic('settings', 18, k)}<span>${X.nav[3]}</span></span>`, L);

  // Sort & filter bottom sheet
  R.phSheetBg = h('div', 'sheetbg', null, scr);
  R.phSheet = h('div', 'sheet', `<div class="grip"></div><div class="sh"><span>${X.sheetTitle}</span><span style="color:var(--accent)">${X.doneBtn}</span></div>` +
    `<div class="ssec">${X.sortHead}</div>` +
    X.sortOpts.map((o, i) => `<div class="sopt${i === 1 ? ' on' : ''}"><span>${o}</span>${i === 1 ? ic('check', 14, k) : ''}</div>`).join('') +
    `<div class="ssec">${X.filterHead}</div>` +
    `<div style="display:flex;gap:${6 * k}px">${X.chips.map((c, i) => `<span class="ph-chip${i === 1 ? ' on' : ''}">${c}</span>`).join('')}</div>`, scr);

  // Page 2: Row detail with Back to list + form controls + Quote to composer
  const D = R.phDetail = h('div', 'pg', null, scr);
  h('div', 'ph-hd', `${ic('chevron-left', 20, k)}<div class="id"><b>${X.detailTitle}</b><small>${X.backBtn}</small></div>`, D);
  h('div', 'ph-detail', `<div class="ph-card"><b>${X.detailTitle}</b><small>${X.detailMeta}</small></div>` +
    `<div class="ph-form-row"><span>${X.formLabel1}</span><span class="sw on"><i style="transform:translateX(${(15 * k).toFixed(1)}px)"></i></span></div>` +
    `<div class="ph-form-row"><span>${X.formLabel2}</span><span class="ph-slider"><i></i><b></b></span></div>`, D);
  const st = h('div', 'ph-sticky', `<span class="btn primary q-btn">${ic('quote', 14, k)}<span>${X.quoteBtn}</span></span>`, D);
  R.phQuoteBtn = st.querySelector('.q-btn');

  // Page 3: Composer prefilled after quoting
  const C = R.phChat = h('div', 'pg', null, scr);
  h('div', 'ph-hd', `${ic('chevron-left', 20, k)}<div class="id"><b>${X.chatTitle}</b><small>${S.live.pageTitle}</small></div>`, C);
  h('div', 'ph-chat-body', `<div class="ph-bot-bub"><span>${X.chatBotMsg}</span><span class="ph-lp-chip">${ic('layout', 13, k)}<span>${X.pageTitle}</span></span></div>` +
    `<div class="ph-draft"><p>${X.composerDraft}</p><span class="ph-send">${ic('send', 15, k)}</span></div>`, C);
}

const M = {};
function measure() {
  const w = el => el.getBoundingClientRect().width, hh = el => el.getBoundingClientRect().height;
  M.bWordW = w(R.bWord); M.bWordH = hh(R.bWord); M.verW = w(R.ver); M.countW = w(R.count);
  M.platW = R.plat.map(w); M.moreW = R.more.map(w);
  M.wordW = w(R.word); M.wordH = hh(R.word); M.endVerW = w(R.endVer); M.tagW = w(R.tag); M.ctaW = w(R.ctaRow); M.fineW = w(R.fine); M.finerW = w(R.finer);
  const room = (what, width, most) => { if (width > most) console.error(`overflow: ${what} is ${Math.round(width)} px, room ${most}`); };
  for (const k in R.heads) room(`headline ${k}`, w(R.heads[k]), 1920 - 120 - 40);
  for (const k in R.subs) room(`subline ${k}`, w(R.subs[k]), 1920 - 124 - 40);
  M.moreW.forEach((x, i) => room(`chip ${i}`, x, 900));
  room('platforms', M.platW.reduce((a, b) => a + b, 0) + 24 * (M.platW.length - 1), 1760);
  room('fine print', M.fineW, 1800); room('tagline', M.tagW, 1800);
}

const HEADS = { live: [4.05, 9.85], trans: [10.05, 13.85], phone: [14.05, 18.85], perf: [19.05, 23.85], more: [24.05, 26.25] };
function poseHeads(t) {
  for (const k in HEADS) {
    const [a, b] = HEADS[k], el = R.heads[k];
    if (show(el, t >= a - 0.05 && t <= b + 0.05)) {
      const i = E.out4(inv(a, a + 0.4, t)), o = E.in(inv(b - 0.22, b, t));
      css(el, { x: 0, y: lerp(46, 0, i) + lerp(0, -30, o), opacity: Math.min(i, 1 - o) });
      el.style.clipPath = `inset(${lerp(100, -20, i).toFixed(1)}% -20px -20px -20px)`;
    }
    const sub = R.subs[k];
    if (sub && show(sub, t >= a + 0.3 && t <= b)) {
      const i = E.out4(inv(a + 0.35, a + 0.75, t)), o = E.in(inv(b - 0.22, b, t));
      css(sub, { x: 0, y: lerp(20, 0, i), opacity: Math.min(i, 1 - o) });
    }
  }
}

function poseRoom(t) {
  css(document.getElementById('dots'), { x: -((t * 14) % 36), y: -((t * 9) % 36), opacity: 0.5 });
  R.dim.style.opacity = (0.22 * E.smooth(inv(10.5, 11.2, t)) * (1 - E.smooth(inv(13.4, 13.9, t)))).toFixed(3);
}

const POINTS = [
  // 4–10: click Quote in the composer -> click + for Live pages reattach popover
  { a: 5.85, at: 6.3, b: 6.65, from: [1460, 900], el: () => R.Lw.quoteMenuBtn, click: 6.35, center: true },
  { a: 7.75, at: 8.15, b: 8.5, from: [1100, 620], el: () => R.Lw.plusBtn, click: 8.2, center: true },
  // 10–14: click Translate in context menu -> click Copy translation
  { a: 10.95, at: 11.35, b: 11.65, from: [1460, 900], el: () => R.Tw.trBtn, click: 11.4, center: true },
  { a: 12.55, at: 12.9, b: 13.25, from: [980, 640], el: () => R.Tw.copyBtn, click: 12.95, center: true },
  // 19–24: click Projects & controls tab
  { a: 21.15, at: 21.5, b: 21.8, from: [1420, 900], el: () => R.Pw.tabMore, click: 21.55, center: true }
];
function target(p) {
  const r = p.el().getBoundingClientRect();
  return [r.left + r.width / 2, r.top + r.height / 2];
}
function posePointer(t) {
  let pos = null, click = null;
  POINTS.forEach(p => {
    if (t < p.a || t >= p.b) return;
    const [tx, ty] = target(p);
    const [fx, fy] = p.from;
    const u = E.inOut(inv(p.a + 0.05, p.at - 0.04, t));
    const ca = typeof p.click === 'number' ? p.click : p.at;
    const press = p.click && t > ca - 0.02 && t < ca + 0.07 ? 3 : 0;
    const fin = E.out(inv(p.a, p.a + 0.14, t));
    const fout = E.in(inv(p.b - 0.18, p.b, t));
    pos = { x: lerp(fx, tx - 6, u), y: lerp(fy, ty - 4, u) + press, o: Math.min(fin, 1 - fout) };
    if (p.click && t >= ca && t < ca + 0.42) click = { at: ca, x: tx, y: ty };
  });
  if (pos) css(R.pointer, { x: pos.x, y: pos.y, opacity: pos.o }); else R.pointer.style.opacity = 0;
  if (click) {
    const u = inv(click.at, click.at + 0.42, t);
    css(R.ripple, { x: click.x, y: click.y, s: lerp(0.25, 1.25, E.out(u)), opacity: 0.7 * (1 - u) });
  } else R.ripple.style.opacity = 0;
}

const TAPS = [[14.6, () => R.phSortBtn], [16.05, () => R.phCardTap], [17.45, () => R.phQuoteBtn]];
function poseTouch(t) {
  let at = null;
  for (const [ta, el] of TAPS) if (t >= ta - 0.14 && t < ta + 0.2) {
    const r = el().getBoundingClientRect();
    const u = inv(ta - 0.14, ta, t), o = Math.min(E.out(u), 1 - inv(ta + 0.06, ta + 0.2, t));
    at = { x: r.left + r.width / 2, y: r.top + r.height / 2, s: lerp(1.3, t >= ta ? 0.8 : 1, E.out(u)), o };
  }
  if (at) css(R.touch, { x: at.x, y: at.y, s: at.s, opacity: at.o }); else R.touch.style.opacity = 0;
}

function poseRelease(t) {
  const { mochi, pudding } = R.cast;
  const on = t < 4.1;
  show(R.badge, on);
  R.plat.forEach((el, i) => show(el, on && t >= 2.45 + i * 0.15));
  if (!on) { show(R.count, false); return; }
  const ex = E.in(inv(3.7, 4.05, t));
  const tagW = M.verW + 24 + M.countW;
  const total = 200 + 44 + M.bWordW + 40 + tagW, left = (1920 - total) / 2, cy = 420;
  const ent = E.pop(inv(0.35, 0.75, t));
  R.badge.style.transformOrigin = '960px 420px';
  css(R.badge, { x: 0, y: -40 * ex, s: lerp(0.85, 1, ent) * (1 - 0.05 * ex), opacity: clamp(inv(0.35, 0.5, t)) * (1 - ex) });
  css(R.bMark, { x: left, y: cy - 100 });
  css(R.bWord, { x: left + 244, y: cy - M.bWordH / 2 - 8 });
  const tx = left + 244 + M.bWordW + 40;
  R.ver.style.transformOrigin = '0 50%';
  css(R.ver, { x: tx, y: cy - 62, s: lerp(1, 1.12, Math.sin(Math.PI * clamp(inv(2.0, 2.3, t)))), opacity: clamp(inv(0.6, 0.8, t)) });
  const shake = t > 1.5 && t < 1.98 ? Math.sin((t - 1.5) * 60) * 5 * inv(1.5, 1.95, t) : 0;
  const beat = E.pop(inv(2.0, 2.3, t));
  R.roll.style.translate = `${shake.toFixed(1)}px 0`;
  R.rollCol.style.translate = `0 ${(-50 * clamp(E.out4(inv(1.98, 2.24, t)) + 0.04 * Math.sin(Math.PI * beat))).toFixed(2)}%`;
  if (show(R.count, t >= 2.15)) {
    const u = E.pop(inv(2.15, 2.45, t));
    R.count.style.transformOrigin = '0 50%';
    css(R.count, { x: tx + M.verW + 24, y: cy - 30, s: lerp(0.6, 1, u), opacity: clamp(inv(2.15, 2.25, t)) });
  }
  const gap = 24, rowW = M.platW.reduce((a, b) => a + b, 0) + gap * (M.platW.length - 1);
  let x = (1920 - rowW) / 2;
  R.plat.forEach((el, i) => {
    const a = 2.45 + i * 0.15, u = E.pop(inv(a, a + 0.32, t));
    el.style.transformOrigin = '50% 50%';
    css(el, { x, y: 590 + lerp(24, 0, E.out(inv(a, a + 0.3, t))) - 40 * ex, s: lerp(0.85, 1, u), opacity: clamp(inv(a, a + 0.15, t)) * (1 - ex) });
    x += M.platW[i] + gap;
  });
  if (t < 4.2) {
    const s = seq(t, [[0, 'hop'], [0.72, 'idle', true], [2.0, 'cheer'], [3.43, 'hop']]);
    mochi.pose({ ...s, x: t < 3.43 ? hopX(t, 0, -180, 300) : hopX(t, 3.43, 300, -260), s: 420, flip: t >= 3.43 });
  }
  const sp = seq(t, [[0.3, 'hop'], [1.02, 'idle', true], [2.05, 'cheer'], [3.48, 'hop']]);
  if (t >= 0.3 && t < 4.0) pudding.pose({ ...sp, x: t < 3.48 ? hopX(t, 0.3, 2150, 1660) : hopX(t, 3.48, 1660, 2200), s: 440, flip: t < 3.48 });
}

function poseLive(t) {
  const Lw = R.Lw;
  if (!panel(Lw.desk, t, 4.1, 9.95, DESK.x, DESK.y)) return;
  Lw.side.folks.forEach(f => f.set(t));
  const menuOn = t >= 5.45 && t < 6.4;
  Lw.targetRow.classList.toggle('hi', t >= 5.35 && t < 7.8);
  if (shown(Lw.ctxMenu, menuOn)) {
    const u = E.out4(inv(5.45, 5.65, t));
    Lw.ctxMenu.style.opacity = u.toFixed(3);
    Lw.ctxMenu.style.transform = `scale(${lerp(0.95, 1, u).toFixed(3)})`;
  }
  const toastOn = t >= 6.38 && t < 8.15;
  if (shown(Lw.toast, toastOn)) {
    const u = E.out4(inv(6.38, 6.6, t)) * (1 - E.in(inv(7.9, 8.15, t)));
    Lw.toast.style.opacity = u.toFixed(3);
    Lw.toast.style.translate = `0 ${lerp(12, 0, E.out4(inv(6.38, 6.6, t))).toFixed(1)}px`;
  }
  const popOn = t >= 8.22;
  if (shown(Lw.pop, popOn)) {
    const u = E.out4(inv(8.22, 8.44, t));
    Lw.pop.style.opacity = u.toFixed(3);
    Lw.pop.style.translate = `0 ${lerp(-10, 0, u).toFixed(1)}px`;
  }
}

function poseTrans(t) {
  const Tw = R.Tw, Tr = S.trans;
  if (!panel(Tw.desk, t, 9.95, 13.95, DESK.x, DESK.y)) return;
  Tw.side.folks.forEach(f => f.set(t));
  const menuOn = t >= 10.45 && t < 11.44;
  if (shown(Tw.ctx, menuOn)) {
    const u = E.out4(inv(10.45, 10.65, t));
    Tw.ctx.style.opacity = u.toFixed(3);
  }
  const cardOn = t >= 11.42;
  if (shown(Tw.trCard, cardOn)) {
    const u = E.out4(inv(11.42, 11.68, t));
    Tw.trCard.style.opacity = u.toFixed(3);
    Tw.trCard.style.translate = `0 ${lerp(14, 0, u).toFixed(1)}px`;
  }
  setText(Tw.copyLabel, t >= 12.98 ? Tr.copiedBtn : Tr.copyBtn);
  const pillOn = t >= 11.9;
  if (shown(Tw.pill, pillOn)) {
    Tw.pill.style.opacity = E.out4(inv(11.9, 12.15, t)).toFixed(3);
  }
}

function posePhone(t) {
  if (!panel(R.ph, t, 14.0, 18.95, PHONE.x, PHONE.y)) return;
  const page = t >= 17.5 ? 'chat' : t >= 16.08 ? 'detail' : 'list';
  shown(R.phList, page === 'list');
  shown(R.phDetail, page === 'detail');
  shown(R.phChat, page === 'chat');
  const sheetOpen = page === 'list' && t >= 14.62 && t < 15.72;
  shown(R.phSheetBg, sheetOpen);
  if (shown(R.phSheet, sheetOpen)) {
    const u = E.out4(inv(14.62, 14.86, t));
    R.phSheet.style.translate = `0 ${((1 - u) * R.phSheet.offsetHeight).toFixed(1)}px`;
    R.phSheetBg.style.opacity = u.toFixed(3);
  }
}

function posePerf(t) {
  const Pw = R.Pw;
  if (!panel(Pw.desk, t, 19.0, 23.95, DESK.x, DESK.y)) return;
  Pw.side.folks.forEach(f => f.set(t));
  const onMore = t >= 21.58;
  Pw.tabMem.classList.toggle('on', !onMore);
  Pw.tabMore.classList.toggle('on', onMore);
  shown(Pw.vMem, !onMore);
  shown(Pw.vMore, onMore);
  if (!onMore) {
    const u = E.out4(inv(19.45, 20.5, t));
    Pw.barEls.forEach(b => {
      b.fill.style.width = `${lerp(b.beforeW, b.afterW, u).toFixed(1)}%`;
    });
  }
}

function poseCast(t) {
  const { mochi, pudding, reviewer } = R.cast;
  if (t >= 4.2 && t < 9.95) {
    const s = seq(t, [[4.2, 'hop'], [4.92, 'idle', true], [6.35, 'present'], [8.2, 'nod'], [9.5, 'hop']]);
    pudding.pose({ ...s, x: t < 9.5 ? hopX(t, 4.2, 2150, 1660) : hopX(t, 9.5, 1660, 2150), s: 440, flip: true });
  }
  if (t >= 9.9 && t < 14.2) {
    const s = seq(t, [[9.9, 'hop'], [10.62, 'think', true], [11.42, 'inspect'], [12.3, 'nod'], [13.85, 'hop']]);
    reviewer.pose({ ...s, x: t < 13.85 ? hopX(t, 9.9, 2150, 1640) : hopX(t, 13.85, 1640, 2200), s: 400, flip: t < 13.85 });
  }
  if (t >= 13.9 && t < 19.3) {
    const s = seq(t, [[13.9, 'hop'], [14.62, 'idle', true], [14.9, 'point'], [16.1, 'idle', true], [17.5, 'point'], [18.2, 'nod'], [18.9, 'hop']]);
    mochi.pose({ ...s, x: t < 18.9 ? hopX(t, 13.9, 2150, 1400) : hopX(t, 18.9, 1400, 2200), s: 440, flip: true });
  }
  if (t >= 19.2 && t < 23.62) {
    const s = seq(t, [[19.2, 'hop'], [19.92, 'idle', true], [21.55, 'present'], [22.6, 'cheer'], [23.1, 'idle', true]]);
    pudding.pose({ ...s, x: hopX(t, 19.2, 2150, 1585), s: 400, flip: true });
  }
  if (t >= 19.45 && t < 24.0) {
    const s = seq(t, [[19.45, 'hop'], [20.17, 'inspect'], [21.55, 'nod'], [22.85, 'cheer'], [23.55, 'hop']]);
    reviewer.pose({ ...s, x: t < 23.55 ? hopX(t, 19.45, 2200, 1765) : hopX(t, 23.55, 1765, 1160), s: 360, flip: true });
  }
}

function poseMore(t) {
  const { reviewer } = R.cast;
  R.more.forEach((el, i) => {
    if (!show(el, t >= 24.0 && t < 26.5)) return;
    const a = 24.15 + i * 0.16, u = E.pop(inv(a, a + 0.32, t)), o = E.in(inv(26.15, 26.45, t));
    const col = i % 2, row = Math.floor(i / 2);
    el.style.transformOrigin = '50% 50%';
    css(el, { x: col === 0 ? 940 - M.moreW[i] : 980, y: 300 + row * 104 + lerp(26, 0, E.out(inv(a, a + 0.3, t))) - 20 * o, s: lerp(0.85, 1, u), opacity: clamp(inv(a, a + 0.12, t)) * (1 - o) });
  });
  if (t >= 24.0 && t < 26.6) {
    reviewer.pose({ ...seq(t, [[24.0, 'idle', true], [25.3, 'cheer']]), x: 1160, s: 340, flip: true, o: 1 - E.in(inv(26.3, 26.6, t)) });
  }
  if (t >= 23.6 && t < 26.45) {
    R.cast.mochi.pose({ ...seq(t, [[23.6, 'hop'], [24.32, 'idle', true], [25.3, 'cheer']]), x: hopX(t, 23.6, -200, 760), s: 430, flip: false });
    R.cast.pudding.pose({ ...seq(t, [[23.62, 'hop'], [24.34, 'idle', true], [25.42, 'cheer']]), x: hopX(t, 23.62, 1585, 960), s: 380, flip: true });
  }
}

function poseEnd(t) {
  const { mochi, pudding } = R.cast;
  const on = t >= 26.45;
  show(R.markG, on); show(R.end, t >= 27.1);
  if (!on) return;
  const LS = 200 / 360, lock = E.inOutQuint(inv(27.35, 27.95, t));
  const push = 1 + 0.04 * inv(27.95, DURATION, t);
  const mx = M.lockX + 100, my = M.lockY + 100;
  const cx = lerp(960, 960 + (mx - 960) * push, lock), cy = lerp(500, 540 + (my - 540) * push, lock);
  const ap = E.pop(inv(26.45, 26.8, t));
  css(R.markG, { x: cx - 180, y: cy - 180, s: lerp(0.5, 1, ap) * lerp(1, LS * push, lock), opacity: clamp(ap * 2) });
  const circ = (el, a) => { const f = E.pop(inv(a, a + 0.3, t)); el.style.opacity = f > 0.001 ? 1 : 0; el.setAttribute('transform', `translate(${el.getAttribute('cx')} ${el.getAttribute('cy')}) scale(${f.toFixed(3)}) translate(-${el.getAttribute('cx')} -${el.getAttribute('cy')})`); };
  circ(R.mf, 27.05); circ(R.mm, 27.2);
  const onto = (actor, a, x0, s0, flip, cxm, end) => {
    if (t >= end + 0.02) return;
    const k = 360 / 64, tx = 960 - 180 + cxm * k, ty = 500 - 180 + 29 * k + 60;
    const u = E.inOut(inv(a + 0.08, end, t));
    actor.pose({ clip: 'idle', at: 0, x: lerp(x0, tx, u), y: lerp(GY, ty, u), air: 220 * Math.sin(u * Math.PI), s: lerp(s0, 170, u), flip, o: 1 - E.in(inv(end - 0.06, end, t)) });
  };
  onto(mochi, 26.45, 760, 430, false, 25, 27.05);
  onto(pudding, 26.6, 960, 380, true, 39.5, 27.2);
  if (t < 27.1) return;
  css(R.end, { x: 0, y: 0, s: push });
  R.word.querySelectorAll('.ch').forEach((c, i) => { const u = E.out4(inv(27.55 + i * 0.035, 27.95 + i * 0.035, t)); c.style.transform = `translateY(${lerp(60, 0, u).toFixed(1)}px)`; c.style.opacity = u; });
  css(R.word, { x: M.lockX + 240, y: M.lockY + 100 - M.wordH / 2 - 6 });
  const vu = E.pop(inv(27.95, 28.25, t));
  R.endVer.style.transformOrigin = '0 50%';
  css(R.endVer, { x: M.lockX + 240 + M.wordW + 30, y: M.lockY + 100 - 30, s: lerp(1.4, 1, vu), opacity: clamp(inv(27.95, 28.05, t)) });
  const showAt = (el, a, w, y) => { const u = E.out4(inv(a, a + 0.45, t)); css(el, { x: (1920 - w) / 2, y: y + lerp(26, 0, u), opacity: u }); };
  showAt(R.tag, 27.75, M.tagW, 470);
  const cu = E.out4(inv(28.0, 28.35, t));
  R.ctaRow.style.transformOrigin = '50% 50%';
  css(R.ctaRow, { x: (1920 - M.ctaW) / 2, y: 640, s: lerp(1.12, 1, cu), opacity: cu });
  showAt(R.fine, 28.35, M.fineW, 800);
  const fu = E.out(inv(28.6, 29.0, t)); css(R.finer, { x: 1920 - 96 - M.finerW, y: 985, opacity: fu });
}

async function seek(t) {
  t = clamp(t, 0, DURATION);
  pending = [];
  for (const k in R.cast) R.cast[k].on = false;
  poseRoom(t);
  poseRelease(t);
  poseLive(t);
  poseTrans(t);
  posePhone(t);
  posePerf(t);
  poseCast(t);
  poseMore(t);
  poseEnd(t);
  for (const k in R.cast) show(R.cast[k].el, R.cast[k].on);
  poseHeads(t);
  posePointer(t);
  poseTouch(t);
  await Promise.all(pending);
}

const CUES = [
  ['whoosh', 0.05, 'Mochi hops in'], ['whoosh', 0.35, 'Pudding hops in'], ['pop', 0.4, 'the name'], ['tick', 0.65, '0.8.0'],
  ['swish', 1.98, 'digit rolls'], ['done', 2.0, '0.9.0 lands'], ['pop', 2.15, '17 updates'], ...P.chips.map((_, i) => ['tick', 2.45 + i * 0.15, 'platform']),
  ['whoosh', 4.1, 'Live page'], ['whoosh', 4.2, 'Pudding'], ['pop', 5.45, 'context menu'], ['click', 6.35, 'Quote in composer'],
  ['check', 6.38, 'quoted toast'], ['click', 8.2, 'Live pages popover'], ['pop', 8.22, 'reattach list'],
  ['whoosh', 9.9, 'Reviewer'], ['whoosh', 9.95, 'Conversation'], ['pop', 10.45, 'right-click menu'], ['click', 11.4, 'Translate'],
  ['pop', 11.42, 'Translate card'], ['click', 12.95, 'Copy translation'], ['check', 12.98, 'copied'],
  ['whoosh', 13.9, 'Mochi'], ['whoosh', 14.0, 'phone'], ['tap', 14.6, 'Sort and filter'], ['pop', 14.62, 'Sort & filter sheet'],
  ['tap', 16.05, 'open row detail'], ['swish', 16.08, 'row detail'], ['tap', 17.45, 'Quote to composer'], ['swish', 17.5, 'composer draft'],
  ['whoosh', 19.0, 'Memory benchmarks'], ['whoosh', 19.2, 'Pudding'], ['whoosh', 19.45, 'Reviewer'],
  ['swish', 19.55, 'footprint bars shrink'], ['click', 21.55, 'Projects & controls tab'], ['pop', 21.58, 'message editing & TunePicker'],
  ['whoosh', 23.6, 'down to front'], ['tick', 24.15, 'chip'], ['tick', 24.31, 'chip'], ['tick', 24.47, 'chip'], ['tick', 24.63, 'chip'], ['tick', 24.79, 'chip'], ['tick', 24.95, 'chip'], ['pop', 25.3, 'cheer'],
  ['whoosh', 26.45, 'onto mark'], ['tap', 27.05, 'white circle'], ['tap', 27.2, 'mustard circle']
];
const KEYS = [];

async function boot() {
  SP = await (await fetch('/sprites/sprites.json')).json();
  FOLK = await (await fetch('/work/folk.json')).json();
  layerURL = Object.fromEntries(Object.entries(FOLK.now.layers).map(([n, b64]) => {
    const bin = atob(b64), bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return [n, URL.createObjectURL(new Blob([bytes], { type: 'image/webp' }))];
  }));
  await Promise.all([document.fonts.load('700 72px "DF Sans"'), document.fonts.load('600 30px "DF Mono"'), document.fonts.load('600 40px "PingFang SC"', '交'), document.fonts.load('400 40px "PingFang SC"', '交')]);
  await document.fonts.ready;
  build();
  await Promise.all([...document.querySelectorAll('.folk img')].map(i => i.decode().catch(() => {})));
  measure();
  M.lockX = (1920 - (200 + 40 + M.wordW + 30 + M.endVerW)) / 2; M.lockY = 230;
  window.film.ready = true;
  await seek(0);
}
window.film = { duration: DURATION, seek, ready: false, cues: CUES, keys: KEYS, lang: LANG };
boot();
