'use strict';

// The Player layout: project folders as playlists, sessions as tracks, what needs you
// as the queue, and the session that matters most in the bar at the bottom. It reads
// and acts through the same server calls as the other pages. All of it is inside one
// function, so none of its names takes the place of a browser one (a script's own
// open() replaces window.open).
(() => {
  const $ = (selector) => document.querySelector(selector);
  const DAY = 24 * 60 * 60 * 1000;
  const TILES = 8;               // projects in the quick tiles at the top of Home
  const SHELF = 12;              // sessions on a shelf
  const FOUND = 50;              // sessions listed for a search
  const COLORS = ['#0f9488', '#7c56d8', '#d0661c', '#c2417c', '#2f6fd0', '#4a8f2f', '#b08412', '#64768a'];
  const TOOLS = { claude: 'Claude Code', codex: 'Codex' };

  const S = {
    data: null,        // /api/state
    history: null,     // /api/history items
    teams: null,       // /api/teams
    usage: null,       // /api/usage
    route: route(),    // { view: 'home' | 'project' | 'session', id, key }, from the address
    account: store('cc-player-account') || '',
    q: '',
    filter: 'all',     // a project's sessions: all, open or saved
    current: session('cc-player-current') || '', // the key of the session in the bar
    rail: store('cc-player-rail') === '1',       // the library folded to covers
    queue: (store('cc-player-queue') || (innerWidth >= 1280 ? '1' : '0')) === '1',
    renaming: null,    // the key of the session whose name is being typed
    range: ['today', '7d', '30d', 'year'].includes(store('cc-player-range')) ? store('cc-player-range') : '30d',
    // All tokens, without cache reads, or output only: the same choice as Finder's Usage.
    metric: ['all', 'fresh', 'output'].includes(store('cc-concept-metric')) ? store('cc-concept-metric') : 'all',
    spent: null,       // /api/usage/sessions for the range shown: { key, sessions }
    stopped: false,
  };
  let shown = '';

  // ---------------------------------------------------------------- utilities

  function h(tag, props = {}, ...children) {
    const el = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (value == null || value === false) continue;
      if (key === 'class') el.className = value;
      else if (key === 'style') for (const [name, v] of Object.entries(value)) el.style.setProperty(name, v);
      else if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
      else if (key in el && !key.includes('-')) el[key] = value;
      else el.setAttribute(key, value);
    }
    el.append(...children.flat(Infinity).filter((child) => child != null && child !== false));
    return el;
  }

  function store(key, value) {
    try {
      if (value === undefined) return localStorage.getItem(key);
      localStorage.setItem(key, value);
    } catch { /* private window */ }
    return null;
  }

  function session(key, value) {
    try {
      if (value === undefined) return sessionStorage.getItem(key);
      sessionStorage.setItem(key, value);
    } catch { /* no storage: it is forgotten on reload */ }
    return null;
  }

  // Put children in an element, as h() does: lists flattened, false and null left out.
  const fill = (el, ...children) => el.replaceChildren(...children.flat(Infinity).filter((child) => child != null && child !== false));
  const icon = (name) => window.ccIcon(name);
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const eq = () => h('span', { class: 'eq', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'));
  // How many sessions need you, as a number in amber; the words are there for screen readers.
  const needsBadge = (n) => h('span', { class: 'badge', title: `${n} need${n === 1 ? 's' : ''} you` }, String(n), h('span', { class: 'sr' }, ` need${n === 1 ? 's' : ''} you`));
  const round = (name, label, onclick, extra = {}) => h('button', { type: 'button', class: `round${extra.class ? ` ${extra.class}` : ''}`, 'aria-label': label, title: extra.title || label, onclick, 'data-fk': extra.fk, 'aria-pressed': extra.pressed }, icon(name));

  function toast(message, kind = 'ok') {
    const report = kind === 'error' && window.ccReport;
    if (report) report.noteError(message);
    const el = h('div', { class: `toast toast-${kind}` }, message);
    $('#toasts').append(el);
    setTimeout(() => el.remove(), kind === 'error' ? 9000 : 4500);
  }

  function ago(ms) {
    if (!ms) return '';
    const s = Math.max(0, (Date.now() - ms) / 1000);
    if (s < 60) return 'just now';
    if (s < 3600) return `${Math.floor(s / 60)} min ago`;
    if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
    if (s < 2 * 86400) return 'yesterday';
    if (s < 7 * 86400) return `${Math.floor(s / 86400)} d ago`;
    return new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  }

  // How long since: "4 min", "2h 14m", "3 d".
  function since(ms) {
    if (!ms) return '';
    const m = Math.max(0, Math.floor((Date.now() - ms) / 60000));
    if (m < 1) return 'now';
    if (m < 60) return `${m} min`;
    if (m < 24 * 60) return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
    return `${Math.floor(m / 1440)} d`;
  }

  function tokens(n) {
    if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
    if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M`;
    if (n >= 1e3) return `${(n / 1e3).toFixed(n >= 1e4 ? 0 : 1)}K`;
    return String(n);
  }
  const tokenSum = (t) => (t ? (t.input || 0) + (t.output || 0) + (t.cacheWrite || 0) + (t.cacheRead || 0) : 0);

  // A page in a new tab, through a link.
  function newTab(url) {
    const link = h('a', { href: url, target: '_blank', rel: 'noopener' });
    document.body.append(link);
    link.click();
    link.remove();
  }

  async function copy(text) {
    try {
      await navigator.clipboard.writeText(text);
      toast('Copied.');
    } catch {
      toast('The browser would not copy it.', 'error');
    }
  }

  // ------------------------------------------------------------------ address

  // #/ is Home, #/p/<folder> a project, #/s/<session key> Now playing, #/usage Usage.
  function route() {
    if (location.hash === '#/usage') return { view: 'usage' };
    try {
      const [, kind, rest] = location.hash.match(/^#\/([ps])\/(.+)$/) || [];
      if (kind === 'p') return { view: 'project', id: decodeURIComponent(rest) };
      if (kind === 's') return { view: 'session', key: decodeURIComponent(rest) };
    } catch { /* a mangled address opens Home */ }
    return { view: 'home' };
  }
  const projectHref = (id) => `#/p/${encodeURIComponent(id)}`;
  const sessionHref = (key) => `#/s/${encodeURIComponent(key)}`;
  const go = (href) => { if (location.hash !== href) location.hash = href; };
  // The last place that was not Now playing, which hiding the prompts goes back to.
  let before = S.route.view === 'session' ? '#/' : location.hash || '#/';

  // ---------------------------------------------------------------------- API

  let token = new URLSearchParams(location.search).get('t');
  if (token) {
    store('cc-token', token);
    history.replaceState(null, '', location.pathname + location.hash);
  } else {
    token = store('cc-token') || '';
  }
  window.ccToken = token;   // for Settings, which talks to the server too

  async function api(path, body) {
    const response = await fetch(path, {
      method: body ? 'POST' : 'GET',
      headers: { 'X-CC-Token': token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await response.json().catch(() => ({}));
    if (response.status === 401) throw new Error('Open Paddock from the terminal once, so this page has its key.');
    if (!response.ok) throw new Error(data.error || `Request failed (${response.status}).`);
    return data;
  }

  // Run an action, say how it went, and read the sessions again.
  async function act(run, done) {
    try {
      const result = await run();
      if (done) toast(typeof done === 'function' ? done(result) : done);
      return result;
    } catch (err) {
      toast(err.message, 'error');
      return null;
    } finally {
      refresh();
    }
  }

  // ------------------------------------------------------------------ the data

  const folderId = (cwd) => {
    const parts = String(cwd || '').split(/[\\/]+/).filter(Boolean);
    return parts.length ? `/${parts.join('/')}` : '?';
  };
  const folderPath = (id) => (!id || id === '?' ? '' : /^\/(~|[A-Za-z]:)/.test(id) ? id.slice(1) : id);
  const folderName = (id) => (id === '?' ? 'No folder' : id === '/~' ? 'Home' : id.split('/').pop());
  const accountOf = (name) => (S.data ? S.data.accounts.find((a) => a.name === name) : null) || {};
  function accountColor(name) {
    const accounts = S.data ? S.data.accounts : [];
    const index = accounts.findIndex((a) => a.name === name);
    return (index >= 0 && accounts[index].color) || COLORS[(index < 0 ? 0 : index) % COLORS.length];
  }
  const dot = (name) => h('span', { class: 'dot', style: { '--acct': accountColor(name) } });

  // ------------------------------------------------------------------ covers

  // A project's cover: its own logo when its folder keeps one, otherwise art made from its
  // name (a palette and a composition picked by it, so it is the same everywhere and every
  // time). The cover of a project at work moves.
  const SVG_NS = 'http://www.w3.org/2000/svg';
  // Each starts with a dark colour, the ground, that white text reads on.
  const PALETTES = [
    ['#1d3557', '#457b9d', '#a8dadc', '#f1faee'], ['#3d1e6d', '#f25c54', '#f7b267', '#f4845f'],
    ['#1b4332', '#40916c', '#95d5b2', '#d8f3dc'], ['#4a1942', '#c33c54', '#f2a65a', '#eec170'],
    ['#264653', '#2a9d8f', '#e9c46a', '#f4a261'], ['#6d2e46', '#e76f51', '#f4a261', '#ffd6a5'],
    ['#22333b', '#5e7ce2', '#a9bcd0', '#eae0d5'], ['#3a0ca3', '#f72585', '#4cc9f0', '#ffd166'],
    ['#582f0e', '#a68a64', '#b6ad90', '#ede0d4'], ['#0b3d3a', '#1f8a70', '#bedb39', '#fd7400'],
    ['#590d22', '#c9184a', '#ff8fa3', '#ffccd5'], ['#03045e', '#0077b6', '#00b4d8', '#90e0ef'],
  ];

  function hashOf(text) {
    let hash = 2166136261;
    for (const c of text) hash = Math.imul(hash ^ c.codePointAt(0), 16777619);
    return hash >>> 0;
  }
  // The same numbers, in the same order, for the same seed.
  function seeded(seed) {
    let a = seed;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const svg = (tag, attrs = {}, ...children) => {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
    node.append(...children);
    return node;
  };
  const ground = (color) => svg('rect', { width: 100, height: 100, fill: color });
  const n1 = (v) => Math.round(v * 10) / 10;

  // The compositions, each drawn on a 100 × 100 square. A part with a class moves while the project works.
  const ARTS = {
    orbs(r, [bg, a, b, c]) {
      return [ground(bg), svg('g', { class: 'spin' },
        svg('circle', { cx: n1(18 + r() * 30), cy: n1(22 + r() * 30), r: n1(28 + r() * 10), fill: a }),
        svg('circle', { cx: n1(50 + r() * 30), cy: n1(45 + r() * 30), r: n1(22 + r() * 12), fill: b, opacity: 0.92 }),
        svg('circle', { cx: n1(30 + r() * 40), cy: n1(60 + r() * 25), r: n1(9 + r() * 10), fill: c }))];
    },
    waves(r, [bg, a, b, c]) {
      // Each band repeats every 50, so sliding it by 50 loops without a jump.
      const band = (y, amp, color, cls) => {
        let d = `M -100 ${n1(y)}`;
        for (let x = -100; x < 200; x += 50) d += ` q 12.5 ${n1(-amp)} 25 0 t 25 0`;
        return svg('path', { d: `${d} V 110 H -100 Z`, fill: color, class: cls });
      };
      return [ground(bg), band(34 + r() * 8, 6 + r() * 6, a, 'slide'), band(54 + r() * 8, 5 + r() * 6, b, 'slide-back'), band(74 + r() * 6, 4 + r() * 5, c, 'slide')];
    },
    bauhaus(r, [bg, a, b, c]) {
      const out = [ground(bg)];
      for (let i = 0; i < 4; i++) {
        const x = (i % 2) * 50;
        const y = Math.floor(i / 2) * 50;
        const fill = [a, b, c][Math.floor(r() * 3)];
        const shape = [
          `M ${x} ${y + 50} A 50 50 0 0 1 ${x + 50} ${y} L ${x + 50} ${y + 50} Z`,
          `M ${x + 5} ${y + 25} a 20 20 0 1 0 40 0 a 20 20 0 1 0 -40 0`,
          `M ${x} ${y + 50} A 25 25 0 0 1 ${x + 50} ${y + 50} Z`,
          `M ${x} ${y + 50} L ${x + 50} ${y + 50} L ${x} ${y} Z`,
        ][Math.floor(r() * 4)];
        out.push(svg('g', { transform: `rotate(${Math.floor(r() * 4) * 90} ${x + 25} ${y + 25})` }, svg('path', { d: shape, fill, class: i === 1 || i === 2 ? 'pulse' : '' })));
      }
      return out;
    },
    sunrise(r, [bg, a, b, c]) {
      const horizon = n1(58 + r() * 12);
      const out = [ground(bg), svg('circle', { class: 'rise', cx: n1(30 + r() * 40), cy: horizon, r: n1(26 + r() * 8), fill: b })];
      // Lines of sky across the sun.
      for (let i = 0; i < 4; i++) out.push(svg('rect', { x: 0, y: n1(horizon - 4 - i * 7), width: 100, height: n1(1.6 + i * 0.4), fill: bg }));
      out.push(svg('rect', { x: 0, y: horizon, width: 100, height: n1(100 - horizon), fill: a }));
      out.push(svg('rect', { x: 0, y: n1(horizon + 8 + r() * 6), width: 100, height: 100, fill: c, opacity: 0.85 }));
      return out;
    },
    rings(r, [bg, a, b, c]) {
      const cx = r() < 0.5 ? 0 : 100;
      const cy = r() < 0.5 ? 0 : 100;
      const set = svg('g', { class: 'breathe', 'data-origin': `${cx} ${cy}` });
      for (let i = 7; i >= 1; i--) set.append(svg('circle', { cx, cy, r: i * 18, fill: [bg, a, b, c][i % 4] }));
      return [ground(bg), set];
    },
    stripes(r, [bg, a, b, c]) {
      // One run of stripes 50 wide, repeated, so sliding by 50 loops without a jump.
      const count = 3 + Math.floor(r() * 3);
      const widths = Array.from({ length: count }, () => 1 + r() * 2);
      const sum = widths.reduce((s, w) => s + w, 0);
      const run = svg('g', { class: 'slide' });
      for (let x = -150, k = 0; x < 250; k++) {
        const w = (widths[k % count] / sum) * 50;
        run.append(svg('rect', { x: n1(x), y: -60, width: n1(w + 0.6), height: 220, fill: [a, b, c, bg][k % count % 4] }));
        x += w;
      }
      return [ground(bg), svg('g', { transform: `rotate(${[-35, 35, -55, 55][Math.floor(r() * 4)]} 50 50)` }, run)];
    },
    mountains(r, [bg, a, b, c]) {
      const ridge = (base, rough, color, opacity) => {
        let d = `M 0 ${n1(base)}`;
        for (let x = 12.5; x <= 100; x += 12.5) d += ` L ${x} ${n1(base - r() * rough)}`;
        return svg('path', { d: `${d} V 100 H 0 Z`, fill: color, opacity });
      };
      return [ground(bg), svg('circle', { class: 'pulse', cx: n1(20 + r() * 60), cy: n1(20 + r() * 12), r: n1(7 + r() * 5), fill: c }),
        ridge(62, 26, b, 0.7), ridge(76, 22, a, 1), ridge(90, 12, c, 0.9)];
    },
    dots(r, [bg, a, b, c]) {
      const set = svg('g', { class: 'twinkle' });
      for (let i = 0; i < 16; i++) {
        set.append(svg('circle', { cx: 12.5 + (i % 4) * 25, cy: 12.5 + Math.floor(i / 4) * 25, r: n1(3 + r() * 9), fill: [a, b, c][Math.floor(r() * 3)] }));
      }
      return [ground(bg), set];
    },
  };
  const ART_NAMES = Object.keys(ARTS);

  // The art for a folder: drawn once, then copied for each cover.
  const drawn = new Map();
  function artOf(id) {
    if (!drawn.has(id)) {
      const hash = hashOf(id);
      const palette = PALETTES[(hash >>> 8) % PALETTES.length];
      const picture = svg('svg', { viewBox: '0 0 100 100', preserveAspectRatio: 'xMidYMid slice', 'aria-hidden': 'true', focusable: 'false' },
        ...ARTS[ART_NAMES[hash % ART_NAMES.length]](seeded(hash), palette));
      drawn.set(id, { picture, ground: palette[0] });
    }
    return drawn.get(id);
  }

  // Colour helpers for the tint behind a cover's page.
  const hexOf = (rgb) => `#${rgb.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('')}`;
  const rgbOf = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const mixHex = (hex, to, f) => hexOf(rgbOf(hex).map((v, i) => v * (1 - f) + rgbOf(to)[i] * f));
  function luminance(hex) {
    const [r, g, b] = rgbOf(hex).map((v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  // Darker until white text reads on it at 4.5:1.
  function forWhiteText(hex) {
    let color = hex;
    for (let i = 0; i < 20 && 1.05 / (luminance(color) + 0.05) < 4.5; i++) color = mixHex(color, '#000000', 0.12);
    return color;
  }

  // Logos read from the project folders: folder id → { url, color, field }. Asked for once each, a few at a time.
  const logos = new Map();
  const asked = new Set();
  const waiting = [];
  let fetching = 0;
  let logoCount = 0;
  function askLogo(id) {
    if (id === '?' || asked.has(id) || !token) return;
    asked.add(id);
    waiting.push(id);
    pumpLogos();
  }
  function pumpLogos() {
    while (fetching < 3 && waiting.length) {
      const id = waiting.shift();
      fetching++;
      fetchLogo(id).then((logo) => {
        if (!logo) return;
        logos.set(id, logo);
        logoCount++;
        render();
      }).finally(() => { fetching--; pumpLogos(); });
    }
  }
  async function fetchLogo(id) {
    try {
      const response = await fetch(`/api/project/icon?folder=${encodeURIComponent(folderPath(id))}`, { headers: { 'X-CC-Token': token } });
      if (!response.ok) return null;
      const url = URL.createObjectURL(await response.blob());
      const look = await logoLook(url);
      if (!look) { URL.revokeObjectURL(url); return null; }
      // A light logo goes on a dark field, any other on a pale field of its own colour.
      const field = look.light ? '#1d1d21' : mixHex(look.color || '#8a8a92', '#ffffff', 0.86);
      return { url, color: look.color, field };
    } catch {
      return null;
    }
  }
  // A logo's main colour (its most colourful pixels, greys left out) and whether it is mostly light.
  function logoLook(url) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        try {
          const size = 24;
          const canvas = document.createElement('canvas');
          canvas.width = size;
          canvas.height = size;
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          ctx.drawImage(img, 0, 0, size, size);
          const px = ctx.getImageData(0, 0, size, size).data;
          let sum = [0, 0, 0];
          let weight = 0;
          let light = 0;
          let opaque = 0;
          for (let i = 0; i < px.length; i += 4) {
            if (px[i + 3] < 128) continue;
            opaque++;
            const max = Math.max(px[i], px[i + 1], px[i + 2]);
            const min = Math.min(px[i], px[i + 1], px[i + 2]);
            if (min > 215) light++;
            const sat = max ? (max - min) / max : 0;
            if (sat < 0.25 || max < 40) continue;
            const w = sat * sat;
            sum = sum.map((v, k) => v + px[i + k] * w);
            weight += w;
          }
          if (!opaque) return resolve(null);
          resolve({ color: weight ? hexOf(sum.map((v) => v / weight)) : null, light: light / opaque > 0.6 });
        } catch {
          resolve({ color: null, light: false });
        }
      };
      img.onerror = () => resolve(null);
      img.src = url;
    });
  }

  // The colour behind a project's page: its logo's, or its art's ground, dark enough for white text.
  const tintOf = (id) => forWhiteText((logos.get(id) && logos.get(id).color) || artOf(id).ground);

  function cover(id, size, live = false) {
    const logo = logos.get(id);
    const cls = `cover cover-${size}${live ? ' is-live' : ''}`;
    if (logo) return h('span', { class: `${cls} has-logo`, style: { '--c': logo.field }, 'aria-hidden': 'true' }, h('img', { src: logo.url, alt: '', draggable: false }));
    askLogo(id);
    const art = artOf(id);
    const picture = art.picture.cloneNode(true);
    // A part that grows from a corner grows from that corner (set on each copy, through CSSOM).
    for (const part of picture.querySelectorAll('[data-origin]')) part.style.setProperty('transform-origin', part.dataset.origin.split(' ').map((v) => `${v}px`).join(' '));
    return h('span', { class: cls, style: { '--c': art.ground }, 'aria-hidden': 'true' }, picture);
  }

  // Running sessions and saved conversations, one entry each, as the other pages make them.
  function allEntries() {
    const saved = new Map((S.history || []).map((item) => [`${item.account}|${item.sessionId}`, item]));
    const list = S.data.sessions.map((s) => {
      const id = `${s.account}|${s.sessionId}`;
      const item = s.sessionId ? saved.get(id) : undefined;
      saved.delete(id);
      return entry(s, item);
    });
    for (const item of saved.values()) list.push(entry(null, item));
    // Opened and never used: nothing to go back to.
    return list.filter((e) => e.session || e.item.prompts > 0);
  }

  function entry(s, item) {
    const { account, sessionId } = s || item;
    const cwd = (s && s.cwd) || (item && item.cwd) || '';
    const first = (item && item.firstPrompt) || '';
    return {
      key: sessionId ? `${account}|${sessionId}` : `s:${s.key}`,
      session: s,
      item,
      account,
      sessionId,
      tool: (s && s.tool) || (item && item.tool) || accountOf(account).tool || 'claude',
      name: s ? s.name : item.title,
      renamed: (s || item).renamed,
      pinned: Boolean((s && s.pinned) || (item && item.pinned)),
      cwd,
      folder: folderId(cwd),
      status: s ? s.status : 'closed',
      open: Boolean(s && s.open),
      at: Math.max((s && (s.closedAt || s.updatedAt)) || 0, (item && item.lastActivity) || 0),
      startedAt: (s && s.startedAt) || (item && item.startedAt) || 0,
      command: (s && s.resumeCommand) || (item && item.resumeCommand) || '',
      prompts: item ? item.prompts : 0,
      first,
      later: item ? item.lastPrompts.filter((p) => p !== first) : [],
      tokens: item ? tokenSum(item.tokens) : 0,
      artifacts: (s && s.artifacts && s.artifacts.length ? s.artifacts : item && item.artifacts) || [],
      loop: (item && item.loop) || null,
      search: `${s ? s.name : item.title} ${cwd} ${account} ${(item && item.promptText) || ''}`.toLowerCase(),
    };
  }

  const needsYou = (e) => e.open && (e.status === 'blocked' || (e.status === 'done' && Date.now() - e.at < DAY));
  const working = (e) => e.open && e.status === 'working';
  // What a session is doing, in the words and colours of the page.
  const kindOf = (e) => (!e.open ? 'closed' : e.status === 'blocked' ? 'needs' : e.status === 'done' ? 'done' : e.status === 'working' ? 'working' : 'idle');
  // Within a project: what needs you, then what is working, open, pinned, then the latest.
  const rank = (e) => (needsYou(e) ? 0 : working(e) ? 1 : e.open ? 2 : e.pinned ? 3 : 4);
  const worthALook = (e) => Boolean(e.loop && e.loop.look);
  // What needs you, in the order to answer it: blocked ones first, each waiting longest first, then finished ones.
  const byWaiting = (a, b) => (b.status === 'blocked') - (a.status === 'blocked') || a.at - b.at;

  function stateText(e) {
    switch (kindOf(e)) {
      case 'needs': return `Needs you · ${since(e.at)}`;
      case 'done': return `Done · ${ago(e.at)}`;
      case 'working': return 'Working';
      case 'idle': return `Open, idle · ${ago(e.at)}`;
      default: return e.prompts ? `${ago(e.at)} · ${plural(e.prompts, 'prompt')}` : ago(e.at);
    }
  }

  // The sessions of the chosen account.
  let entries = [];
  const visible = () => entries.filter((e) => !S.account || e.account === S.account);

  // Projects: sessions grouped by folder, needing you first, then working, pinned, open, latest.
  function projects() {
    const pinned = new Set((S.data.pinnedFolders || []).map(folderId));
    const byFolder = new Map();
    for (const e of visible()) {
      if (!byFolder.has(e.folder)) byFolder.set(e.folder, []);
      byFolder.get(e.folder).push(e);
    }
    const list = [];
    for (const [id, all] of byFolder) {
      all.sort((a, b) => rank(a) - rank(b) || b.at - a.at);
      list.push({
        id,
        path: folderPath(id),
        name: folderName(id),
        sessions: all,
        accounts: [...new Set(all.map((e) => e.account))],
        needs: all.filter(needsYou).length,
        working: all.filter(working).length,
        open: all.filter((e) => e.open).length,
        pinned: pinned.has(id),
        tokens: all.reduce((n, e) => n + e.tokens, 0),
        at: Math.max(...all.map((e) => e.at)),
      });
    }
    const order = (p) => (p.needs ? 0 : p.working ? 1 : p.pinned ? 2 : p.open ? 3 : 4);
    return list.sort((a, b) => order(a) - order(b) || b.at - a.at);
  }

  // The session in the bar: the one opened here, else the one picked before, else what matters most.
  function currentEntry() {
    const list = visible();
    if (S.route.view === 'session') {
      const e = entries.find((x) => x.key === S.route.key);
      if (e) return e;
    }
    return list.find((e) => e.key === S.current)
      || list.filter(needsYou).sort(byWaiting)[0]
      || list.find(working)
      || [...list].sort((a, b) => b.at - a.at)[0]
      || null;
  }

  // The queue: what needs you, what is working, then the current project's latest.
  function queueGroups(current) {
    const list = visible().filter((e) => !current || e.key !== current.key);
    const groups = [
      ['Needs you next', list.filter(needsYou).sort(byWaiting)],
      ['Working', list.filter(working).sort((a, b) => b.at - a.at)],
    ];
    if (current) {
      const more = list.filter((e) => e.folder === current.folder && !needsYou(e) && !working(e)).sort((a, b) => rank(a) - rank(b) || b.at - a.at).slice(0, 6);
      groups.push([`Next from ${folderName(current.folder)}`, more]);
    }
    return groups.filter(([, items]) => items.length);
  }

  // Today's tokens, on this browser's own day, against a usual day of the last 30 that had any.
  function todayUsage() {
    if (!S.usage) return null;
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    const from = start.getTime();
    let today = 0;
    let before = 0;
    const days = new Set();
    for (const [name, data] of Object.entries(S.usage.accounts || {})) {
      if (S.account && name !== S.account) continue;
      for (const row of data.hours) {
        const at = row[0] * 3600000;
        const sum = row[1] + row[2] + row[3] + row[4];
        if (at >= from) today += sum;
        else if (at >= from - 30 * DAY && sum) {
          before += sum;
          days.add(Math.floor((at - from) / DAY));
        }
      }
    }
    const usual = days.size ? before / days.size : 0;
    return { today, share: usual ? Math.min(1, today / usual) : today ? 1 : 0, usual };
  }

  // ------------------------------------------------------------------ drawing

  function render(force = false) {
    if (!S.data || S.stopped) return;
    // Leave the page be while something on it is being used.
    if (!force && (!$('#menu').hidden || S.renaming || document.querySelector('dialog[open]'))) return;
    entries = allEntries();
    const editor = window.ccEditor && window.ccEditor.current();
    const signature = JSON.stringify([S.route, S.q, S.account, S.filter, S.current, S.rail, S.queue, S.renaming, Math.floor(Date.now() / 60000),
      S.range, S.metric, S.spent && S.spent.key, logoCount,
      entries.map((e) => [e.key, e.name, e.status, e.open, e.pinned, e.at, e.prompts, worthALook(e), e.loop && e.loop.dismissed]),
      S.teams, S.usage && S.usage.at, S.data.accounts.map((a) => [a.name, a.color, a.removed]), S.data.pinnedFolders, editor && editor.name]);
    if (!force && signature === shown) return;
    shown = signature;

    // Keep the place being used: the element with focus, found again by its data-fk.
    const focused = document.activeElement && document.activeElement.closest && document.activeElement.closest('[data-fk]');
    const keepFocus = focused && $('#app').contains(focused) ? focused.dataset.fk : null;

    $('#tip').hidden = true;
    const list = projects();
    const current = currentEntry();
    const waiting = entries.filter(needsYou).length;
    document.title = `${waiting ? `(${waiting}) ` : ''}Paddock`;
    $('#app').classList.toggle('is-rail', S.rail);
    $('#app').classList.toggle('with-queue', S.queue);
    $('#queue').hidden = !S.queue;
    drawNav();
    drawLibrary(list);
    drawView(list, current);
    if (S.queue) drawQueue(current);
    drawBar(current);

    if (keepFocus) {
      const again = [...document.querySelectorAll('[data-fk]')].find((el) => el.dataset.fk === keepFocus);
      if (again) again.focus({ preventScroll: true });
    }
  }

  function drawNav() {
    const teams = (S.teams || []).filter((t) => t.runs.some((run) => run.state === 'running')).length;
    const item = (label, glyph, props, badge) => h('a', { class: 'nav-item', title: label, 'aria-label': S.rail ? label : null, ...props },
      icon(glyph), h('span', {}, label), badge && h('span', { class: 'nav-badge' }, badge));
    fill($('#nav'),
      item('Home', 'house', { href: '#/', 'aria-current': S.route.view === 'home' && !S.q ? 'page' : null, 'data-fk': 'nav:home', onclick: () => { clearSearch(); } }),
      item('Usage', 'chart-column', { href: '#/usage', 'aria-current': S.route.view === 'usage' && !S.q ? 'page' : null, 'data-fk': 'nav:usage', onclick: () => { clearSearch(); } }),
      item('Teams', 'users', { href: '/finder#teams', 'data-fk': 'nav:teams' }, teams ? `${teams} working` : null));
  }

  function drawLibrary(list) {
    const all = entries;
    const accounts = S.data.accounts.filter((a) => !a.removed && all.some((e) => e.account === a.name));
    if (S.account && !accounts.some((a) => a.name === S.account)) S.account = '';
    const chip = (name, label) => h('button', { type: 'button', class: 'chip', 'aria-pressed': String(S.account === name), 'data-fk': `chip:${name}`,
      onclick: () => { S.account = name; store('cc-player-account', name); render(true); } },
    name && dot(name), label);
    const codex = (a) => (a.tool === 'codex' && !/codex/i.test(a.name) ? `${a.name} · Codex` : a.name);
    const here = S.route.view === 'project' ? S.route.id : S.route.view === 'session' ? (entries.find((e) => e.key === S.route.key) || {}).folder : null;

    fill($('#library'),
      h('div', { class: 'lib-head' },
        h('button', { type: 'button', class: 'lib-toggle', 'aria-expanded': String(!S.rail), 'aria-label': S.rail ? 'Show your projects' : 'Fold your projects to covers',
          title: S.rail ? 'Show your projects' : 'Fold to covers', 'data-fk': 'rail',
          onclick: () => { S.rail = !S.rail; store('cc-player-rail', S.rail ? '1' : '0'); render(true); } },
        icon('library'), h('h2', {}, 'Your projects'))),
      accounts.length > 1 && h('div', { class: 'chips', role: 'group', 'aria-label': 'Accounts' }, chip('', 'All'), accounts.map((a) => chip(a.name, codex(a)))),
      list.length ? h('ul', { class: 'lib-list' }, list.map((p) => h('li', {},
        h('a', { class: `lib-item${p.needs ? ' needs' : ''}`, href: projectHref(p.id), 'aria-current': here === p.id ? 'page' : null, 'data-fk': `lib:${p.id}`,
          title: S.rail ? `${p.name}${p.needs ? ` · ${p.needs} need${p.needs === 1 ? 's' : ''} you` : p.working ? ' · working' : ''}` : p.path,
          'aria-label': S.rail ? `${p.name}${p.needs ? `, ${p.needs} need you` : p.working ? ', working' : ''}` : null },
        cover(p.id, 's', p.working > 0),
        h('span', { class: 'lib-text' },
          h('span', { class: 'lib-name' }, p.name),
          h('span', { class: 'lib-sub' }, p.pinned && icon('pin'), [plural(p.sessions.length, 'session'), !p.needs && !p.working && (p.open ? `${p.open} open` : ago(p.at))].filter(Boolean).join(' · '))),
        p.needs ? needsBadge(p.needs) : p.working ? eq() : null))))
        : h('p', { class: 'lib-empty' }, S.history ? 'No projects yet.' : 'Reading your sessions…'));
  }

  function drawView(list, current) {
    const view = $('#view');
    const content = $('#content');
    let tint = '';
    let mode = '';
    let body;
    if (S.q.trim()) {
      body = searchView(list);
    } else if (S.route.view === 'project') {
      const p = list.find((x) => x.id === S.route.id);
      if (p) {
        tint = tintOf(p.id);
        mode = 'is-hero';
      }
      body = projectView(p);
    } else if (S.route.view === 'usage') {
      tint = USAGE_TINT;
      mode = 'is-hero';
      body = usageView();
    } else if (S.route.view === 'session') {
      const e = entries.find((x) => x.key === S.route.key);
      if (e) {
        tint = tintOf(e.folder);
        mode = 'is-stage';
      }
      body = nowView(e);
    } else {
      if (list.length) tint = tintOf(list[0].id);
      body = homeView(list, current);
    }
    view.className = `panel view${mode ? ` ${mode}` : ''}`;
    if (tint) view.style.setProperty('--tint', tint);
    else view.style.removeProperty('--tint');
    content.className = `content${mode === 'is-hero' ? ' hero-page' : mode === 'is-stage' ? ' stage-page' : ' fade'}`;
    fill(content, body);
  }

  // ---------------------------------------------------------------------- Home

  function homeView(list) {
    if (!list.length) {
      return h('p', { class: 'empty' }, !S.history ? 'Reading your sessions…' : 'No sessions yet. Start Claude Code or Codex in a project and it shows up here.');
    }
    const all = visible();
    const needs = all.filter(needsYou).length;
    const busy = all.filter(working).length;
    const usage = todayUsage();
    const hour = new Date().getHours();
    const greeting = hour < 5 ? 'Good night' : hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
    const parts = [busy && `${busy} working`, usage && usage.today && h('a', { class: 'greet-link', href: '#/usage' }, `${tokens(usage.today)} tokens today`)].filter(Boolean);

    const live = all.filter((e) => e.open).sort((a, b) => rank(a) - rank(b) || b.at - a.at).slice(0, SHELF);
    const saved = all.filter((e) => !e.open && e.prompts > 0).sort((a, b) => b.at - a.at).slice(0, SHELF);
    const teams = (S.teams || []).filter((t) => (!S.account || t.account === S.account) && t.runs.some((run) => run.state === 'running'));

    return [
      h('div', { class: 'greet' },
        h('h1', {}, greeting),
        h('p', {}, needs ? h('b', {}, `${needs} need${needs === 1 ? 's' : ''} you`) : null, needs && parts.length ? ' · ' : null,
          parts.length ? parts.flatMap((part, i) => (i ? [' · ', part] : [part])) : needs ? null : 'Nothing running right now.')),
      h('div', { class: 'tiles' }, list.slice(0, TILES).map((p) => h('a', { class: 'tile', href: projectHref(p.id), title: p.path, 'data-fk': `tile:${p.id}` },
        cover(p.id, 'tile', p.working > 0),
        h('span', { class: 'tile-name' }, p.name),
        p.needs ? needsBadge(p.needs) : p.working ? eq() : null))),
      live.length > 0 && shelf('Live now', live, S.queue ? null : ['Show queue', () => toggleQueue(true)]),
      saved.length > 0 && shelf('Jump back in', saved),
      teams.length > 0 && h('section', { class: 'shelf', 'aria-labelledby': 'teams-h' },
        h('div', { class: 'shelf-head' }, h('h2', { id: 'teams-h' }, 'Teams working')),
        h('div', { class: 'teams' }, teams.map(teamCard))),
    ];
  }

  function shelf(title, list, more) {
    const id = `shelf-${title.toLowerCase().replace(/\W+/g, '-')}`;
    return h('section', { class: 'shelf', 'aria-labelledby': id },
      h('div', { class: 'shelf-head' }, h('h2', { id }, title),
        more && h('button', { type: 'button', class: 'more', onclick: more[1] }, more[0])),
      h('div', { class: 'cards' }, list.map(card)));
  }

  function card(e) {
    const kind = kindOf(e);
    return h('div', { class: 'card', 'data-kind': kind },
      h('div', { class: 'card-art' }, cover(e.folder, 'card', kind === 'working'), playButton(e, 'play', kind === 'needs' || kind === 'done')),
      h('a', { class: 'card-link card-name', href: sessionHref(e.key), title: e.first || e.name, 'data-fk': `card:${e.key}` }, e.name),
      h('span', { class: 'card-sub' }, dot(e.account), folderName(e.folder)),
      h('span', { class: `card-state${kind === 'closed' ? ' is-saved' : ''}` }, kind === 'working' && eq(), h('span', { class: 'card-state-text' }, stateText(e))));
  }

  // The play button: Open for a running session, Resume for a saved one.
  function playButton(e, cls, shownAlways) {
    if (!e.open && !e.command) return null;
    const label = `${e.open ? 'Open' : 'Resume'} ${e.name}`;
    return h('button', { type: 'button', class: `${cls}${shownAlways ? ' is-shown' : ''}`, 'aria-label': label, title: label, 'data-fk': `${cls}:${e.key}`,
      onclick: (event) => { event.stopPropagation(); resume(e); } }, icon('play'));
  }

  function modelTone(model) {
    const id = String(model || '').toLowerCase();
    const family = ['opus', 'sonnet', 'haiku'].find((f) => id.includes(f));
    return { tone: family || 'other', label: family ? family[0].toUpperCase() + family.slice(1) : (model || '').replace(/^claude-/, '') };
  }

  function teamCard(t) {
    const running = [...new Map(t.runs.filter((run) => run.state === 'running').map((run) => [run.type, run])).values()];
    const lead = entries.find((e) => e.account === t.account && e.sessionId === t.sessionId);
    return h('a', { class: 'team', href: `/team?account=${encodeURIComponent(t.account)}&session=${encodeURIComponent(t.sessionId)}`, target: '_blank', rel: 'noopener', title: 'Open the team' },
      cover(lead ? lead.folder : folderId(t.cwd || ''), 'card'),
      h('span', { class: 'team-text' },
        h('b', {}, t.title),
        h('span', { class: 'members' }, running.map((run) => {
          const member = t.members.find((m) => m.name === run.type);
          const model = modelTone(member && member.model !== 'inherit' ? member.model : run.model);
          return h('span', { class: `member tone-${model.tone}` }, eq(), `${run.type} · ${model.label}`);
        }))));
  }

  // ------------------------------------------------------------------- search

  function searchView(list) {
    const needle = S.q.trim().toLowerCase();
    const found = list.filter((p) => `${p.name} ${p.path}`.toLowerCase().includes(needle));
    const sessions = visible().filter((e) => e.search.includes(needle)).sort((a, b) => rank(a) - rank(b) || b.at - a.at);
    if (!found.length && !sessions.length) return h('p', { class: 'empty' }, `Nothing matches “${S.q.trim()}”.`);
    return [
      found.length > 0 && h('section', { class: 'shelf', 'aria-labelledby': 'found-p' },
        h('div', { class: 'shelf-head' }, h('h2', { id: 'found-p' }, 'Projects')),
        h('div', { class: 'tiles' }, found.slice(0, TILES).map((p) => h('a', { class: 'tile', href: projectHref(p.id), title: p.path, onclick: clearSearch },
          cover(p.id, 'tile'), h('span', { class: 'tile-name' }, p.name))))),
      sessions.length > 0 && h('section', { class: 'shelf', 'aria-labelledby': 'found-s' },
        h('div', { class: 'shelf-head' }, h('h2', { id: 'found-s' }, 'Sessions'),
          sessions.length > FOUND && h('span', { class: 'hint' }, `The first ${FOUND} of ${sessions.length}`)),
        tracks(sessions.slice(0, FOUND), { caption: `Sessions matching ${S.q.trim()}`, project: true })),
    ];
  }

  // ------------------------------------------------------------- the project

  function projectView(p) {
    if (!p) {
      return h('p', { class: 'empty' }, !S.history ? 'Reading your sessions…' : 'No sessions in this folder now. ',
        S.history && h('a', { class: 'link', href: '#/' }, 'Back to Home'));
    }
    const editor = window.ccEditor && window.ccEditor.current();
    const open = p.sessions.filter((e) => e.open);
    const saved = p.sessions.filter((e) => !e.open);
    if (!open.length) S.filter = 'all';   // with nothing open, Open and Saved are not offered
    const shownList = S.filter === 'open' ? open : S.filter === 'saved' ? saved : p.sessions;
    // The big button opens what needs you here, else what is open, else the latest it can resume.
    const lead = p.sessions.find(needsYou) || open[0] || p.sessions.find((e) => e.command);
    const filter = (id, label, n) => h('button', { type: 'button', class: 'chip', 'aria-pressed': String(S.filter === id), 'data-fk': `filter:${id}`,
      onclick: () => { S.filter = id; render(true); } }, `${label} ${n}`);
    const week = p.sessions.filter((e) => Date.now() - e.at < 7 * DAY).length;

    return [
      h('header', { class: 'hero' },
        cover(p.id, 'hero', p.working > 0),
        h('div', { class: 'hero-text' },
          h('span', { class: 'hero-kind' }, `Project folder${p.pinned ? ' · pinned' : ''}`),
          h('h1', { title: p.path }, p.name),
          h('p', { class: 'hero-meta' },
            p.path && h('b', {}, p.path),
            // Each " ·" stays at the end of a line, never at the start of the next.
            p.accounts.map((name) => [' · ', h('span', { class: 'acct' }, dot(name), name)]),
            ` · ${plural(p.sessions.length, 'session')}`,
            week && week !== p.sessions.length ? ` (${week} this week)` : '',
            p.tokens ? ` · ${tokens(p.tokens)} tokens` : ''))),
      h('div', { class: 'content album' },
        h('div', { class: 'actions' },
          lead && h('button', { type: 'button', class: 'play', 'data-fk': 'project-play',
            'aria-label': `${lead.open ? 'Open' : 'Resume'} ${lead.name}${needsYou(lead) ? ', which needs you' : ''}`,
            title: needsYou(lead) ? 'Open what needs you' : lead.open ? `Open ${lead.name}` : `Resume ${lead.name}`,
            onclick: () => resume(lead) }, icon('play')),
          p.id !== '?' && round('pin', p.pinned ? 'Unpin project' : 'Pin project to the top', () => pinFolder(p), { class: p.pinned ? 'is-pinned' : '', fk: 'project-pin', pressed: String(p.pinned) }),
          editor && p.id !== '?' && round('square-code', `Open ${p.name} in ${editor.name}`, () => act(() => window.ccEditor.open({ folder: p.path }), (name) => `Opened ${p.name} in ${name}.`), { fk: 'project-editor' }),
          round('ellipsis', `More for ${p.name}`, (event) => showMenu(event.currentTarget, projectMenu(p)), { fk: 'project-more' }),
          h('div', { class: 'filters', role: 'group', 'aria-label': 'Show' },
            filter('all', 'All', p.sessions.length), open.length > 0 && filter('open', 'Open', open.length), open.length > 0 && filter('saved', 'Saved', saved.length))),
        shownList.length ? tracks(shownList, { caption: `Sessions in ${p.name}` }) : h('p', { class: 'hint' }, 'None.'),
        h('p', { class: 'hint' }, 'Point at a session for play (Open or Resume) and ⋯ for Rename, Pin, Copy command, Team, Open in your editor and Close.')),
    ];
  }

  function tracks(list, { caption, project = false }) {
    const current = currentEntry();
    return h('div', { class: 'tracks-wrap' },
      h('table', { class: 'tracks' },
        h('caption', { class: 'sr' }, caption),
        h('thead', {}, h('tr', {},
          h('th', { scope: 'col', class: 'num' }, '#'),
          h('th', { scope: 'col' }, 'Session'),
          project && h('th', { scope: 'col' }, 'Project'),
          h('th', { scope: 'col' }, 'Account'),
          h('th', { scope: 'col' }, 'Last active'),
          h('th', { scope: 'col', class: 'right' }, 'Prompts'),
          h('th', { scope: 'col', class: 'right' }, 'Tokens'),
          h('th', { scope: 'col', class: 'act' }, h('span', { class: 'sr' }, 'Actions')))),
        h('tbody', {}, list.map((e, i) => track(e, i, project, current)))));
  }

  function track(e, i, project, current) {
    const kind = kindOf(e);
    const play = playButton(e, 'round row-play');
    return h('tr', { class: `track${current && current.key === e.key ? ' is-current' : ''}`, 'data-kind': kind },
      h('td', { class: 'num' }, kind === 'working' ? h('span', { title: 'Working' }, eq(), h('span', { class: 'sr' }, 'Working')) : [h('span', { class: 'row-num' }, String(i + 1)), play]),
      h('td', { class: 't-cell' },
        h('div', { class: 't-title' },
          h('div', { class: 't-name' },
            S.renaming === e.key ? renameBox(e) : h('a', { href: sessionHref(e.key), title: e.first || e.name, 'data-fk': `track:${e.key}` }, h('span', {}, e.name)),
            kind === 'needs' && h('span', { class: 'tag tag-needs' }, 'Needs you'),
            worthALook(e) && h('span', { class: 'tag tag-loop', title: `Worth a look: ${e.loop.reasons.join(' · ')}` }, 'Worth a look')),
          e.first && h('span', { class: 't-first' }, e.first))),
      project && h('td', {}, h('a', { href: projectHref(e.folder), onclick: clearSearch }, folderName(e.folder))),
      h('td', {}, h('span', { class: 'card-sub' }, dot(e.account), e.account)),
      h('td', { class: `t-when state-${kind}` }, stateText(e).replace(/ · \d+ prompts?$/, '')),
      h('td', { class: 'right' }, e.prompts ? String(e.prompts) : '–'),
      h('td', { class: 'right' }, e.tokens ? tokens(e.tokens) : '–'),
      h('td', {}, h('button', { type: 'button', class: 'round row-more', 'aria-label': `More for ${e.name}`, 'aria-haspopup': 'menu', 'data-fk': `more:${e.key}`,
        onclick: (event) => showMenu(event.currentTarget, sessionMenu(e)) }, icon('ellipsis'))));
  }

  // -------------------------------------------------------------- now playing

  function nowView(e) {
    if (!e) {
      return h('p', { class: 'empty' }, !S.history ? 'Reading your sessions…' : 'This session is no longer listed. ',
        S.history && h('a', { class: 'link', href: '#/' }, 'Back to Home'));
    }
    const kind = kindOf(e);
    const editor = window.ccEditor && window.ccEditor.current();
    const claude = e.tool === 'claude';
    const pill = {
      needs: [`Needs you · waiting ${since(e.at)}`, 'clock'],
      done: [`Done · ${ago(e.at)}`, 'circle-check'],
      working: ['Working', null],
      idle: [`Open, idle · ${ago(e.at)}`, 'pause'],
      closed: [`Saved · last active ${ago(e.at)}`, 'clock'],
    }[kind];
    const hidden = Math.max(0, e.prompts - 1 - e.later.length);
    const lines = [
      e.first && ['First', e.first],
      hidden > 0 && ['', `· · ·  ${hidden} more  · · ·`, 'gap'],
      ...e.later.map((text, i) => [i === 0 ? 'Latest' : '', text]),
    ].filter(Boolean);

    return [
      h('div', { class: 'from' }, 'Playing from ', h('button', { type: 'button', onclick: () => go(projectHref(e.folder)) }, folderName(e.folder))),
      h('div', { class: 'stage' },
        h('div', { class: 'stage-card' },
          cover(e.folder, 'stage', kind === 'working'),
          S.renaming === e.key ? renameBox(e) : h('h1', { title: e.renamed ? 'Named in Paddock' : null }, e.name),
          h('p', { class: 'stage-sub' }, dot(e.account), ` ${e.account} · ${TOOLS[e.tool] || e.tool}`),
          h('span', { class: `pill${kind === 'needs' ? ' is-needs' : kind === 'done' ? ' is-done' : ''}` }, kind === 'working' ? eq() : icon(pill[1]), pill[0]),
          h('div', { class: 'stage-actions' },
            (e.open || e.command) && h('button', { type: 'button', class: 'go', 'data-fk': 'go', onclick: () => resume(e) }, icon('play'), e.open ? 'Open in terminal' : 'Resume'),
            e.command && round('copy', 'Copy resume command', () => copy(e.command), { fk: 'now-copy' }),
            editor && e.cwd && round('square-code', `Open in ${editor.name}`, () => openInEditor(e), { fk: 'now-editor' }),
            e.sessionId && round('pin', e.pinned ? 'Unpin' : 'Pin to the top', () => pin(e), { class: e.pinned ? 'is-pinned' : '', fk: 'now-pin', pressed: String(e.pinned) }),
            e.sessionId && claude && round('users', 'Team', () => openTeam(e), { fk: 'now-team' }),
            round('ellipsis', `More for ${e.name}`, (event) => showMenu(event.currentTarget, sessionMenu(e)), { fk: 'now-more' })),
          e.command && h('code', { class: 'command' }, e.command)),
        h('section', { class: 'lyrics', 'aria-labelledby': 'lyrics-h' },
          h('div', { class: 'lyrics-head' },
            h('h2', { id: 'lyrics-h' }, 'Your prompts'),
            h('span', {}, [e.prompts ? plural(e.prompts, 'prompt') : '', e.startedAt ? `started ${ago(e.startedAt)}` : '', e.tokens ? `${tokens(e.tokens)} tokens` : ''].filter(Boolean).join(' · '))),
          lines.length
            ? h('ol', { class: 'lines' }, lines.map(([label, text, gap], i) => h('li', { class: `line${gap ? ' is-gap' : ''}${i === lines.length - 1 ? ' is-last' : ''}` },
              label && h('small', {}, label), text)))
            : h('p', { class: 'line is-last' }, e.session && e.session.detail ? e.session.detail : 'No prompts yet.'),
          worthALook(e) && h('div', { class: 'credits' },
            h('h3', {}, 'Worth a look'),
            h('p', {}, e.loop.reasons.join(' · ')),
            h('button', { type: 'button', class: 'btn', title: 'Hide this, and flag a little less from now on', onclick: () => notALoop(e) }, 'Not a loop')),
          e.artifacts.length > 0 && h('div', { class: 'credits' },
            h('h3', {}, 'Artifacts'),
            e.artifacts.map((a) => h('a', { class: 'credit', href: a.url, target: '_blank', rel: 'noopener noreferrer' },
              h('span', { class: 'credit-icon' }, icon('file-text')),
              h('span', {}, h('b', {}, a.title), h('span', {}, `claude.ai${a.updatedAt ? ` · ${ago(a.updatedAt)}` : ''}`))))))),
    ];
  }

  // -------------------------------------------------------------------- usage

  const METRICS = { all: 'All tokens', fresh: 'Without cache reads', output: 'Output only' };
  const METRIC_HINTS = {
    all: 'Input, output and both kinds of cache tokens',
    fresh: 'Input, output and cache writes: leaves out re-reading the conversation, which is most of the total',
    output: 'What the model wrote',
  };
  const RANGES = { today: ['Today', 'today'], '7d': ['7 days', 'the last 7 days'], '30d': ['30 days', 'the last 30 days'], year: ['12 months', 'the last 12 months'] };
  const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  const USAGE_TINT = '#5b3fc4';

  // A row of tokens, [input, output, cache write, cache read] or { input, ... }, as the chosen metric counts it.
  function metricOf(t) {
    if (!t) return 0;
    const [input, output, write, read] = Array.isArray(t) ? t.slice(-4) : [t.input || 0, t.output || 0, t.cacheWrite || 0, t.cacheRead || 0];
    return S.metric === 'output' ? output : S.metric === 'fresh' ? input + output + write : input + output + write + read;
  }

  const dayStart = (ms) => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };
  const addDays = (ms, n) => { const d = new Date(ms); d.setDate(d.getDate() + n); return d.getTime(); };
  const weekday = (ms) => (new Date(ms).getDay() + 6) % 7;   // Monday first
  const dayName = (ms, long = false) => new Date(ms).toLocaleDateString(undefined, long ? { weekday: 'long', day: 'numeric', month: 'long' } : { day: 'numeric', month: 'short' });
  const hourName = (h) => `${String(h).padStart(2, '0')}:00`;

  // The time shown, in this browser's own days: today, or the last 7, 30 or 365 days with today.
  function rangeOf(range) {
    const today = dayStart(Date.now());
    const days = { today: 1, '7d': 7, '30d': 30, year: 365 }[range];
    const from = addDays(today, 1 - days);
    return { range, days, from, prev: addDays(from, -days), today };
  }

  // Each hour's tokens for the chosen account: [ms the hour starts, tokens].
  function hourRows() {
    const rows = [];
    for (const [name, data] of Object.entries((S.usage && S.usage.accounts) || {})) {
      if (S.account && name !== S.account) continue;
      for (const row of data.hours) {
        const v = metricOf(row);
        if (v) rows.push([row[0] * 3600000, v, name]);
      }
    }
    return rows;
  }

  // A round number at or above the largest, for the top of an axis.
  function niceTop(max) {
    if (max <= 0) return 1;
    const step = 10 ** Math.floor(Math.log10(max));
    return [1, 2, 2.5, 5, 10].map((m) => m * step).find((v) => v >= max);
  }

  // Four steps of one hue, from the quartiles of the values above zero; 0 is an empty cell.
  function levels(values) {
    const sorted = values.filter((v) => v > 0).sort((a, b) => a - b);
    const at = (q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] || 0;
    const cuts = [at(0.25), at(0.5), at(0.75)];
    return (v) => (v <= 0 ? 0 : v <= cuts[0] ? 1 : v <= cuts[1] ? 2 : v <= cuts[2] ? 3 : 4);
  }

  // The sessions that used tokens in the range, most first, read once per range and minute.
  async function loadSpent() {
    const r = rangeOf(S.range);
    const from = Math.floor(r.from / 3600000);
    const to = Math.floor(Date.now() / 3600000) + 1;
    const key = `${S.range}|${from}|${Math.floor(Date.now() / 60000)}`;
    if (S.spent && S.spent.key === key) return;
    try {
      const got = await api(`/api/usage/sessions?from=${from}&to=${to}`);
      S.spent = { key, range: S.range, sessions: got.sessions };
      render();
    } catch { /* the lists wait for the next try */ }
  }

  // One tooltip for every chart: the value first, then what it is. Text only, never markup.
  function tip(el, value, label) {
    const show = () => {
      const box = $('#tip');
      fill(box, h('b', {}, value), h('span', {}, label));
      box.hidden = false;
      const at = el.getBoundingClientRect();
      const size = box.getBoundingClientRect();
      box.style.setProperty('left', `${Math.max(8, Math.min(at.left + at.width / 2 - size.width / 2, innerWidth - size.width - 8))}px`);
      box.style.setProperty('top', `${at.top - size.height - 8 < 8 ? at.bottom + 8 : at.top - size.height - 8}px`);
    };
    const hide = () => { $('#tip').hidden = true; };
    el.addEventListener('pointerenter', show);
    el.addEventListener('pointerleave', hide);
    el.addEventListener('focus', show);
    el.addEventListener('blur', hide);
    return el;
  }

  function usageView() {
    if (!S.usage) return h('p', { class: 'empty' }, 'Reading your usage…');
    const r = rangeOf(S.range);
    const rows = hourRows();
    const inRange = rows.filter(([at]) => at >= r.from);
    const total = inRange.reduce((n, [, v]) => n + v, 0);
    // Against the same stretch of the time before: today so far against yesterday up to this hour.
    const until = r.prev + (Date.now() - r.from);
    const before = rows.filter(([at]) => at >= r.prev && at < until).reduce((n, [, v]) => n + v, 0);
    const change = before ? Math.round(((total - before) / before) * 100) : null;
    const [rangeLabel, rangeWords] = RANGES[S.range];
    const choice = (group, id, label, current, set, hint) => h('button', { type: 'button', class: 'chip', 'aria-pressed': String(current === id), title: hint || null, 'data-fk': `${group}:${id}`,
      onclick: () => { set(id); render(true); } }, label);
    const setRange = (id) => { S.range = id; store('cc-player-range', id); loadSpent(); };
    const setMetric = (id) => { S.metric = id; store('cc-concept-metric', id); };
    const whose = S.account ? ` · ${S.account}` : '';

    return [
      h('header', { class: 'hero' },
        h('span', { class: 'cover cover-hero usage-cover', style: { '--c': USAGE_TINT }, 'aria-hidden': 'true' }, icon('chart-column')),
        h('div', { class: 'hero-text' },
          h('span', { class: 'hero-kind' }, `Usage · ${METRICS[S.metric]}${whose}`),
          h('h1', {}, total ? tokens(total) : '0', h('span', { class: 'hero-unit' }, ' tokens')),
          h('p', { class: 'hero-meta' }, S.range === 'today' ? 'today' : `in ${rangeWords}`,
            change !== null && total ? `\u00a0· ${Math.abs(change)}% ${change >= 0 ? 'more' : 'less'} than ${S.range === 'today' ? 'yesterday by this time' : S.range === 'year' ? 'the 12 months before' : `the ${r.days} days before`}` : ''))),
      h('div', { class: 'content album usage' },
        h('div', { class: 'usage-filters' },
          h('div', { class: 'filters', role: 'group', 'aria-label': 'Time' }, Object.entries(RANGES).map(([id, [label]]) => choice('range', id, label, S.range, setRange))),
          h('div', { class: 'filters', role: 'group', 'aria-label': 'Which tokens' }, Object.entries(METRICS).map(([id, label]) => choice('metric', id, label, S.metric, setMetric, METRIC_HINTS[id])))),
        !total
          ? h('p', { class: 'empty' }, `No tokens in ${rangeWords}${S.account ? ` for ${S.account}` : ''}.`)
          : [
            kpis(r, inRange),
            S.range === 'year' ? calendar(r, inRange) : overTime(r, inRange, rangeLabel),
            S.range !== 'today' && weekHours(inRange, rangeWords),
            h('div', { class: 'usage-pair' }, topProjects(), topSessions()),
            !S.account && byAccount(inRange),
            byModel(),
          ]),
    ];
  }

  function kpis(r, rows) {
    const tile = (label, value, note) => h('div', { class: 'kpi' }, h('span', { class: 'kpi-label' }, label), h('b', { class: 'kpi-value' }, value), note && h('span', { class: 'kpi-note' }, note));
    const sessions = S.spent && S.spent.range === S.range ? S.spent.sessions.filter((x) => !S.account || x.account === S.account).length : null;
    const sessionsTile = tile('Sessions', sessions === null ? '…' : sessions >= 50 ? '50+' : String(sessions), 'that used tokens');
    if (r.range === 'today') {
      const byHour = new Map();
      for (const [at, v] of rows) byHour.set(new Date(at).getHours(), (byHour.get(new Date(at).getHours()) || 0) + v);
      const [busiest, most] = [...byHour].sort((a, b) => b[1] - a[1])[0] || [0, 0];
      const now = byHour.get(new Date().getHours()) || 0;
      return h('div', { class: 'kpis' },
        tile('This hour', tokens(now)),
        tile('Busiest hour', tokens(most), `${hourName(busiest)}–${hourName((busiest + 1) % 24)}`),
        tile('Hours used', String(byHour.size), `of ${new Date().getHours() + 1} so far`),
        sessionsTile);
    }
    const byDay = new Map();
    for (const [at, v] of rows) byDay.set(dayStart(at), (byDay.get(dayStart(at)) || 0) + v);
    const [busiest, most] = [...byDay].sort((a, b) => b[1] - a[1])[0] || [0, 0];
    const total = rows.reduce((n, [, v]) => n + v, 0);
    return h('div', { class: 'kpis' },
      tile('Per day used', tokens(Math.round(total / Math.max(1, byDay.size)))),
      tile('Busiest day', tokens(most), busiest ? dayName(busiest, true) : ''),
      tile('Days used', String(byDay.size), `of ${r.days}`),
      sessionsTile);
  }

  // Columns: by the hour for today, by the day for 7 or 30 days. One hue; the busiest one carries its value.
  function overTime(r, rows, rangeLabel) {
    const today = r.range === 'today';
    const points = [];
    if (today) {
      const now = new Date().getHours();
      for (let hr = 0; hr < 24; hr++) points.push({ axis: hr % 3 === 0 ? String(hr).padStart(2, '0') : '', title: `${hourName(hr)}–${hourName((hr + 1) % 24)}`, v: 0, future: hr > now });
      for (const [at, v] of rows) points[new Date(at).getHours()].v += v;
    } else {
      for (let i = 0; i < r.days; i++) {
        const at = addDays(r.from, i);
        const label = r.days <= 7 ? new Date(at).toLocaleDateString(undefined, { weekday: 'short' }) : (i % 5 === 0 || i === r.days - 1 ? dayName(at) : '');
        points.push({ at, axis: label, title: dayName(at, true), v: 0 });
      }
      const index = new Map(points.map((p, i) => [p.at, i]));
      for (const [at, v] of rows) {
        const i = index.get(dayStart(at));
        if (i !== undefined) points[i].v += v;
      }
    }
    const max = Math.max(...points.map((p) => p.v));
    const top = niceTop(max);
    const busiest = points.findIndex((p) => p.v === max);
    const title = today ? 'Today, hour by hour' : `Day by day, ${rangeLabel.toLowerCase()}`;
    return h('section', { class: 'shelf chart-card', 'aria-labelledby': 'chart-h' },
      h('div', { class: 'shelf-head' }, h('h2', { id: 'chart-h' }, title)),
      h('div', { class: 'chart' },
        h('div', { class: 'plot' },
          [0, 0.5, 1].map((f) => h('div', { class: 'gridline', style: { bottom: `${f * 100}%` } }, h('span', {}, f ? tokens(top * f) : '0'))),
          h('div', { class: 'cols', style: { '--n': String(points.length) } }, points.map((p, i) => tip(h('div', { class: `col${p.future ? ' is-future' : ''}`, tabindex: '0', role: 'img',
            'aria-label': `${p.title}: ${tokens(p.v)} tokens` },
          p.v > 0 && h('i', { style: { height: `${(p.v / top) * 100}%` } }),
          i === busiest && max > 0 && h('b', { class: 'cap', style: { bottom: `${(p.v / top) * 100}%` } }, tokens(p.v))), tokens(p.v), p.title)))),
        h('div', { class: 'xaxis', style: { '--n': String(points.length) } }, points.map((p) => h('span', {}, p.axis)))),
      numbers([today ? 'Hour' : 'Day', 'Tokens'], points.filter((p) => !p.future).map((p) => [p.title, tokens(p.v)])));
  }

  // The last 12 months as a calendar: a column per week, Monday at the top.
  function calendar(r, rows) {
    const byDay = new Map();
    for (const [at, v] of rows) byDay.set(dayStart(at), (byDay.get(dayStart(at)) || 0) + v);
    const start = addDays(r.from, -weekday(r.from));
    const weeks = Math.ceil((Math.round((r.today - start) / DAY) + 1) / 7);
    const level = levels([...byDay.values()]);
    const cells = [];
    const months = [];
    for (let w = 0; w < weeks; w++) {
      const first = addDays(start, w * 7);
      const month = new Date(first).getMonth();
      if (w === 0 || month !== new Date(addDays(first, -7)).getMonth()) months.push([w, new Date(first).toLocaleDateString(undefined, { month: 'short' })]);
      for (let d = 0; d < 7; d++) {
        const at = addDays(first, d);
        if (at < r.from || at > r.today) { cells.push(h('span', { class: 'cell is-out', style: { 'grid-column': String(w + 1), 'grid-row': String(d + 1) } })); continue; }
        const v = byDay.get(at) || 0;
        cells.push(tip(h('span', { class: 'cell', 'data-level': String(level(v)), style: { 'grid-column': String(w + 1), 'grid-row': String(d + 1) } }), v ? `${tokens(v)} tokens` : 'No tokens', dayName(at, true)));
      }
    }
    const perMonth = new Map();
    for (const [at, v] of byDay) {
      const key = new Date(at).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
      perMonth.set(key, (perMonth.get(key) || 0) + v);
    }
    return h('section', { class: 'shelf chart-card', 'aria-labelledby': 'cal-h' },
      h('div', { class: 'shelf-head' }, h('h2', { id: 'cal-h' }, 'Every day of the last 12 months'), scale()),
      h('div', { class: 'cal-wrap' },
        // A month's name needs about three weeks of room; a sliver of a month at the start goes without.
        h('div', { class: 'cal-months', style: { '--weeks': String(weeks) } }, months.filter(([w], i) => !months[i + 1] || months[i + 1][0] - w >= 3)
          .map(([w, name]) => h('span', { style: { 'grid-column': `${w + 1} / span 3` } }, name))),
        h('div', { class: 'cal' },
          h('div', { class: 'cal-days', 'aria-hidden': 'true' }, ['Mon', '', 'Wed', '', 'Fri', '', ''].map((d) => h('span', {}, d))),
          h('div', { class: 'cal-grid', style: { '--weeks': String(weeks) }, role: 'img', 'aria-label': `Tokens on each day of the last 12 months; the table below has them by month` }, cells))),
      numbers(['Month', 'Tokens'], [...perMonth].map(([name, v]) => [name, tokens(v)])));
  }

  // Less to more, the four steps of the heat maps.
  const scale = () => h('span', { class: 'scale', 'aria-hidden': 'true' }, 'Less', [0, 1, 2, 3, 4].map((l) => h('span', { class: 'cell', 'data-level': String(l) })), 'More');

  // When in the week the tokens were used: a row per weekday, a column per hour.
  function weekHours(rows, rangeWords) {
    const grid = Array.from({ length: 7 }, () => Array(24).fill(0));
    for (const [at, v] of rows) grid[weekday(at)][new Date(at).getHours()] += v;
    const level = levels(grid.flat());
    const blocks = [['Night', 0], ['Morning', 6], ['Afternoon', 12], ['Evening', 18]];
    return h('section', { class: 'shelf chart-card', 'aria-labelledby': 'week-h' },
      h('div', { class: 'shelf-head' }, h('h2', { id: 'week-h' }, 'When you work'), scale()),
      h('div', { class: 'week' },
        h('div', { class: 'week-hours', 'aria-hidden': 'true' }, h('span'), Array.from({ length: 24 }, (_, hr) => h('span', {}, hr % 6 === 0 ? String(hr).padStart(2, '0') : ''))),
        grid.map((row, d) => h('div', { class: 'week-row' },
          h('span', { class: 'week-day' }, WEEKDAYS[d].slice(0, 3)),
          row.map((v, hr) => tip(h('span', { class: 'cell', 'data-level': String(level(v)) }), v ? `${tokens(v)} tokens` : 'No tokens', `${WEEKDAYS[d]}s, ${hourName(hr)}–${hourName((hr + 1) % 24)}, in ${rangeWords}`))))),
      numbers(['Day', ...blocks.map(([name, at]) => `${name} (${String(at).padStart(2, '0')}–${String(at + 6).padStart(2, '0')})`)],
        grid.map((row, d) => [WEEKDAYS[d], ...blocks.map(([, at]) => tokens(row.slice(at, at + 6).reduce((n, v) => n + v, 0)))])));
  }

  // Every value of a chart, as a table, for reading without pointing at it.
  const numbers = (head, rows) => h('details', { class: 'numbers' },
    h('summary', {}, 'Show the numbers'),
    h('div', { class: 'tracks-wrap' }, h('table', { class: 'tracks' },
      h('thead', {}, h('tr', {}, head.map((t, i) => h('th', { scope: 'col', class: i ? 'right' : null }, t)))),
      h('tbody', {}, rows.map((row) => h('tr', {}, row.map((v, i) => h('td', { class: i ? 'right' : null }, v))))))));

  // A ranked list: a name, a bar and a figure per row, the bars on one baseline.
  function meters(items, { cover: withCover = false, link = false } = {}) {
    const max = Math.max(...items.map((x) => x.v), 1);
    return h('ol', { class: 'meters' }, items.map((x, i) => {
      const body = [
        h('span', { class: 'meter-rank' }, String(i + 1)),
        withCover && x.folder && cover(x.folder, 'xs'),
        h('span', { class: 'meter-text' },
          h('span', { class: 'meter-name' }, x.dot && dot(x.dot), h('span', {}, x.name)),
          x.sub && h('span', { class: 'meter-sub' }, x.sub),
          h('span', { class: 'meter-track', 'aria-hidden': 'true' }, h('i', { style: { width: `${Math.max(1, (x.v / max) * 100)}%` } }))),
        h('span', { class: 'meter-value' }, tokens(x.v), x.share != null && h('small', {}, `${x.share}%`)),
      ];
      return h('li', {}, link && x.href ? h('a', { class: 'meter-row', href: x.href }, body) : h('div', { class: 'meter-row' }, body));
    }));
  }

  const spentHere = () => (S.spent && S.spent.range === S.range ? S.spent.sessions.filter((x) => !S.account || x.account === S.account) : null);

  function topProjects() {
    const spent = spentHere();
    const byFolder = new Map();
    for (const x of spent || []) {
      const e = entries.find((y) => y.account === x.account && y.sessionId === x.sessionId);
      const folder = e ? e.folder : '?';
      byFolder.set(folder, (byFolder.get(folder) || 0) + metricOf(x.tokens));
    }
    const items = [...byFolder].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).slice(0, 5)
      .map(([folder, v]) => ({ folder, name: folderName(folder), v, href: folder !== '?' ? projectHref(folder) : null }));
    return h('section', { class: 'shelf', 'aria-labelledby': 'top-p' },
      h('div', { class: 'shelf-head' }, h('h2', { id: 'top-p' }, 'Top projects')),
      !spent ? h('p', { class: 'hint' }, 'Reading…') : items.length ? meters(items, { cover: true, link: true }) : h('p', { class: 'hint' }, 'None.'),
      spent && spent.length >= 50 && h('p', { class: 'hint' }, 'Counted from your 50 busiest sessions in this time.'));
  }

  function topSessions() {
    const spent = spentHere();
    const items = (spent || []).map((x) => {
      const e = entries.find((y) => y.account === x.account && y.sessionId === x.sessionId);
      return { folder: e ? e.folder : '?', name: e ? e.name : x.title, sub: `${e ? folderName(e.folder) : 'No folder'} · ${x.account}`, v: metricOf(x.tokens), href: e ? sessionHref(e.key) : null };
    }).filter((x) => x.v > 0).sort((a, b) => b.v - a.v).slice(0, 8);
    return h('section', { class: 'shelf', 'aria-labelledby': 'top-s' },
      h('div', { class: 'shelf-head' }, h('h2', { id: 'top-s' }, 'Top sessions')),
      !spent ? h('p', { class: 'hint' }, 'Reading…') : items.length ? meters(items, { cover: true, link: true }) : h('p', { class: 'hint' }, 'None.'));
  }

  function byAccount(rows) {
    const per = new Map();
    for (const [, v, name] of rows) per.set(name, (per.get(name) || 0) + v);
    if (per.size < 2) return null;
    const total = [...per.values()].reduce((n, v) => n + v, 0);
    const items = [...per].sort((a, b) => b[1] - a[1]).map(([name, v]) => ({ name, dot: name, v, share: Math.round((v / total) * 100) }));
    return h('section', { class: 'shelf', 'aria-labelledby': 'by-a' },
      h('div', { class: 'shelf-head' }, h('h2', { id: 'by-a' }, 'By account')), meters(items));
  }

  // "claude-opus-5-5" as "Opus 5.5"; other tools' names as they are.
  function modelName(id) {
    const m = String(id).match(/^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/);
    return m ? `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] ? `.${m[3]}` : ''}` : id;
  }

  // Models are kept as totals, not by the day, so this one is for all time.
  function byModel() {
    const per = new Map();
    for (const [name, data] of Object.entries(S.usage.accounts || {})) {
      if (S.account && name !== S.account) continue;
      for (const [model, row] of Object.entries(data.models || {})) per.set(modelName(model), (per.get(modelName(model)) || 0) + metricOf(row));
    }
    const sorted = [...per].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
    if (!sorted.length) return null;
    const total = sorted.reduce((n, [, v]) => n + v, 0);
    const shown = sorted.slice(0, 6);
    const rest = sorted.slice(6).reduce((n, [, v]) => n + v, 0);
    if (rest) shown.push(['Other', rest]);
    return h('section', { class: 'shelf', 'aria-labelledby': 'by-m' },
      h('div', { class: 'shelf-head' }, h('h2', { id: 'by-m' }, 'By model'), h('span', { class: 'hint' }, 'All time: models are counted in totals, not by the day')),
      meters(shown.map(([name, v]) => ({ name, v, share: Math.round((v / total) * 100) }))));
  }

  // -------------------------------------------------------------------- queue

  function queueItem(e, isCurrent) {
    const kind = kindOf(e);
    return h('button', { type: 'button', class: `q-item${isCurrent ? ' is-current' : ''}`, 'data-fk': `q:${e.key}`, title: e.first || e.name,
      onclick: () => { pick(e); go(sessionHref(e.key)); } },
    cover(e.folder, 'xs', kind === 'working'),
    h('span', { class: 'q-text' },
      h('span', { class: 'q-name' }, e.name),
      h('span', { class: 'q-sub' }, dot(e.account), folderName(e.folder))),
    h('span', { class: `q-state state-${kind}` }, kind === 'working' && eq(),
      kind === 'needs' ? since(e.at) : kind === 'done' ? 'Done' : kind === 'working' ? '' : ago(e.at)));
  }

  function drawQueue(current) {
    fill($('#queue'),
      h('h2', { id: 'queue-title' }, 'Queue', round('x', 'Hide the queue', () => toggleQueue(false), { fk: 'queue-close' })),
      current && h('section', { class: 'q-group' }, h('h3', {}, 'Now playing'), queueItem(current, true)),
      queueGroups(current).map(([title, items]) => h('section', { class: 'q-group' }, h('h3', {}, title), items.map((e) => queueItem(e, false)))),
      !current && h('p', { class: 'hint' }, 'Nothing here yet.'),
      h('p', { class: 'hint' }, 'The queue fills itself: what needs you, then what is working, then the latest from the same project. ⏮ and ⏭ step through it.'));
  }

  function toggleQueue(on = !S.queue) {
    S.queue = on;
    store('cc-player-queue', on ? '1' : '0');
    render(true);
  }

  // ---------------------------------------------------------------------- bar

  // Every session in the queue's order, the current one included, for ⏮ and ⏭.
  function steps(current) {
    const order = queueGroups(current).flatMap(([, items]) => items);
    return current ? [current, ...order] : order;
  }

  function step(current, by) {
    const order = steps(current);
    if (order.length < 2) return;
    const next = order[(order.indexOf(current) + by + order.length) % order.length];
    pick(next);
    if (S.route.view === 'session') go(sessionHref(next.key));
    else render(true);
  }

  function pick(e) {
    S.current = e.key;
    session('cc-player-current', e.key);
  }

  function drawBar(e) {
    const bar = $('#bar');
    const usage = todayUsage();
    const editor = window.ccEditor && window.ccEditor.current();
    const lyricsOn = S.route.view === 'session';
    if (!e) {
      return fill(bar, h('div', { class: 'now now-idle' }, S.history ? 'Nothing playing. Start Claude Code or Codex in a project.' : 'Reading your sessions…'), h('div'), h('div'));
    }
    const kind = kindOf(e);
    const order = steps(e);
    fill(bar,
      h('div', { class: 'now' },
        cover(e.folder, 'm', kindOf(e) === 'working'),
        h('span', { class: 'now-text' },
          h('button', { type: 'button', class: 'now-name', title: e.first || e.name, 'data-fk': 'bar-name', onclick: () => go(sessionHref(e.key)) }, e.name),
          h('span', { class: 'now-sub' }, dot(e.account), `${folderName(e.folder)} · ${e.account}`)),
        e.sessionId && round('pin', e.pinned ? `Unpin ${e.name}` : `Pin ${e.name} to the top`, () => pin(e), { class: e.pinned ? 'is-pinned' : '', fk: 'bar-pin', pressed: String(e.pinned) })),
      h('div', { class: 'controls' },
        h('div', { class: 'buttons' },
          h('button', { type: 'button', class: 'round', 'aria-label': 'Previous in the queue', title: 'Previous in the queue', disabled: order.length < 2, 'data-fk': 'bar-prev', onclick: () => step(e, -1) }, icon('skip-back')),
          h('button', { type: 'button', class: 'bar-play', 'aria-label': `${e.open ? 'Open' : 'Resume'} ${e.name}`, title: e.open ? 'Open in its terminal' : 'Resume in a new terminal',
            disabled: !e.open && !e.command, 'data-fk': 'bar-play', onclick: () => resume(e) }, icon('play')),
          h('button', { type: 'button', class: 'round', 'aria-label': 'Next in the queue', title: 'Next in the queue', disabled: order.length < 2, 'data-fk': 'bar-next', onclick: () => step(e, 1) }, icon('skip-forward'))),
        h('div', { class: 'status-line', 'data-kind': kind },
          h('span', { class: 'since', title: 'Since it started' }, e.startedAt ? since(e.startedAt) : ''),
          h('span', { class: `track-bar${kind === 'working' ? ' is-working' : ''}`, 'aria-hidden': 'true' }, kind !== 'closed' && kind !== 'idle' && h('i')),
          h('span', { class: 'what' }, stateText(e)))),
      h('div', { class: 'extras' },
        round('mic-vocal', lyricsOn ? 'Hide the prompts' : 'Prompts', () => go(lyricsOn ? before : sessionHref(e.key)), { class: lyricsOn ? 'is-on' : '', fk: 'bar-lyrics', pressed: String(lyricsOn) }),
        round('list-music', S.queue ? 'Hide the queue' : 'Queue', () => toggleQueue(), { class: S.queue ? 'is-on' : '', fk: 'bar-queue', pressed: String(S.queue) }),
        e.command && round('copy', 'Copy resume command', () => copy(e.command), { fk: 'bar-copy' }),
        editor && e.cwd && round('square-code', `Open in ${editor.name}`, () => openInEditor(e), { fk: 'bar-editor' }),
        usage && usage.today > 0 && h('a', { class: 'meter', href: '#/usage', 'data-fk': 'bar-meter', title: usage.usual ? `Today: ${tokens(usage.today)} tokens. A usual day lately: ${tokens(usage.usual)}.` : `Today: ${tokens(usage.today)} tokens.` },
          icon('zap'),
          h('span', { class: 'meter-bar', role: 'img', 'aria-label': `${tokens(usage.today)} tokens today${usage.usual ? `, ${Math.round(usage.share * 100)}% of a usual day` : ''}` },
            h('i', { style: { width: `${Math.round(usage.share * 100)}%` } })),
          h('b', {}, tokens(usage.today)))));
  }

  // -------------------------------------------------------------------- menus

  function sessionMenu(e) {
    const editor = window.ccEditor && window.ccEditor.current();
    return [
      S.route.view !== 'session' && ['Show prompts', 'mic-vocal', () => go(sessionHref(e.key))],
      (e.open || e.command) && [e.open ? 'Open in terminal' : 'Resume', 'play', () => resume(e)],
      e.sessionId && ['Rename', 'pencil', () => startRename(e)],
      e.sessionId && [e.pinned ? 'Unpin' : 'Pin to the top', e.pinned ? 'pin-off' : 'pin', () => pin(e)],
      e.command && ['Copy command', 'copy', () => copy(e.command)],
      e.sessionId && e.tool === 'claude' && ['Team', 'users', () => openTeam(e)],
      editor && e.cwd && [`Open in ${editor.name}`, 'square-code', () => openInEditor(e)],
      S.route.view !== 'project' && e.folder !== '?' && [`Go to ${folderName(e.folder)}`, 'folder-open', () => go(projectHref(e.folder))],
      e.open && 'hr',
      e.open && ['Close session…', 'circle-stop', () => closeSession(e), true],
    ];
  }

  function projectMenu(p) {
    const editor = window.ccEditor && window.ccEditor.current();
    return [
      p.id !== '?' && [p.pinned ? 'Unpin project' : 'Pin project to the top', p.pinned ? 'pin-off' : 'pin', () => pinFolder(p)],
      editor && p.id !== '?' && [`Open in ${editor.name}`, 'square-code', () => act(() => window.ccEditor.open({ folder: p.path }), (name) => `Opened ${p.name} in ${name}.`)],
      p.path && ['Copy folder path', 'copy', () => copy(p.path)],
    ];
  }

  function showMenu(anchor, items) {
    const menu = $('#menu');
    menu.replaceChildren(...items.filter(Boolean).map((item) => item === 'hr' ? h('hr')
      : h('button', { type: 'button', role: 'menuitem', class: item[3] ? 'danger' : null, onclick: () => { hideMenu(); item[2](); } }, icon(item[1]), item[0])));
    if (!menu.firstChild) return;
    if (menu.anchor && menu.anchor !== anchor) menu.anchor.removeAttribute('aria-expanded');
    menu.hidden = false;
    anchor.setAttribute('aria-expanded', 'true');
    const at = anchor.getBoundingClientRect();
    const box = menu.getBoundingClientRect();
    menu.style.setProperty('left', `${Math.max(8, Math.min(at.right - box.width, innerWidth - box.width - 8))}px`);
    menu.style.setProperty('top', `${at.bottom + box.height + 8 > innerHeight ? Math.max(8, at.top - box.height - 4) : at.bottom + 4}px`);
    menu.querySelector('button').focus();
    menu.anchor = anchor;
  }

  function hideMenu() {
    const menu = $('#menu');
    if (menu.hidden) return;
    menu.hidden = true;
    if (menu.anchor) {
      menu.anchor.removeAttribute('aria-expanded');
      if (menu.anchor.isConnected) menu.anchor.focus();
    }
    render();
  }

  // ------------------------------------------------------------------ actions

  function resume(e) {
    pick(e);
    render(true);
    return e.session
      ? act(() => api('/api/sessions/resume', { key: e.session.key }), (r) => `Opened ${e.name} in ${r.terminal}.`)
      : act(() => api('/api/history/resume', { account: e.account, sessionId: e.sessionId }), (r) => `Opened ${e.name} in ${r.terminal}.`);
  }

  async function pin(e) {
    await act(() => api('/api/pins', { account: e.account, sessionId: e.sessionId, pinned: !e.pinned }), e.pinned ? 'Unpinned.' : 'Pinned to the top.');
    loadHistory();
  }

  const pinFolder = (p) => act(() => api('/api/pins', { folder: p.path, pinned: !p.pinned }), p.pinned ? `Unpinned ${p.name}.` : `Pinned ${p.name} to the top.`);
  const openTeam = (e) => newTab(`/team?account=${encodeURIComponent(e.account)}&session=${encodeURIComponent(e.sessionId)}`);
  const openInEditor = (e) => act(() => window.ccEditor.open(e.session ? { key: e.session.key } : { account: e.account, sessionId: e.sessionId }), (name) => `Opened ${e.name} in ${name}.`);

  async function notALoop(e) {
    await act(() => api('/api/loops/dismiss', { account: e.account, sessionId: e.sessionId, dismissed: true }), 'Hidden. The check is a little stricter from now on.');
    loadHistory();
  }

  function startRename(e) {
    S.renaming = e.key;
    render(true);
    const box = $('.rename');
    if (box) { box.focus(); box.select(); }
  }

  function renameBox(e) {
    let done = false;
    const finish = async (save) => {
      if (done) return;
      done = true;
      const value = box.value.trim();
      S.renaming = null;
      render(true);
      if (!save || value === e.name || (!value && !e.renamed)) return;
      await act(() => api('/api/sessions/rename', { account: e.account, sessionId: e.sessionId, title: value }),
        value ? `Renamed to ${value}.` : 'Back to its own title.');
      loadHistory();
    };
    const box = h('input', { type: 'text', class: 'rename', value: e.name, 'aria-label': 'Session name', spellcheck: false,
      onkeydown: (event) => {
        if (event.key === 'Enter') finish(true);
        else if (event.key === 'Escape') finish(false);
      },
      onblur: () => finish(box.isConnected) });
    return box;
  }

  function closeSession(e) {
    const sheet = $('#sheet');
    const confirm = h('button', { type: 'submit', class: 'btn btn-danger' }, 'Close session');
    sheet.replaceChildren(h('form', { method: 'dialog', onsubmit: async (event) => {
      event.preventDefault();
      sheet.close();
      const result = await act(() => api('/api/sessions/close', { keys: [e.session.key] }));
      const outcome = result && result.results[0];
      if (outcome && outcome.ok) toast('Closed. The conversation is kept.');
      else if (outcome) toast(`Could not close it: ${outcome.message}`, 'error');
    } },
    h('h2', { id: 'sheet-title' }, `Close “${e.name}”?`),
    h('p', {}, 'It stops, and its conversation is kept, so you can resume it later.'),
    h('div', { class: 'sheet-actions' }, h('button', { type: 'button', class: 'btn', onclick: () => sheet.close() }, 'Cancel'), confirm)));
    sheet.showModal();
    confirm.focus();
  }

  function clearSearch() {
    if (!S.q) return;
    S.q = '';
    $('#search').value = '';
    render(true);
  }

  // -------------------------------------------------------------------- data

  async function refresh() {
    if (S.stopped) return;
    try {
      S.data = await api('/api/state');
    } catch (err) {
      if (!S.data) $('#content').replaceChildren(h('p', { class: 'empty' }, err.message));
      return;
    }
    // A new version (the server updated itself) reloads the page; after one, says what's new.
    if (window.ccUpdates) window.ccUpdates.seen(S.data);
    render();
  }

  async function loadHistory() {
    if (S.stopped) return;
    try {
      S.history = (await api('/api/history')).items;
    } catch (err) {
      toast(`Could not read saved conversations: ${err.message}`, 'error');
    }
    render();
  }

  async function loadTeams() {
    if (S.stopped) return;
    try {
      S.teams = (await api('/api/teams')).teams;
      render();
    } catch { /* the shelf waits for the next try */ }
  }

  async function loadUsage() {
    if (S.stopped) return;
    try {
      S.usage = { ...(await api('/api/usage')), at: Date.now() };
      if (S.route.view === 'usage') loadSpent();
      render();
    } catch { /* the meter waits for the next try */ }
  }

  // ------------------------------------------------------------------- start

  $('#back').append(icon('chevron-left'));
  $('#forward').append(icon('chevron-right'));
  $('#settings').append(icon('settings'));
  $('#back').addEventListener('click', () => history.back());
  $('#forward').addEventListener('click', () => history.forward());
  $('#settings').addEventListener('click', () => window.ccSettings.open());
  $('#search').addEventListener('input', (event) => {
    S.q = event.target.value;
    render(true);
  });
  window.addEventListener('hashchange', () => {
    S.route = route();
    S.renaming = null;
    if (S.route.view !== 'session') before = location.hash || '#/';
    if (S.route.view === 'project') S.filter = 'all';
    if (S.route.view === 'usage') loadSpent();
    if (S.route.view === 'session') {
      const e = entries.find((x) => x.key === S.route.key);
      if (e) pick(e);
    }
    render(true);
    $('#view').scrollTop = 0;
  });
  document.addEventListener('click', (event) => {
    const menu = $('#menu');
    // A click on the button that opened it has already opened it again.
    if (!menu.hidden && !event.target.closest('#menu') && !(menu.anchor && menu.anchor.contains(event.target))) hideMenu();
  });
  document.addEventListener('keydown', (event) => {
    if (document.querySelector('dialog[open]') || S.renaming) return;
    const menu = $('#menu');
    if (!menu.hidden) {
      const buttons = [...menu.querySelectorAll('button')];
      const at = buttons.indexOf(document.activeElement);
      if (event.key === 'Escape') hideMenu();
      else if (event.key === 'ArrowDown') buttons[(at + 1) % buttons.length].focus();
      else if (event.key === 'ArrowUp') buttons[(at + buttons.length - 1) % buttons.length].focus();
      else if (event.key === 'Tab') hideMenu();
      else return;
      event.preventDefault();
      return;
    }
    const typing = event.target instanceof Element && event.target.closest('input, textarea');
    if (event.key === '/' && !typing) {
      event.preventDefault();
      $('#search').focus();
    } else if (event.key === 'Escape' && event.target === $('#search')) {
      clearSearch();
    } else if ((event.metaKey || event.ctrlKey) && (event.key === '[' || event.key === ']') && !typing) {
      // ⌘[ and ⌘] for back and forward, as in Finder.
      event.preventDefault();
      if (event.key === '[') history.back();
      else history.forward();
    }
  });
  window.addEventListener('cc-settings-changed', () => { shown = ''; refresh(); });
  window.addEventListener('cc-stopped', () => {
    S.stopped = true;
    $('#content').replaceChildren(h('p', { class: 'empty' }, 'Paddock has stopped. Run it again from a terminal to come back here.'));
    $('#bar').replaceChildren();
  });

  refresh().then(() => { loadHistory(); loadTeams(); loadUsage(); });
  setInterval(() => { if (!document.hidden) refresh(); }, 5000);
  setInterval(() => { if (!document.hidden) loadTeams(); }, 5000);
  setInterval(() => { if (!document.hidden) loadHistory(); }, 20000);
  setInterval(() => { if (!document.hidden) loadUsage(); }, 60000);
})();
