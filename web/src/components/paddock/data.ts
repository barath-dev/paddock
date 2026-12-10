import type { ComponentType } from "react";
import { RiCalendarLine, RiFireLine, RiFlashlightLine, RiGitCommitLine } from "@remixicon/react";

/**
 * The leaderboard's data: the index's answer (index/ in the repository, GET /v1/index), how
 * each measure reads, and made-up people for trying the page where the index can't be reached
 * (on this computer, or with ?sample).
 */

export type Measure = "tokens" | "days" | "streak" | "claudeCommits";

export type Person = {
  place: number;
  login: string;
  tokens: number;
  days: number;
  streak: number;
  claudeCommits: number;
  topModel: string;
};

export type Index = {
  year: number;
  by: Measure;
  people: number;
  middle: Record<Measure, number>;
  leaderboard: Person[];
};

type IconComponent = ComponentType<{ className?: string; "aria-hidden"?: boolean | "true" | "false" }>;

export const int = (n: number) => Number(n || 0).toLocaleString("en-GB");
export const tok = (n: number) =>
  n >= 1e9 ? `${(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `${Math.round(n / 1e6)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : String(n);

/** "claude-opus-5-5" reads "Opus 5.5"; "gpt-5.5-codex" reads "GPT-5.5 codex". */
export function model(id: string) {
  const m = String(id).match(/^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/);
  if (m) return `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] ? `.${m[3]}` : ""}`;
  return /^gpt-/i.test(id) ? String(id).replace(/^gpt-(\d+(?:\.\d+)?)-?/i, "GPT-$1 ").trim() : String(id || "–");
}

export const ORDER: Measure[] = ["tokens", "days", "streak", "claudeCommits"];

export const MEASURES: Record<
  Measure,
  {
    /** The tab or column. */
    label: string;
    /** On a phone. */
    short: string;
    /** In a sentence: "ranked by …". */
    name: string;
    icon: IconComponent;
    cell: (n: number) => string;
    big: (n: number) => string;
    unit: (n: number) => string;
  }
> = {
  tokens: { label: "Tokens", short: "Tokens", name: "tokens", icon: RiFlashlightLine, cell: tok, big: tok, unit: () => "tokens" },
  days: { label: "Days used", short: "Days", name: "days used", icon: RiCalendarLine, cell: int, big: int, unit: (n) => (n === 1 ? "day used" : "days used") },
  streak: {
    label: "Longest streak",
    short: "Streak",
    name: "longest streak",
    icon: RiFireLine,
    cell: (n) => `${int(n)} days`,
    big: int,
    unit: (n) => (n === 1 ? "day in a row" : "days in a row"),
  },
  claudeCommits: {
    label: "Commits with Claude",
    short: "Commits",
    name: "commits with Claude",
    icon: RiGitCommitLine,
    cell: int,
    big: int,
    unit: (n) => (n === 1 ? "commit with Claude" : "commits with Claude"),
  },
};

/** Ranked by one measure, ties broken by tokens and then by name, as the index does. */
export function rank(people: Omit<Person, "place">[], by: Measure): Person[] {
  return [...people]
    .sort((a, b) => b[by] - a[by] || b.tokens - a.tokens || a.login.localeCompare(b.login))
    .map((p, i) => ({ ...p, place: i + 1 }));
}

// ------------------------------------------------------------------ made-up people

/** Made-up names, so no real person's picture or numbers appear in a sample. */
const NAMES = [
  "tidewater-dev", "quill-and-loop", "nightshift-coder", "kestrel-builds", "mapleforge", "aurora-lab",
  "sandbox-sam", "orbitfold", "lintwhisperer", "cobalt-river", "paper-plane-io", "fernweh-code",
  "bytegarden", "slowburn-dev", "tinyhammer", "glasshouse-ai", "northwind-ops", "zeroday-zen",
  "harbor-lights", "pixel-pilgrim", "driftwood-dev", "lumen-labs", "quietkeys",
];
const MODELS = ["claude-opus-5-5", "claude-sonnet-5-5", "claude-fable-5-2", "gpt-5.5-codex", "claude-opus-4-7"];

function seeded(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SAMPLE_PEOPLE: Omit<Person, "place">[] = (() => {
  const random = seeded(7);
  const people = NAMES.map((login, i) => ({
    login,
    tokens: Math.round((6.1e9 / (1 + i * 0.42)) * (0.8 + random() * 0.4)),
    days: 40 + Math.round(random() * 290),
    streak: 3 + Math.round(random() * 117),
    claudeCommits: Math.round(random() * 1400),
    topModel: MODELS[Math.floor(random() * MODELS.length)],
  }));
  // The one real row: the person the sample links name with ?you=, with their own numbers.
  people.push({ login: "barath-dev", tokens: 4372836391, days: 41, streak: 18, claudeCommits: 788, topModel: "claude-opus-5-5" });
  return people;
})();

export function sampleIndex(by: Measure, year: number): Index {
  return {
    year,
    by,
    people: 1204,
    middle: { tokens: 182_400_000, days: 64, streak: 9, claudeCommits: 41 },
    leaderboard: rank(SAMPLE_PEOPLE, by),
  };
}

/** Everyone's numbers, so a page can rank by any measure without asking again. */
export const samplePeople = () => SAMPLE_PEOPLE;
