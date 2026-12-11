'use strict';

// Wrapped: the year with Claude Code and Codex as a story of slides that play by themselves,
// with sound (wrapped-sound.js) and cards to share (wrapped-share.js). The server works out
// what does not depend on the clock (/api/wrapped); this puts the hours on this computer's
// own days, months and clock, and tells the story. All of it is inside one function, so
// none of its names takes the place of a browser one.
//
// The slides are written as markup with their styles in data-css, which is applied through
// the style object: the page's Content Security Policy does not allow style attributes.
(() => {
  const $ = (selector, el = document) => el.querySelector(selector);
  const HOUR = 3600000;
  const DAY = 24 * HOUR;
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const LONG_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const WEEKDAYS = ['Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays', 'Sundays'];
  // Words in War and Peace, and words in a token.
  const WAR_AND_PEACE = 587287;
  const WORDS_PER_TOKEN = 0.75;

  const query = new URLSearchParams(location.search);
  const year = Number(query.get('year')) || new Date().getFullYear();

  function store(key, value) {
    try {
      if (value === undefined) return localStorage.getItem(key);
      localStorage.setItem(key, value);
    } catch { /* private window */ }
    return null;
  }
  let token = query.get('t');
  if (token) {
    store('cc-token', token);
    query.delete('t');
    history.replaceState(null, '', location.pathname + (query.size ? `?${query}` : '') + location.hash);
  } else {
    token = store('cc-token') || '';
  }

  // Back to the page Wrapped was opened from, or Paddock's own first page.
  const from = document.referrer && new URL(document.referrer).origin === location.origin ? new URL(document.referrer) : null;
  const backTo = from && from.pathname !== location.pathname ? from.pathname + from.search + from.hash : '/';
  for (const link of document.querySelectorAll('#back, .start-back')) link.href = backTo;

  // ------------------------------------------------------------------- formats

  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const tok = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `${Math.round(n / 1e6)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : String(Math.round(n)));
  const int = (n) => Math.round(n).toLocaleString('en-GB');
  const pct = (f) => (f > 0 && f < 0.01 ? '<1%' : `${Math.round(f * 100)}%`);
  const date = (ms, opts = { day: 'numeric', month: 'long' }) => new Date(ms).toLocaleDateString('en-GB', opts);
  const nb = (text) => text.replace(/ /g, ' ');
  const hour = (h) => `${String(h).padStart(2, '0')}:00`;
  const plural = (n, one, many = `${one}s`) => `${int(n)} ${n === 1 ? one : many}`;
  // The same id as the Player layout gives a project folder, so its art is the same picture.
  const folderId = (cwd) => {
    const parts = String(cwd || '').split(/[\\/]+/).filter(Boolean);
    return parts.length ? `/${parts.join('/')}` : '?';
  };
  function modelName(id) {
    const m = String(id).match(/^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/);
    if (m) return `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] ? `.${m[3]}` : ''}`;
    if (/^gpt-/i.test(id)) return String(id).replace(/^gpt-/i, 'GPT-').replace(/-codex/i, ' Codex');
    return id === 'codex' ? 'Codex' : String(id);
  }
  const dayStart = (ms) => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };
  const nextDay = (ms) => { const d = new Date(ms); d.setDate(d.getDate() + 1); return d.getTime(); };

  // ------------------------------------------------------------- the year's figures

  // From the server's answer: everything the slides and cards say.
  function derive(api) {
    const rows = api.hours
      .map(([h, all, fresh, out]) => ({ ms: h * HOUR, all, fresh, out }))
      .filter((r) => new Date(r.ms).getFullYear() === year);
    const total = rows.reduce((n, r) => n + r.all, 0);
    if (!total) return null;
    const now = Date.now();
    const end = year === new Date().getFullYear() ? dayStart(now) : dayStart(new Date(year, 11, 31).getTime());

    const byMonth = Array(12).fill(0);
    const clock = Array(24).fill(0);
    const weekdays = Array(7).fill(0);
    const byDay = new Map();
    for (const r of rows) {
      const d = new Date(r.ms);
      byMonth[d.getMonth()] += r.all;
      clock[d.getHours()] += r.all;
      weekdays[(d.getDay() + 6) % 7] += r.all;
      const day = dayStart(r.ms);
      byDay.set(day, (byDay.get(day) || 0) + r.all);
    }
    const firstMonth = byMonth.findIndex((v) => v > 0);
    const lastMonth = year === new Date().getFullYear() ? new Date().getMonth() : 11;
    const months = byMonth.map((value, i) => ({ name: MONTHS[i], long: LONG_MONTHS[i], value })).slice(firstMonth, Math.max(firstMonth, lastMonth) + 1);
    const bigMonth = months.reduce((a, b) => (b.value > a.value ? b : a));

    // Every day from the first one used, and the longest run of days used.
    const since = Math.min(...byDay.keys());
    const calendar = [];
    for (let d = since; d <= end; d = nextDay(d)) calendar.push({ day: d, used: (byDay.get(d) || 0) > 0 });
    let streak = { len: 0, from: since, to: since };
    let run = 0;
    calendar.forEach((c, i) => {
      run = c.used ? run + 1 : 0;
      if (run > streak.len) streak = { len: run, from: calendar[i - run + 1].day, to: c.day };
    });
    const busiestDay = [...byDay].reduce((a, b) => (b[1] > a[1] ? b : a));

    const peakHour = clock.indexOf(Math.max(...clock));
    const share = (hours) => hours.reduce((n, h) => n + clock[h], 0) / total;
    const nightShare = share([21, 22, 23, 0, 1, 2, 3, 4]);
    const morningShare = share([5, 6, 7, 8, 9]);
    const weekendShare = (weekdays[5] + weekdays[6]) / total;

    const projects = api.projects;
    const topShare = projects.length ? projects[0].tokens / total : 0;
    const topMonths = Array(12).fill(0);
    for (const [h, t] of api.topProjectHours) if (new Date(h * HOUR).getFullYear() === year) topMonths[new Date(h * HOUR).getMonth()] += t;
    const topBestMonth = LONG_MONTHS[topMonths.indexOf(Math.max(...topMonths))];

    const modelTotal = api.models.reduce((n, m) => n + m.tokens, 0) || 1;
    const merged = new Map();
    for (const m of api.models) {
      const name = modelName(m.id);
      const was = merged.get(name) || { name, tokens: 0, output: 0 };
      merged.set(name, { name, tokens: was.tokens + m.tokens, output: was.output + m.output });
    }
    const models = [...merged.values()].sort((a, b) => b.tokens - a.tokens).slice(0, 4).map((m) => ({ ...m, share: m.tokens / modelTotal }));

    const claude = api.tools.claude || 0;
    const codex = api.tools.codex || 0;
    const tools = claude && codex ? 'Claude Code and Codex' : codex ? 'Codex' : 'Claude Code';

    // What came of it: the git history in the project folders, and GitHub when connected.
    let ship = null;
    const git = api.git;
    if (git && git.claude > 0) {
      const claudeByMonth = Array(12).fill(0);
      const claudeDays = new Set();
      let firstClaude = null;
      for (const [at, withClaude] of git.times) {
        const ms = at * 1000;
        if (!withClaude || new Date(ms).getFullYear() !== year) continue;
        claudeByMonth[new Date(ms).getMonth()]++;
        claudeDays.add(dayStart(ms));
        if (firstClaude === null || ms < firstClaude) firstClaude = ms;
      }
      // Days Claude worked with you: in a conversation, or in a commit it co-wrote.
      const aiDays = new Set([...calendar.filter((c) => c.used).map((c) => c.day), ...claudeDays]);
      let aiStreak = 0;
      let aiRun = 0;
      for (let d = new Date(year, 0, 1).getTime(); d <= end; d = nextDay(d)) {
        aiRun = aiDays.has(d) ? aiRun + 1 : 0;
        aiStreak = Math.max(aiStreak, aiRun);
      }
      const gh = api.github && api.github.figures && api.github.figures.year === year ? api.github.figures : null;
      ship = {
        claudeCommits: git.claude,
        commits: git.commits,
        claudeAdded: git.claudeAdded,
        claudeByMonth: claudeByMonth.slice(0, lastMonth + 1),
        firstClaude,
        aiDays: aiDays.size,
        aiStreak,
        contributions: gh ? gh.contributions : 0,
        lastYear: gh ? gh.lastYear : 0,
      };
    }

    const conversations = api.conversations;
    const projectCount = api.projectCount;
    const avgPrompts = api.prompts / Math.max(1, conversations);
    // Two words: when you work, then how.
    const when = nightShare >= 0.3 ? 'Night' : morningShare >= 0.25 ? 'Early' : weekendShare >= 0.3 ? 'Weekend' : 'Daylight';
    const how = topShare >= 0.45 ? 'Devotee' : projectCount >= 10 ? 'Explorer' : avgPrompts >= 25 ? 'Marathoner' : 'Shipper';
    const persona = {
      name: `The ${when} ${how}`,
      line: {
        Devotee: 'One project had your heart, and most of your hours.',
        Explorer: `${projectCount} projects, and always something new on the go.`,
        Marathoner: 'Long sessions, patient prompts, nothing left half done.',
        Shipper: 'Short sessions, quick turns, things that shipped.',
      }[how],
    };

    const range = `${date(since, { day: 'numeric', month: 'short' })} – ${date(end, { day: 'numeric', month: 'short', year: 'numeric' })}`;
    return {
      year, since, today: end, total,
      fresh: rows.reduce((n, r) => n + r.fresh, 0),
      warAndPeace: Math.round((total * WORDS_PER_TOKEN) / WAR_AND_PEACE),
      months, bigMonth, calendar, streak,
      daysUsed: calendar.filter((c) => c.used).length,
      daysTotal: calendar.length,
      busiestDay: { day: busiestDay[0], tokens: busiestDay[1] },
      activeHours: rows.length,
      clock, peakHour, nightShare, weekendShare,
      peakWeekday: WEEKDAYS[weekdays.indexOf(Math.max(...weekdays))],
      projects, projectCount, topShare, topBestMonth,
      models, claudeShare: claude / Math.max(1, claude + codex), codex, tools,
      conversations, accounts: api.accounts, prompts: api.prompts,
      words: api.words, images: api.images, stuck: api.stuck, loops: api.loops, artifacts: api.artifacts,
      longest: api.longest, ship, persona,
      // The place in Paddock's global AI index, if this computer joined it.
      index: api.index && api.index.year === year && api.index.tokens ? api.index : null,
      format: { tok, pct, hour, folderId, range, tools },
    };
  }

  // ------------------------------------------------------------------- covers

  const logos = new Map(); // a project's path → its own logo, as a blob: address
  function cover(path, size, live = false) {
    const el = document.createElement('div');
    el.className = `cover${live ? ' live' : ''}`;
    el.style.width = el.style.height = `${size}px`;
    if (logos.has(path)) {
      el.style.setProperty('--c', '#ececef');
      const img = document.createElement('img');
      img.src = logos.get(path);
      img.alt = '';
      el.append(img);
    } else {
      const art = window.PaddockArt.artOf(folderId(path));
      el.style.setProperty('--c', art.ground);
      const pic = art.picture.cloneNode(true);
      for (const part of pic.querySelectorAll('[data-origin]')) part.style.transformOrigin = part.dataset.origin.split(' ').map((v) => `${v}px`).join(' ');
      el.append(pic);
    }
    return el;
  }
  async function fetchLogos(paths) {
    await Promise.all(paths.map(async (path) => {
      try {
        const response = await fetch(`/api/project/icon?folder=${encodeURIComponent(path)}`, { headers: { 'X-CC-Token': token } });
        if (response.ok) logos.set(path, URL.createObjectURL(await response.blob()));
      } catch { /* its art instead */ }
    }));
  }

  // Twelve covers repeated: two rows of six, so the drifting wall loops without a seam.
  function fillWall(wall, D, animate) {
    const paths = D.projects.map((p) => p.path);
    if (!paths.length) paths.push('Wrapped');
    for (let i = 0; i < 6 * 11; i++) {
      const tile = cover(paths[(i % 12) % paths.length], 120, i % 7 === 0);
      if (animate) { tile.dataset.fx = 'tile'; tile.dataset.d = String(Math.round(80 + ((i * 37) % 23) * 38)); }
      wall.append(tile);
    }
  }

  // ------------------------------------------------------------------ the slides

  // Each: its colours, how long it stays, and its markup. Parts marked data-fx move in.
  function slidesOf(D) {
    const streakFrom = D.calendar.findIndex((c) => c.day === D.streak.from);
    const streakTo = D.calendar.findIndex((c) => c.day === D.streak.to);
    const night = D.peakHour >= 21 || D.peakHour < 5;
    const peakWord = night ? 'a night owl' : D.peakHour < 12 ? 'an early bird' : D.peakHour < 18 ? 'an afternoon person' : 'an evening person';
    const maxMonth = Math.max(1, ...D.months.map((m) => m.value));
    // Dots in rows of 18 fit the slide up to about 200 days; more days, smaller dots.
    const columns = D.calendar.length > 200 ? 26 : 18;
    const slides = [];

    slides.push({
      bg: '#0b0b12', glow: '#7209b7', fg: '#ffffff', fill: '#ffffff', track: 'rgba(255,255,255,.3)', ms: 7600,
      html: () => `
        <div class="wall-wrap" aria-hidden="true"><div class="wall"></div></div>
        <div class="veil"></div>
        <div class="abs" data-css="left:28px;right:28px;top:300px">
          <div data-fx="rise" data-d="900" data-css="font-size:20px;font-weight:800;letter-spacing:.02em;color:rgba(255,255,255,.85)">Your year with ${esc(D.tools)}</div>
          <h1 data-fx="slam" data-sfx="impact" data-d="1500" data-css="margin-top:2px;font-size:138px;line-height:.86;font-weight:900;letter-spacing:-.065em">${D.year}</h1>
          <div data-fx="slam" data-sfx="chime" data-d="2050" data-css="font-size:72px;line-height:1;font-weight:900;letter-spacing:-.05em;color:#2fd36f">Wrapped</div>
          <div data-css="margin-top:26px;display:flex;flex-wrap:wrap;gap:8px">
            ${[[D.conversations, D.conversations === 1 ? 'conversation' : 'conversations'], [D.projectCount, D.projectCount === 1 ? 'project' : 'projects'], [D.total, 'tokens']].map(([n, l], i) => `<span data-fx="pop" data-d="${2900 + i * 220}" data-css="display:inline-flex;align-items:baseline;gap:6px;padding:8px 12px;border-radius:999px;background:rgba(255,255,255,.1);font-size:13px;font-weight:700"><b data-css="font-size:17px;font-weight:900"><span data-count="${n}" data-fmt="${l === 'tokens' ? 'tok' : 'int'}" data-d="${2900 + i * 220}" data-dur="1100">0</span></b>${l}</span>`).join('')}
          </div>
        </div>
        <p data-fx="rise" data-d="3800" class="abs" data-css="left:28px;right:28px;bottom:28px;font-size:11px;line-height:1.45;color:rgba(255,255,255,.62)">${esc(D.format.range)} · ${D.since > new Date(D.year, 0, 8).getTime() ? `Starts on ${nb(date(D.since))}, the earliest conversation Paddock has. Claude Code deletes old ones; Paddock now keeps their totals.` : 'From your conversations on this computer.'}</p>`,
      after: (el) => fillWall(el.querySelector('.wall'), D, true),
    });

    slides.push({
      bg: '#2fd36f', glow: '#bdf7d2', fg: '#04130a', fill: '#04130a', track: 'rgba(4,19,10,.25)', ms: 6800,
      html: () => `
        <svg class="art" viewBox="0 0 400 710" aria-hidden="true">
          <g class="float" data-css="animation-duration:11s"><path d="M -40 640 q 55 -30 110 0 t 110 0 t 110 0 t 110 0 t 110 0 V 760 H -40 Z" fill="#1fb35a"/></g>
          <path d="M -20 680 q 55 -26 110 0 t 110 0 t 110 0 t 110 0 V 720 H -20 Z" fill="#129148"/>
        </svg>
        <div class="abs" data-css="left:28px;right:28px;top:108px;color:#04130a">
          <p data-fx="rise" data-css="font-size:22px;line-height:1.25;font-weight:800">You and your AIs went through</p>
          <h1 data-fx="rise" data-d="150" data-css="margin-top:6px;font-size:108px;line-height:.95;font-weight:900;letter-spacing:-.06em;white-space:nowrap"><span data-count="${D.total}" data-fmt="tok" data-d="250" data-dur="2200">0</span></h1>
          <div data-fx="rise" data-d="250" data-css="font-size:34px;font-weight:900;letter-spacing:-.03em">tokens</div>
          ${D.warAndPeace >= 1 ? `<p data-fx="rise" data-d="1900" data-css="margin-top:20px;font-size:18px;line-height:1.35;font-weight:700">That’s about <b data-css="font-weight:900"><span data-count="${D.warAndPeace}" data-fmt="int" data-d="1900">0</span> ${D.warAndPeace === 1 ? 'copy' : 'copies'} of War and Peace</b>, read and written.</p>` : ''}
        </div>
        <div class="abs" data-css="left:28px;right:28px;top:440px;color:#04130a">
          <p data-fx="rise" data-d="2600" data-css="margin-bottom:10px;font-size:13px;font-weight:800">Your biggest month: ${D.bigMonth.long}, ${tok(D.bigMonth.value)}</p>
          <div data-css="display:grid;grid-template-columns:repeat(${D.months.length},minmax(0,1fr));gap:${D.months.length > 8 ? 4 : 10}px;align-items:end;height:118px">
            ${D.months.map((m, i) => `<div data-css="display:flex;flex-direction:column;align-items:center;justify-content:flex-end;gap:6px;height:100%">
              <span data-fx="rise" data-d="${2800 + i * 120}" data-css="font-size:${D.months.length > 8 ? 9 : 11}px;font-weight:800;white-space:nowrap">${m.value ? tok(m.value) : ''}</span>
              <span data-fx="grow" data-d="${2700 + i * 120}" data-css="display:block;width:${D.months.length > 8 ? 16 : 24}px;height:${Math.max(3, Math.round((m.value / maxMonth) * 90))}px;border-radius:4px 4px 0 0;background:#04130a"></span></div>`).join('')}
          </div>
          <div data-css="display:grid;grid-template-columns:repeat(${D.months.length},minmax(0,1fr));gap:${D.months.length > 8 ? 4 : 10}px;margin-top:6px;font-size:${D.months.length > 8 ? 9 : 11}px;font-weight:700;text-align:center">${D.months.map((m) => `<span>${m.name}</span>`).join('')}</div>
        </div>
        <p data-fx="rise" data-d="3400" class="abs" data-css="left:28px;right:28px;bottom:26px;font-size:11px;line-height:1.4;color:#04130a">A token is about three quarters of a word. Most of the total is the model re-reading your conversation (cache reads): without them it was ${tok(D.fresh)}.</p>`,
    });

    slides.push({
      bg: '#ff5a36', glow: '#ffd166', fg: '#1a0b05', fill: '#1a0b05', track: 'rgba(26,11,5,.25)', ms: 6800,
      html: () => `
        <svg class="art" viewBox="0 0 400 710" aria-hidden="true"><g class="float" data-css="animation-duration:10s"><circle cx="400" cy="0" r="210" fill="#ff7b52"/><circle cx="400" cy="0" r="140" fill="#ff9a70"/><circle cx="400" cy="0" r="70" fill="#ffc2a3"/></g></svg>
        <div class="abs" data-css="left:28px;right:28px;top:108px;color:#1a0b05">
          <p data-fx="rise" data-css="font-size:22px;font-weight:800">You showed up on</p>
          <h1 data-fx="rise" data-d="150" data-css="margin-top:4px;font-size:82px;line-height:.95;font-weight:900;letter-spacing:-.06em;white-space:nowrap"><span data-count="${D.daysUsed}" data-fmt="int" data-d="200">0</span> ${D.daysUsed === 1 ? 'day' : 'days'}</h1>
          <p data-fx="rise" data-d="600" data-css="margin-top:6px;font-size:16px;line-height:1.35;font-weight:700">of the ${D.daysTotal} since ${nb(date(D.since))}, with a session working in ${plural(D.activeHours, 'hour')}.</p>
        </div>
        <div class="abs" data-css="left:28px;right:28px;top:330px">
          <div data-css="display:grid;grid-template-columns:repeat(${columns},minmax(0,1fr));gap:${columns > 18 ? 3 : 5}px">
            ${D.calendar.map((c, i) => `<span data-fx="pop" data-d="${900 + Math.round(i * (1400 / D.calendar.length))}" data-css="display:block;aspect-ratio:1;border-radius:50%;background:${!c.used ? 'rgba(26,11,5,.18)' : i >= streakFrom && i <= streakTo ? '#ffffff' : '#1a0b05'}"></span>`).join('')}
          </div>
          <p data-fx="rise" data-d="2400" data-css="margin-top:10px;display:flex;gap:14px;font-size:11px;font-weight:700;color:#1a0b05"><span data-css="display:inline-flex;align-items:center;gap:6px"><span data-css="width:10px;height:10px;border-radius:50%;background:#1a0b05"></span>a day you used it</span><span data-css="display:inline-flex;align-items:center;gap:6px"><span data-css="width:10px;height:10px;border-radius:50%;background:#fff"></span>your longest streak</span></p>
        </div>
        <div data-fx="rise" data-d="2800" class="abs" data-css="left:28px;right:28px;bottom:30px;padding:16px 18px;border-radius:14px;background:#1a0b05;color:#fff">
          <span data-css="font-size:13px;font-weight:700;color:#ffc2a3">Longest streak</span>
          <p data-css="margin-top:2px;font-size:34px;line-height:1.05;font-weight:900;letter-spacing:-.03em"><span data-count="${D.streak.len}" data-fmt="int" data-d="2900">0</span> ${D.streak.len === 1 ? 'day' : 'days in a row'}</p>
          <p data-css="margin-top:4px;font-size:13px;font-weight:600">${D.streak.len > 1 ? `${date(D.streak.from)} to ${date(D.streak.to)}. ` : ''}Busiest day: ${date(D.busiestDay.day, { weekday: 'long', day: 'numeric', month: 'long' })}, ${tok(D.busiestDay.tokens)}.</p>
        </div>`,
    });

    if (D.projects.length) {
      slides.push({
        bg: '#121214', glow: '#3a0ca3', fg: '#ffffff', fill: '#ffffff', track: 'rgba(255,255,255,.3)', ms: 7200,
        html: () => `
          <h1 data-fx="rise" class="abs" data-css="left:28px;right:28px;top:88px;font-size:34px;line-height:1.05;font-weight:900;letter-spacing:-.03em">Your top ${D.projects.length === 1 ? 'project' : 'projects'}</h1>
          <div data-fx="rise" data-d="300" class="abs" data-css="left:28px;right:28px;top:146px;display:flex;gap:16px;align-items:flex-end">
            <div class="crown" data-css="position:relative;box-shadow:0 16px 40px rgba(0,0,0,.5);border-radius:8px"></div>
            <div data-css="display:flex;flex-direction:column;gap:4px;min-width:0;padding-bottom:4px">
              <b data-css="font-size:24px;line-height:1.05;font-weight:900;letter-spacing:-.02em;overflow-wrap:anywhere">${esc(D.projects[0].name)}</b>
              <span data-css="font-size:14px;font-weight:700;color:#2fd36f"><span data-count="${D.projects[0].tokens}" data-fmt="tok" data-d="600">0</span> tokens</span>
              <span data-css="font-size:12px;color:rgba(255,255,255,.78)">${plural(D.projects[0].sessions, 'session')} · ${plural(D.projects[0].prompts, 'prompt')}</span>
            </div>
          </div>
          <ol class="abs" data-css="left:28px;right:28px;top:336px;margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:12px">
            ${D.projects.slice(1, 5).map((p, i) => `<li data-fx="rise" data-d="${1100 + i * 260}" data-css="display:flex;align-items:center;gap:12px">
              <span data-css="width:18px;font-size:16px;font-weight:900;text-align:right">${i + 2}</span>
              <span class="cover-slot" data-path="${esc(p.path)}"></span>
              <span data-css="display:flex;flex-direction:column;gap:2px;min-width:0;flex:1"><b data-css="font-size:15px;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(p.name)}</b><span data-css="font-size:12px;color:rgba(255,255,255,.78)">${plural(p.sessions, 'session')} · ${plural(p.prompts, 'prompt')}</span></span>
              <span data-css="font-size:14px;font-weight:800">${tok(p.tokens)}</span></li>`).join('')}
          </ol>
          <p data-fx="rise" data-d="2400" class="abs" data-css="left:28px;right:28px;bottom:26px;font-size:12px;line-height:1.45;color:rgba(255,255,255,.82)">You worked in ${plural(D.projectCount, 'project')}. ${esc(D.projects[0].name)} took ${pct(D.topShare)} of your tokens, most of them in ${D.topBestMonth}.</p>`,
        after: (el) => {
          const crown = $('.crown', el);
          crown.append(cover(D.projects[0].path, 150, true));
          const badge = document.createElement('span');
          badge.textContent = '1';
          Object.assign(badge.style, { position: 'absolute', left: '8px', top: '8px', width: '30px', height: '30px', borderRadius: '50%', background: '#fff', color: '#121214', display: 'grid', placeItems: 'center', fontSize: '15px', fontWeight: '900' });
          crown.append(badge);
          for (const slot of el.querySelectorAll('.cover-slot')) slot.replaceWith(cover(slot.dataset.path, 52));
        },
      });
    }

    // What came out of it, from the git history in the project folders and GitHub.
    if (D.ship) {
      const S = D.ship;
      const first = Math.max(0, S.claudeByMonth.findIndex((v) => v > 0));
      const months = S.claudeByMonth.slice(first).map((value, k) => ({ i: first + k, value }));
      const max = Math.max(1, ...months.map((m) => m.value));
      const peak = months.reduce((a, b) => (b.value > a.value ? b : a));
      const ink = '#1b1b3a';
      const narrow = months.length > 8;
      // A branch leaving the main line and merging back: the art in the corner.
      const art = `<g class="float" data-css="animation-duration:13s" fill="none" stroke="rgba(27,27,58,.2)" stroke-width="6" stroke-linecap="round">
        <path d="M 374 100 V 252"/><path d="M 374 128 C 374 152, 334 150, 334 172 V 196 C 334 218, 374 216, 374 238"/>
        <g fill="#ffd23f"><circle cx="374" cy="114" r="9"/><circle cx="334" cy="184" r="9"/><circle cx="374" cy="184" r="9"/><circle cx="374" cy="238" r="9"/></g></g>`;
      const before = S.firstClaude !== null && S.firstClaude < D.since;
      slides.push({
        bg: '#ffd23f', glow: '#ff9f1c', fg: ink, fill: ink, track: 'rgba(27,27,58,.25)', ms: 7800,
        html: () => `
          <svg class="art" viewBox="0 0 400 710" aria-hidden="true">${art}</svg>
          <div class="abs" data-css="left:28px;right:28px;top:96px;color:${ink}">
            <p data-fx="rise" data-css="font-size:22px;font-weight:800">Claude co-wrote</p>
            <h1 data-fx="rise" data-d="150" data-css="margin-top:2px;font-size:104px;line-height:.95;font-weight:900;letter-spacing:-.06em"><span data-count="${S.claudeCommits}" data-fmt="int" data-d="250" data-dur="2000">0</span></h1>
            <div data-fx="rise" data-d="250" data-css="font-size:30px;font-weight:900;letter-spacing:-.03em">of your commits</div>
            <p data-fx="rise" data-d="1800" data-css="margin-top:14px;font-size:16px;line-height:1.35;font-weight:700">That’s ${pct(S.claudeCommits / S.commits)} of the ${int(S.commits)} you made in your project folders, adding <b data-css="font-weight:900">${tok(S.claudeAdded)} lines</b>.</p>
          </div>
          <div class="abs" data-css="left:28px;right:28px;top:338px;color:${ink}">
            <p data-fx="rise" data-d="2400" data-css="margin-bottom:10px;font-size:13px;font-weight:800">Commits with Claude, each month</p>
            <div role="img" aria-label="Commits Claude co-wrote each month, most in ${LONG_MONTHS[peak.i]} (${peak.value})" data-css="display:grid;grid-template-columns:repeat(${months.length},minmax(0,1fr));gap:${narrow ? 4 : 8}px;align-items:end;height:112px">
              ${months.map((m, k) => `<div data-css="display:flex;flex-direction:column;align-items:center;justify-content:flex-end;gap:5px;height:100%">
                <span data-fx="rise" data-d="${2600 + k * 110}" data-css="font-size:${narrow ? 9 : 11}px;font-weight:${m === peak ? 900 : 700}">${m.value ? int(m.value) : ''}</span>
                <span data-fx="grow" data-d="${2500 + k * 110}" data-css="display:block;width:${narrow ? 16 : 24}px;height:${Math.max(3, Math.round((m.value / max) * 84))}px;border-radius:4px 4px 0 0;background:${ink}"></span></div>`).join('')}
            </div>
            <div data-css="display:grid;grid-template-columns:repeat(${months.length},minmax(0,1fr));gap:${narrow ? 4 : 8}px;margin-top:6px;font-size:${narrow ? 9 : 11}px;font-weight:700;text-align:center">${months.map((m) => `<span>${MONTHS[m.i]}</span>`).join('')}</div>
            <p data-fx="rise" data-d="3500" data-css="margin-top:12px;font-size:12px;line-height:1.4;font-weight:600">Most in ${LONG_MONTHS[peak.i]}.${before ? ` Your conversations here go back to ${nb(date(D.since))}; your commits with Claude go back to ${nb(date(S.firstClaude))}.` : ''}</p>
          </div>
          <div data-fx="rise" data-d="3900" class="abs" data-css="left:28px;right:28px;bottom:30px;display:grid;grid-template-columns:1fr 1fr;gap:10px">
            <div data-css="padding:14px;border-radius:12px;background:${ink};color:#fff"><span data-css="font-size:12px;font-weight:700;color:#ffd23f">Days with Claude</span><p data-css="margin-top:2px;font-size:28px;font-weight:900"><span data-count="${S.aiDays}" data-fmt="int" data-d="4000">0</span></p><span data-css="font-size:11px;font-weight:600;color:rgba(255,255,255,.8)">${S.aiDays > D.daysUsed ? `${D.daysUsed} in conversations, the rest in commits` : 'in conversations and commits'}</span></div>
            ${S.contributions && S.lastYear ? `<div data-css="padding:14px;border-radius:12px;background:rgba(27,27,58,.12);color:${ink}"><span data-css="font-size:12px;font-weight:700">Since ${D.year - 1} on GitHub</span><p data-css="margin-top:2px;font-size:28px;font-weight:900">${(S.contributions / S.lastYear).toFixed(1)}×</p><span data-css="font-size:11px;font-weight:600">${int(S.lastYear)} → ${int(S.contributions)} contributions</span></div>` : `<div data-css="padding:14px;border-radius:12px;background:rgba(27,27,58,.12);color:${ink}"><span data-css="font-size:12px;font-weight:700">Longest run with Claude</span><p data-css="margin-top:2px;font-size:28px;font-weight:900">${plural(S.aiStreak, 'day')}</p></div>`}
          </div>`,
      });
    }

    if (D.models.length) {
      const colors = ['#a3461f', '#2860bf', '#3d1e6d', '#1e7445'];
      const topModel = D.models[0];
      slides.push({
        bg: '#a8dadc', glow: '#f1faee', fg: '#0b2530', fill: '#0b2530', track: 'rgba(11,37,48,.25)', ms: 6800,
        html: () => `
          <svg class="art" viewBox="0 0 400 710" aria-hidden="true"><path class="float" d="M 0 710 L 0 600 A 110 110 0 0 1 110 710 Z" fill="#457b9d"/><path d="M 400 0 L 290 0 A 110 110 0 0 0 400 110 Z" fill="#f1faee"/></svg>
          <div class="abs" data-css="left:28px;right:28px;top:108px;color:#0b2530">
            <p data-fx="rise" data-css="font-size:22px;font-weight:800">Your model of the year</p>
            <h1 data-fx="slam" data-d="200" data-css="margin-top:6px;font-size:${topModel.name.length > 10 ? 56 : 84}px;line-height:.95;font-weight:900;letter-spacing:-.05em">${esc(topModel.name)}</h1>
            <p data-fx="rise" data-d="800" data-css="margin-top:14px;font-size:18px;line-height:1.35;font-weight:700">did <span data-count="${Math.round(topModel.share * 100)}" data-fmt="int" data-d="800">0</span>% of the work, and wrote ${tok(topModel.output)} tokens back to you.</p>
          </div>
          <div class="abs" data-css="left:28px;right:28px;top:360px;display:flex;flex-direction:column;gap:12px;color:#0b2530">
            <div data-fx="wipe" data-d="1400" data-css="display:flex;gap:2px;height:28px">
              ${D.models.map((m, i) => `<span data-css="flex:${Math.max(m.share, 0.012)} 0 0;border-radius:4px;background:${colors[i]};color:#fff;font-size:12px;font-weight:800;display:flex;align-items:center;padding-left:8px;overflow:hidden;white-space:nowrap">${m.share >= 0.1 ? pct(m.share) : ''}</span>`).join('')}
            </div>
            <ul data-css="margin:0;padding:0;list-style:none;display:grid;grid-template-columns:1fr 1fr;gap:8px 16px;font-size:13px;font-weight:700">
              ${D.models.map((m, i) => `<li data-fx="rise" data-d="${1900 + i * 140}" data-css="display:flex;align-items:center;gap:8px;min-width:0"><span data-css="width:12px;height:12px;border-radius:3px;background:${colors[i]};flex:none"></span><span data-css="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(m.name)}</span><span data-css="margin-left:auto;font-weight:600">${pct(m.share)}</span></li>`).join('')}
            </ul>
            <p data-fx="rise" data-d="2300" data-css="font-size:11px;font-weight:600">Shares of all tokens, by model.</p>
          </div>
          <div data-fx="rise" data-d="2700" class="abs" data-css="left:28px;right:28px;bottom:30px;display:grid;grid-template-columns:1fr 1fr;gap:10px">
            <div data-css="padding:14px;border-radius:12px;background:#0b2530;color:#fff"><span data-css="font-size:12px;font-weight:700;color:#a8dadc">Claude Code</span><p data-css="margin-top:2px;font-size:28px;font-weight:900">${pct(D.claudeShare)}</p></div>
            <div data-css="padding:14px;border-radius:12px;background:rgba(11,37,48,.12);color:#0b2530"><span data-css="font-size:12px;font-weight:700">${D.codex ? 'Codex' : 'Screenshots you pasted'}</span><p data-css="margin-top:2px;font-size:28px;font-weight:900">${D.codex ? pct(1 - D.claudeShare) : `<span data-count="${D.images}" data-fmt="int" data-d="2800">0</span>`}</p></div>
          </div>`,
      });
    }

    slides.push({
      bg: night ? '#03045e' : '#1d3557', glow: night ? '#0077b6' : '#f4a261', fg: '#ffffff', fill: '#ffffff', track: 'rgba(255,255,255,.3)', ms: 6800,
      html: () => {
        const max = Math.max(1, ...D.clock);
        let seed = 7;
        const rand = () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; };
        const stars = Array.from({ length: 26 }, () => `<circle cx="${Math.round(rand() * 400)}" cy="${Math.round(rand() * 280 + 70)}" r="${(rand() * 1.4 + 0.6).toFixed(1)}" fill="#fff" opacity="${(0.4 + rand() * 0.6).toFixed(2)}"/>`).join('');
        const r = (n) => Math.round(n * 10) / 10;
        const rays = D.clock.map((v, h) => {
          const a = (h / 24) * Math.PI * 2 - Math.PI / 2;
          const r1 = 50 + (v / max) * 54;
          return `<line data-fx="draw" data-d="${900 + h * 45}" x1="${r(Math.cos(a) * 50)}" y1="${r(Math.sin(a) * 50)}" x2="${r(Math.cos(a) * r1)}" y2="${r(Math.sin(a) * r1)}" stroke="${h === D.peakHour ? '#ffd166' : '#4cc9f0'}" stroke-width="7" stroke-linecap="round"/>`;
        }).join('');
        const sun = `<g class="float" data-css="animation-duration:12s">${Array.from({ length: 12 }, (_, k) => { const a = (k / 12) * Math.PI * 2; return `<line x1="${r(338 + Math.cos(a) * 34)}" y1="${r(108 + Math.sin(a) * 34)}" x2="${r(338 + Math.cos(a) * 44)}" y2="${r(108 + Math.sin(a) * 44)}" stroke="#ffd166" stroke-width="4" stroke-linecap="round"/>`; }).join('')}<circle cx="338" cy="108" r="26" fill="#ffd166"/></g>`;
        const moon = `<g class="float" data-css="animation-duration:12s"><circle cx="330" cy="130" r="34" fill="#ffd166"/><circle cx="346" cy="118" r="30" fill="#03045e"/></g>`;
        return `
        <svg class="art" viewBox="0 0 400 710" aria-hidden="true">${night ? stars + moon : sun}</svg>
        <div class="abs" data-css="left:28px;right:28px;top:108px">
          <p data-fx="rise" data-css="font-size:22px;font-weight:800">You’re</p>
          <h1 data-fx="slam" data-d="200" data-css="margin-top:2px;font-size:58px;line-height:.98;font-weight:900;letter-spacing:-.045em;color:#ffd166">${peakWord}</h1>
          <p data-fx="rise" data-d="700" data-css="margin-top:12px;font-size:17px;line-height:1.35;font-weight:700">Your busiest hour was ${hour(D.peakHour)}, and ${pct(D.nightShare)} of your tokens came after 9 pm.</p>
        </div>
        <div class="abs" data-css="left:70px;top:318px;width:260px;height:260px">
          <svg viewBox="-130 -130 260 260" width="260" height="260" role="img" aria-label="Tokens by hour of the day, highest at ${hour(D.peakHour)}">
            <circle r="44" fill="none" stroke="rgba(255,255,255,.18)"/>${rays}
            <text x="0" y="-114" text-anchor="middle" fill="#fff" font-size="11" font-weight="700">00</text>
            <text x="120" y="4" text-anchor="middle" fill="#fff" font-size="11" font-weight="700">06</text>
            <text x="0" y="124" text-anchor="middle" fill="#fff" font-size="11" font-weight="700">12</text>
            <text x="-120" y="4" text-anchor="middle" fill="#fff" font-size="11" font-weight="700">18</text>
            <text data-fx="rise" data-d="2100" x="0" y="6" text-anchor="middle" fill="#ffd166" font-size="15" font-weight="900">${hour(D.peakHour)}</text>
          </svg>
        </div>
        <div data-fx="rise" data-d="2500" class="abs" data-css="left:28px;right:28px;bottom:30px;display:grid;grid-template-columns:1fr 1fr;gap:10px">
          <div data-css="padding:14px;border-radius:12px;background:rgba(255,255,255,.12)"><span data-css="font-size:12px;font-weight:700;color:#cfe8ff">Busiest day</span><p data-css="margin-top:2px;font-size:22px;font-weight:900">${D.peakWeekday}</p></div>
          <div data-css="padding:14px;border-radius:12px;background:rgba(255,255,255,.12)"><span data-css="font-size:12px;font-weight:700;color:#cfe8ff">Weekends</span><p data-css="margin-top:2px;font-size:22px;font-weight:900">${pct(D.weekendShare)}</p></div>
        </div>`;
      },
    });

    if (D.words.length) {
      const maxWord = D.words[0].count;
      const shown = D.words.slice(0, 6);
      const gitty = ['commit', 'push', 'merge', 'branch', 'rebase', 'pull'].filter((w) => shown.some((x) => x.word === w));
      const count = (w) => shown.find((x) => x.word === w).count;
      const said = D.stuck > 0 ? `You told Claude it still wasn’t working ${plural(D.stuck, 'time')}.` : 'And you never had to say it still wasn’t working.';
      const card = gitty.length >= 2
        ? { head: 'Very git of you.', line: `${gitty.map((w) => `“${w}” ${plural(count(w), 'time')}`).join(', ')}. ${said}` }
        : D.stuck > 0
          ? { head: '“Still not working”', line: said }
          : { head: `“${esc(D.words[0].word)}”`, line: `Your word of the year, ${plural(D.words[0].count, 'time')}.` };
      slides.push({
        bg: '#ffd6a5', glow: '#ff8fa3', fg: '#3d1e6d', fill: '#3d1e6d', track: 'rgba(61,30,109,.25)', ms: 7200,
        html: () => `
          <p data-fx="rise" class="abs" data-css="left:28px;right:28px;top:92px;font-size:22px;line-height:1.25;font-weight:800;color:#3d1e6d">You typed <span data-count="${D.prompts}" data-fmt="int" data-d="100">0</span> prompts. The words you used most:</p>
          <ol class="abs" data-css="left:28px;right:28px;top:164px;margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:2px;color:#3d1e6d">
            ${shown.map((w, i) => `<li data-css="display:flex;align-items:baseline;gap:10px;line-height:1"><span data-fx="slam" data-d="${600 + i * 260}" data-css="display:inline-block;font-size:${Math.round(26 + (w.count / maxWord) * 50)}px;font-weight:900;letter-spacing:-.04em;color:${i === 0 ? '#c9184a' : '#3d1e6d'}">${esc(w.word)}</span><span data-fx="rise" data-d="${750 + i * 260}" data-css="font-size:13px;font-weight:700">${int(w.count)}×</span></li>`).join('')}
          </ol>
          <div class="abs" data-css="left:28px;right:28px;bottom:30px;display:flex;flex-direction:column;gap:10px">
            <div data-fx="rise" data-d="2600" data-css="padding:14px 16px;border-radius:14px;background:#3d1e6d;color:#fff">
              <p data-css="font-size:20px;line-height:1.2;font-weight:900">${card.head}</p>
              <p data-css="margin-top:4px;font-size:13px;font-weight:600;color:#ffd6a5">${card.line}</p>
            </div>
            <div data-fx="rise" data-d="3000" data-css="display:flex;align-items:center;gap:12px;padding:12px 16px;border-radius:14px;background:rgba(61,30,109,.12);color:#3d1e6d">
              <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="#3d1e6d" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/></svg>
              <p data-css="font-size:13px;line-height:1.35;font-weight:700">${D.loops ? `Paddock caught ${plural(D.loops, 'session')} going round in circles` : 'No session went round in circles'}${D.artifacts ? `, and you published ${plural(D.artifacts, 'artifact')}` : ''}.</p>
            </div>
          </div>`,
      });
    }

    slides.push({
      bg: '#590d22', glow: '#c9184a', fg: '#ffffff', fill: '#ffffff', track: 'rgba(255,255,255,.3)', ms: 10000, last: true,
      html: () => `
        <svg class="art" viewBox="0 0 400 710" aria-hidden="true"><g class="float" data-css="animation-duration:12s"><circle cx="400" cy="0" r="220" fill="#7a1530"/><circle cx="400" cy="0" r="140" fill="#c9184a"/></g></svg>
        <div class="abs" data-css="left:24px;right:24px;top:70px;display:flex;flex-direction:column;gap:16px">
          <div data-fx="rise" data-css="font-size:13px;font-weight:800">My ${D.year} in AI</div>
          <div data-fx="rise" data-d="200" data-css="display:flex;gap:16px;align-items:center">
            <div class="persona-art" data-css="box-shadow:0 16px 40px rgba(0,0,0,.4);border-radius:10px"></div>
            <div data-css="display:flex;flex-direction:column;gap:4px;min-width:0">
              <span data-css="font-size:14px;font-weight:800;color:#ff8fa3">I’m</span>
              <h1 data-fx="slam" data-d="500" data-css="font-size:36px;line-height:.95;font-weight:900;letter-spacing:-.04em">${esc(D.persona.name)}</h1>
              <p data-fx="rise" data-d="900" data-css="margin-top:4px;font-size:13px;line-height:1.35;font-weight:600;color:#ffccd5">${esc(D.persona.line)}</p>
              ${D.index ? `<p data-fx="rise" data-d="1100" data-css="margin-top:6px;font-size:12px;line-height:1.35;font-weight:800">${D.index.people <= 1 ? 'The first one in the AI index' : `${D.index.tokens.top <= 50 ? `Top ${D.index.tokens.top}%` : `#${Number(D.index.tokens.place).toLocaleString()}`} by tokens of ${plural(D.index.people, 'person', 'people')} in the AI index`}</p>` : ''}
            </div>
          </div>
          <div data-css="display:grid;grid-template-columns:1fr 1fr;gap:8px">
            ${[[tok(D.total), 'tokens'], [String(D.daysUsed), 'days used'], [String(D.streak.len), 'day streak'], [hour(D.peakHour), 'busiest hour']].map(([v, l], i) => `<div data-fx="pop" data-d="${1300 + i * 160}" data-css="padding:12px;border-radius:12px;background:rgba(0,0,0,.28)"><p data-css="font-size:26px;line-height:1.05;font-weight:900;letter-spacing:-.02em">${v}</p><span data-css="font-size:11px;font-weight:700;color:#ffccd5">${l}</span></div>`).join('')}
          </div>
          <div data-fx="rise" data-d="2100" data-css="display:grid;grid-template-columns:1fr 1fr;gap:16px">
            <div data-css="min-width:0"><h2 data-css="margin:0 0 8px;font-size:12px;font-weight:800;color:#ff8fa3">Top projects</h2><ol data-css="margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:5px;font-size:14px;font-weight:800">${D.projects.slice(0, 3).map((p, i) => `<li data-css="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${i + 1}&nbsp;&nbsp;${esc(p.name)}</li>`).join('')}</ol></div>
            <div data-css="min-width:0"><h2 data-css="margin:0 0 8px;font-size:12px;font-weight:800;color:#ff8fa3">Top models</h2><ol data-css="margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:5px;font-size:14px;font-weight:800">${D.models.slice(0, 3).map((m, i) => `<li data-css="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${i + 1}&nbsp;&nbsp;${esc(m.name)} <span data-css="font-weight:600;color:#ffccd5">${pct(m.share)}</span></li>`).join('')}</ol></div>
          </div>
        </div>
        ${D.longest ? `<div data-fx="rise" data-d="2400" class="abs" data-css="left:24px;right:24px;bottom:64px;padding:12px 14px;border-radius:12px;background:rgba(0,0,0,.28)"><span data-css="font-size:11px;font-weight:800;color:#ff8fa3">Your longest conversation</span><p data-css="margin-top:3px;font-size:15px;line-height:1.25;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(D.longest.title)}</p><span data-css="font-size:12px;font-weight:600;color:#ffccd5">${plural(D.longest.prompts, 'prompt')}</span></div>` : ''}
        <p data-fx="rise" data-d="2600" class="abs" data-css="left:24px;right:24px;bottom:24px;display:flex;flex-wrap:wrap;gap:4px 10px;font-size:11px;font-weight:700;color:#ffccd5"><span>${D.words.length ? `“${esc(D.words[0].word)}” ${plural(D.words[0].count, 'time')} · ` : ''}${plural(D.prompts, 'prompt')} · ${plural(D.projectCount, 'project')}</span><span data-css="margin-left:auto">${esc(D.format.range)}</span></p>`,
      after: (el) => $('.persona-art', el).append(cover(`persona:${D.persona.name}`, 130, true)),
    });
    return slides;
  }

  // ------------------------------------------------------------------ motion

  const ease = { out: 'cubic-bezier(.16,1,.3,1)', spring: 'cubic-bezier(.34,1.56,.64,1)' };
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  // Sounds waiting for their moment, put away when the slide changes.
  let timers = [];
  const later = (fn, ms) => timers.push(setTimeout(fn, ms));
  const Sound = window.Sound;

  function play(el) {
    for (const part of el.querySelectorAll('[data-fx]')) {
      const delay = Number(part.dataset.d || 0);
      const fx = part.dataset.fx;
      const frames = {
        rise: [{ opacity: 0, transform: 'translateY(26px)' }, { opacity: 1, transform: 'none' }],
        slam: [{ opacity: 0, transform: 'scale(1.5)' }, { opacity: 1, transform: 'scale(.97)', offset: 0.7 }, { opacity: 1, transform: 'none' }],
        pop: [{ opacity: 0, transform: 'scale(.2)' }, { opacity: 1, transform: 'none' }],
        grow: [{ transform: 'scaleY(0)' }, { transform: 'none' }],
        wipe: [{ clipPath: 'inset(0 100% 0 0)' }, { clipPath: 'inset(0 0 0 0)' }],
        draw: [{ strokeDasharray: '120', strokeDashoffset: '120' }, { strokeDasharray: '120', strokeDashoffset: '0' }],
        tile: [{ opacity: 0, transform: 'translateZ(-260px) scale(.6)' }, { opacity: 1, transform: 'none' }],
      }[fx];
      // The sound of each part arriving, at the moment it arrives.
      if (part.dataset.sfx) later(() => Sound[part.dataset.sfx](), delay);
      else if (fx === 'slam') later(() => Sound.impact(0.45), delay + 60);
      else if (fx === 'pop' && part.parentElement && part.parentElement.children.length > 20) later(() => Sound.pop(Number(part.dataset.d)), delay);
      if (fx === 'grow') part.style.transformOrigin = 'bottom';
      if (fx === 'slam' || fx === 'pop') part.style.transformOrigin = fx === 'slam' ? 'left center' : 'center';
      const duration = { pop: 420, draw: 900, wipe: 1100, tile: 1200 }[fx] || 760;
      part.animate(frames, { duration: reduced ? 1 : duration, delay: reduced ? 0 : delay, easing: fx === 'pop' || fx === 'slam' ? ease.spring : ease.out, fill: 'both' });
    }
    for (const num of el.querySelectorAll('[data-count]')) {
      const to = Number(num.dataset.count);
      const delay = reduced ? 0 : Number(num.dataset.d || 0);
      const dur = reduced ? 1 : Number(num.dataset.dur || 1500);
      const show = (v) => {
        if (num.dataset.fmt === 'tok') num.textContent = to >= 1e9 ? `${(v / 1e9).toFixed(2)}B` : to >= 1e6 ? `${Math.round(v / 1e6)}M` : tok(v);
        else num.textContent = int(v);
      };
      show(0);
      const start = performance.now() + delay;
      const step = (now) => {
        if (!num.isConnected) return;
        const t = Math.min(1, Math.max(0, (now - start) / dur));
        show(to * (1 - (1 - t) ** 4));
        if (t > 0 && t < 1) Sound.tick(t);
        if (t < 1) requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    }
  }

  // ------------------------------------------------------------------ the film

  const HINT = '<kbd>Space</kbd> pause · <kbd>←</kbd> <kbd>→</kbd> move · <kbd>M</kbd> sound · <kbd>S</kbd> share';

  function film(D) {
    const SLIDES = slidesOf(D);
    const Share = window.WrappedShare(D, logos);
    const frame = $('#frame');
    let index = -1;
    let elapsed = 0;
    let playing = false;
    let current = null;
    const fit = () => { frame.style.transform = `scale(${Math.min((innerHeight * 0.86) / 710, (innerWidth * 0.92) / 400)})`; };
    addEventListener('resize', fit);
    fit();
    $('#hud-text').innerHTML = HINT;

    function show(i) {
      if (i < 0 || i >= SLIDES.length) return;
      const s = SLIDES[i];
      const back = i < index;
      index = i;
      elapsed = 0;
      timers.forEach(clearTimeout);
      timers = [];
      Sound.slide(i, SLIDES.length);
      if (s.last) later(() => Sound.shimmer(), 700);
      document.body.style.setProperty('--bg', s.bg);
      document.body.style.setProperty('--glow', s.glow);
      const el = document.createElement('section');
      el.className = 'sheet';
      el.style.background = s.bg;
      el.style.color = s.fg;
      el.style.setProperty('--fill', s.fill);
      el.style.setProperty('--track', s.track);
      el.innerHTML = `<div class="bars">${SLIDES.map(() => '<span><i></i></span>').join('')}</div>${top(s.fg)}${s.html()}`;
      for (const part of el.querySelectorAll('[data-css]')) part.style.cssText = part.dataset.css;
      if (s.after) s.after(el);
      el.setAttribute('aria-label', `Slide ${i + 1} of ${SLIDES.length}`);
      frame.append(el);
      el.animate([{ opacity: 0, transform: `scale(1.05) translateX(${back ? -40 : 40}px)` }, { opacity: 1, transform: 'none' }], { duration: reduced ? 1 : 650, easing: ease.out });
      if (current) {
        const old = current;
        old.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: `scale(.94) translateX(${back ? 40 : -40}px)` }], { duration: reduced ? 1 : 500, easing: ease.out, fill: 'both' }).finished.then(() => old.remove());
      }
      current = el;
      play(el);
      paint();
    }
    function top(fg) {
      return `<div class="top" data-css="color:${fg}"><span>Paddock</span><span data-css="opacity:.75">· ${D.year} Wrapped</span><em>made from your sessions</em></div>`;
    }

    function paint() {
      if (!current) return;
      current.querySelectorAll('.bars i').forEach((f, k) => {
        f.style.width = k < index ? '100%' : k > index ? '0%' : `${Math.min(100, (elapsed / SLIDES[index].ms) * 100)}%`;
      });
    }

    const ended = () => index === SLIDES.length - 1 && elapsed >= SLIDES[index].ms;
    let last = performance.now();
    function tick(now) {
      const dt = now - last;
      last = now;
      if (playing && index >= 0) {
        elapsed += dt;
        if (elapsed >= SLIDES[index].ms) {
          if (index < SLIDES.length - 1) show(index + 1);
          else {
            elapsed = SLIDES[index].ms;
            setPlaying(false);
            Sound.fadeOut(3);
            $('#hud-text').innerHTML = `That was your ${D.year} · <kbd>S</kbd> share · <kbd>R</kbd> watch again`;
            Share.open('persona');
          }
        }
        paint();
      }
      requestAnimationFrame(tick);
    }
    function setPlaying(on) {
      playing = on;
      if (index < SLIDES.length - 1 || on) Sound.pause(!on);
      $('#play').textContent = on ? 'Pause' : ended() ? 'Replay' : 'Play';
    }
    function replay() {
      Share.close();
      Sound.fadeIn();
      $('#hud-text').innerHTML = HINT;
      index = -1;
      show(0);
      setPlaying(true);
    }
    const toggle = () => (ended() ? replay() : setPlaying(!playing));
    function toggleMute() {
      Sound.setMuted(!Sound.muted);
      $('#mute').textContent = Sound.muted ? '×' : '♪';
      $('#mute').setAttribute('aria-label', Sound.muted ? 'Sound on' : 'Sound off');
    }
    function share() {
      setPlaying(false);
      Share.open();
    }

    $('#play').addEventListener('click', toggle);
    $('#prev').addEventListener('click', () => show(Math.max(0, index - 1)));
    $('#next').addEventListener('click', () => show(Math.min(SLIDES.length - 1, index + 1)));
    $('#mute').addEventListener('click', toggleMute);
    $('#share-open').addEventListener('click', share);
    for (const b of document.querySelectorAll('[data-share]')) b.addEventListener('click', () => (b.dataset.share === 'close' ? Share.close() : Share.act(b.dataset.share)));
    addEventListener('keydown', (e) => {
      if (!$('#start').hidden || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'Escape') { Share.close(); return; }
      if (Share.isOpen()) return;
      const key = e.key.toLowerCase();
      if (e.key === ' ' && !e.target.closest('button, a')) { e.preventDefault(); toggle(); }
      else if (e.key === 'ArrowRight') show(Math.min(SLIDES.length - 1, index + 1));
      else if (e.key === 'ArrowLeft') show(Math.max(0, index - 1));
      else if (key === 'r') replay();
      else if (key === 'm') toggleMute();
      else if (key === 's') share();
    });

    function begin(withSound) {
      $('#start').hidden = true;
      $('#hud').hidden = false;
      if (withSound) { Sound.start(); Sound.riser(1.5); } else toggleMute();
      show(0);
      setPlaying(true);
      $('#play').focus();
    }
    $('#start-play').addEventListener('click', () => begin(true));
    $('#start-quiet').addEventListener('click', () => begin(false));
    requestAnimationFrame(tick);

    // ?slide=N opens on a slide and holds it, for a still; ?share opens the cards.
    const hold = Number(query.get('slide'));
    if (hold) { $('#start').hidden = true; $('#hud').hidden = false; show(Math.min(SLIDES.length, hold) - 1); setPlaying(false); }
    if (query.has('share')) { $('#start').hidden = true; Share.open(query.get('share') || 'persona'); }
  }

  // ------------------------------------------------------------------ start

  function say(title, sub) {
    $('#start-title').textContent = title;
    $('#start-sub').textContent = sub;
    $('#start-play').hidden = true;
    $('#start-label').hidden = true;
    $('#start-quiet').hidden = true;
  }

  async function load() {
    const fromHour = Math.floor(new Date(year, 0, 1).getTime() / HOUR);
    const toHour = Math.floor(new Date(year + 1, 0, 1).getTime() / HOUR);
    $('#start-title').textContent = `Your ${year} Wrapped`;
    let api;
    try {
      const response = await fetch(`/api/wrapped?from=${fromHour}&to=${toHour}`, { headers: { 'X-CC-Token': token } });
      api = await response.json().catch(() => ({}));
      if (response.status === 401) throw new Error('Open Paddock from the terminal once, so this page has its key.');
      if (!response.ok) throw new Error(api.error || `Request failed (${response.status}).`);
    } catch (err) {
      say('Wrapped could not be made', err.message);
      return;
    }
    const D = derive(api);
    if (!D) {
      say(`Nothing to wrap yet for ${year}`, 'Wrapped is made from your Claude Code and Codex sessions on this computer. Come back after a few.');
      return;
    }
    await fetchLogos(D.projects.map((p) => p.path));
    fillWall($('#start-wall').appendChild(Object.assign(document.createElement('div'), { className: 'wall' })), D, false);
    $('#start-title').replaceChildren(`Your ${year} Wrapped`, document.createElement('br'), 'is ready');
    $('#start-sub').textContent = `${plural(D.conversations, 'conversation')} · ${plural(D.projectCount, 'project')} · ${D.format.range}`;
    $('#start-play').disabled = false;
    $('#start-quiet').disabled = false;
    $('#start-play').focus();
    film(D);
  }
  load();
})();
