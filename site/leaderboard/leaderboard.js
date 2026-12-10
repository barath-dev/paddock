'use strict';

// The leaderboard page. It reads the index (index/ in the repository) ranked by one measure:
// a podium for the top three, then everyone shown in a table, with you picked out when Paddock
// sent you here (?you=<GitHub name>). ?by= keeps the measure in the address, and
// ?index=<address> reads another index, to try the page against one on this computer.
(() => {
  const params = new URLSearchParams(location.search);
  const base = (params.get('index') || 'https://api.paddockcli.com').replace(/\/$/, '');
  const you = (params.get('you') || '').trim().toLowerCase();
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const FIRST_YEAR = 2026;
  const thisYear = new Date().getFullYear();
  let year = Math.min(thisYear, Math.max(FIRST_YEAR, Number(params.get('year')) || thisYear));

  const int = (n) => Number(n || 0).toLocaleString('en-GB');
  const tok = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `${Math.round(n / 1e6)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : String(n));
  const model = (id) => {
    const m = String(id).match(/^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/);
    if (m) return `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] ? `.${m[3]}` : ''}`;
    return /^gpt-/i.test(id) ? String(id).replace(/^gpt-(\d+(?:\.\d+)?)-?/i, 'GPT-$1 ').trim() : String(id || '–');
  };
  // Each measure: what it's called, how a cell shows it, and the podium's number and words.
  const MEASURES = {
    tokens: { name: 'tokens', cell: tok, big: tok, unit: () => 'tokens' },
    days: { name: 'days used', cell: int, big: int, unit: (n) => (n === 1 ? 'day used' : 'days used') },
    streak: { name: 'longest streak', cell: (n) => `${int(n)} days`, big: int, unit: (n) => (n === 1 ? 'day in a row' : 'days in a row') },
    claudeCommits: { name: 'commits with Claude', cell: int, big: int, unit: (n) => (n === 1 ? 'commit with Claude' : 'commits with Claude') },
  };
  const ORDER = ['tokens', 'days', 'streak', 'claudeCommits'];
  let by = MEASURES[params.get('by')] ? params.get('by') : 'tokens';
  let data = null;
  let query = '';
  let asked = 0;

  const h = (tag, props = {}, ...kids) => {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : v);
    }
    el.append(...kids.flat().filter((k) => k !== null && k !== undefined && k !== false));
    return el;
  };
  const icon = (name, cls = 'i') => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', cls);
    svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', `#i-${name}`);
    svg.append(use);
    return svg;
  };
  const profile = (login) => `https://github.com/${encodeURIComponent(login)}`;
  // GitHub's picture, or the first letter when it can't be had.
  const avatar = (login, size, cls = '') => {
    const img = h('img', { class: cls || null, src: `${profile(login)}.png?size=${size * 2}`, alt: '', width: String(size), height: String(size), loading: 'lazy', decoding: 'async' });
    img.addEventListener('error', () => img.replaceWith(h('span', { class: `${cls} lb-initial`.trim(), 'aria-hidden': 'true', text: login.slice(0, 1).toUpperCase() })), { once: true });
    return img;
  };
  const isYou = (r) => Boolean(you) && r.login.toLowerCase() === you;
  const youBadge = () => h('span', { class: 'lb-badge', text: 'You' });

  const $ = (selector) => document.querySelector(selector);
  const podium = $('[data-podium]');
  const rows = $('[data-rows]');
  const youBar = $('[data-you]');
  const search = $('[data-search]');

  // ------------------------------------------------------------------ the header
  const top = $('.top');
  const stuck = () => top.classList.toggle('is-stuck', scrollY > 4);
  addEventListener('scroll', stuck, { passive: true });
  stuck();

  // ------------------------------------------------------------------ the year
  for (const el of document.querySelectorAll('[data-year]')) el.textContent = String(year);
  if (thisYear > FIRST_YEAR) {
    const pick = $('[data-year-pick]');
    for (let y = thisYear; y >= FIRST_YEAR; y -= 1) pick.append(h('option', { value: String(y), selected: y === year, text: String(y) }));
    pick.closest('label').hidden = false;
    pick.addEventListener('change', () => {
      year = Number(pick.value);
      for (const el of document.querySelectorAll('[data-year]')) el.textContent = String(year);
      remember();
      load();
    });
  }

  // ------------------------------------------------------------------ reading it
  function remember() {
    if (by === 'tokens') params.delete('by'); else params.set('by', by);
    if (year === thisYear) params.delete('year'); else params.set('year', String(year));
    const q = params.toString();
    history.replaceState(null, '', `${location.pathname}${q ? `?${q}` : ''}${location.hash}`);
  }

  async function load() {
    const mine = ++asked;
    waiting();
    let answer;
    try {
      const response = await fetch(`${base}/v1/index?year=${year}&by=${by}&limit=100`, { signal: AbortSignal.timeout(8000) });
      if (!response.ok) throw new Error(String(response.status));
      answer = await response.json();
    } catch {
      if (mine === asked) unreachable();
      return;
    }
    if (mine !== asked) return; // a newer choice is on its way
    // Ranked here too, so the page agrees with its own buttons whatever the server sorted by.
    const board = [...(answer.leaderboard || [])]
      .sort((a, b) => (b[by] - a[by]) || (b.tokens - a.tokens) || a.login.localeCompare(b.login))
      .map((r, i) => ({ ...r, place: i + 1 }));
    data = { ...answer, leaderboard: board };
    draw();
  }

  // ------------------------------------------------------------------ drawing
  function stats() {
    const set = (name, text) => { $(`[data-stat="${name}"]`).textContent = text; };
    const some = data && data.people > 0;
    set('people', data ? int(data.people) : '–');
    set('tokens', some ? tok(data.middle.tokens) : '–');
    set('days', some ? int(data.middle.days) : '–');
    set('streak', some ? `${int(data.middle.streak)} days` : '–');
  }

  function buttons() {
    for (const button of document.querySelectorAll('[data-by]')) button.setAttribute('aria-pressed', String(button.dataset.by === by));
    for (const th of document.querySelectorAll('th[data-col]')) {
      const on = th.dataset.col === by;
      th.classList.toggle('is-on', on);
      if (on) th.setAttribute('aria-sort', 'descending'); else th.removeAttribute('aria-sort');
    }
    $('[data-caption]').textContent = `Everyone shown, ranked by ${MEASURES[by].name}`;
  }

  function waiting() {
    buttons();
    podium.hidden = false;
    podium.classList.add('is-loading');
    podium.setAttribute('aria-busy', 'true');
    podium.replaceChildren(...[1, 2, 3].map((place) => h('li', { class: 'lb-step', 'data-place': String(place), 'aria-hidden': 'true' },
      h('span', { class: 'lb-avatar' }),
      h('div', { class: 'lb-block' }, h('span', { text: String(place) })))));
    rows.replaceChildren(...Array.from({ length: 6 }, () => h('tr', { class: 'lb-skel', 'aria-hidden': 'true' }, h('td', { colspan: '7' }, h('span')))));
  }

  function note(...kids) {
    rows.replaceChildren(h('tr', {}, h('td', { colspan: '7', class: 'board-note' }, ...kids)));
  }

  function unreachable() {
    data = null;
    stats();
    podium.hidden = true;
    youBar.hidden = true;
    note('The leaderboard can’t be reached just now. ',
      h('button', { type: 'button', class: 'board-more', onclick: load }, 'Try again'));
  }

  function draw() {
    buttons();
    stats();
    drawPodium();
    drawRows();
    drawYou();
  }

  function drawPodium() {
    const m = MEASURES[by];
    const three = data.leaderboard.slice(0, 3);
    podium.classList.remove('is-loading');
    podium.removeAttribute('aria-busy');
    podium.hidden = !three.length;
    podium.replaceChildren(...three.map((r) => h('li', { class: 'lb-step', 'data-place': String(r.place) },
      r.place === 1 ? icon('crown', 'i lb-crown') : null,
      h('a', { class: 'lb-who', href: profile(r.login), rel: 'noopener' },
        avatar(r.login, r.place === 1 ? 108 : 84, 'lb-avatar'),
        h('span', { class: 'lb-login' }, h('span', { class: 'vh', text: `Place ${r.place}: ` }), `@${r.login}`)),
      isYou(r) ? youBadge() : null,
      h('p', { class: 'lb-value' }, m.big(r[by]), h('small', { text: m.unit(r[by]) })),
      h('div', { class: 'lb-block', 'aria-hidden': 'true' }, h('span', { text: String(r.place) })))));
  }

  // The name, with what was searched for marked.
  function marked(login) {
    const at = query ? login.toLowerCase().indexOf(query) : -1;
    if (at < 0) return [login];
    return [login.slice(0, at), h('mark', { text: login.slice(at, at + query.length) }), login.slice(at + query.length)];
  }

  function drawRows() {
    const board = data.leaderboard;
    if (!board.length) {
      if (data.people) {
        note(`${int(data.people)} ${data.people === 1 ? 'person has' : 'people have'} joined, and no one has chosen to show their name yet.`);
      } else {
        note('No one has joined yet. ', h('a', { href: '../#install' }, 'Install Paddock'), ' and it asks you to join when it opens.');
      }
      return;
    }
    const shown = query ? board.filter((r) => r.login.toLowerCase().includes(query)) : board;
    if (!shown.length) {
      note(`No one called “${query}” is on the leaderboard.`);
      return;
    }
    const most = Math.max(1, board[0][by]);
    const MEDALS = ['gold', 'silver', 'bronze'];
    rows.replaceChildren(...shown.map((r) => {
      const medal = MEDALS[r.place - 1] || null;
      const classes = [medal && `is-${medal}`, isYou(r) && 'is-you'].filter(Boolean).join(' ');
      return h('tr', { class: classes || null, 'data-login': r.login.toLowerCase() },
        h('td', { class: 'lb-place' }, h('span', { class: 'lb-rank' }, medal ? icon('medal', 'i lb-medal') : null, String(r.place))),
        h('th', { scope: 'row' }, h('span', { class: 'lb-person' },
          h('a', { href: profile(r.login), rel: 'noopener' }, avatar(r.login, 28), h('span', {}, '@', ...marked(r.login))),
          isYou(r) ? youBadge() : null)),
        ...ORDER.map((key) => {
          const text = MEASURES[key].cell(r[key]);
          if (key !== by) return h('td', { class: 'lb-off', text });
          const bar = h('i');
          bar.style.width = `${Math.max(2, Math.round((r[key] / most) * 100))}%`;
          return h('td', { class: 'lb-on' }, text, h('span', { class: 'lb-bar', 'aria-hidden': 'true' }, bar));
        }),
        h('td', { class: 'lb-mcol' }, h('span', { class: 'lb-model', text: model(r.topModel) })));
    }));
  }

  function drawYou() {
    if (!you || !data) {
      youBar.hidden = true;
      return;
    }
    const m = MEASURES[by];
    const r = data.leaderboard.find(isYou);
    if (r) {
      const top = Math.max(1, Math.ceil((r.place / Math.max(1, data.people)) * 100));
      youBar.replaceChildren(
        avatar(r.login, 34),
        h('p', {}, h('strong', { text: `You’re #${r.place} by ${m.name}` }),
          h('span', { text: `Top ${top}% of ${int(data.people)} ${data.people === 1 ? 'person' : 'people'} in ${year}` })),
        h('button', { type: 'button', onclick: () => jump(r.login) }, icon('locate'), 'Jump to me'));
    } else {
      const full = data.leaderboard.length >= 100;
      youBar.replaceChildren(
        h('p', {}, h('strong', { text: full ? `@${you} isn’t in the top 100 by ${m.name}` : `@${you} isn’t shown on the leaderboard` }),
          h('span', { text: full ? 'Your own place is in Paddock, in Settings › You.' : 'To show your name, turn on “Show me on the leaderboard” in Paddock’s Settings › You.' })));
    }
    youBar.hidden = false;
  }

  function jump(login) {
    if (query) {
      query = '';
      search.value = '';
      drawRows();
    }
    const row = rows.querySelector(`tr[data-login="${CSS.escape(login.toLowerCase())}"]`);
    if (!row) return;
    row.scrollIntoView({ block: 'center', behavior: reduced ? 'auto' : 'smooth' });
    row.classList.remove('is-found');
    void row.offsetWidth; // so the flash plays again
    row.classList.add('is-found');
    row.querySelector('a')?.focus({ preventScroll: true });
  }

  // ------------------------------------------------------------------ choosing
  for (const button of document.querySelectorAll('[data-by]')) {
    button.addEventListener('click', () => {
      if (button.dataset.by === by) return;
      by = button.dataset.by;
      remember();
      load();
    });
  }
  search.addEventListener('input', () => {
    query = search.value.trim().toLowerCase();
    if (data) drawRows();
  });

  load();
})();
