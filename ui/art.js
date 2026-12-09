'use strict';

// The covers made from a project folder's name: one of eight compositions in one of twelve
// palettes, the same every time. The Player layout and Wrapped both use them.
window.PaddockArt = (() => {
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

  return { artOf };
})();
