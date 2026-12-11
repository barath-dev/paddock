import { int, MEASURES, ORDER, tok, type Measure } from "./data";
import { peopleCount, topShare, upperHalf } from "./use-index";

/**
 * A card of your place on the leaderboard. `drawFace` draws the face of the 3D card
 * (card-3d.ts): your rank on a band in your medal's colour, the share of everyone you're in,
 * and your four numbers. `renderCard` draws the flat podium card, square (1080×1080) or story
 * (1080×1920), for browsers without WebGL.
 *
 * Canvas can't read the site's CSS tokens, so their values are here: keep them in step with
 * styles/site.css and BoardUI's theme.css.
 */

export type Layout = "square" | "story";
/** What can be exported: the two sizes to share, and "link", the preview a personal link shows
 * (paddockcli.com/u/<login>/), 1200×630 as LinkedIn, WhatsApp and the rest expect. */
export type Picture = Layout | "link";

export type CardData = {
  login: string;
  /** GitHub's picture, or null for the first letter instead. */
  avatar: HTMLImageElement | null;
  place: number;
  by: Measure;
  people: number;
  year: number;
  values: Record<Measure, number>;
};

export const SIZES: Record<Picture, { w: number; h: number }> = { square: { w: 1080, h: 1080 }, story: { w: 1080, h: 1920 }, link: { w: 1200, h: 630 } };

const INK = "#0a0a0a";
const MUTED = "#525252";
const FAINT = "#737373";
const TILE = "#f5f5f5";
const LINE = "#e5e5e5";
const TEAL = "#0d9488";
const TEAL_DEEP = "#0f766e";
const TEAL_TINT = "rgba(20, 184, 166, 0.12)";
const STEPS = {
  1: { fill: "#fef08a", ink: "#854d0e" },
  2: { fill: "#e5e5e5", ink: "#404040" },
  3: { fill: "#fed7aa", ink: "#9a3412" },
  other: { fill: TEAL, ink: "#ffffff" },
};
const DISPLAY = '"Archivo", "Inter Variable", system-ui, sans-serif';
const TEXT = '"Inter Variable", system-ui, sans-serif';

/** The fonts the card is set in, loaded before drawing so the canvas doesn't fall back. */
export async function fontsReady() {
  try {
    await Promise.all([
      document.fonts.load(`800 120px ${DISPLAY}`),
      document.fonts.load(`700 40px ${DISPLAY}`),
      document.fonts.load(`600 40px ${TEXT}`),
      document.fonts.load(`400 40px ${TEXT}`),
    ]);
  } catch {
    // The system face it is.
  }
}

const avatars = new Map<string, Promise<HTMLImageElement | null>>();

/** GitHub's picture, null when it can't be had. avatars.githubusercontent.com serves it to any
 * page (access-control-allow-origin: *), so it can be drawn and the card still saved; the
 * github.com/<login>.png address can't be used here, as its redirect carries no such header. */
export function loadAvatar(login: string): Promise<HTMLImageElement | null> {
  let loading = avatars.get(login);
  if (!loading) {
    loading = new Promise((resolve) => {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.decoding = "async";
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = `https://avatars.githubusercontent.com/${encodeURIComponent(login)}?size=320`;
    });
    avatars.set(login, loading);
  }
  return loading;
}

type Text = { size: number; weight?: number; family?: string; color?: string; align?: CanvasTextAlign; max?: number; track?: number };

/** Text that shrinks to fit `max`, then ends in an ellipsis if it still doesn't. */
export function write(ctx: CanvasRenderingContext2D, s: string, x: number, y: number, t: Text) {
  const { size, weight = 400, family = TEXT, color = INK, align = "left", max, track = 0 } = t;
  ctx.textAlign = align;
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = color;
  (ctx as CanvasRenderingContext2D & { letterSpacing?: string }).letterSpacing = `${track}px`;
  let px = size;
  const floor = Math.max(12, Math.round(size * 0.6));
  ctx.font = `${weight} ${px}px ${family}`;
  while (max && ctx.measureText(s).width > max && px > floor) {
    px -= 2;
    ctx.font = `${weight} ${px}px ${family}`;
  }
  let out = s;
  if (max && ctx.measureText(out).width > max) {
    while (out.length > 1 && ctx.measureText(`${out}…`).width > max) out = out.slice(0, -1);
    out = `${out}…`;
  }
  ctx.fillText(out, x, y);
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number | number[], fill: string) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fillStyle = fill;
  ctx.fill();
}

