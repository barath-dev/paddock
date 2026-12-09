'use strict';

// Wrapped's cards to share: drawn on a canvas at 1080 × 1920 (a story) so they save as sharp
// PNGs, with the same covers as the film (the project's own logo, or the art made from its
// name). Three cards: the numbers, the top projects as trading cards, and the persona.
// Pictures go through blob: addresses, which the page's Content Security Policy allows.
window.WrappedShare = (D, logos) => {
  const W = 1080;
  const H = 1920;
  const FONT = '-apple-system, BlinkMacSystemFont, "SF Pro Display", "Segoe UI", system-ui, sans-serif';
  const { tok, pct, hour, folderId, range, tools } = D.format;

  const images = new Map();
  function load(src) {
    if (!images.has(src)) {
      images.set(src, new Promise((resolve) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => resolve(null);
        img.src = src;
      }));
    }
    return images.get(src);
  }
  // A project's cover as a picture: its logo, or its art as an SVG file.
  const artFiles = new Map();
  function coverSrc(path) {
    if (logos.has(path)) return { src: logos.get(path), logo: true };
    // The same id as the film's covers, so each is the same picture in both.
    const art = window.PaddockArt.artOf(folderId(path));
    if (!artFiles.has(path)) {
      const svg = art.picture.cloneNode(true);
      svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
      svg.setAttribute('width', '600');
      svg.setAttribute('height', '600');
      const text = new XMLSerializer().serializeToString(svg);
      artFiles.set(path, URL.createObjectURL(new Blob([text], { type: 'image/svg+xml' })));
    }
    return { src: artFiles.get(path), logo: false, ground: art.ground };
  }

  function round(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
  }
  function write(ctx, str, x, y, { size, weight = 800, color = '#fff', align = 'left', track = 0, max = 0, baseline = 'alphabetic' }) {
    let s = size;
    ctx.textAlign = align;
    ctx.textBaseline = baseline;
    ctx.fillStyle = color;
    for (;;) {
      ctx.font = `${weight} ${s}px ${FONT}`;
      ctx.letterSpacing = `${track * s}px`;
      if (!max || ctx.measureText(str).width <= max || s <= 12) break;
      s -= 2;
    }
    ctx.fillText(str, x, y);
    return s;
  }
  function ellipsis(ctx, str, maxWidth) {
    if (ctx.measureText(str).width <= maxWidth) return str;
    let s = str;
    while (s.length > 1 && ctx.measureText(`${s}…`).width > maxWidth) s = s.slice(0, -1);
    return `${s}…`;
  }
  async function drawCover(ctx, path, x, y, size, radius) {
    const c = coverSrc(path);
    const img = await load(c.src);
    ctx.save();
    round(ctx, x, y, size, size, radius);
    ctx.clip();
    ctx.fillStyle = c.logo ? '#ececef' : c.ground;
    ctx.fillRect(x, y, size, size);
    if (img) {
      if (c.logo) ctx.drawImage(img, x + size * 0.14, y + size * 0.14, size * 0.72, size * 0.72);
      else ctx.drawImage(img, x, y, size, size);
    }
    ctx.restore();
  }
  function brand(ctx, fg, sub) {
    write(ctx, 'Paddock', 80, 120, { size: 34, weight: 900, color: fg });
    write(ctx, `${D.year} Wrapped`, W - 80, 120, { size: 30, weight: 800, color: sub, align: 'right' });
    write(ctx, `made from my ${tools} sessions · ${range}`, W / 2, H - 70, { size: 26, weight: 700, color: sub, align: 'center', max: W - 120 });
  }
  function circles(ctx, x, y, rs, colors) {
    rs.forEach((r, i) => { ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fillStyle = colors[i]; ctx.fill(); });
  }

  // ------------------------------------------------------------------ cards

  async function numbers(ctx) {
    ctx.fillStyle = '#2fd36f';
    ctx.fillRect(0, 0, W, H);
    // Waves along the bottom.
    for (const [y, color] of [[1560, '#1fb35a'], [1660, '#129148']]) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      for (let x = 0; x <= W; x += 270) ctx.quadraticCurveTo(x + 135, y - 70, x + 270, y);
      ctx.lineTo(W, H); ctx.lineTo(0, H); ctx.closePath();
      ctx.fillStyle = color; ctx.fill();
    }
    const ink = '#04130a';
    brand(ctx, ink, 'rgba(4,19,10,.7)');
    write(ctx, 'My AIs and I went through', 80, 330, { size: 60, color: ink });
    write(ctx, tok(D.total), 70, 640, { size: 330, weight: 900, color: ink, track: -0.06, max: 940 });
    write(ctx, 'tokens', 80, 760, { size: 96, weight: 900, color: ink, track: -0.03 });
    write(ctx, `about ${D.warAndPeace.toLocaleString('en-GB')} copies of War and Peace`, 80, 850, { size: 44, weight: 700, color: ink, max: 920 });
    // Months.
    const months = D.months;
    const max = Math.max(1, ...months.map((m) => m.value));
    const colW = 920 / months.length;
    const barW = Math.min(72, colW - 12);
    months.forEach((m, i) => {
      const h = Math.max(8, (m.value / max) * 300);
      const x = 80 + i * colW + colW / 2 - barW / 2;
      round(ctx, x, 1300 - h, barW, h, [14, 14, 0, 0]);
      ctx.fillStyle = ink; ctx.fill();
      write(ctx, m.name, x + barW / 2, 1350, { size: 32, weight: 800, color: ink, align: 'center', max: colW });
      if (m.value) write(ctx, tok(m.value), x + barW / 2, 1280 - h, { size: 30, weight: 800, color: ink, align: 'center', max: colW });
    });
    // Three chips.
    const chips = [[`${D.daysUsed} days`, 'used'], [`${D.streak.len}-day`, 'streak'], [hour(D.peakHour), 'busiest hour']];
    chips.forEach(([v, l], i) => {
      const x = 80 + i * 314;
      round(ctx, x, 1420, 290, 150, 26);
      ctx.fillStyle = ink; ctx.fill();
      write(ctx, v, x + 26, 1500, { size: 52, weight: 900, color: '#fff', max: 240 });
      write(ctx, l, x + 26, 1545, { size: 28, weight: 700, color: '#bdf7d2' });
    });
  }

  async function projects(ctx) {
    ctx.fillStyle = '#121214';
    ctx.fillRect(0, 0, W, H);
    // A soft aurora behind the cards.
    const glow = ctx.createRadialGradient(W / 2, 760, 50, W / 2, 760, 820);
    glow.addColorStop(0, 'rgba(114,9,183,.55)');
    glow.addColorStop(1, 'rgba(18,18,20,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, W, H);
    brand(ctx, '#fff', 'rgba(255,255,255,.7)');
    write(ctx, 'My top projects', 80, 270, { size: 84, weight: 900, color: '#fff', track: -0.03 });
    // Number one, as a holographic trading card.
    const top = D.projects[0];
    const [cx, cy, cw, ch] = [170, 340, 740, 900];
    const holo = ctx.createLinearGradient(cx, cy, cx + cw, cy + ch);
    ['#ff6ad5', '#c774e8', '#ad8cff', '#8795e8', '#94d0ff', '#7af5c7', '#fff59d', '#ff6ad5'].forEach((c, i, a) => holo.addColorStop(i / (a.length - 1), c));
    round(ctx, cx, cy, cw, ch, 40);
    ctx.fillStyle = holo; ctx.fill();
    round(ctx, cx + 14, cy + 14, cw - 28, ch - 28, 30);
    ctx.fillStyle = '#17171c'; ctx.fill();
    await drawCover(ctx, top.path, cx + 60, cy + 60, cw - 120, 24);
    // Glare across the card.
    ctx.save();
    round(ctx, cx + 14, cy + 14, cw - 28, ch - 28, 30);
    ctx.clip();
    const glare = ctx.createLinearGradient(cx, cy, cx + cw, cy + ch * 0.6);
    glare.addColorStop(0.35, 'rgba(255,255,255,0)');
    glare.addColorStop(0.5, 'rgba(255,255,255,.16)');
    glare.addColorStop(0.62, 'rgba(255,255,255,0)');
    ctx.fillStyle = glare;
    ctx.fillRect(cx, cy, cw, ch);
    ctx.restore();
    circles(ctx, cx + 100, cy + 100, [44], ['#fff']);
    write(ctx, '1', cx + 100, cy + 118, { size: 52, weight: 900, color: '#121214', align: 'center' });
    ctx.font = `900 64px ${FONT}`;
    write(ctx, ellipsis(ctx, top.name, cw - 120), cx + 60, cy + ch - 150, { size: 64, weight: 900, color: '#fff', max: cw - 120, track: -0.02 });
    write(ctx, `${tok(top.tokens)} tokens · ${pct(D.topShare)} of my year`, cx + 60, cy + ch - 90, { size: 36, weight: 800, color: '#2fd36f', max: cw - 120 });
    write(ctx, `${top.sessions} sessions · ${top.prompts.toLocaleString('en-GB')} prompts`, cx + 60, cy + ch - 44, { size: 28, weight: 600, color: 'rgba(255,255,255,.75)' });
    // Numbers two to five, as small cards.
    const rest = D.projects.slice(1, 5);
    for (let i = 0; i < rest.length; i++) {
      const p = rest[i];
      const x = 80 + i * 237;
      const y = 1330;
      round(ctx, x, y, 214, 330, 22);
      ctx.fillStyle = '#1e1e24'; ctx.fill();
      await drawCover(ctx, p.path, x + 17, y + 17, 180, 14);
      write(ctx, String(i + 2), x + 17, y + 250, { size: 30, weight: 900, color: '#fff' });
      ctx.font = `800 26px ${FONT}`;
      write(ctx, ellipsis(ctx, p.name, 150), x + 50, y + 250, { size: 26, weight: 800, color: '#fff' });
      write(ctx, tok(p.tokens), x + 17, y + 300, { size: 28, weight: 800, color: '#2fd36f' });
    }
    write(ctx, `${D.projectCount} ${D.projectCount === 1 ? 'project' : 'projects'} this year`, W / 2, 1745, { size: 34, weight: 800, color: 'rgba(255,255,255,.85)', align: 'center' });
  }

  async function persona(ctx) {
    ctx.fillStyle = '#590d22';
    ctx.fillRect(0, 0, W, H);
    circles(ctx, W, 0, [600, 380], ['#7a1530', '#c9184a']);
    brand(ctx, '#fff', '#ffccd5');
    write(ctx, `My ${D.year} in AI`, 80, 300, { size: 44, weight: 800, color: '#ffccd5' });
    await drawCover(ctx, `persona:${D.persona.name}`, 80, 360, 400, 30);
    write(ctx, 'I’m', 80, 880, { size: 52, weight: 800, color: '#ff8fa3' });
    const words = D.persona.name.split(' ');
    write(ctx, words.slice(0, 2).join(' '), 76, 1000, { size: 128, weight: 900, color: '#fff', track: -0.04, max: 930 });
    write(ctx, words.slice(2).join(' '), 76, 1120, { size: 128, weight: 900, color: '#fff', track: -0.04, max: 930 });
    write(ctx, D.persona.line, 80, 1190, { size: 38, weight: 600, color: '#ffccd5', max: 920 });
    const stats = [[tok(D.total), 'tokens'], [String(D.daysUsed), 'days used'], [String(D.streak.len), 'day streak'], [hour(D.peakHour), 'busiest hour']];
    stats.forEach(([v, l], i) => {
      const x = 80 + (i % 2) * 470;
      const y = 1260 + Math.floor(i / 2) * 190;
      round(ctx, x, y, 450, 170, 26);
      ctx.fillStyle = 'rgba(0,0,0,.28)'; ctx.fill();
      write(ctx, v, x + 30, y + 92, { size: 72, weight: 900, color: '#fff', track: -0.02 });
      write(ctx, l, x + 30, y + 140, { size: 30, weight: 700, color: '#ffccd5' });
    });
    write(ctx, 'Top projects', 80, 1700, { size: 30, weight: 800, color: '#ff8fa3' });
    write(ctx, 'Top model', 560, 1700, { size: 30, weight: 800, color: '#ff8fa3' });
    ctx.font = `800 38px ${FONT}`;
    write(ctx, ellipsis(ctx, D.projects.slice(0, 2).map((p) => p.name).join(', '), 440), 80, 1752, { size: 38, weight: 800, color: '#fff' });
    if (D.models[0]) write(ctx, `${D.models[0].name} · ${pct(D.models[0].share)}`, 560, 1752, { size: 38, weight: 800, color: '#fff', max: 440 });
  }

  const CARDS = [
    { id: 'numbers', name: 'My numbers', draw: numbers },
    { id: 'projects', name: 'My top projects', draw: projects },
    { id: 'persona', name: 'My persona', draw: persona },
  ];
  const drawn = new Map();
  function render(id) {
    if (!drawn.has(id)) {
      drawn.set(id, (async () => {
        const canvas = document.createElement('canvas');
        canvas.width = W; canvas.height = H;
        await CARDS.find((c) => c.id === id).draw(canvas.getContext('2d'));
        return canvas;
      })());
    }
    return drawn.get(id);
  }
  const blobOf = (canvas) => new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  const previews = new Map();
  async function preview(id) {
    if (!previews.has(id)) previews.set(id, URL.createObjectURL(await blobOf(await render(id))));
    return previews.get(id);
  }

  // ------------------------------------------------------------------- the sheet

  let picked = 'persona';
  let opener = null;
  const sheet = document.querySelector('#share');
  async function open(id = picked) {
    picked = id;
    if (sheet.hidden) opener = document.activeElement;
    sheet.hidden = false;
    const list = sheet.querySelector('.share-cards');
    const buttons = [];
    for (const card of CARDS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `share-card${card.id === picked ? ' is-picked' : ''}`;
      b.setAttribute('aria-pressed', String(card.id === picked));
      const img = new Image();
      img.src = await preview(card.id);
      img.alt = '';
      const label = document.createElement('span');
      label.textContent = card.name;
      b.append(img, label);
      b.addEventListener('click', () => open(card.id));
      buttons.push(b);
    }
    list.replaceChildren(...buttons);
    sheet.querySelector('.share-note').textContent = '';
    const canShare = navigator.canShare && navigator.canShare({ files: [new File([new Blob()], 'x.png', { type: 'image/png' })] });
    sheet.querySelector('[data-share="native"]').hidden = !canShare;
    sheet.querySelector('[data-share="download"]').focus();
    window.Sound.chime();
  }
  function close() {
    if (sheet.hidden) return;
    sheet.hidden = true;
    if (opener && opener.isConnected) opener.focus();
  }
  async function act(kind) {
    const canvas = await render(picked);
    const blob = await blobOf(canvas);
    const name = `paddock-${D.year}-wrapped-${picked}.png`;
    const note = sheet.querySelector('.share-note');
    try {
      if (kind === 'download') {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = name;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 10000);
        note.textContent = `Saved ${name}.`;
      } else if (kind === 'copy') {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
        note.textContent = 'Copied. Paste it into a post or a chat.';
      } else if (kind === 'native') {
        await navigator.share({ files: [new File([blob], name, { type: 'image/png' })], title: `My ${D.year} Wrapped` });
      }
    } catch (err) {
      if (err && err.name === 'AbortError') return;
      note.textContent = kind === 'copy' ? 'This browser would not copy an image here; use Save image.' : `Could not share it: ${err.message || err}`;
    }
  }
  return { open, close, act, isOpen: () => !sheet.hidden };
};
