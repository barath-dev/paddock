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
  // Cover colours: each dark enough for white initials (5:1 or more), picked by the folder's name.
  const COVERS = ['#2f5fb8', '#1f7a5c', '#9b3b72', '#3d5a80', '#a14a12', '#5b3fc4', '#7a5c1f', '#8a2f2f', '#0f6e78', '#6a4c93', '#b03a48', '#2d6a4f'];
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

  // #/ is Home, #/p/<folder> a project, #/s/<session key> Now playing.
  function route() {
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

  // A project's cover: a colour picked by its folder, and the initials of its name.
  function coverOf(id) {
    let hash = 0;
    for (const c of id) hash = (hash * 31 + c.codePointAt(0)) >>> 0;
    const name = folderName(id);
    const words = name.replace(/([a-z])([A-Z])/g, '$1 $2').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    const mono = id === '?' ? '?' : words.length > 1 ? words[0][0] + words[1][0] : (words[0] || name).slice(0, 2);
    return { color: COVERS[hash % COVERS.length], mono: mono.toUpperCase() };
  }
  const cover = (id, size) => {
    const c = coverOf(id);
    return h('span', { class: `cover cover-${size}`, style: { '--c': c.color }, 'aria-hidden': 'true' }, h('span', { class: 'mono' }, c.mono));
  };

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
      entries.map((e) => [e.key, e.name, e.status, e.open, e.pinned, e.at, e.prompts, worthALook(e), e.loop && e.loop.dismissed]),
      S.teams, S.usage && S.usage.at, S.data.accounts.map((a) => [a.name, a.color, a.removed]), S.data.pinnedFolders, editor && editor.name]);
    if (!force && signature === shown) return;
    shown = signature;

    // Keep the place being used: the element with focus, found again by its data-fk.
    const focused = document.activeElement && document.activeElement.closest && document.activeElement.closest('[data-fk]');
    const keepFocus = focused && $('#app').contains(focused) ? focused.dataset.fk : null;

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
      item('Usage', 'chart-column', { href: '/finder#usage', 'data-fk': 'nav:usage' }),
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
        cover(p.id, 's'),
        h('span', { class: 'lib-text' },
          h('span', { class: 'lib-name' }, p.name),
          h('span', { class: 'lib-sub' }, p.pinned && icon('pin'), [plural(p.sessions.length, 'session'), !p.needs && !p.working && (p.open ? `${p.open} open` : ago(p.at))].filter(Boolean).join(' · '))),
        p.needs ? h('span', { class: 'badge', title: 'Needs you' }, String(p.needs)) : p.working ? eq() : null))))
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
        tint = coverOf(p.id).color;
        mode = 'is-hero';
      }
      body = projectView(p);
    } else if (S.route.view === 'session') {
      const e = entries.find((x) => x.key === S.route.key);
      if (e) {
        tint = coverOf(e.folder).color;
        mode = 'is-stage';
      }
      body = nowView(e);
    } else {
      if (list.length) tint = coverOf(list[0].id).color;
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
    const parts = [busy && `${busy} working`, usage && usage.today && `${tokens(usage.today)} tokens today`].filter(Boolean);

    const live = all.filter((e) => e.open).sort((a, b) => rank(a) - rank(b) || b.at - a.at).slice(0, SHELF);
    const saved = all.filter((e) => !e.open && e.prompts > 0).sort((a, b) => b.at - a.at).slice(0, SHELF);
    const teams = (S.teams || []).filter((t) => (!S.account || t.account === S.account) && t.runs.some((run) => run.state === 'running'));

    return [
      h('div', { class: 'greet' },
        h('h1', {}, greeting),
        h('p', {}, needs ? h('b', {}, `${needs} need${needs === 1 ? 's' : ''} you`) : null, needs && parts.length ? ' · ' : null,
          parts.join(' · ') || (needs ? null : 'Nothing running right now.'))),
      h('div', { class: 'tiles' }, list.slice(0, TILES).map((p) => h('a', { class: 'tile', href: projectHref(p.id), title: p.path, 'data-fk': `tile:${p.id}` },
        cover(p.id, 'tile'),
        h('span', { class: 'tile-name' }, p.name),
        p.needs ? h('span', { class: 'badge' }, `${p.needs} need${p.needs === 1 ? 's' : ''} you`) : p.working ? eq() : null))),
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
      h('div', { class: 'card-art' }, cover(e.folder, 'card'), playButton(e, 'play', kind === 'needs' || kind === 'done')),
      h('a', { class: 'card-link card-name', href: sessionHref(e.key), title: e.first || e.name, 'data-fk': `card:${e.key}` }, e.name),
      h('span', { class: 'card-sub' }, dot(e.account), folderName(e.folder)),
      h('span', { class: `card-state${kind === 'closed' ? ' is-saved' : ''}` }, kind === 'working' && eq(), stateText(e)));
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
        cover(p.id, 'hero'),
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
          cover(e.folder, 'stage'),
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

  // -------------------------------------------------------------------- queue

  function queueItem(e, isCurrent) {
    const kind = kindOf(e);
    return h('button', { type: 'button', class: `q-item${isCurrent ? ' is-current' : ''}`, 'data-fk': `q:${e.key}`, title: e.first || e.name,
      onclick: () => { pick(e); go(sessionHref(e.key)); } },
    cover(e.folder, 'xs'),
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
        cover(e.folder, 'm'),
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
        usage && usage.today > 0 && h('span', { class: 'meter', title: usage.usual ? `Today: ${tokens(usage.today)} tokens. A usual day lately: ${tokens(usage.usual)}.` : `Today: ${tokens(usage.today)} tokens.` },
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