/** The Paddock mark: the navy tile with the three account colours, as in the header. */
export function mark(ctx: CanvasRenderingContext2D, x: number, y: number, size: number) {
  const k = size / 32;
  roundRect(ctx, x, y, size, size, 7 * k, "#16202b");
  [
    [7, "#16a394"],
    [14, "#8a63e6"],
    [21, "#e0812b"],
  ].forEach(([bx, fill]) => roundRect(ctx, x + (bx as number) * k, y + 8 * k, 4 * k, 16 * k, 2 * k, fill as string));
}

/** Your picture in a teal ring, or your first letter. */
function portrait(ctx: CanvasRenderingContext2D, card: CardData, cx: number, cy: number, d: number) {
  const r = d / 2;
  ctx.beginPath();
  ctx.arc(cx, cy, r + 14, 0, Math.PI * 2);
  ctx.fillStyle = "#ffffff";
  ctx.fill();
  ctx.lineWidth = 8;
  ctx.strokeStyle = TEAL;
  ctx.beginPath();
  ctx.arc(cx, cy, r + 10, 0, Math.PI * 2);
  ctx.stroke();
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.clip();
  if (card.avatar) {
    const { naturalWidth: w, naturalHeight: h } = card.avatar;
    const s = Math.max(d / w, d / h);
    ctx.drawImage(card.avatar, cx - (w * s) / 2, cy - (h * s) / 2, w * s, h * s);
  } else {
    ctx.fillStyle = "#ccfbf1";
    ctx.fillRect(cx - r, cy - r, d, d);
    write(ctx, card.login.slice(0, 1).toUpperCase(), cx, cy + d * 0.17, { size: Math.round(d * 0.48), weight: 800, family: DISPLAY, color: TEAL_DEEP, align: "center" });
  }
  ctx.restore();
}

/** The podium: you on the middle step with your rank, two shorter steps either side. */
function podium(ctx: CanvasRenderingContext2D, card: CardData, cx: number, floor: number, w: number, h: number) {
  const side = w * 0.76;
  const gap = 16;
  roundRect(ctx, cx - w / 2 - gap - side, floor - h * 0.6, side, h * 0.6, [24, 24, 0, 0], TILE);
  roundRect(ctx, cx + w / 2 + gap, floor - h * 0.45, side, h * 0.45, [24, 24, 0, 0], TILE);
  const step = STEPS[card.place as 1 | 2 | 3] ?? STEPS.other;
  roundRect(ctx, cx - w / 2, floor - h, w, h, [28, 28, 0, 0], step.fill);
  write(ctx, `#${int(card.place)}`, cx, floor - h + h * 0.62, { size: Math.round(h * 0.6), weight: 800, family: DISPLAY, color: step.ink, align: "center", max: w - 40, track: -2 });
  ctx.fillStyle = LINE;
  ctx.fillRect(cx - w / 2 - gap - side - 40, floor, w + 2 * (gap + side + 40), 3);
}

/** "Top 4% by tokens" and "of 1,204 people on the global AI leaderboard", or the first one's. */
export function standing(card: CardData) {
  if (card.people <= 1) return { head: "The first one on the leaderboard", sub: `The global AI leaderboard for Claude Code and Codex, ${card.year}` };
  if (!upperHalf(card.place, card.people))
    return { head: `#${int(card.place)} of ${peopleCount(card.people)} by ${MEASURES[card.by].name}`, sub: `The global AI leaderboard for Claude Code and Codex, ${card.year}` };
  return { head: `Top ${topShare(card.place, card.people)}% by ${MEASURES[card.by].name}`, sub: `of ${peopleCount(card.people)} on the global AI leaderboard` };
}

const LABELS: Record<Measure, string> = { tokens: "tokens", days: "days used", streak: "day streak", claudeCommits: "Claude commits" };
const VALUE: Record<Measure, (n: number) => string> = { tokens: tok, days: int, streak: int, claudeCommits: int };

function tiles(ctx: CanvasRenderingContext2D, card: CardData, x: number, y: number, w: number, cols: number, tileH: number, gap: number, valueSize: number, labelSize: number) {
  const tileW = (w - gap * (cols - 1)) / cols;
  ORDER.forEach((m, i) => {
    const tx = x + (i % cols) * (tileW + gap);
    const ty = y + Math.floor(i / cols) * (tileH + gap);
    const on = m === card.by;
    roundRect(ctx, tx, ty, tileW, tileH, 24, on ? TEAL_TINT : TILE);
    const pad = Math.round(tileW * 0.1);
    write(ctx, VALUE[m](card.values[m]), tx + pad, ty + tileH * 0.52, { size: valueSize, weight: 800, family: DISPLAY, color: on ? TEAL_DEEP : INK, max: tileW - 2 * pad, track: -1 });
    write(ctx, LABELS[m], tx + pad, ty + tileH * 0.8, { size: labelSize, weight: 500, color: on ? TEAL_DEEP : FAINT, max: tileW - 2 * pad });
  });
}

