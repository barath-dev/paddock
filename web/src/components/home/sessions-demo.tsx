"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { RiCheckLine, RiNotification3Line, RiNotificationOffLine, RiPauseLine, RiPlayLine } from "@remixicon/react";
import { Chip } from "@/components/base/badges/chip";
import { Button } from "@/components/base/buttons/button";
import { IconButton } from "@/components/base/buttons/icon-button";
import { cx } from "@/utils/cx";

/**
 * Made-up sessions that change on their own the way real ones do: one finishes, another stops
 * to ask something and moves to the top. Answer, close and resume them; turn on Alerts to hear
 * when one starts waiting. It only moves while it's on screen.
 */
type State = "needs" | "working" | "done" | "closed";
type Account = "work" | "personal" | "client";
type Session = { id: string; name: string; project: string; account: Account; state: State; ask?: string; at: number };

const ASKS = [
  "Wants to run npm install",
  "Asks: keep the old endpoint?",
  "Wants to edit 4 files",
  "Asks which test runner to use",
  "Wants to push to main",
  "Wants to delete the build folder",
];
const RANK: Record<Exclude<State, "closed">, number> = { needs: 0, working: 1, done: 2 };
const SWATCH: Record<Account, string> = { work: "bg-account-work", personal: "bg-account-personal", client: "bg-account-client" };

function start(): Session[] {
  const now = Date.now();
  return [
    { id: "a", name: "Fix the flaky login test", project: "web-app", account: "work", state: "working", at: now },
    { id: "b", name: "Add rate limits to the API", project: "payments-api", account: "client", state: "needs", ask: "Wants to run the migration", at: now - 60000 },
    { id: "c", name: "Write the release notes", project: "paddock", account: "personal", state: "working", at: now - 2000 },
    { id: "d", name: "Refactor the settings page", project: "web-app", account: "work", state: "done", at: now },
    { id: "e", name: "Upgrade to React 19", project: "dashboard", account: "client", state: "working", at: now - 5000 },
    { id: "f", name: "Draft the onboarding email", project: "newsletter", account: "personal", state: "closed", at: now },
  ];
}

/** Each state has its word as well as its colour. */
function StateChip({ state }: { state: Exclude<State, "closed"> }) {
  if (state === "needs")
    return (
      <Chip variant="caption" color="orange" className="gap-1.5">
        <span className="size-1.5 animate-pulse rounded-full bg-current" aria-hidden />
        Needs you
      </Chip>
    );
  if (state === "working")
    return (
      <Chip variant="caption" color="cyan" className="gap-1.5">
        <span className="flex h-2.5 items-end gap-px" aria-hidden>
          <i className="h-[60%] w-0.5 origin-bottom animate-[eq_0.9s_ease-in-out_infinite] rounded-full bg-current motion-reduce:animate-none" />
          <i className="h-full w-0.5 origin-bottom animate-[eq_0.9s_ease-in-out_0.3s_infinite] rounded-full bg-current motion-reduce:animate-none" />
          <i className="h-[40%] w-0.5 origin-bottom animate-[eq_0.9s_ease-in-out_0.6s_infinite] rounded-full bg-current motion-reduce:animate-none" />
        </span>
        Working
      </Chip>
    );
  return (
    <Chip variant="caption" color="lime" className="gap-1">
      <RiCheckLine className="size-3.5" aria-hidden />
      Done
    </Chip>
  );
}

export { StateChip };

