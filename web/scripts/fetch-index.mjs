// Takes this year's leaderboard once, for the personal link pages (src/pages/u/[login].astro) and
// their cards (scripts/render-cards.mjs), so both show the same numbers. Written to
// .cards/index.json. If the index server can't be reached, the build stops here rather than
// publish a site without those pages; the one already live stays up.
//
// PADDOCK_INDEX points it at another index server (a stand-in, for testing).
import { mkdirSync, writeFileSync } from "node:fs";

const base = process.env.PADDOCK_INDEX || "https://api.paddockcli.com";
const year = new Date().getUTCFullYear();
const url = `${base}/v1/index?year=${year}&by=tokens&limit=100`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let failure;
for (let tried = 1; tried <= 3; tried++) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error(`it answered ${response.status}`);
    const index = await response.json();
    if (!Array.isArray(index.leaderboard)) throw new Error("its answer has no leaderboard");
    mkdirSync(".cards", { recursive: true });
    writeFileSync(".cards/index.json", JSON.stringify(index));
    console.log(`The ${year} leaderboard: ${index.leaderboard.length} shown, of ${index.people} who joined.`);
    process.exit(0);
  } catch (e) {
    failure = e;
    if (tried < 3) await sleep(4000 * tried);
  }
}
console.error(`Couldn't take the leaderboard from ${url}: ${failure?.message}`);
process.exit(1);