export function drawCard(ctx: CanvasRenderingContext2D, layout: Layout, card: CardData) {
  const { w: W, h: H } = SIZES[layout];
  const story = layout === "story";
  const M = story ? 80 : 72;
  const { head, sub } = standing(card);

  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, W, H);
  // A soft teal light behind the podium.
  const glowY = story ? 760 : 430;
  const glow = ctx.createRadialGradient(W / 2, glowY, 0, W / 2, glowY, story ? 560 : 440);
  glow.addColorStop(0, "rgba(20, 184, 166, 0.14)");
  glow.addColorStop(1, "rgba(20, 184, 166, 0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);

  // Top row: the mark and Paddock; the year on the right.
  const markSize = story ? 64 : 56;
  const top = story ? 96 : 64;
  mark(ctx, M, top, markSize);
  write(ctx, "Paddock", M + markSize + 18, top + markSize * 0.74, { size: story ? 46 : 40, weight: 700, family: DISPLAY, track: -0.5 });
  write(ctx, `${card.year} leaderboard`, W - M, top + markSize * 0.72, { size: story ? 34 : 30, weight: 500, color: FAINT, align: "right" });

  if (story) {
    write(ctx, "My place on the", M, 300, { size: 76, weight: 800, family: DISPLAY, track: -2, max: W - 2 * M });
    write(ctx, "global AI leaderboard", M, 384, { size: 76, weight: 800, family: DISPLAY, track: -2, max: W - 2 * M });
  }

  // You, on the podium.
  const d = story ? 260 : 196;
  const cy = story ? 630 : 300;
  portrait(ctx, card, W / 2, cy, d);
  write(ctx, `@${card.login}`, W / 2, cy + d / 2 + (story ? 84 : 66), { size: story ? 46 : 38, weight: 600, align: "center", max: W - 2 * M - 80 });
  podium(ctx, card, W / 2, story ? 1170 : 700, story ? 380 : 300, story ? 260 : 200);

  // Where that puts you.
  write(ctx, head, W / 2, story ? 1292 : 790, { size: story ? 84 : 64, weight: 800, family: DISPLAY, align: "center", max: W - 2 * M, track: -1.5 });
  write(ctx, sub, W / 2, story ? 1356 : 842, { size: story ? 40 : 32, color: MUTED, align: "center", max: W - 2 * M });

  // Your four numbers.
  if (story) tiles(ctx, card, M, 1430, W - 2 * M, 2, 160, 20, 66, 30);
  else tiles(ctx, card, M, 888, W - 2 * M, 4, 112, 16, 44, 22);

  // Where to find it.
  const foot = story ? 1850 : 1036;
  write(ctx, "paddockcli.com/leaderboard", M, foot, { size: story ? 32 : 26, weight: 600, color: TEAL });
  write(ctx, "Join from Paddock", W - M, foot, { size: story ? 30 : 24, weight: 500, color: FAINT, align: "right" });
}

// ------------------------------------------------------------------ the 3D card's face

/** The face of the 3D card, portrait 5:7. */
export const FACE = { w: 1000, h: 1400 };

/**
 * The face: the mark and the year; your picture and name; your rank and how high that is on a
 * band in your medal's colour; how many people; your four numbers; where to find it.
 */