export default function SessionsDemo() {
  const [sessions, setSessions] = useState<Session[]>(start);
  const [alerts, setAlerts] = useState(false);
  const [paused, setPaused] = useState(false);
  const [toast, setToast] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const seen = useRef(false);
  const audio = useRef<AudioContext | null>(null);
  const toastTimer = useRef(0);
  const tops = useRef(new Map<string, number>());
  const focusAfter = useRef<string | null>(null);
  const live = useRef({ alerts, paused });
  live.current = { alerts, paused };
  const current = useRef(sessions);
  current.current = sessions;

  const say = useCallback((text: string) => {
    setToast(text);
    clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(""), 2800);
  }, []);

  // A soft two-note chime, once Alerts is on (turned on by a click, so sound may play).
  const chime = useCallback(() => {
    try {
      audio.current ??= new AudioContext();
      const ctx = audio.current;
      const t = ctx.currentTime;
      for (const [i, f] of [[0, 880], [1, 1318.5]]) {
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        o.type = "sine";
        o.frequency.value = f;
        g.gain.setValueAtTime(0.0001, t + i * 0.12);
        g.gain.exponentialRampToValueAtTime(0.08, t + i * 0.12 + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.12 + 0.5);
        o.connect(g).connect(ctx.destination);
        o.start(t + i * 0.12);
        o.stop(t + i * 0.12 + 0.55);
      }
    } catch {
      // No sound here.
    }
  }, []);

  // Every few seconds one session moves on.
  useEffect(() => {
    const el = root.current;
    const io = new IntersectionObserver(([entry]) => (seen.current = entry.isIntersecting), { threshold: 0.35 });
    if (el) io.observe(el);
    const timer = setInterval(() => {
      if (live.current.paused || !seen.current || document.hidden) return;
      const all = current.current;
      const t = Date.now();
      const open = all.filter((s) => s.state !== "closed");
      const working = open.filter((s) => s.state === "working");
      const needs = open.filter((s) => s.state === "needs");
      const change = (id: string, to: Partial<Session>) => setSessions(all.map((s) => (s.id === id ? { ...s, ...to, at: t } : s)));
      // A finished one is asked for more after a while.
      const rested = open.find((s) => s.state === "done" && t - s.at > 9000);
      if (rested && working.length < 3) return change(rested.id, { state: "working", ask: undefined });
      const ready = working.filter((s) => t - s.at > 3500);
      if (!ready.length) return;
      const s = ready[Math.floor(Math.random() * ready.length)];
      if (needs.length < 2 && Math.random() < 0.55) {
        const ask = ASKS[Math.floor(Math.random() * ASKS.length)];
        change(s.id, { state: "needs", ask });
        if (live.current.alerts) {
          say(`${s.project} needs you: ${ask.toLowerCase()}`);
          chime();
        }
      } else change(s.id, { state: "done", ask: undefined });
    }, 2600);
    return () => {
      clearInterval(timer);
      io.disconnect();
      clearTimeout(toastTimer.current);
    };
  }, [say, chime]);

  // Rows slide from where they were to where they go, and new ones fade in.
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const now = new Map<string, number>();
    for (const row of el.querySelectorAll<HTMLElement>("[data-id]")) {
      const top = row.getBoundingClientRect().top;
      now.set(row.dataset.id!, top);
      if (reduced) continue;
      const was = tops.current.get(row.dataset.id!);
      if (was === undefined) {
        if (tops.current.size) row.animate([{ opacity: 0, transform: "translateY(6px)" }, { opacity: 1, transform: "none" }], { duration: 280, easing: "ease-out" });
      } else if (Math.abs(was - top) > 1) {
        row.animate([{ transform: `translateY(${was - top}px)` }, { transform: "none" }], { duration: 380, easing: "cubic-bezier(.2,.8,.2,1)" });
      }
    }
    tops.current = now;
    if (focusAfter.current) {
      el.querySelector<HTMLElement>(`[data-id="${focusAfter.current}"] button`)?.focus({ preventScroll: true });
      focusAfter.current = null;
    }
  }, [sessions]);

  function act(id: string) {
    const s = sessions.find((x) => x.id === id);
    if (!s) return;
    if (s.state === "needs") say(`Answered. ${s.project} is working again.`);
    else if (s.state === "closed") say(`Resumed in ${s.project}, with the ${s.account} account.`);
    else say("Closed. Its conversation is kept, ready to resume.");
    const to: State = s.state === "needs" || s.state === "closed" ? "working" : "closed";
    setSessions(sessions.map((x) => (x.id === id ? { ...x, state: to, ask: undefined, at: Date.now() } : x)));
    focusAfter.current = id;
  }

  const open = sessions
    .filter((s): s is Session & { state: Exclude<State, "closed"> } => s.state !== "closed")
    .sort((a, b) => RANK[a.state] - RANK[b.state] || a.at - b.at);
  const closed = sessions.filter((s) => s.state === "closed");
  const n = (state: State) => open.filter((s) => s.state === state).length;
  const count = [n("needs") && `${n("needs")} need${n("needs") === 1 ? "s" : ""} you`, n("working") && `${n("working")} working`, n("done") && `${n("done")} done`]
    .filter(Boolean)
    .join(", ");

  const row = (s: Session) => {
    const verb = s.state === "needs" ? "Answer" : s.state === "closed" ? "Resume" : "Close";
    return (
      <li
        key={s.id}
        data-id={s.id}
        className={cx("flex items-center gap-3 rounded-xl px-3 py-2.5 transition-colors duration-150 hover:bg-background-secondary-default", s.state === "needs" && "bg-background-secondary-default")}
      >
        <span className={cx("size-2.5 shrink-0 rounded-[3px]", SWATCH[s.account])} title={`${s.account} account`} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-body-medium text-text-primary">{s.name}</span>
          <span className={cx("block truncate text-caption-1-regular", s.state === "needs" ? "text-text-primary" : "text-text-secondary")}>
            {s.state === "needs" ? s.ask : `${s.project}, ${s.account} account`}
          </span>
        </span>
        {s.state !== "closed" && (
          <span className="hidden shrink-0 sm:block">
            <StateChip state={s.state} />
          </span>
        )}
        <Button size="small" variant={verb === "Close" ? "secondary" : "primary"} aria-label={`${verb} “${s.name}”`} onClick={() => act(s.id)} className="w-20 shrink-0 justify-center">
          {verb}
        </Button>
      </li>
    );
  };

  return (
    <div ref={root} className="relative overflow-hidden rounded-3xl border border-border-button-default bg-background-primary-default shadow-[0_40px_90px_-40px_rgba(10,18,26,0.35)]">
      <div className="flex items-center gap-3 border-b border-separator-border px-4 py-3">
        <span className="text-headline-semibold text-text-primary">Sessions</span>
        <span className="min-w-0 flex-1 truncate text-caption-1-regular text-text-secondary">{count}</span>
        <Button
          size="small"
          variant={alerts ? "primary" : "secondary"}
          leadingIcon={alerts ? RiNotification3Line : RiNotificationOffLine}
          aria-pressed={alerts}
          onClick={() => {
            const on = !alerts;
            setAlerts(on);
            if (on) chime();
            say(on ? "Alerts on: you’ll hear when a session starts waiting." : "Alerts off.");
          }}
        >
          Alerts
        </Button>
        <IconButton
          size="small"
          icon={paused ? RiPlayLine : RiPauseLine}
          aria-label={paused ? "Play" : "Pause"}
          aria-pressed={paused}
          onClick={() => setPaused((p) => !p)}
        />
      </div>
      <ol className="flex flex-col gap-0.5 p-1.5" aria-label="Sessions">
        {open.map(row)}
      </ol>
      <div className="border-t border-separator-border px-1.5 pt-1 pb-2.5">
        <h3 className="px-3 pt-2.5 pb-1 text-caption-1-semibold text-text-secondary">Closed, ready to resume</h3>
        <ol className="flex flex-col gap-0.5" aria-label="Closed sessions">
          {closed.length ? closed.map(row) : <li className="px-3 pt-1.5 text-caption-1-regular text-text-secondary">Nothing closed. Close a session to see it here.</li>}
        </ol>
      </div>
      <p
        role="status"
        aria-live="polite"
        className={cx(
          "pointer-events-none absolute bottom-3.5 left-1/2 max-w-[calc(100%-32px)] -translate-x-1/2 rounded-xl border border-border-button-default bg-background-primary-default px-3.5 py-2 text-body-medium text-text-primary shadow-dropdown transition-[opacity,translate] duration-200",
          toast ? "translate-y-0 opacity-100" : "translate-y-3 opacity-0",
        )}
      >
        {toast}
      </p>
    </div>
  );
}
