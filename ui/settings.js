'use strict';

// Settings, shared by the classic page and the Finder view: appearance, accounts
// and a few general choices, in one window. The page that loads this calls
// ccSettings.open(); it hears about changes as a 'cc-settings-changed' event.
//
// To add a template: add an entry to TEMPLATES below, and a block of colours for
// it in settings.css (one for light, one for dark).
(() => {
  const TEMPLATES = [
    { id: '', name: 'Each view’s own', note: 'Classic looks classic, Finder and Simple look like a Mac, Player like a music app.' },
    { id: 'mac', name: 'Mac', note: 'System font, soft greys, rounded corners.',
      light: ['#f2f2f4', '#ffffff', '#1d1d1f', '#6b6b70', '#0a6cdc'], dark: ['#1c1c1e', '#242426', '#e8e8ea', '#a1a1a6', '#2f8cff'] },
    { id: 'classic', name: 'Classic', note: 'The original look: cool blue-greys.',
      light: ['#eef1f4', '#ffffff', '#16202b', '#5c6b7a', '#2f5fd0'], dark: ['#11161c', '#19212a', '#e6ebf0', '#93a1af', '#86a8ff'] },
    { id: 'graphite', name: 'Graphite', note: 'Neutral greys, square corners, no colour cast.',
      light: ['#e8e9eb', '#f8f8f9', '#18191b', '#5d6066', '#4f5966'], dark: ['#121214', '#1b1c1f', '#e4e5e7', '#9a9da3', '#a7b0bc'] },
    { id: 'paper', name: 'Paper', note: 'Warm off-white, like a notebook.',
      light: ['#f3efe6', '#fffdf8', '#2b2620', '#6b6255', '#b0502a'], dark: ['#1a1815', '#24211d', '#ece6dc', '#a89e8f', '#e08a63'] },
  ];
  // The Player layout's own look, for its preview under "Each view's own".
  const PLAYER_LOOK = { light: ['#e6e6ea', '#ffffff', '#141416', '#6e6e75', '#15803d'], dark: ['#000000', '#121214', '#f4f4f5', '#8b8b92', '#2fd36f'] };
  // Which layout a page is, by its address.
  const LAYOUTS = { '/': 'classic', '/simple': 'simple', '/player': 'player' };
  const layoutOf = () => LAYOUTS[location.pathname] || 'finder';
  // Each reads at 4.5:1 or more on white; dark mode uses a lighter mix of it.
  const ACCENTS = [
    ['Blue', '#0070eb'], ['Purple', '#9a4fc9'], ['Pink', '#ca3e6f'], ['Red', '#d73537'],
    ['Orange', '#b55a08'], ['Green', '#278539'], ['Graphite', '#737378'],
  ];
  const ACCOUNT_COLORS = ['#0f9488', '#7c56d8', '#d0661c', '#c2417c', '#2f6fd0', '#4a8f2f', '#b08412', '#64768a'];
  const COLOR_NAMES = ['Teal', 'Purple', 'Orange', 'Pink', 'Blue', 'Green', 'Gold', 'Slate'];
  const SECTIONS = [['you', 'You', 'circle-user'], ['appearance', 'Appearance', 'palette'], ['accounts', 'Accounts', 'users'], ['general', 'General', 'sliders-horizontal']];
  const icon = (name) => window.ccIcon(name);

  // The tools whose accounts and sessions this app looks after, by the server's id for them.
  const TOOLS = {
    claude: { label: 'Claude Code', program: 'claude', alias: (name) => `claude-${name}`, folder: (name) => `~/.claude-${name}` },
    codex: {
      label: 'Codex', program: 'codex',
      // Codex accounts found on disk are already called codex or codex-something.
      alias: (name) => (name === 'codex' || name.startsWith('codex-') ? name : `codex-${name}`),
      folder: (name) => `~/.codex-${name.replace(/^codex-/, '')}`,
    },
  };
  const toolOf = (id) => TOOLS[id] || TOOLS.claude;
  // For both pages: what a tool is called.
  window.ccTools = { label: (id) => toolOf(id).label };

  // ---------------------------------------------------------------- helpers

  function h(tag, props = {}, ...children) {
    const el = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (value == null || value === false) continue;
      if (key === 'class') el.className = value;
      else if (key === 'style') for (const [name, v] of Object.entries(value)) el.style.setProperty(name, v);
      else if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
      else if (key in el) el[key] = value;
      else el.setAttribute(key, value);
    }
    el.append(...children.flat(Infinity).filter((child) => child != null && child !== false));
    return el;
  }

  // Choices are kept in memory as well, which theme.js reads first, so they
  // still work for this page when the browser keeps no storage.
  const memory = window.ccMemory || (window.ccMemory = {});
  function store(key, value) {
    if (value === undefined) {
      if (key in memory) return memory[key];
      try { return localStorage.getItem(key); } catch { return null; }
    }
    memory[key] = value === '' ? null : value;
    try {
      if (value === '') localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    } catch { /* no storage: the choice lasts until the page closes */ }
    return null;
  }

  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

  // While the window is open its messages show inside it, above its backdrop.
  function toast(message, kind = 'ok') {
    const box = win && win.open ? toasts : document.getElementById('toasts');
    if (!box) return;
    if (kind === 'error') noteError(message);
    const el = h('div', { class: `toast toast-${kind}` }, message, kind === 'error' && reportButton(message));
    box.append(el);
    setTimeout(() => el.remove(), kind === 'error' ? 9000 : 4500);
  }

  async function api(path, body) {
    const response = await fetch(path, {
      method: body ? 'POST' : 'GET',
      headers: { 'X-CC-Token': window.ccToken || store('cc-token') || '', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `Request failed (${response.status}).`);
    return data;
  }

  // `kind` is 'appearance' (only the look changed), 'accounts' (the data did) or 'editor'.
  const changed = (kind) => window.dispatchEvent(new CustomEvent('cc-settings-changed', { detail: { kind } }));

  // ------------------------------------------------------------- the window

  let win = null;
  let section = store('cc-settings-section') || 'you';
  // The sections that show what load() reads: accounts, GitHub and the index.
  const loaded = () => section === 'accounts' || section === 'you';
  let data = null;            // /api/state, for the accounts
  let aliasNotice = false;
  let poll = null;
  const toasts = h('div', { class: 'st-toasts', role: 'status', 'aria-live': 'polite' });

  function open(which) {
    if (which) section = which;
    if (!win) {
      win = h('dialog', { class: 'st-window', 'aria-labelledby': 'st-title' });
      win.addEventListener('close', () => {
        clearInterval(poll);
        clearInterval(githubPoll);
        githubPoll = null;
        win.remove();
        win = null;
        window.dispatchEvent(new CustomEvent('cc-settings-closed'));
      });
      document.body.append(win);
      // A login finishes in a terminal; keep the accounts current meanwhile.
      poll = setInterval(() => {
        if (win && loaded() && !document.querySelector('.st-dialog[open]')) load();
      }, 5000);
    }
    draw();
    if (!win.open) win.showModal();
    if (loaded()) load();
  }

  function close() {
    if (win) win.close();
  }

  function go(which) {
    section = which;
    store('cc-settings-section', which);
    draw();
    if (loaded()) load();
  }

  async function load() {
    loadGithub();
    loadIndex();
    try {
      data = await api('/api/state');
    } catch (err) {
      data = { error: err.message };
    }
    if (win && loaded()) draw();
  }

  // Redraws keep focus on the same control (marked with data-fk) and the same scroll.
  function draw() {
    if (!win) return;
    const focused = document.activeElement && win.contains(document.activeElement) ? document.activeElement.dataset.fk : null;
    const scroll = win.querySelector('.st-body')?.scrollTop || 0;
    const title = SECTIONS.find(([id]) => id === section)?.[1] || 'Settings';
    const body = section === 'you' ? you() : section === 'appearance' ? appearance() : section === 'accounts' ? accounts() : general();
    win.replaceChildren(
      h('nav', { class: 'st-side', 'aria-label': 'Settings sections' },
        h('h2', { class: 'st-title', id: 'st-title' }, 'Settings'),
        SECTIONS.map(([id, label, glyph]) => h('button', { type: 'button', class: 'st-nav', 'data-fk': `nav:${id}`, 'aria-current': id === section ? 'true' : null, onclick: () => go(id) }, icon(glyph), label))),
      h('div', { class: 'st-main' },
        h('header', { class: 'st-head' },
          h('h3', {}, title),
          h('button', { type: 'button', class: 'st-close', 'data-fk': 'close', 'aria-label': 'Close settings', title: 'Close (Esc)', onclick: close }, icon('x'))),
        h('div', { class: 'st-body' }, body)),
      toasts);
    const bodyEl = win.querySelector('.st-body');
    if (bodyEl) bodyEl.scrollTop = scroll;
    if (focused) win.querySelector(`[data-fk="${CSS.escape(focused)}"]`)?.focus();
  }

  // ------------------------------------------------------------- appearance

  function setLook(key, value) {
    store(key, value);
    if (window.ccApplyAppearance) window.ccApplyAppearance();
    changed('appearance');
    draw();
  }

  function appearance() {
    const theme = store('cc-theme') || 'system';
    const template = store('cc-template') || '';
    const accent = store('cc-accent') || '';
    const dark = document.documentElement.dataset.theme === 'dark'
      || (document.documentElement.dataset.theme !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
    const radio = (name, value, current, label, onchange, glyph) => h('label', { class: 'st-choice' },
      h('input', { type: 'radio', name, value, 'data-fk': `${name}:${value}`, checked: value === current, onchange }), glyph && icon(glyph), h('span', {}, label));
    // Which page shows the sessions. Picking the other one goes there, and Settings opens again on it.
    const layout = layoutOf();
    const switchTo = (value) => {
      store('cc-view', value);
      if (value === layout) return;
      try { sessionStorage.setItem('cc-settings-reopen', 'appearance'); } catch { /* it just doesn't reopen */ }
      location.replace({ finder: '/finder', simple: '/simple', player: '/player' }[value] || '/');
    };

    // A small picture of each template, in the current light or dark.
    const preview = (t) => {
      // "Each view's own" shows the look of the view this is open in.
      const own = layout === 'player' ? PLAYER_LOOK : TEMPLATES[layout === 'classic' ? 2 : 1];
      const [ground, surface, ink, muted, accentColor] = (t.id ? t : own)[dark ? 'dark' : 'light'];
      return h('span', { class: 'st-mini', style: { background: ground, 'border-color': muted } },
        h('span', { class: 'st-mini-side', style: { background: ground } },
          h('span', { style: { background: accentColor } }), h('span', { style: { background: muted } }), h('span', { style: { background: muted } })),
        h('span', { class: 'st-mini-main', style: { background: surface } },
          h('span', { style: { background: ink } }), h('span', { style: { background: muted } }), h('span', { style: { background: muted } })));
    };

    return [
      h('section', { class: 'st-group' },
        h('h4', {}, 'Layout'),
        h('div', { class: 'st-choices', role: 'radiogroup', 'aria-label': 'Layout' },
          radio('st-layout', 'classic', layout, 'Classic: one list, with details beside it', () => switchTo('classic'), 'rows-3'),
          radio('st-layout', 'finder', layout, 'Finder: folders you open, like a Mac', () => switchTo('finder'), 'folder-open'),
          radio('st-layout', 'simple', layout, 'Simple: a card for each project', () => switchTo('simple'), 'layout-grid'),
          radio('st-layout', 'player', layout, 'Player: projects as playlists, like a music app', () => switchTo('player'), 'circle-play')),
        h('p', { class: 'st-hint' }, 'The page opens in this layout from now on.')),
      h('section', { class: 'st-group' },
        h('h4', {}, 'Theme'),
        h('div', { class: 'st-choices', role: 'radiogroup', 'aria-label': 'Theme' },
          radio('st-theme', 'light', theme, 'Light', () => setLook('cc-theme', 'light'), 'sun'),
          radio('st-theme', 'dark', theme, 'Dark', () => setLook('cc-theme', 'dark'), 'moon'),
          radio('st-theme', 'system', theme, 'Match system', () => setLook('cc-theme', 'system'), 'monitor'))),
      h('section', { class: 'st-group' },
        h('h4', {}, 'Template'),
        h('div', { class: 'st-templates', role: 'radiogroup', 'aria-label': 'Template' }, TEMPLATES.map((t) => h('label', { class: 'st-template' },
          h('input', { type: 'radio', name: 'st-template', value: t.id, 'data-fk': `st-template:${t.id}`, checked: t.id === template, onchange: () => setLook('cc-template', t.id) }),
          preview(t),
          h('span', { class: 'st-template-name' }, t.name),
          h('span', { class: 'st-template-note' }, t.note))))),
      h('section', { class: 'st-group' },
        h('h4', {}, 'Primary colour'),
        h('p', { class: 'st-hint' }, 'Buttons, links and what is selected. Leave it on the template’s own, or pick one.'),
        h('div', { class: 'st-swatches', role: 'radiogroup', 'aria-label': 'Primary colour' },
          h('label', { class: 'st-swatch st-swatch-auto', title: 'The template’s own' },
            h('input', { type: 'radio', name: 'st-accent', 'data-fk': 'st-accent:', checked: !accent, onchange: () => setLook('cc-accent', '') }), h('span', {}, 'Auto')),
          ACCENTS.map(([name, hex]) => h('label', { class: 'st-swatch', title: name, style: { '--swatch': hex } },
            h('input', { type: 'radio', name: 'st-accent', 'data-fk': `st-accent:${hex}`, 'aria-label': name, checked: accent === hex, onchange: () => setLook('cc-accent', hex) }))),
          h('label', { class: `st-swatch st-swatch-custom${accent && !ACCENTS.some(([, hex]) => hex === accent) ? ' is-on' : ''}`, title: 'Any other colour',
            style: accent ? { '--swatch': accent } : {} },
            h('input', { type: 'color', value: accent || '#0070eb', 'data-fk': 'st-accent:custom', 'aria-label': 'Any other colour', onchange: (event) => setLook('cc-accent', event.target.value) })))),
      h('p', { class: 'st-hint' }, 'These are kept in this browser, and apply to both the classic page and the Finder view.'),
    ];
  }

  // --------------------------------------------------------------- accounts

  function accountColor(name) {
    const list = (data && data.accounts) || [];
    const index = list.findIndex((a) => a.name === name);
    return (index >= 0 && list[index].color) || ACCOUNT_COLORS[(index < 0 ? 0 : index) % ACCOUNT_COLORS.length];
  }

  function accounts() {
    if (!data) return h('p', { class: 'st-hint' }, 'Loading accounts…');
    if (data.error) return h('p', { class: 'st-error' }, `Could not load the accounts: ${data.error}`);
    const active = data.accounts.filter((a) => !a.removed);
    const removed = data.accounts.filter((a) => a.removed);
    return [
      h('div', { class: 'st-row-head' },
        h('p', { class: 'st-hint' }, plural(active.length, 'account')),
        h('button', { type: 'button', class: 'st-btn st-btn-primary', 'data-fk': 'add', onclick: () => addAccount() }, icon('user-plus'), 'Add account')),
      aliasNotice && h('p', { class: 'st-notice' },
        h('span', {}, `Shortcuts changed. ${(data.platform || {}).aliasHint || 'Open a new terminal to use them.'}`),
        h('button', { type: 'button', class: 'st-btn', onclick: () => { aliasNotice = false; draw(); } }, 'Dismiss')),
      h('div', { class: 'st-accounts' }, active.map(accountRow)),
      data.unregistered.length > 0 && h('section', { class: 'st-group' },
        h('h4', {}, 'Folders not registered as accounts'),
        data.unregistered.map((found) => h('div', { class: 'st-line' }, h('code', {}, found.dir), h('span', { class: 'st-hint' }, toolOf(found.tool).label),
          h('button', { type: 'button', class: 'st-btn', onclick: () => addAccount(found) }, icon('user-plus'), 'Add as account')))),
      removed.length > 0 && h('section', { class: 'st-group' },
        h('h4', {}, 'Removed accounts'),
        h('p', { class: 'st-hint' }, 'Their folders, logins and history are still on disk. Only you can delete them.'),
        removed.map((a) => h('div', { class: 'st-line' },
          h('span', { class: 'st-dot', style: { '--acct': accountColor(a.name) } }), h('strong', {}, a.name), h('code', {}, a.dir),
          h('button', { type: 'button', class: 'st-btn', onclick: () => restoreAccount(a) }, icon('rotate-ccw'), 'Restore')))),
    ];
  }

  // You: your GitHub, and your place in the global AI index.
  function you() {
    return [githubGroup(), indexGroup()];
  }

  // ---------------------------------------------------------------- GitHub
  // Basic access: Paddock's GitHub App asks for no permissions. The page shows GitHub's code;
  // the server waits for the key and keeps it (see src/github.rs). The key never comes here.

  let github = null;          // /api/github
  let githubPoll = null;

  const githubWaiting = (g) => Boolean(g && ((g.signIn && !g.signIn.error) || g.webWaiting));

  async function loadGithub() {
    const waiting = githubWaiting(github);
    try {
      github = await api('/api/github');
    } catch (err) {
      github = { failed: err.message };
    }
    if (waiting && github.connected) toast(`GitHub connected as @${github.login}.`);
    watchGithub();
    if (win && loaded()) draw();
  }

  // While a code waits to be entered, or the browser is on GitHub, ask every two seconds.
  function watchGithub() {
    const waiting = githubWaiting(github);
    if (waiting && !githubPoll) githubPoll = setInterval(loadGithub, 2000);
    if (!waiting && githubPoll) {
      clearInterval(githubPoll);
      githubPoll = null;
    }
  }

  async function connectGithub() {
    try {
      github = await api('/api/github/connect', {});
      watchGithub();
      draw();
      win.querySelector('[data-fk="st-gh-open"]')?.focus();
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  // Sign in with GitHub on the web, in this tab: GitHub, then back to this very page.
  async function signInGithub() {
    try {
      github = await api('/api/github/connect-web', { back: location.pathname + location.hash });
      location.href = github.url;
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  async function openGithub() {
    const code = github.signIn.userCode;
    // The tab first, while the click still counts: opened after the copy, a browser takes it
    // for a pop-up and blocks it.
    const tab = window.open(github.signIn.verificationUri, '_blank');
    if (tab) tab.opener = null;
    try {
      await navigator.clipboard.writeText(code);
      toast(tab ? 'Code copied. Paste it on the GitHub page.' : `Code copied. Your browser blocked the GitHub tab: open ${github.signIn.verificationUri} and paste it there.`);
    } catch {
      toast(`Enter ${code} on the GitHub page.`);
    }
  }

  async function cancelGithub() {
    try {
      github = await api('/api/github/disconnect', {});
    } catch (err) {
      toast(err.message, 'error');
    }
    watchGithub();
    draw();
  }

  async function disconnectGithub() {
    const ok = await ask({
      title: 'Disconnect GitHub?',
      body: [
        h('p', {}, 'Paddock forgets its GitHub sign-in and your GitHub figures. Everything else stays.'),
        h('p', { class: 'st-hint' }, 'To take Paddock’s access back on GitHub as well, remove it from ',
          h('a', { href: github.manageUrl, target: '_blank', rel: 'noopener noreferrer' }, 'your authorized apps'), '.'),
      ],
      confirmLabel: 'Disconnect',
      danger: true,
      onConfirm: async () => { github = await api('/api/github/disconnect', {}); },
    });
    if (ok) {
      toast('GitHub disconnected.');
      promptGithub();
    }
    draw();
  }

  function githubGroup() {
    const g = github;
    const waiting = g && g.signIn && !g.signIn.error;
    const number = (n) => Number(n).toLocaleString();
    const year = (f) => [
      `${f.year}: ${number(f.contributions)} contributions on ${plural(f.activeDays, 'day')}`,
      f.lastYear > 0 && `${(f.contributions / f.lastYear).toFixed(1)}× ${f.year - 1}`,
      f.languages.length > 0 && `mostly ${f.languages[0][0]}`,
    ].filter(Boolean).join(' · ');
    let body;
    if (!g) body = h('p', { class: 'st-hint' }, 'Looking…');
    else if (g.failed) body = h('p', { class: 'st-error' }, g.failed);
    else if (g.connected) {
      body = [
        h('div', { class: 'st-line' },
          icon('git-branch'), h('strong', {}, `@${g.login}`),
          h('span', { class: 'st-hint' }, g.connectedAt ? `connected ${since(g.connectedAt)}` : 'connected'),
          h('span', { class: 'st-spacer' }),
          h('button', { type: 'button', class: 'st-btn', 'data-fk': 'st-gh-disconnect', onclick: disconnectGithub }, icon('unplug'), 'Disconnect…')),
        g.figures ? h('p', { class: 'st-hint' }, year(g.figures))
          : h('p', { class: 'st-hint' }, g.error ? '' : 'Fetching your year from GitHub…'),
        g.error && h('p', { class: 'st-hint st-warn' }, `Could not fetch your year: ${g.error}`),
      ];
    } else if (waiting) {
      const until = new Date(g.signIn.expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      body = [
        h('p', { class: 'st-hint' }, 'Enter this code on GitHub, then approve Paddock:'),
        h('p', { class: 'st-code', 'aria-label': `Code ${g.signIn.userCode.split('').join(' ')}` }, g.signIn.userCode),
        h('div', { class: 'st-buttons' },
          h('button', { type: 'button', class: 'st-btn st-btn-primary', 'data-fk': 'st-gh-open', onclick: openGithub }, icon('copy'), 'Copy code and open GitHub'),
          h('button', { type: 'button', class: 'st-btn st-btn-text', 'data-fk': 'st-gh-cancel', onclick: cancelGithub }, 'Cancel')),
        h('p', { class: 'st-hint', role: 'status' }, `Waiting for you on GitHub. The code works until ${until}.`),
      ];
    } else if (g.webWaiting) {
      body = [
        h('p', { class: 'st-hint', role: 'status' }, 'Waiting for you on GitHub. Approve Paddock there and it brings you back here, connected.'),
        h('div', { class: 'st-buttons' },
          h('button', { type: 'button', class: 'st-btn', 'data-fk': 'st-gh-web', onclick: signInGithub }, icon('log-in'), 'Open GitHub again'),
          h('button', { type: 'button', class: 'st-btn st-btn-text', 'data-fk': 'st-gh-code', onclick: connectGithub }, 'Use a code instead'),
          h('button', { type: 'button', class: 'st-btn st-btn-text', 'data-fk': 'st-gh-cancel', onclick: cancelGithub }, 'Cancel')),
      ];
    } else {
      body = [
        g.signIn && g.signIn.error && h('p', { class: 'st-hint st-warn' }, g.signIn.error),
        !g.signIn && g.signedOut && h('p', { class: 'st-hint st-warn' }, g.signedOut),
        h('div', { class: 'st-buttons' },
          h('button', { type: 'button', class: 'st-btn st-btn-primary', 'data-fk': 'st-gh-web', onclick: signInGithub }, icon('log-in'), 'Sign in with GitHub'),
          h('button', { type: 'button', class: 'st-btn st-btn-text', 'data-fk': 'st-gh-connect', onclick: connectGithub, title: 'GitHub’s code sign-in: works even when Paddock’s sign-in server can’t be reached' }, g.signIn ? 'Try the code again' : 'Use a code instead')),
      ];
    }
    return h('section', { class: 'st-group' },
      h('h4', {}, 'GitHub'),
      h('p', { class: 'st-hint' }, 'Adds your public GitHub year to your Wrapped, and your name if you join the leaderboard. Paddock asks for no permissions: it sees only what anyone can see on your profile, and it can’t see or change your repositories.'),
      body);
  }

  // ---------------------------------------------------------- the AI index
  // Paddock's global AI index (src/index.rs, index/): off until joined, in one click. Once a
  // day this year's totals go to api.paddockcli.com and the place comes back; the first time
  // can take a little while, so it happens in the background and the page waits for it.

  let aiIndex = null;         // /api/index
  let indexPoll = null;
  const offset = () => -new Date().getTimezoneOffset();
  const ASKED = 'cc-index-asked';

  async function loadIndex() {
    try {
      aiIndex = await api('/api/index');
    } catch (err) {
      aiIndex = { failed: err.message };
    }
    watchIndex();
    if (win && loaded()) draw();
  }

  // While the year is being sent, ask every two seconds for the place.
  function watchIndex() {
    const sending = Boolean(aiIndex && aiIndex.sending);
    if (sending && !indexPoll) indexPoll = setInterval(loadIndex, 2000);
    if (!sending && indexPoll) {
      clearInterval(indexPoll);
      indexPoll = null;
    }
  }

  const SENT = ['tokens: all of them, without cache reads, and output', 'days used and your longest streak', 'your busiest hour',
    'how many conversations, prompts and projects', 'your commits, and those Claude co-wrote', 'the model you used most'];
  const whatsSent = () => h('details', { class: 'st-details' },
    h('summary', {}, 'What’s sent'),
    h('p', { class: 'st-hint' }, 'Once a day while Paddock is open, these totals for this year go to api.paddockcli.com:'),
    h('ul', { class: 'st-list st-hint' }, SENT.map((line) => h('li', {}, line))),
    h('p', { class: 'st-hint' }, 'Never your prompts, project or folder names, or paths. Leave any time and everything this computer sent is deleted.'));

  // The leaderboard page; the server adds ?you= when you're on it, so it picks you out.
  const boardUrl = (x) => (x && x.leaderboardUrl) || 'https://paddockcli.com/leaderboard/';
  // A GitHub name as the leaderboard takes it in ?you= (the server's rule in index::board_url).
  const LOGIN = /^[A-Za-z0-9-]+$/;

  async function joinIndex(show) {
    store(ASKED, '1');
    try {
      aiIndex = await api('/api/index/join', { show, offset: offset() });
      watchIndex();
    } catch (err) {
      toast(err.message, 'error');
    }
    draw();
  }

  async function showOnBoard(on) {
    try {
      aiIndex = await api('/api/index/join', { show: on, offset: offset() });
      watchIndex();
      toast(on ? 'You’ll be on the leaderboard once it’s sent.' : 'Your name comes off the leaderboard once it’s sent. Your year still counts.');
    } catch (err) {
      toast(err.message, 'error');
      await loadIndex();
    }
    draw();
  }

  async function sendIndex() {
    try {
      aiIndex = await api('/api/index/send', { offset: offset() });
      watchIndex();
    } catch (err) {
      toast(err.message, 'error');
      await loadIndex();
    }
    draw();
  }

  async function leaveIndex() {
    const ok = await ask({
      title: 'Leave the global AI index?',
      body: [h('p', {}, 'Everything this computer sent is deleted from the server, for every year, and Paddock stops sending.')],
      confirmLabel: 'Leave and delete',
      danger: true,
      onConfirm: async () => { aiIndex = await api('/api/index/leave', {}); },
    });
    if (ok) toast('Left the index. What this computer sent is deleted.');
    draw();
  }

  // The only one on the leaderboard so far: "top 100%" would say nothing, so say that instead.
  const alone = (p) => Number(p && p.people) <= 1;
  // "top 4% by days" in the upper half; below it the place says it plainly ("#2 by days"), where
  // "top 100%" would only mean last.
  const share = (m, name) => (m.top <= 50 ? `top ${m.top}% by ${name}` : `#${Number(m.place).toLocaleString()} by ${name}`);
  const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);

  // "#12 · top 4% by tokens of 1,204 people in 2026", "#2 of 2 people by tokens in 2026", or
  // "#1 · the first one on it in 2026"
  function placeLine(p) {
    if (!p || !p.tokens) return '';
    if (alone(p)) return `#${Number(p.tokens.place).toLocaleString()} · the first one on it in ${p.year}`;
    if (p.tokens.top > 50) return `#${Number(p.tokens.place).toLocaleString()} of ${Number(p.people).toLocaleString()} people by tokens in ${p.year}`;
    return `#${Number(p.tokens.place).toLocaleString()} · top ${p.tokens.top}% by tokens of ${Number(p.people).toLocaleString()} people in ${p.year}`;
  }

  // Joining, in one click: with your GitHub name if GitHub is connected, or without it.
  const joinButtons = (fk) => {
    const named = github && github.connected;
    return h('div', { class: 'st-buttons' },
      named && h('button', { type: 'button', class: 'st-btn st-btn-primary', 'data-fk': `${fk}-named`, onclick: () => joinIndex(true) }, icon('trophy'), `Join as @${github.login}`),
      h('button', { type: 'button', class: named ? 'st-btn' : 'st-btn st-btn-primary', 'data-fk': `${fk}-unnamed`, onclick: () => joinIndex(false) }, named ? 'Join without my name' : 'Join the index'));
  };

  function indexGroup() {
    const x = aiIndex;
    const named = github && github.connected;
    let body;
    if (!x) body = h('p', { class: 'st-hint' }, 'Looking…');
    else if (x.failed) body = h('p', { class: 'st-error' }, x.failed);
    else if (!x.joined) {
      body = [joinButtons('st-index-join'), whatsSent(),
        h('a', { class: 'st-btn st-btn-text', href: boardUrl(x), target: '_blank', rel: 'noopener noreferrer' }, 'See the leaderboard')];
    } else {
      const p = x.place;
      body = [
        p ? h('p', {}, h('strong', {}, placeLine(p)), !alone(p) && h('span', { class: 'st-hint' }, ` · ${share(p.days, 'days')}, ${share(p.streak, 'streak')}`))
          : h('p', { class: 'st-hint', role: 'status' }, 'Working out your place…'),
        h('p', { class: 'st-hint' }, x.sending ? 'Sending this year’s totals…' : x.sentAt ? `Sent ${since(x.sentAt)}. Sent again once a day while Paddock is open.` : ''),
        x.note && h('p', { class: 'st-hint st-warn' }, x.note),
        x.error && h('p', { class: 'st-hint st-warn' }, x.error),
        h('div', { class: 'st-choices' },
          h('label', { class: 'st-choice' },
            h('input', { type: 'checkbox', 'data-fk': 'st-index-show', checked: Boolean(x.show), disabled: !named && !x.show, onchange: (event) => showOnBoard(event.target.checked) }),
            h('span', {}, named ? `Show me on the leaderboard as @${github.login}` : 'Show me on the leaderboard (connect GitHub above to confirm your name)'))),
        h('div', { class: 'st-buttons' },
          h('a', { class: 'st-btn st-btn-primary', href: boardUrl(x), target: '_blank', rel: 'noopener noreferrer' }, icon('trophy'), 'See the leaderboard'),
          h('button', { type: 'button', class: 'st-btn', 'data-fk': 'st-index-send', onclick: sendIndex, disabled: Boolean(x.sending) }, icon('rotate-cw'), 'Send now'),
          h('span', { class: 'st-spacer' }),
          h('button', { type: 'button', class: 'st-btn', 'data-fk': 'st-index-leave', onclick: leaveIndex }, icon('unplug'), 'Leave…')),
      ];
    }
    return h('section', { class: 'st-group' },
      h('h4', {}, 'Global AI leaderboard'),
      h('p', { class: 'st-hint' }, 'See where your year sits among everyone who joined, like “top 4% by tokens”, with your GitHub name on the leaderboard if you like. Only totals are sent, never prompts or project names.'),
      body);
  }

  function accountRow(a) {
    const start = a.start;
    const tool = toolOf(a.tool);
    return h('article', { class: 'st-account', style: { '--acct': accountColor(a.name) } },
      h('header', { class: 'st-account-head' },
        h('span', { class: 'st-dot' }),
        h('strong', {}, a.name),
        h('span', { class: 'st-hint' }, plural(a.openSessions, 'open session')),
        h('span', { class: 'st-spacer' }),
        !a.loggedIn && h('button', { type: 'button', class: 'st-btn st-btn-primary', 'data-fk': `login:${a.name}`, onclick: () => login(a, false) }, icon('log-in'), 'Log in'),
        h('button', { type: 'button', class: 'st-btn', 'data-fk': `edit:${a.name}`, 'aria-label': `Edit ${a.name}`, onclick: () => editAccount(a) }, icon('pencil'), 'Edit…')),
      h('dl', { class: 'st-facts' },
        h('dt', {}, 'Tool'), h('dd', {}, tool.label),
        h('dt', {}, 'Login'), h('dd', {}, a.loggedIn ? a.email || `Logged in${a.plan ? ` (${a.plan})` : ''}` : h('span', { class: 'st-warn' }, 'Not logged in')),
        a.loggedIn && a.email && [h('dt', {}, 'Plan'), h('dd', {}, [a.plan || 'Unknown', a.org ? ` · ${a.org}` : ''])],
        h('dt', {}, 'Start with'), h('dd', {}, start ? h('code', {}, start) : 'No alias'),
        h('dt', {}, 'Folder'), h('dd', {}, h('code', {}, a.dir)),
        a.retentionDays == null
          ? [h('dt', { title: `${tool.label} keeps conversations until they are deleted` }, 'History kept'), h('dd', {}, 'Until deleted')]
          : [h('dt', { title: `${tool.label} deletes older conversations by itself (its cleanupPeriodDays setting)` }, 'History kept'), h('dd', {}, `${a.retentionDays} days`)]));
  }

  // A dialog over the settings window. `aside` are other ways out: { label, value, danger }.
  function ask({ title, body = [], confirmLabel = 'Confirm', danger = false, onConfirm, aside = [] }) {
    return new Promise((resolve) => {
      const dialog = h('dialog', { class: 'st-dialog', 'aria-labelledby': 'st-dialog-title' });
      const error = h('p', { class: 'st-error', hidden: true, role: 'alert' });
      const confirm = h('button', { type: 'submit', class: `st-btn ${danger ? 'st-btn-danger' : 'st-btn-primary'}` }, confirmLabel);
      let done = false;
      let saving = false;
      const finish = (value) => {
        if (done) return;
        done = true;
        if (dialog.open) dialog.close();
        dialog.remove();
        resolve(value);
      };
      const busy = (on) => {
        saving = on;
        for (const button of dialog.querySelectorAll('button')) button.disabled = on;
      };
      const form = h('form', { class: 'st-form', onsubmit: async (event) => {
        event.preventDefault();
        busy(true);
        error.hidden = true;
        try {
          const result = onConfirm ? await onConfirm() : true;
          finish(result === undefined ? true : result);
        } catch (err) {
          error.textContent = err.message;
          error.hidden = false;
          busy(false);
        }
      } },
        h('h3', { id: 'st-dialog-title' }, title),
        body,
        error,
        h('div', { class: 'st-actions' },
          aside.filter(Boolean).length > 0 && h('div', { class: 'st-aside' }, aside.filter(Boolean).map((other) =>
            h('button', { type: 'button', class: `st-btn st-btn-text${other.danger ? ' st-btn-text-danger' : ''}`, onclick: () => finish(other.value) }, other.label))),
          h('button', { type: 'button', class: 'st-btn', onclick: () => finish(false) }, 'Cancel'),
          confirm));
      dialog.append(form);
      // Esc closes this dialog only. While a save is running it waits, so the result is not lost.
      dialog.addEventListener('cancel', (event) => { if (saving) event.preventDefault(); });
      dialog.addEventListener('close', () => finish(false));
      document.body.append(dialog);
      dialog.showModal();
    });
  }

  function field(label, value = '', hint = '') {
    const input = h('input', { type: 'text', value, autocomplete: 'off', autocapitalize: 'off', spellcheck: false });
    return [h('label', { class: 'st-field' }, h('span', { class: 'st-field-label' }, label), input, hint && h('span', { class: 'st-hint' }, hint)), input];
  }

  // Swatches from the palette, any other colour, and a way back to the automatic one ('').
  function colorField(a, chosen, onPick) {
    const auto = ACCOUNT_COLORS[Math.max(0, data.accounts.findIndex((x) => x.name === a.name)) % ACCOUNT_COLORS.length];
    const group = h('div', { class: 'st-swatches', role: 'group', 'aria-label': 'Account colour' });
    const paint = () => {
      const current = chosen || auto;
      const custom = !ACCOUNT_COLORS.includes(current);
      const pick = (color) => { chosen = color; onPick(color); paint(); };
      group.replaceChildren(
        ...ACCOUNT_COLORS.map((color, i) => h('button', { type: 'button', class: 'st-swatch', style: { '--swatch': color }, 'aria-pressed': String(color === current),
          'aria-label': COLOR_NAMES[i], title: COLOR_NAMES[i], onclick: () => pick(color === auto ? '' : color) })),
        h('label', { class: `st-swatch st-swatch-custom${custom ? ' is-on' : ''}`, style: custom ? { '--swatch': current } : {}, title: 'Any other colour' },
          h('input', { type: 'color', value: current, 'aria-label': 'Any other colour', onchange: (event) => pick(event.target.value) })),
        chosen && h('button', { type: 'button', class: 'st-link', onclick: () => pick('') }, 'Automatic'));
    };
    paint();
    return h('div', { class: 'st-field' }, h('span', { class: 'st-field-label' }, 'Colour'), group,
      h('span', { class: 'st-hint' }, 'Marks this account everywhere in Paddock.'));
  }

  async function after(message) {
    if (message) toast(message);
    await load();
    changed('accounts');
  }

  // `found` is a folder on disk not registered yet: { dir, tool, name }.
  async function addAccount(found = null) {
    const toolInput = h('select', {}, Object.entries(TOOLS).map(([id, t]) => h('option', { value: id, selected: id === ((found && found.tool) || 'claude') }, t.label)));
    const toolField = h('label', { class: 'st-field' }, h('span', { class: 'st-field-label' }, 'Tool'), toolInput,
      h('span', { class: 'st-hint' }, 'Which program this account is a folder of.'));
    const tool = () => toolOf(toolInput.value);
    // The tool's own folder (~/.codex) is started by the plain command, so it needs no alias.
    const own = Boolean(found && /^~[\\/]\.(claude|codex)$/.test(found.dir));
    const [name, nameInput] = field('Name', found ? found.name : '', 'Lowercase letters, digits and dashes. Shown everywhere in this app.');
    const [alias, aliasInput] = field('Alias', found && !own ? tool().alias(found.name) : '', '');
    const aliasHint = alias.querySelector('.st-hint') || alias.appendChild(h('span', { class: 'st-hint' }));
    const [dir, dirInput] = field('Folder', found ? found.dir : '', 'Where this account keeps its login and history. An existing folder is used as it is.');
    // Alias and folder follow the name and the tool until they are edited.
    let aliasEdited = own;
    let dirEdited = Boolean(found);
    const follow = () => {
      const value = nameInput.value;
      aliasHint.textContent = `The command you type to start ${tool().label} as this account.`;
      if (!aliasEdited) aliasInput.value = value ? tool().alias(value) : '';
      if (!dirEdited) dirInput.value = value ? tool().folder(value) : '';
    };
    aliasInput.addEventListener('input', () => { aliasEdited = true; });
    dirInput.addEventListener('input', () => { dirEdited = true; });
    nameInput.addEventListener('input', follow);
    toolInput.addEventListener('change', follow);
    toolInput.disabled = Boolean(found);
    follow();
    const added = await ask({
      title: 'Add account',
      body: [toolField, name, alias, dir],
      confirmLabel: 'Add account',
      onConfirm: () => api('/api/accounts/add', { tool: toolInput.value, name: nameInput.value.trim(), alias: aliasInput.value.trim(), folder: dirInput.value.trim() }),
    });
    if (!added) return;
    aliasNotice = true;
    after(`Added ${added.name}. ${added.created ? 'Log in to finish setting it up.' : `Using the existing folder ${added.dir}.`}`);
  }

  // Name, alias and colour together. Changing the login and removing are their own steps, with their own warnings.
  async function editAccount(a) {
    const [name, nameInput] = field('Name', a.name, 'Lowercase letters, digits and dashes.');
    const tool = toolOf(a.tool);
    const [alias, aliasInput] = field('Alias', a.alias || '', a.isDefault
      ? `Optional. Plain ${tool.program} already starts this account.`
      : `The command you type to start ${tool.label} as this account.`);
    // An alias that follows the claude-NAME (codex-NAME) pattern keeps following the name.
    let aliasFollows = a.alias === tool.alias(a.name);
    aliasInput.addEventListener('input', () => { aliasFollows = false; });
    nameInput.addEventListener('input', () => { if (aliasFollows) aliasInput.value = tool.alias(nameInput.value); });
    let color = a.color || '';
    const result = await ask({
      title: `Edit ${a.name}`,
      body: [name, alias, colorField(a, color, (picked) => { color = picked; }),
        h('p', { class: 'st-hint' }, `The folder ${a.dir} is not moved and nothing inside it changes.`)],
      confirmLabel: 'Save changes',
      aside: [a.loggedIn && { label: 'Change login', value: 'login' }, { label: 'Remove account', value: 'remove', danger: true }],
      onConfirm: async () => {
        const newName = nameInput.value.trim();
        const newAlias = aliasInput.value.trim();
        // The colour first, under the name the account has now.
        if (color !== (a.color || '')) {
          await api('/api/accounts/color', { name: a.name, color });
          a.color = color;
        }
        if (newName === a.name && newAlias === (a.alias || '')) return { saved: true };
        return api('/api/accounts/rename', { name: a.name, newName, alias: newAlias });
      },
    });
    if (result === 'login') return login(a, true);
    if (result === 'remove') return removeAccount(a);
    if (!result) return after();
    if (result.alias !== undefined && result.alias !== a.alias) aliasNotice = true;
    after('Saved changes.');
  }

  async function login(a, relogin) {
    if (relogin) {
      const live = data.sessions.filter((s) => s.account === a.name && s.live);
      const ok = await ask({
        title: `Change the login for ${a.name}?`,
        body: [h('p', {}, `It is logged in as ${a.email}. A terminal window opens, logs that out, and asks you to sign in again.`),
          h('p', {}, 'History, settings and memory in its folder are kept.'),
          live.length > 0 && h('p', { class: 'st-warn' }, `${plural(live.length, 'running session')} of this account will lose the login:`),
          live.length > 0 && h('ul', { class: 'st-list' }, live.map((s) => h('li', {}, `${s.name} in ${s.cwd}`)))],
        confirmLabel: 'Change login',
        danger: true,
      });
      if (!ok) return;
    }
    try {
      const r = await api('/api/accounts/login', { name: a.name, relogin });
      after(`Opened ${r.terminal}. Finish signing in there; this updates when it is done.`);
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  async function removeAccount(a) {
    const open = data.sessions.filter((s) => s.account === a.name && s.open);
    const ok = await ask({
      title: `Remove ${a.name}?`,
      body: [h('p', {}, `${a.name} is hidden from this app and its alias is taken away. You can restore it at any time.`),
        h('p', {}, `Nothing is deleted: the folder ${a.dir}, its login and its history stay on disk.`),
        open.length > 0 && h('p', { class: 'st-warn' }, `${plural(open.length, 'open session')} of this account will keep running but will no longer be shown here.`)],
      confirmLabel: 'Remove account',
      danger: true,
      onConfirm: () => api('/api/accounts/remove', { name: a.name }),
    });
    if (!ok) return;
    if (a.alias) aliasNotice = true;
    after(`Removed ${a.name}. Its folder and data are untouched.`);
  }

  async function restoreAccount(a) {
    try {
      await api('/api/accounts/restore', { name: a.name });
      aliasNotice = true;
      after(`Restored ${a.name}.`);
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  // ----------------------------------------------------------- code editors

  // The code editors on this computer, asked for once, and the one picked here (kept in
  // this browser). Both pages open sessions' folders through window.ccEditor.
  let editors = null;         // [{ id, name }] once known
  let asking = null;
  function loadEditors() {
    asking = asking || api('/api/editors')
      .then((result) => {
        editors = result.editors;
        changed('editor');
        if (win && section === 'general') draw();
        return editors;
      })
      .catch(() => { asking = null; return []; });
    return asking;
  }
  const picked = () => (editors || []).find((e) => e.id === store('cc-editor')) || (editors || [])[0] || null;

  window.ccEditor = {
    // The editor folders open in, or null while not known or when there is none.
    current: () => { loadEditors(); return picked(); },
    // Open { key }, { account, sessionId } or { folder } in it; resolves to the editor's name.
    open: async (target) => {
      await loadEditors();
      const editor = picked();
      if (!editor) throw new Error('No code editor was found on this computer. Settings › General lists the ones supported.');
      return (await api('/api/editor/open', { editor: editor.id, ...target })).editor;
    },
  };

  function pickEditor(id) {
    store('cc-editor', id);
    changed('editor');
    draw();
  }

  // ------------------------------------------------------ updates and reports

  const REPO_URL = 'https://github.com/barath-dev/paddock';
  // The homepage's list of ways to support Paddock: one address, so the list can change
  // without a new version.
  const SUPPORT_URL = 'https://paddockcli.com/#support';
  let version = null;         // the server's, from /api/state
  let update = null;          // its update status, from /api/state
  const errors = [];          // the last few error messages shown, for a report

  // Each page hands its /api/state here. A new version means the server restarted on a new
  // program, whose page files changed too: load them. After an update, say what's new once.
  function seen(state) {
    if (!state || !state.version) return;
    if (version && state.version !== version) {
      location.reload();
      return;
    }
    version = state.version;
    const before = JSON.stringify(update);
    update = state.update || null;
    if (win && section === 'general' && JSON.stringify(update) !== before) draw();
    const just = update && update.justUpdated;
    if (just && just.to && just.to.replace(/^v/, '') === version && store('cc-update-seen') !== just.to) {
      whatsNew({ just, onClose: () => store('cc-update-seen', just.to) });
    }
  }

  // "v2.7.1" or "2.7.1" as [2, 7, 1]; anything else as null.
  const versionOf = (tag) => {
    const m = String(tag || '').trim().replace(/^v/, '').match(/^(\d+)\.(\d+)\.(\d+)$/);
    return m ? m.slice(1).map(Number) : null;
  };
  const isNewer = (a, b) => {
    for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
    return false;
  };

  let changes = null;         // ui/changes.json, newest first, once it is needed
  let showingNews = false;

  // The changes in each version since the one updated from (`just`), or the last few
  // up to this one when opened from Settings.
  async function whatsNew({ just = null, onClose } = {}) {
    if (showingNews) return;
    showingNews = true;
    if (!changes) {
      try {
        const response = await fetch('/changes.json', { cache: 'no-store' });
        changes = response.ok ? await response.json() : [];
      } catch {
        changes = [];
      }
    }
    const to = versionOf(just ? just.to : version);
    const from = just && versionOf(just.from);
    const upTo = changes.filter((c) => versionOf(c.version) && !(to && isNewer(versionOf(c.version), to)));
    const shown = from ? upTo.filter((c) => isNewer(versionOf(c.version), from)) : upTo.slice(0, just ? 1 : 3);
    const plain = (tag) => String(tag).replace(/^v/, '');

    const dialog = h('dialog', { class: 'st-dialog cc-news', 'aria-labelledby': 'cc-news-title' });
    dialog.append(h('div', { class: 'st-form' },
      h('h3', { id: 'cc-news-title' }, just ? `Updated to ${plain(just.to)}` : 'What’s new'),
      just && h('p', { class: 'st-hint' },
        just.from ? `You had ${plain(just.from)}. ` : '', 'Your settings and sessions are as they were.'),
      h('div', { class: 'cc-news-list' }, shown.length
        ? shown.map((c) => h('section', { class: 'cc-news-version' },
          h('h4', {}, h('span', {}, c.title), h('span', { class: 'cc-news-tag' }, c.version)),
          h('ul', {}, (c.notes || []).map((note) => h('li', {}, note)))))
        : h('p', { class: 'st-hint' }, 'The notes for this version are on GitHub.')),
      h('div', { class: 'st-actions' },
        h('div', { class: 'st-aside' },
          h('a', { class: 'st-btn st-btn-text', href: (just && just.notesUrl) || `${REPO_URL}/releases`, target: '_blank', rel: 'noopener noreferrer' }, 'All release notes')),
        h('button', { type: 'button', class: 'st-btn st-btn-primary', autofocus: true, onclick: () => dialog.close() }, 'Got it'))));
    dialog.addEventListener('close', () => {
      dialog.remove();
      showingNews = false;
      if (onClose) onClose();
    });
    document.body.append(dialog);
    dialog.showModal();
  }

  // Folders in a message become <folder>, so a report never carries a path.
  const scrub = (text) => String(text).replace(/(~|\/(Users|home)\/[^/\s]+|[A-Za-z]:\\Users\\[^\\\s]+)[^\s'"”)]*/g, '<folder>');

  function noteError(message) {
    errors.unshift(scrub(message));
    errors.length = Math.min(errors.length, 5);
  }

  const reportButton = (message) => h('button', { type: 'button', class: 'toast-report', onclick: () => report({ error: message }) }, 'Report');

  function browserName() {
    const ua = navigator.userAgent;
    const found = [['Edg', 'Edge'], ['OPR', 'Opera'], ['Firefox', 'Firefox'], ['Chrome', 'Chrome'], ['Version', 'Safari']]
      .map(([token, name]) => [name, ua.match(new RegExp(`${token}/(\\d+)`))]).find(([, m]) => m);
    return found ? `${found[0]} ${found[1][1]}` : 'unknown';
  }

  function issueUrl(fields) {
    let url = `${REPO_URL}/issues/new?template=bug_report.yml`;
    for (const [name, value] of Object.entries(fields)) if (value) url += `&${name}=${encodeURIComponent(value)}`;
    // Long enough for any report; cut on a whole %XX escape.
    return url.length > 6000 ? url.slice(0, 6000).replace(/%[0-9A-F]?$/i, '') : url;
  }

  // A new GitHub issue, filled in with version, system and recent errors. The person sees
  // exactly what goes in first, and writes what happened on GitHub before sending.
  async function report({ error } = {}) {
    let diag;
    try {
      diag = await api('/api/diagnostics');
    } catch {
      diag = { version: version || 'unknown' };
    }
    const recent = error ? [scrub(error), ...errors.filter((e) => e !== scrub(error))] : [...errors];
    const include = h('input', { type: 'checkbox', checked: recent.length > 0 });
    const text = () => [
      `Paddock: ${diag.version}`,
      `Latest release: ${diag.latest || 'unknown'}`,
      `System: ${diag.system || 'unknown'}`,
      `Claude Code: ${diag.claudeCode || 'unknown'}`,
      `Accounts: ${diag.accounts ?? 'unknown'}`,
      `Auto-update: ${diag.autoUpdate ? 'on' : 'off'}`,
      `Layout: ${{ classic: 'Classic', finder: 'Finder', simple: 'Simple', player: 'Player' }[layoutOf()]}`,
      `Browser: ${browserName()}`,
      ...(include.checked && recent.length ? ['', 'Recent errors:', ...recent.slice(0, 5).map((e) => `- ${e}`)] : []),
    ].join('\n');
    const preview = h('pre', { class: 'st-report' }, text());
    include.addEventListener('change', () => { preview.textContent = text(); });
    const newer = update && update.available && update.latest ? update.latest.replace(/^v/, '') : null;
    await ask({
      title: 'Report a problem',
      body: [
        h('p', { class: 'st-hint' }, 'This opens a new issue on GitHub with the details below. You describe what happened there; nothing is sent until you submit it.'),
        newer && h('p', { class: 'st-hint st-warn' }, `You have ${diag.version}. ${newer} is out and may already fix this: Settings › General › Update now.`),
        preview,
        recent.length > 0 && h('label', { class: 'st-check' }, include, h('span', {}, 'Include recent error messages')),
        h('p', { class: 'st-hint' }, 'No folder paths, session names, prompts or emails are included.'),
      ],
      confirmLabel: 'Open GitHub',
      // Opened while the click still counts, so the browser does not block the new tab.
      onConfirm: () => {
        window.open(issueUrl({ title: error ? `Error: ${scrub(error).slice(0, 80)}` : '', version: diag.version, system: diag.system, diagnostics: text() }), '_blank', 'noopener');
      },
    });
  }

  const since = (ms) => {
    const minutes = Math.round((Date.now() - ms) / 60000);
    if (minutes < 1) return 'just now';
    if (minutes < 60) return `${minutes} min ago`;
    if (minutes < 48 * 60) return `${Math.round(minutes / 60)} h ago`;
    return `${Math.round(minutes / 1440)} days ago`;
  };

  async function checkNow() {
    try {
      update = await api('/api/update/check', {});
      draw();
      if (update.error) toast(`Could not check for updates: ${update.error}`, 'error');
      else toast(update.available ? `${update.latest.replace(/^v/, '')} is available.` : 'You have the latest version.');
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  async function setAuto(on) {
    try {
      update = await api('/api/settings/auto-update', { on });
      toast(on ? 'New versions will be installed automatically.' : 'Updates are now up to you: Settings › General, or paddock update.');
    } catch (err) {
      toast(err.message, 'error');
    }
    draw();
  }

  async function updateNow() {
    try {
      const result = await api('/api/update/install', {});
      if (result.installed) toast(`Installing ${result.installed.replace(/^v/, '')}. The page reloads when it is back.`);
      else toast('You have the latest version.');
      update = result.status;
      draw();
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  function updatesGroup() {
    const u = update;
    const state = !u ? 'checking…' : u.available ? `${u.latest.replace(/^v/, '')} is available` : u.latest ? 'up to date' : u.error ? 'could not check' : 'not checked yet';
    return h('section', { class: 'st-group' },
      h('h4', {}, 'Updates'),
      h('p', { class: 'st-hint' }, `Version ${version || '…'} · ${state}${u && u.checkedAt ? ` · checked ${since(u.checkedAt)}` : ''}`),
      u && u.error && h('p', { class: 'st-hint st-warn' }, u.error),
      u && !u.managed && h('p', { class: 'st-hint' }, 'This copy was not put in place by the installer, so it does not update itself. Run the install line to update it.'),
      h('div', { class: 'st-choices' },
        h('label', { class: 'st-choice' },
          h('input', { type: 'checkbox', 'data-fk': 'st-auto-update', checked: !u || u.auto, disabled: !u, onchange: (event) => setAuto(event.target.checked) }),
          icon('download'), h('span', {}, 'Update automatically'))),
      h('p', { class: 'st-hint' }, 'Once a day it looks for a new version on GitHub, checks it against the release’s checksum, installs it and restarts. Your settings and sessions are not touched.'),
      h('div', { class: 'st-buttons' },
        h('button', { type: 'button', class: 'st-btn', 'data-fk': 'st-check', onclick: checkNow }, icon('rotate-cw'), 'Check now'),
        u && u.available && u.managed && h('button', { type: 'button', class: 'st-btn st-btn-primary', 'data-fk': 'st-update', onclick: updateNow }, icon('download'), `Update to ${u.latest.replace(/^v/, '')}`),
        h('button', { type: 'button', class: 'st-btn', 'data-fk': 'st-news', onclick: () => whatsNew() }, icon('list'), 'What’s new')));
  }

  function feedbackGroup() {
    const link = (href, glyph, label) => h('a', { class: 'st-btn', href, target: '_blank', rel: 'noopener noreferrer' }, icon(glyph), label);
    return h('section', { class: 'st-group' },
      h('h4', {}, 'Help and feedback'),
      h('p', { class: 'st-hint' }, 'Something not working, or an idea? It goes to the project on GitHub.'),
      h('div', { class: 'st-buttons' },
        h('button', { type: 'button', class: 'st-btn', 'data-fk': 'st-report', onclick: () => report() }, icon('bug'), 'Report a problem…'),
        link(`${REPO_URL}/issues/new?template=feature_request.yml`, 'lightbulb', 'Suggest a feature'),
        link(`${REPO_URL}/releases`, 'list', 'Release notes'),
        link(SUPPORT_URL, 'heart', 'Support Paddock')));
  }

  window.ccUpdates = { seen };
  window.ccReport = { open: report, noteError, button: reportButton };

  // ---------------------------------------------------------------- general

  function general() {
    loadEditors();
    const current = picked();
    if (!update) api('/api/state').then((state) => seen(state)).catch(() => {});
    return [
      updatesGroup(),
      h('section', { class: 'st-group' },
        h('h4', {}, 'Code editor'),
        h('p', { class: 'st-hint' }, 'Open a session’s folder in it from the session’s menu, its details or Quick Look.'),
        editors === null ? h('p', { class: 'st-hint' }, 'Looking for editors…')
          : editors.length ? h('div', { class: 'st-choices', role: 'radiogroup', 'aria-label': 'Code editor' }, editors.map((e) => h('label', { class: 'st-choice' },
            h('input', { type: 'radio', name: 'st-editor', value: e.id, 'data-fk': `st-editor:${e.id}`, checked: current && current.id === e.id, onchange: () => pickEditor(e.id) }),
            icon('square-code'), h('span', {}, e.name))))
            : h('p', { class: 'st-hint' }, 'None found. It looks for VS Code, Cursor, Windsurf, Zed, VSCodium, Sublime Text and the JetBrains IDEs, by their command or (on a Mac) their app.')),
      feedbackGroup(),
      h('section', { class: 'st-group' },
        h('h4', {}, 'Disconnect'),
        h('p', { class: 'st-hint' }, 'Stops Paddock, the server behind this page. Your Claude Code and Codex sessions keep running, and nothing is closed or deleted.'),
        h('button', { type: 'button', class: 'st-btn st-btn-danger', 'data-fk': 'stop', onclick: stop }, icon('power'), 'Disconnect…')),
    ];
  }

  async function stop() {
    const ok = await ask({
      title: 'Disconnect Paddock?',
      body: [h('p', {}, 'This stops the Paddock server and this page stops updating. Your Claude Code and Codex sessions keep running.')],
      confirmLabel: 'Disconnect',
      danger: true,
      onConfirm: () => api('/api/shutdown', {}),
    });
    if (!ok) return;
    close();
    const command = store('cc-command') || 'paddock';
    toast(`Stopped. Run ${command} in a terminal to start it again.`);
    window.dispatchEvent(new CustomEvent('cc-stopped'));
  }

  window.ccSettings = { open, close };

  // --------------------------------------------- connecting GitHub, on opening
  // Paddock's page needs GitHub connected. Every time it opens without it, this comes first and
  // stays until GitHub is connected: Sign in with GitHub (in this tab: GitHub, then back here),
  // or a code (GitHub's device flow, which talks only to GitHub). Once connected, the same
  // dialog offers the global AI leaderboard in one click, once, and then shows the place.
  // The command line is not asked.

  let prompting = false;

  async function promptGithub() {
    if (prompting || !(window.ccToken || store('cc-token'))) return;
    // After What's new, not on top of it.
    if (showingNews) {
      setTimeout(promptGithub, 1500);
      return;
    }
    try {
      [github, aiIndex] = await Promise.all([api('/api/github'), api('/api/index')]);
    } catch {
      return;
    }
    const offerIndex = () => github.connected && !aiIndex.joined && !store(ASKED);
    if (github.connected && !offerIndex()) return;
    prompting = true;
    close();
    const dialog = h('dialog', { class: 'st-dialog cc-connect', 'aria-labelledby': 'cc-connect-title' });
    const body = h('div', { class: 'st-form' });
    dialog.append(body);
    let poll = null;
    let failed = '';
    let step = 'start';
    // The leaderboard tab opened by Join as @name: null until then, or if the browser stopped it.
    let boardTab = null;
    let boardTried = false;
    // Until GitHub is connected there is no way past this; afterwards, Esc is "Not now".
    const required = () => step === 'start' || step === 'code';

    const watch = (fn) => {
      clearInterval(poll);
      poll = setInterval(fn, 2000);
    };
    const watchGithubHere = () => watch(async () => {
      try {
        github = await api('/api/github');
      } catch {
        return;
      }
      if (github.connected) {
        clearInterval(poll);
        toast(`GitHub connected as @${github.login}.`);
        if (offerIndex()) show('join');
        else dialog.close();
      } else if (github.signIn && github.signIn.error) {
        failed = github.signIn.error;
        clearInterval(poll);
        show('start');
      }
    });
    const watchPlace = () => watch(async () => {
      try {
        aiIndex = await api('/api/index');
      } catch {
        return;
      }
      if (!aiIndex.sending) {
        clearInterval(poll);
        show('placed');
      }
    });

    function show(next) {
      step = next;
      const parts = [];
      if (step === 'start' || step === 'code') {
        parts.push(
          h('h3', { id: 'cc-connect-title' }, 'Connect GitHub to continue'),
          h('p', {}, 'Paddock needs your GitHub account. It is who you are in your Wrapped, and on the global leaderboard if you choose to join it.'),
          h('p', { class: 'st-hint' }, 'It asks for no permissions: it sees only what anyone can see on your profile, never your repositories. Your sessions and prompts stay on this computer.'),
          failed && h('p', { class: 'st-hint st-warn', role: 'alert' }, failed));
      }
      if (step === 'code' && github.signIn) {
        parts.push(
          h('p', { class: 'st-hint' }, 'Enter this code on GitHub, then approve Paddock:'),
          h('p', { class: 'st-code', 'aria-label': `Code ${github.signIn.userCode.split('').join(' ')}` }, github.signIn.userCode),
          h('p', { class: 'st-hint', role: 'status' }, 'Waiting for you on GitHub. This connects by itself.'),
          h('div', { class: 'st-actions' },
            h('div', { class: 'st-aside' }, h('button', { type: 'button', class: 'st-btn st-btn-text', onclick: webSignIn }, 'Sign in with GitHub instead')),
            h('button', { type: 'button', class: 'st-btn st-btn-primary', autofocus: true, onclick: openCode }, icon('copy'), 'Copy code and open GitHub')));
      } else if (step === 'start') {
        parts.push(h('div', { class: 'st-actions' },
          h('div', { class: 'st-aside' }, h('button', { type: 'button', class: 'st-btn st-btn-text', onclick: codeSignIn, title: 'GitHub’s code sign-in: works even when Paddock’s sign-in server can’t be reached' }, 'Use a code instead')),
          h('button', { type: 'button', class: 'st-btn st-btn-primary', autofocus: true, onclick: webSignIn }, icon('log-in'), 'Sign in with GitHub')));
      } else if (step === 'join') {
        parts.push(
          h('h3', { id: 'cc-connect-title' }, `You’re in as @${github.login}`),
          h('p', {}, 'Join the global AI leaderboard? See where your year sits among everyone who joined, like “top 4% by tokens”.'),
          h('p', { class: 'st-hint' }, 'Only this year’s totals are sent, once a day. Never prompts or project names. Leave any time to delete them.'),
          whatsSent(),
          h('div', { class: 'st-actions' },
            h('div', { class: 'st-aside' },
              h('button', { type: 'button', class: 'st-btn st-btn-text', onclick: notNow }, 'Not now'),
              h('button', { type: 'button', class: 'st-btn st-btn-text', onclick: () => joinHere(false) }, 'Join without my name')),
            h('button', { type: 'button', class: 'st-btn st-btn-primary', autofocus: true, onclick: () => joinHere(true) }, icon('trophy'), `Join as @${github.login}`)));
      } else if (step === 'placing') {
        parts.push(
          h('h3', { id: 'cc-connect-title' }, 'Working out your place…'),
          h('p', { class: 'st-hint', role: 'status' }, boardTab
            ? 'Adding up this year on this computer. Your place on the leaderboard is opening in a new tab.'
            : 'Adding up this year on this computer, the first time takes a few seconds.'));
      } else if (step === 'placed') {
        const p = aiIndex.place;
        // The browser stopped the tab Join opened: then the leaderboard is this step's button.
        const blocked = boardTried && !boardTab;
        const done = h('button', { type: 'button', class: `st-btn ${blocked ? 'st-btn-text' : 'st-btn-primary'}`, autofocus: !blocked, onclick: () => dialog.close() }, 'Done');
        const see = h('a', { class: `st-btn ${blocked ? 'st-btn-primary' : 'st-btn-text'}`, href: boardUrl(aiIndex), target: '_blank', rel: 'noopener noreferrer', autofocus: blocked, onclick: () => blocked && dialog.close() },
          blocked && icon('trophy'), 'See the leaderboard');
        parts.push(
          h('h3', { id: 'cc-connect-title' }, p ? `You’re #${Number(p.tokens.place).toLocaleString()} in ${p.year}` : 'You’ve joined'),
          p ? h('p', {}, alone(p)
            ? 'You’re the first one on it: no one else has joined yet.'
            : `${capital(share(p.tokens, 'tokens'))} of ${Number(p.people).toLocaleString()} people, ${share(p.days, 'days used')}.`)
            : h('p', { class: 'st-hint' }, aiIndex.error || 'Your place shows in Settings › You once it’s in.'),
          boardTab && h('p', { class: 'st-hint' }, 'Your place on the leaderboard is open in a new tab.'),
          aiIndex.note && h('p', { class: 'st-hint st-warn' }, aiIndex.note),
          h('div', { class: 'st-actions' }, h('div', { class: 'st-aside' }, blocked ? done : see), blocked ? see : done));
      }
      body.replaceChildren(...parts.filter(Boolean));
      body.querySelector('[autofocus]')?.focus();
    }
    async function webSignIn() {
      failed = '';
      try {
        github = await api('/api/github/connect-web', { back: location.pathname + location.hash });
        location.href = github.url;
      } catch (err) {
        failed = `${err.message} Try a code instead.`;
        show('start');
      }
    }
    async function codeSignIn() {
      failed = '';
      try {
        github = await api('/api/github/connect', {});
        show('code');
        watchGithubHere();
      } catch (err) {
        failed = err.message;
        show('start');
      }
    }
    async function openCode() {
      const code = github.signIn.userCode;
      // The tab first, while the click still counts; then the copy.
      const tab = window.open(github.signIn.verificationUri, '_blank');
      if (tab) tab.opener = null;
      try {
        await navigator.clipboard.writeText(code);
        toast(tab ? 'Code copied. Paste it on the GitHub page.' : `Code copied. Open ${github.signIn.verificationUri} and paste it there.`);
      } catch {
        toast(`Enter ${code} on the GitHub page.`);
      }
    }
    function notNow() {
      store(ASKED, '1');
      dialog.close();
    }
    async function joinHere(named) {
      store(ASKED, '1');
      // Joined with your name: your place on the leaderboard, in a tab opened now while the
      // click still counts (browsers block a tab opened later). The page waits there until
      // your totals arrive (new=1). Without your name there is no row to pick out.
      if (named && LOGIN.test(github.login || '')) {
        boardTried = true;
        const base = boardUrl(aiIndex).split('?')[0];
        boardTab = window.open(`${base}?you=${github.login}&new=1`, '_blank');
        if (boardTab) boardTab.opener = null;
      }
      show('placing');
      try {
        aiIndex = await api('/api/index/join', { show: named, offset: offset() });
        if (aiIndex.sending) watchPlace();
        else show('placed');
      } catch (err) {
        aiIndex = { ...aiIndex, error: err.message };
        show('placed');
      }
    }
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      if (step === 'join') notNow();
      else if (!required()) dialog.close();
    });
    dialog.addEventListener('close', () => {
      clearInterval(poll);
      dialog.remove();
      prompting = false;
      if (win && loaded()) draw();
      window.dispatchEvent(new CustomEvent('cc-index-changed'));
    });
    if (!github.connected && github.signIn && !github.signIn.error) {
      show('code');
      watchGithubHere();
    } else {
      show(github.connected ? 'join' : 'start');
    }
    document.body.append(dialog);
    dialog.showModal();
  }

  addEventListener('load', () => setTimeout(promptGithub, 700));

  // Switching layout from Settings opens it again on the new page.
  try {
    const reopen = sessionStorage.getItem('cc-settings-reopen');
    if (reopen) {
      sessionStorage.removeItem('cc-settings-reopen');
      addEventListener('load', () => open(reopen));
    }
  } catch { /* no storage: nothing to reopen */ }
})();