export function drawFace(ctx: CanvasRenderingContext2D, card: CardData) {
  const { w: W, h: H } = FACE;
  const M = 70;
  const alone = card.people <= 1;
  const step = STEPS[card.place as 1 | 2 | 3] ?? STEPS.other;

  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, W, H);
  const glow = ctx.createRadialGradient(W / 2, 380, 0, W / 2, 380, 520);
  glow.addColorStop(0, "rgba(20, 184, 166, 0.13)");
  glow.addColorStop(1, "rgba(20, 184, 166, 0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);

  mark(ctx, M, 62, 60);
  write(ctx, "Paddock", M + 78, 62 + 45, { size: 44, weight: 700, family: DISPLAY, track: -0.5 });
  write(ctx, `${card.year} leaderboard`, W - M, 62 + 43, { size: 32, weight: 500, color: FAINT, align: "right" });

  portrait(ctx, card, W / 2, 360, 230);
  write(ctx, `@${card.login}`, W / 2, 568, { size: 46, weight: 600, align: "center", max: W - 2 * M - 40 });

  // The band: your rank, and how high that is.
  const bandY = 622;
  const bandH = 252;
  roundRect(ctx, M, bandY, W - 2 * M, bandH, 36, step.fill);
  write(ctx, `#${int(card.place)}`, M + 44, bandY + bandH * 0.71, { size: 168, weight: 800, family: DISPLAY, color: step.ink, max: 430, track: -4 });
  const right = W - M - 44;
  if (alone) {
    write(ctx, "The first one", right, bandY + 118, { size: 56, weight: 800, family: DISPLAY, color: step.ink, align: "right", max: 380, track: -1 });
    write(ctx, "on the leaderboard", right, bandY + 172, { size: 32, weight: 500, color: step.ink, align: "right", max: 380 });
  } else {
    const upper = upperHalf(card.place, card.people);
    write(ctx, upper ? `Top ${topShare(card.place, card.people)}%` : `of ${int(card.people)}`, right, bandY + 128, { size: 76, weight: 800, family: DISPLAY, color: step.ink, align: "right", max: 380, track: -1.5 });
    write(ctx, `by ${MEASURES[card.by].name}`, right, bandY + 182, { size: 34, weight: 500, color: step.ink, align: "right", max: 380 });
  }
  const plain = alone || !upperHalf(card.place, card.people);
  write(ctx, plain ? `The global AI leaderboard for Claude Code and Codex, ${card.year}` : `of ${peopleCount(card.people)} on the global AI leaderboard`, W / 2, 948, {
    size: 32,
    color: MUTED,
    align: "center",
    max: W - 2 * M,
  });

  tiles(ctx, card, M, 996, W - 2 * M, 2, 138, 18, 56, 28);

  write(ctx, "paddockcli.com/leaderboard", M, H - 52, { size: 32, weight: 600, color: TEAL });
  write(ctx, "Join from Paddock", W - M, H - 52, { size: 30, weight: 500, color: FAINT, align: "right" });
}

/** The face as a canvas, ready to become the 3D card's texture: drawn at `scale` times its size,
 * so the card shrinks it on screen rather than stretching it, and its text stays sharp. */
export async function faceCanvas(card: CardData, scale = 2): Promise<HTMLCanvasElement> {
  await fontsReady();
  const canvas = document.createElement("canvas");
  canvas.width = FACE.w * scale;
  canvas.height = FACE.h * scale;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("This browser can’t draw the card.");
  ctx.scale(scale, scale);
  drawFace(ctx, card);
  return canvas;
}

/** The story picture's heading, above the 3D card. */
export function storyHeading(ctx: CanvasRenderingContext2D, w: number) {
  write(ctx, "My place on the", 80, 250, { size: 76, weight: 800, family: DISPLAY, track: -2, max: w - 160 });
  write(ctx, "global AI leaderboard", 80, 336, { size: 76, weight: 800, family: DISPLAY, track: -2, max: w - 160 });
}

/** The link preview's words, left of the card: the story's heading, both lines the same size. */
export function linkHeading(ctx: CanvasRenderingContext2D) {
  const lines = ["My place on the", "global AI leaderboard"];
  const room = 560;
  let size = 54;
  (ctx as CanvasRenderingContext2D & { letterSpacing?: string }).letterSpacing = "-1.5px";
  for (; size > 36; size -= 2) {
    ctx.font = `800 ${size}px ${DISPLAY}`;
    if (Math.max(...lines.map((l) => ctx.measureText(l).width)) <= room) break;
  }
  const top = 315 - size * 0.62;
  lines.forEach((l, i) => write(ctx, l, 72, top + i * size * 1.16, { size, weight: 800, family: DISPLAY, track: -1.5 }));
  write(ctx, "Claude Code and Codex, ranked", 72, top + size * 1.16 + 56, { size: 26, weight: 500, color: MUTED, max: room });
}

/** The flat card as a PNG, where there's no WebGL for the 3D one. */
export async function renderCard(layout: Layout, card: CardData): Promise<Blob> {
  await fontsReady();
  const { w, h } = SIZES[layout];
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("This browser can’t draw the card.");
  drawCard(ctx, layout, card);
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("The card couldn’t be drawn."))), "image/png"),
  );
}
