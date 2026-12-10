'use strict';

// The homepage's moving parts: the tabs (the install line's system, and the four layouts),
// the copy buttons, the header's sections, a made-up session list to try, and a usage chart
// to read. The page works without any of it: the first tab of each is showing, the install
// line can be selected and copied by hand, and the demo and chart simply stay empty.
(() => {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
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

  // ------------------------------------------------------------------- tabs
  function tabs(list, { onShow, onUser } = {}) {
    const buttons = [...list.querySelectorAll('[role="tab"]')];
    const show = (button, focus) => {
      for (const other of buttons) {
        const on = other === button;
        other.setAttribute('aria-selected', String(on));
        other.tabIndex = on ? 0 : -1;
        document.getElementById(other.getAttribute('aria-controls')).hidden = !on;
      }
      if (focus) button.focus();
      if (onShow) onShow(document.getElementById(button.getAttribute('aria-controls')));
    };
    list.addEventListener('click', (event) => {
      const button = event.target.closest('[role="tab"]');
      if (!button) return;
      if (onUser) onUser();
      if (button.getAttribute('aria-selected') !== 'true') show(button, false);
    });
    list.addEventListener('keydown', (event) => {
      const at = buttons.indexOf(document.activeElement);
      if (at < 0) return;
      const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: buttons.length - 1 }[event.key];
      if (to === undefined) return;
      event.preventDefault();
      if (onUser) onUser();
      show(buttons[(to + buttons.length) % buttons.length], true);
    });
    return { show: (button) => show(button, false) };
  }

  const systemTabs = tabs(document.querySelector('.os'));
  if (/Windows/i.test(navigator.userAgentData?.platform || navigator.platform || navigator.userAgent)) {
    systemTabs.show(document.getElementById('os-win'));
  }
  let rotation = null;
  const layoutList = document.querySelector('.layouts');
  // Changing layout fades the old picture out while the new one fades in over it: the
  // pictures share one place in the window (style.css), so both can show for a moment.
  let shownPanel = document.querySelector('.look:not([hidden])');
  const layoutTabs = tabs(layoutList, {
    onShow: (panel) => {
      const old = shownPanel;
      shownPanel = panel;
      if (!old || old === panel || reduced) return;
      old.getAnimations().forEach((a) => a.cancel());
      panel.getAnimations().forEach((a) => a.cancel());
      old.hidden = false;
      old.classList.add('is-leaving');
      old.setAttribute('aria-hidden', 'true');
      old.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 450, easing: 'ease-in', fill: 'forwards' }).finished.then(() => {
        if (shownPanel !== old) old.hidden = true;
        old.classList.remove('is-leaving');
        old.removeAttribute('aria-hidden');
        old.getAnimations().forEach((a) => a.cancel());
      }, () => {});
      panel.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 550, delay: 150, easing: 'ease-out', fill: 'backwards' });
    },
    onUser: () => rotation && rotation.restart(),
  });
  // They start taking turns once the window is close to the screen, so a phone, where it
  // starts further down, loads the other three pictures only if you get that far.
  if (!reduced) {
    const near = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      near.disconnect();
      rotation = rotate(layoutList, layoutTabs);
    }, { rootMargin: '300px 0px' });
    near.observe(layoutList.closest('.window'));
  }

  // The four layouts take turns on their own, all the time. The active tab's border draws
  // itself round the tab until the next one: a timer without numbers. It holds while the
  // pointer or focus is on the window, and a tab picked by hand starts its turn afresh.
  function rotate(list, api, ms = 6500) {
    const buttons = [...list.querySelectorAll('[role="tab"]')];
    const win = list.closest('.window');
    const NS = 'http://www.w3.org/2000/svg';
    const current = () => buttons.find((b) => b.getAttribute('aria-selected') === 'true');
    let progress = 0;
    let last = performance.now();
    let pointer = false;
    let focus = false;
    list.classList.add('is-rotating');
    // So no picture is still loading when its turn comes.
    for (const img of win.querySelectorAll('img[loading="lazy"]')) img.loading = 'eager';
    // Each tab gets its border as a path round its own shape, measured in the tab's pixels.
    const rings = buttons.map((button) => {
      const svg = document.createElementNS(NS, 'svg');
      svg.setAttribute('class', 'tab-timer');
      svg.setAttribute('aria-hidden', 'true');
      const track = document.createElementNS(NS, 'rect');
      track.setAttribute('class', 'track');
      const fill = document.createElementNS(NS, 'rect');
      fill.setAttribute('class', 'fill');
      fill.setAttribute('pathLength', '1');
      svg.append(track, fill);
      button.append(svg);
      return { button, svg, rects: [track, fill], fill };
    });
    const fit = () => {
      for (const { button, svg, rects } of rings) {
        const w = button.offsetWidth;
        const h = button.offsetHeight;
        svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
        for (const r of rects) {
          r.setAttribute('x', 1); r.setAttribute('y', 1);
          r.setAttribute('width', Math.max(0, w - 2)); r.setAttribute('height', Math.max(0, h - 2));
          r.setAttribute('rx', 7);
        }
      }
    };
    fit();
    new ResizeObserver(fit).observe(list);
    function step(now) {
      const dt = Math.min(100, now - last);
      last = now;
      if (!pointer && !focus && !document.hidden) {
        progress += dt / ms;
        if (progress >= 1) {
          progress = 0;
          api.show(buttons[(buttons.indexOf(current()) + 1) % buttons.length]);
        }
      }
      for (const ring of rings) ring.fill.style.strokeDashoffset = ring.button === current() ? String(1 - progress) : '1';
      requestAnimationFrame(step);
    }
    win.addEventListener('pointerenter', () => { pointer = true; });
    win.addEventListener('pointerleave', () => { pointer = false; });
    win.addEventListener('focusin', () => { focus = true; });
    win.addEventListener('focusout', (e) => { if (!win.contains(e.relatedTarget)) focus = false; });
    requestAnimationFrame(step);
    return { restart() { progress = 0; } };
  }

  for (const button of document.querySelectorAll('[data-copy]')) {
    button.addEventListener('click', async () => {
      const code = button.parentElement.querySelector('code');
      try {
        await navigator.clipboard.writeText(code.textContent.trim());
        button.textContent = 'Copied';
      } catch {
        // No clipboard here: select the line, so it can be copied by hand.
        getSelection().selectAllChildren(code);
        button.textContent = 'Selected';
      }
      clearTimeout(button.reset);
      button.reset = setTimeout(() => { button.textContent = 'Copy'; }, 2000);
    });
  }

  // On a phone or tablet the install lines give way to a note (style.css): Paddock installs
  // on a computer. Its button sends this page on, with the phone's own share sheet where
  // there is one, or copies the link where there isn't.
  const HOME = 'https://paddockcli.com/';
  for (const button of document.querySelectorAll('[data-share]')) {
    const share = typeof navigator.share === 'function';
    const label = share ? 'Share this page' : 'Copy the link';
    button.textContent = label;
    button.hidden = false;
    button.addEventListener('click', async () => {
      if (share) {
        try {
          await navigator.share({ title: 'Paddock', text: 'Every Claude Code and Codex session on your machine, in one place.', url: HOME });
        } catch { /* the sheet was closed */ }
        return;
      }
      try {
        await navigator.clipboard.writeText(HOME);
        button.textContent = 'Link copied';
      } catch {
        button.textContent = 'paddockcli.com';
      }
      clearTimeout(button.reset);
      button.reset = setTimeout(() => { button.textContent = label; }, 2500);
    });
  }

  // ----------------------------------------- the header's sections (header.js does the rest)
  // Each link's section of this page. Leaderboard goes to a page of its own, and stands for
  // the band here that leads to it.
  const links = [...document.querySelectorAll('.sections a')];
  const sectionOf = (a) => a.dataset.section || (a.getAttribute('href').startsWith('#') ? a.getAttribute('href').slice(1) : '');
  const sections = links.map((a) => document.getElementById(sectionOf(a))).filter(Boolean);
  // The section crossing the middle of the window is the one you are in.
  const spy = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      for (const a of links) a.setAttribute('aria-current', String(sectionOf(a) === entry.target.id));
    }
  }, { rootMargin: '-45% 0px -54% 0px' });
  sections.forEach((s) => spy.observe(s));
  addEventListener('scroll', () => { if (scrollY < 200) links.forEach((a) => a.removeAttribute('aria-current')); }, { passive: true });

  // ------------------------------------------------------------ try it: the demo
  const demoRoot = document.querySelector('[data-demo]');
  if (demoRoot) demo(demoRoot);

  function demo(root) {
    const list = root.querySelector('[data-list]');
    const closedList = root.querySelector('[data-closed]');
    const count = root.querySelector('[data-count]');
    const toast = root.querySelector('[data-toast]');
    const alertsButton = root.querySelector('[data-alerts]');
    const pauseButton = root.querySelector('[data-pause]');
    const ASKS = ['Wants to run npm install', 'Asks: keep the old endpoint?', 'Wants to edit 4 files', 'Asks which test runner to use', 'Wants to push to main', 'Wants to delete the build folder'];
    const now = Date.now();
    const S = [
      { id: 'a', name: 'Fix the flaky login test', project: 'web-app', account: 'work', state: 'working', at: now },
      { id: 'b', name: 'Add rate limits to the API', project: 'payments-api', account: 'client', state: 'needs', ask: 'Wants to run the migration', at: now - 60000 },
      { id: 'c', name: 'Write the release notes', project: 'paddock', account: 'personal', state: 'working', at: now - 2000 },
      { id: 'd', name: 'Refactor the settings page', project: 'web-app', account: 'work', state: 'done', at: now },
      { id: 'e', name: 'Upgrade to React 19', project: 'dashboard', account: 'client', state: 'working', at: now - 5000 },
      { id: 'f', name: 'Draft the onboarding email', project: 'newsletter', account: 'personal', state: 'closed', at: now },
    ];
    const RANK = { needs: 0, working: 1, done: 2 };
    const LABEL = { needs: 'Needs you', working: 'Working', done: 'Done' };
    let alerts = false;
    let paused = false;
    let seen = false;
    let audio = null;

    const set = (s, state, ask) => Object.assign(s, { state, ask: ask || null, at: Date.now() });
    let toastTimer = 0;
    function say(text) {
      toast.textContent = text;
      toast.classList.add('is-on');
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => toast.classList.remove('is-on'), 2800);
    }
    // A soft two-note chime, once Alerts is on (it was turned on by a click, so sound may play).
    function chime() {
      try {
        audio = audio || new AudioContext();
        const t = audio.currentTime;
        for (const [i, f] of [[0, 880], [1, 1318.5]]) {
          const o = audio.createOscillator();
          const g = audio.createGain();
          o.type = 'sine';
          o.frequency.value = f;
          g.gain.setValueAtTime(0.0001, t + i * 0.12);
          g.gain.exponentialRampToValueAtTime(0.08, t + i * 0.12 + 0.02);
          g.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.12 + 0.5);
          o.connect(g).connect(audio.destination);
          o.start(t + i * 0.12);
          o.stop(t + i * 0.12 + 0.55);
        }
      } catch { /* no sound here */ }
    }

    function act(s) {
      if (s.state === 'needs') { set(s, 'working'); say(`Answered. ${s.project} is working again.`); }
      else if (s.state === 'closed') { set(s, 'working'); say(`Resumed in ${s.project}, with the ${s.account} account.`); }
      else { set(s, 'closed'); say('Closed. Its conversation is kept, ready to resume.'); }
      render(s.id);
    }

    function row(s) {
      const verb = s.state === 'needs' ? 'Answer' : s.state === 'closed' ? 'Resume' : 'Close';
      return h('li', { class: 'demo-row-item', 'data-id': s.id, 'data-state': s.state },
        h('span', { class: `acct acct-${s.account}`, title: `${s.account} account` }),
        h('span', { class: 'who' },
          h('b', { text: s.name }),
          s.state === 'needs' ? h('span', { class: 'ask', text: s.ask }) : h('span', { text: `${s.project} · ${s.account}` })),
        s.state !== 'closed' && h('span', { class: `state state-${s.state}`, text: LABEL[s.state] }),
        h('button', { type: 'button', class: `act${verb === 'Close' ? '' : ' act-primary'}`, 'aria-label': `${verb} “${s.name}”`, onclick: () => act(s) }, verb));
    }

    function render(focusId) {
      // Where each row was, so it can slide to where it goes.
      const before = new Map([...root.querySelectorAll('[data-id]')].map((el) => [el.dataset.id, el.getBoundingClientRect().top]));
      const active = document.activeElement && document.activeElement.closest('[data-id]');
      const keep = focusId || (active && root.contains(active) ? active.dataset.id : null);
      const open = S.filter((s) => s.state !== 'closed').sort((a, b) => RANK[a.state] - RANK[b.state] || a.at - b.at);
      const closed = S.filter((s) => s.state === 'closed');
      list.replaceChildren(...open.map(row));
      closedList.replaceChildren(...(closed.length ? closed.map(row) : [h('li', { class: 'empty', text: 'Nothing closed. Close a session to see it here.' })]));
      const n = (state) => open.filter((s) => s.state === state).length;
      count.textContent = [n('needs') && `${n('needs')} need${n('needs') === 1 ? 's' : ''} you`, n('working') && `${n('working')} working`, n('done') && `${n('done')} done`].filter(Boolean).join(' · ');
      if (keep) {
        const button = root.querySelector(`[data-id="${keep}"] button`);
        if (button && (focusId || active)) button.focus({ preventScroll: true });
      }
      if (reduced) return;
      for (const el of root.querySelectorAll('[data-id]')) {
        const was = before.get(el.dataset.id);
        const delta = was === undefined ? null : was - el.getBoundingClientRect().top;
        if (delta === null) el.animate([{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: 280, easing: 'ease-out' });
        else if (Math.abs(delta) > 1) el.animate([{ transform: `translateY(${delta}px)` }, { transform: 'none' }], { duration: 380, easing: 'cubic-bezier(.2,.8,.2,1)' });
      }
    }

    // Every few seconds, one session moves on, the way real ones do.
    function tick() {
      if (paused || !seen || document.hidden) return;
      const t = Date.now();
      const open = S.filter((s) => s.state !== 'closed');
      const working = open.filter((s) => s.state === 'working');
      const needs = open.filter((s) => s.state === 'needs');
      // A finished one is asked for more after a while.
      const rested = open.find((s) => s.state === 'done' && t - s.at > 9000);
      if (rested && working.length < 3) { set(rested, 'working'); render(); return; }
      const ready = working.filter((s) => t - s.at > 3500);
      if (!ready.length) return;
      const s = ready[Math.floor(Math.random() * ready.length)];
      if (needs.length < 2 && Math.random() < 0.55) {
        set(s, 'needs', ASKS[Math.floor(Math.random() * ASKS.length)]);
        if (alerts) { say(`${s.project} needs you: ${s.ask.toLowerCase()}`); chime(); }
      } else {
        set(s, 'done');
      }
      render();
    }

    alertsButton.addEventListener('click', () => {
      alerts = !alerts;
      alertsButton.setAttribute('aria-pressed', String(alerts));
      if (alerts) chime();
      say(alerts ? 'Alerts on: you’ll hear when a session starts waiting.' : 'Alerts off.');
    });
    pauseButton.addEventListener('click', () => {
      paused = !paused;
      pauseButton.setAttribute('aria-pressed', String(paused));
      pauseButton.textContent = paused ? 'Play' : 'Pause';
    });
    // It only moves while you can see it.
    new IntersectionObserver(([entry]) => { seen = entry.isIntersecting; }, { threshold: 0.35 }).observe(root);
    render();
    setInterval(tick, 2600);
  }

  // ------------------------------------------------------------ wrapped: a story
  const storyRoot = document.querySelector('[data-story]');
  if (storyRoot) story(storyRoot);

  // A made-up Wrapped that plays by itself, like the real one. Its bars across the top are
  // its timer. Pointing at it or focusing it holds it; tapping a side or the arrow keys move.
  function story(root, ms = 4800) {
    const slides = [...root.querySelectorAll('.slide')];
    const bars = [...root.querySelectorAll('.story-bars i')];
    const band = root.closest('.band-wrapped');
    const GLOW = ['#7209b7', '#2fd36f', '#ffd166', '#ff9f1c', '#c9184a'];
    // The days slide's dots: a year of made-up days, with a 31-day run in white.
    let seed = 7;
    const rand = () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; };
    root.querySelector('[data-dots]').append(...Array.from({ length: 21 * 13 }, (_, i) => {
      const dot = document.createElement('i');
      if (i >= 150 && i < 181) dot.className = 'run';
      else if (rand() < 0.68) dot.className = 'on';
      return dot;
    }));
    let at = 0;
    let progress = 0;
    let last = performance.now();
    let pointer = false;
    let focus = false;
    const paint = () => bars.forEach((b, k) => b.style.setProperty('--f', k < at ? '1' : k > at ? '0' : progress.toFixed(4)));
    function show(i) {
      slides[at].hidden = true;
      slides[at].classList.remove('is-on');
      at = (i + slides.length) % slides.length;
      slides[at].hidden = false;
      void slides[at].offsetWidth; // so its parts come in again
      slides[at].classList.add('is-on');
      root.dataset.at = String(at);
      band.style.setProperty('--glow', GLOW[at]);
      progress = 0;
      paint();
    }
    function step(now) {
      const dt = Math.min(100, now - last);
      last = now;
      if (!reduced && !pointer && !focus && !document.hidden) {
        progress += dt / ms;
        if (progress >= 1) show(at + 1);
      }
      paint();
      requestAnimationFrame(step);
    }
    for (const zone of root.querySelectorAll('[data-step]')) zone.addEventListener('click', () => show(at + Number(zone.dataset.step)));
    root.addEventListener('keydown', (e) => {
      const to = { ArrowRight: at + 1, ArrowLeft: at - 1 }[e.key];
      if (to === undefined) return;
      e.preventDefault();
      show(to);
    });
    root.addEventListener('pointerenter', () => { pointer = true; });
    root.addEventListener('pointerleave', () => { pointer = false; });
    root.addEventListener('focusin', () => { focus = true; });
    root.addEventListener('focusout', (e) => { if (!root.contains(e.relatedTarget)) focus = false; });
    root.dataset.at = '0';
    requestAnimationFrame(step);
  }

  // ---------------------------------------------------------- the leaderboard
  const boardRoot = document.querySelector('[data-board]');
  if (boardRoot) board(boardRoot);

  // Read live from the index (index/ in the repository). ?index=<address> reads another one,
  // to try the page against a server on this computer.
  async function board(root) {
    const base = (new URLSearchParams(location.search).get('index') || 'https://api.paddockcli.com').replace(/\/$/, '');
    const year = new Date().getFullYear();
    const rows = root.querySelector('[data-board-rows]');
    const note = (text) => rows.replaceChildren(h('tr', {}, h('td', { colspan: '7', class: 'board-note', text })));
    const tok = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `${Math.round(n / 1e6)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : String(n));
    const int = (n) => Number(n).toLocaleString('en-GB');
    const model = (id) => {
      const m = String(id).match(/^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/);
      if (m) return `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] ? `.${m[3]}` : ''}`;
      return /^gpt-/i.test(id) ? String(id).replace(/^gpt-(\d+(?:\.\d+)?)-?/i, 'GPT-$1 ').trim() : String(id || '–');
    };
    // GitHub's picture, or the first letter when it can't be had.
    const avatar = (login) => {
      const img = h('img', { src: `https://github.com/${encodeURIComponent(login)}.png?size=48`, alt: '', loading: 'lazy', width: '24', height: '24' });
      img.addEventListener('error', () => img.replaceWith(h('span', { class: 'board-initial', 'aria-hidden': 'true', text: login.slice(0, 1).toUpperCase() })), { once: true });
      return img;
    };
    root.querySelector('[data-board-year]').textContent = String(year);
    let data;
    try {
      const response = await fetch(`${base}/v1/index?year=${year}&by=tokens&limit=5`, { signal: AbortSignal.timeout(8000) });
      if (!response.ok) throw new Error(String(response.status));
      data = await response.json();
    } catch {
      note('The leaderboard can’t be reached just now. Try again in a minute.');
      return;
    }
    root.querySelector('[data-board-people]').textContent = int(data.people);
    root.querySelector('[data-board-middle="tokens"]').textContent = data.people ? tok(data.middle.tokens) : '–';
    root.querySelector('[data-board-middle="days"]').textContent = data.people ? int(data.middle.days) : '–';
    root.querySelector('[data-board-middle="streak"]').textContent = data.people ? `${int(data.middle.streak)} days` : '–';
    if (!data.leaderboard.length) {
      note(data.people ? `${int(data.people)} ${data.people === 1 ? 'person has' : 'people have'} joined, and no one has chosen to be shown yet.` : 'No one has joined yet. Be the first: Paddock asks when it opens.');
      return;
    }
    rows.replaceChildren(...data.leaderboard.slice(0, 5).map((r) => h('tr', {},
      h('td', { text: String(r.place) }),
      h('td', {}, h('a', { href: `https://github.com/${encodeURIComponent(r.login)}`, rel: 'noopener' },
        avatar(r.login), `@${r.login}`)),
      h('td', { text: tok(r.tokens) }),
      h('td', { text: int(r.days) }),
      h('td', { text: `${int(r.streak)} days` }),
      h('td', { text: int(r.claudeCommits) }),
      h('td', { text: model(r.topModel) }))));
  }

  // ------------------------------------------------------------- the usage chart
  const chartRoot = document.querySelector('[data-chart]');
  if (chartRoot) chart(chartRoot);

  function chart(root) {
    const ACCOUNTS = ['work', 'personal', 'client'];
    const DAYS = 30;
    // Made-up days, the same on every visit: a seeded random walk per account.
    let seed = 20261124;
    const rand = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
    const today = new Date();
    today.setHours(12, 0, 0, 0);
    const days = Array.from({ length: DAYS }, (_, i) => {
      const date = new Date(today);
      date.setDate(today.getDate() - (DAYS - 1 - i));
      const weekend = date.getDay() === 0 || date.getDay() === 6;
      // Now and then a day off altogether.
      if (rand() < (weekend ? 0.3 : 0.05)) return { date, values: Object.fromEntries(ACCOUNTS.map((a) => [a, { all: 0, fresh: 0, out: 0 }])) };
      const all = {
        work: weekend ? (rand() < 0.2 ? 0.8e6 + rand() * 1.2e6 : 0) : 3.2e6 + rand() * 4.6e6 + (rand() < 0.08 ? 6e6 : 0),
        personal: weekend ? 1.6e6 + rand() * 2.8e6 : rand() < 0.55 ? 0.3e6 + rand() * 1.1e6 : 0,
        client: rand() < 0.5 ? 1.2e6 + rand() * 3.4e6 : 0,
      };
      const values = {};
      for (const a of ACCOUNTS) {
        const v = Math.round(all[a]);
        values[a] = { all: v, fresh: Math.round(v * (0.024 + rand() * 0.018)), out: Math.round(v * (0.004 + rand() * 0.004)) };
      }
      return { date, values };
    });

    const state = { measure: 'all', shown: new Set(ACCOUNTS), at: -1 };
    const plot = root.querySelector('[data-plot]');
    const tip = root.querySelector('[data-tip]');
    const table = root.querySelector('[data-table]');
    const kpi = (name) => root.querySelector(`[data-kpi="${name}"]`);
    const trim = (v, digits) => v.toFixed(digits).replace(/\.0+$/, '');
    const tok = (n) => (n >= 1e9 ? `${trim(n / 1e9, 2)}B` : n >= 1e7 ? `${Math.round(n / 1e6)}M` : n >= 1e6 ? `${trim(n / 1e6, 1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : String(n));
    const dayName = (d, opts = { weekday: 'short', day: 'numeric', month: 'short' }) => d.toLocaleDateString('en-GB', opts);
    const valueOf = (d, a) => (state.shown.has(a) ? d.values[a][state.measure] : 0);
    const totalOf = (d) => ACCOUNTS.reduce((n, a) => n + valueOf(d, a), 0);

    // Plot area, in the SVG's own units.
    const W = 640;
    const H = 250;
    const pad = { l: 46, r: 6, t: 10, b: 28 };
    const slot = (W - pad.l - pad.r) / DAYS;
    const barW = Math.min(13, slot - 5);
    const NS = 'http://www.w3.org/2000/svg';
    const s = (tag, attrs = {}) => { const el = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v); return el; };
    const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, 'aria-hidden': 'true' });
    plot.prepend(svg);

    function niceMax(v) {
      const raw = v / 3;
      const p = 10 ** Math.floor(Math.log10(raw || 1));
      const step = [1, 2, 2.5, 5, 10].map((m) => m * p).find((x) => x >= raw);
      return { max: step * 3, step };
    }

    function draw() {
      svg.replaceChildren();
      const { max, step } = niceMax(Math.max(1, ...days.map(totalOf)));
      const y = (v) => pad.t + (H - pad.t - pad.b) * (1 - v / max);
      for (let v = 0; v <= max + 1; v += step) {
        svg.append(s('line', { class: v === 0 ? 'base' : 'grid', x1: pad.l, x2: W - pad.r, y1: y(v), y2: y(v) }));
        const label = s('text', { class: 'ylab', x: pad.l - 8, y: y(v) + 4, 'text-anchor': 'end' });
        label.textContent = v === 0 ? '0' : tok(v);
        svg.append(label);
      }
      days.forEach((d, i) => {
        const x = pad.l + i * slot + (slot - barW) / 2;
        const col = s('g', { class: `col${i === state.at ? ' is-on' : ''}` });
        let base = 0;
        const parts = ACCOUNTS.filter((a) => valueOf(d, a) > 0);
        parts.forEach((a, k) => {
          const v = valueOf(d, a);
          const y0 = y(base);
          const y1 = y(base + v);
          base += v;
          // A 2px gap of the card between stacked parts; the top part gets rounded corners.
          const hgt = Math.max(0, y0 - y1 - (k > 0 ? 2 : 0));
          if (hgt <= 0) return;
          const top = y0 - (k > 0 ? 2 : 0) - hgt;
          if (k === parts.length - 1) {
            const r = Math.min(4, hgt, barW / 2);
            col.append(s('path', { class: `seg-${a}`, d: `M${x},${top + hgt} V${top + r} Q${x},${top} ${x + r},${top} H${x + barW - r} Q${x + barW},${top} ${x + barW},${top + r} V${top + hgt} Z` }));
          } else {
            col.append(s('rect', { class: `seg-${a}`, x, y: top, width: barW, height: hgt }));
          }
        });
        svg.append(col);
        // Week labels under every seventh day, counting back from today.
        if ((DAYS - 1 - i) % 7 === 0) {
          const label = s('text', { class: 'xlab', x: x + barW / 2, y: H - 8, 'text-anchor': 'middle' });
          label.textContent = i === DAYS - 1 ? 'Today' : dayName(d.date, { day: 'numeric', month: 'short' });
          svg.append(label);
        }
        // What the pointer catches: the whole column, wider than the bar.
        const hit = s('rect', { class: 'hit', x: pad.l + i * slot, y: pad.t, width: slot, height: H - pad.t - pad.b, 'data-i': i });
        svg.append(hit);
      });
      return { y };
    }

    let geom = draw();
    function point(i) {
      state.at = i;
      plot.classList.toggle('is-pointing', i >= 0);
      svg.querySelectorAll('.col').forEach((c, k) => c.classList.toggle('is-on', k === i));
      if (i < 0) { tip.hidden = true; return; }
      const d = days[i];
      tip.replaceChildren(
        h('b', { text: `${dayName(d.date, { weekday: 'long', day: 'numeric', month: 'long' })}: ${tok(totalOf(d))}` }),
        ...ACCOUNTS.filter((a) => state.shown.has(a)).map((a) => h('span', {}, h('i', { class: `sw-${a}` }), a, h('em', { text: d.values[a][state.measure] ? tok(d.values[a][state.measure]) : '–' }))),
      );
      tip.hidden = false;
      const box = plot.getBoundingClientRect();
      const k = box.width / W;
      const cx = (pad.l + i * slot + slot / 2) * k;
      const half = tip.offsetWidth / 2;
      tip.style.left = `${Math.min(box.width - half, Math.max(half, cx))}px`;
      tip.style.top = `${Math.max(tip.offsetHeight, geom.y(totalOf(d)) * k - 10)}px`;
    }

    svg.addEventListener('pointermove', (e) => { const hit = e.target.closest('.hit'); if (hit) point(Number(hit.dataset.i)); });
    plot.addEventListener('pointerleave', () => point(-1));
    plot.addEventListener('keydown', (e) => {
      const to = { ArrowRight: state.at + 1, ArrowLeft: state.at < 0 ? DAYS - 1 : state.at - 1, Home: 0, End: DAYS - 1 }[e.key];
      if (to === undefined) return;
      e.preventDefault();
      point(Math.max(0, Math.min(DAYS - 1, to)));
    });
    plot.addEventListener('focus', () => { if (state.at < 0) point(DAYS - 1); });
    plot.addEventListener('blur', () => point(-1));

    function update() {
      const at = state.at;
      geom = draw();
      const totals = days.map(totalOf);
      const sum = totals.reduce((n, v) => n + v, 0);
      const top = totals.indexOf(Math.max(...totals));
      kpi('total').replaceChildren(tok(sum), h('small', { text: state.measure === 'all' ? 'tokens' : state.measure === 'fresh' ? 'without cache reads' : 'output tokens' }));
      kpi('busiest').replaceChildren(dayName(days[top].date), h('small', { text: tok(totals[top]) }));
      kpi('days').replaceChildren(`${totals.filter((v) => v > 0).length} of ${DAYS}`, h('small', { text: 'with any tokens' }));
      const shown = ACCOUNTS.filter((a) => state.shown.has(a));
      table.replaceChildren(
        h('thead', {}, h('tr', {}, h('th', { scope: 'col', text: 'Day' }), shown.map((a) => h('th', { scope: 'col', text: a })), h('th', { scope: 'col', text: 'Total' }))),
        h('tbody', {}, [...days].reverse().map((d) => h('tr', {}, h('th', { scope: 'row', text: dayName(d.date) }), shown.map((a) => h('td', { text: d.values[a][state.measure] ? tok(d.values[a][state.measure]) : '–' })), h('td', { text: tok(totalOf(d)) })))),
      );
      if (at >= 0) point(at);
    }

    for (const button of root.querySelectorAll('[data-measure]')) {
      button.addEventListener('click', () => {
        state.measure = button.dataset.measure;
        for (const b of root.querySelectorAll('[data-measure]')) b.setAttribute('aria-pressed', String(b === button));
        update();
      });
    }
    for (const button of root.querySelectorAll('[data-account]')) {
      button.addEventListener('click', () => {
        const a = button.dataset.account;
        if (state.shown.has(a) && state.shown.size === 1) return; // one account stays shown
        if (state.shown.has(a)) state.shown.delete(a); else state.shown.add(a);
        button.setAttribute('aria-pressed', String(state.shown.has(a)));
        update();
      });
    }
    addEventListener('resize', () => { if (state.at >= 0) point(state.at); });
    update();
  }
})();
