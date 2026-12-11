// Draws each person's link preview, dist/u/<login>/card.jpg, with the site's own 3D card code:
// headless Chrome opens the built site's /card-render/ page, which draws one card at a time.
// The people come from .cards/index.json (scripts/fetch-index.mjs). The render page is then
// removed from dist/, since it's only for this.
//
// Chrome: CHROME_PATH, or where Google Chrome or Chromium usually is. WebGL runs in software
// (SwiftShader), the same on a laptop as on GitHub's runners.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, resolve, sep } from "node:path";

const DIST = resolve("dist");
const LOGIN = /^[A-Za-z0-9-]{1,39}$/;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fail = (why) => {
  console.error(`render-cards: ${why}`);
  process.exit(1);
};

const index = JSON.parse(readFileSync(".cards/index.json", "utf8"));
const people = index.leaderboard.filter((p) => LOGIN.test(p.login) && existsSync(join(DIST, "u", p.login.toLowerCase(), "index.html")));
const renderPage = join(DIST, "card-render");

if (!people.length) {
  console.log("No one to draw a card for.");
  rmSync(renderPage, { recursive: true, force: true });
  process.exit(0);
}

// The built site, served on this machine only.
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".json": "application/json" };
const server = createServer((req, res) => {
  let path = decodeURIComponent(new URL(req.url, "http://site").pathname);
  if (path.endsWith("/")) path += "index.html";
  const file = resolve(DIST, `.${path}`);
  if (!file.startsWith(DIST + sep) || !existsSync(file) || !statSync(file).isFile()) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, { "content-type": TYPES[extname(file)] || "application/octet-stream" }).end(readFileSync(file));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const site = `http://127.0.0.1:${server.address().port}`;

const CHROME = [
  process.env.CHROME_PATH,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
].find((p) => p && existsSync(p));
if (!CHROME) fail("no Chrome found; set CHROME_PATH");

// Chrome, started with its own throwaway profile. A fresh runner can take a while to start it the
// first time, so it gets 45 s and a second go; if it still won't, the error says what Chrome said.
const flags = ["--headless=new", "--remote-debugging-port=0", "--no-first-run", "--no-default-browser-check", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"];
// GitHub's Ubuntu runners don't allow Chrome's sandbox; it only ever opens this site here.
if (process.env.CI && process.platform === "linux") flags.push("--no-sandbox");

const forget = (dir) => {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {}
};

async function startChrome() {
  const profile = mkdtempSync(join(tmpdir(), "paddock-cards-"));
  const chrome = spawn(CHROME, [...flags, `--user-data-dir=${profile}`, "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  let said = "";
  chrome.stderr.on("data", (d) => (said = (said + d).slice(-3000)));
  let ended = null;
  const exited = new Promise((r) => chrome.once("exit", (code, signal) => r((ended = signal || `code ${code}`))));
  chrome.once("error", (e) => (ended = e.message));
  for (let i = 0; i < 450 && ended === null; i++) {
    await sleep(100);
    try {
      const port = Number(readFileSync(join(profile, "DevToolsActivePort"), "utf8").split("\n")[0]);
      if (port) return { chrome, profile, port, exited };
    } catch {}
  }
  chrome.kill();
  await Promise.race([exited, sleep(5000)]);
  forget(profile);
  const last = said.trim().split("\n").slice(-6).join("\n    ");
  throw new Error(`Chrome didn't start (${ended === null ? "no answer in 45 s" : `it stopped: ${ended}`}). It said:\n    ${last || "nothing"}`);
}

let browser = null;
let ws;
const done = async (code) => {
  try {
    ws?.close();
  } catch {}
  server.close();
  if (browser) {
    browser.chrome.kill();
    // Chrome's profile goes once Chrome has let go of it; a leftover temp folder isn't a failure.
    await Promise.race([browser.exited, sleep(5000)]);
    forget(browser.profile);
  }
  rmSync(renderPage, { recursive: true, force: true });
  process.exit(code);
};

try {
  try {
    browser = await startChrome();
  } catch (e) {
    console.error(`render-cards: ${e.message}\nTrying once more.`);
    browser = await startChrome();
  }
  const { port } = browser;
  const page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === "page");
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, j) => {
    ws.addEventListener("open", r);
    ws.addEventListener("error", () => j(new Error("couldn't reach Chrome")));
  });
  let id = 0;
  const pending = new Map();
  ws.addEventListener("message", (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) {
      pending.get(m.id)(m);
      pending.delete(m.id);
    }
  });
  const send = (method, params = {}) =>
    new Promise((r) => {
      const n = ++id;
      pending.set(n, r);
      ws.send(JSON.stringify({ id: n, method, params }));
    });
  const run = async (expression, seconds = 60) => {
    const answer = await Promise.race([
      send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }),
      sleep(seconds * 1000).then(() => ({ timedOut: true })),
    ]);
    if (answer.timedOut) throw new Error(`no answer in ${seconds} s`);
    const thrown = answer.result?.exceptionDetails;
    if (thrown) throw new Error(thrown.exception?.description || thrown.text);
    return answer.result?.result?.value;
  };

  await send("Page.navigate", { url: `${site}/card-render/` });
  let ready = false;
  for (let i = 0; i < 100 && !ready; i++) {
    await sleep(200);
    ready = (await run("document.documentElement.dataset.ready === 'yes'", 10).catch(() => false)) === true;
  }
  if (!ready) throw new Error("the render page didn't load");

  for (const p of people) {
    const job = {
      login: p.login,
      place: p.place,
      by: "tokens",
      people: index.people,
      year: index.year,
      values: { tokens: p.tokens, days: p.days, streak: p.streak, claudeCommits: p.claudeCommits },
    };
    const base64 = await run(`window.renderCard(${JSON.stringify(job)})`);
    const out = join(DIST, "u", p.login.toLowerCase(), "card.jpg");
    writeFileSync(out, Buffer.from(base64, "base64"));
    console.log(`  @${p.login}: #${p.place}, ${Math.round(statSync(out).size / 1024)} KB`);
  }
  console.log(`Drew ${people.length} card${people.length === 1 ? "" : "s"}.`);
  await done(0);
} catch (e) {
  console.error(`render-cards: ${e.message}`);
  await done(1);
}
