"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { MEASURES, sampleIndex, type Index, type Measure } from "./data";

/**
 * Reading the index for a leaderboard page.
 *
 *   ?you=<GitHub name>  Paddock sent you here: your row is picked out.
 *   ?new=1              you've only just joined: wait for your row while Paddock sends.
 *   ?by=<measure>       the measure, kept in the address.
 *   ?index=<address>    another index, such as one on this computer.
 *   ?sample             made-up people instead (also the default on localhost, where the
 *                       real index refuses to answer the browser).
 *   ?state=loading|empty|down   show that state, to look at it.
 */

export const FIRST_YEAR = 2026;
export type LoadState = "loading" | "ready" | "empty" | "down";

const isMeasure = (value: string | null): value is Measure => value != null && value in MEASURES;

/** `you`: who the page is for (Paddock's link, or "This is me"). `from`: whose place a shared
 * link (paddockcli.com/u/<login>/) shows; the person reading is someone else. */
export type PageParams = { you: string; from: string; justJoined: boolean; by: Measure; year: number; ready: boolean };

export function usePageParams(): PageParams {
  const [params, setParams] = useState<PageParams>({ you: "", from: "", justJoined: false, by: "tokens", year: new Date().getFullYear(), ready: false });
  useEffect(() => {
    const q = new URLSearchParams(location.search);
    const thisYear = new Date().getFullYear();
    const by = q.get("by");
    setParams({
      you: (q.get("you") ?? "").trim().toLowerCase(),
      from: (q.get("from") ?? "").trim().toLowerCase(),
      justJoined: q.get("new") === "1",
      by: isMeasure(by) ? by : "tokens",
      year: Math.min(thisYear, Math.max(FIRST_YEAR, Number(q.get("year")) || thisYear)),
      ready: true,
    });
  }, []);
  return params;
}

/** Keep the measure in the address without adding to the back button's history. */
export function rememberBy(by: Measure) {
  const q = new URLSearchParams(location.search);
  if (by === "tokens") q.delete("by");
  else q.set("by", by);
  const query = q.toString();
  history.replaceState(null, "", `${location.pathname}${query ? `?${query}` : ""}${location.hash}`);
}

function source() {
  const q = new URLSearchParams(location.search);
  const forced = q.get("state");
  const index = q.get("index");
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
  return {
    forced: (forced === "loading" || forced === "empty" || forced === "down" ? forced : null) as Exclude<LoadState, "ready"> | null,
    sample: q.has("sample") || (local && !index),
    base: (index || "https://api.paddockcli.com").replace(/\/$/, ""),
  };
}

/** Each try gets this long, and there are this many, this far apart, before "can't be reached". */
const TIMEOUT = 8000;
const TRIES = 3;
const WAITS = [1500, 4000];

export function useIndex(by: Measure, year: number, enabled: boolean) {
  const [data, setData] = useState<Index | null>(null);
  const [state, setState] = useState<LoadState>("loading");
  const [attempt, setAttempt] = useState(0);
  const [sampled, setSampled] = useState(false);
  // Which measure and year the data on the page is for.
  const shown = useRef("");

  useEffect(() => {
    if (!enabled) return;
    const { forced, sample, base } = source();
    setSampled(sample);
    if (forced) {
      setState(forced);
      setData(forced === "empty" ? { ...sampleIndex(by, year), people: 0, leaderboard: [] } : null);
      return;
    }
    if (sample) {
      setData(sampleIndex(by, year));
      setState("ready");
      return;
    }
    // Another measure or year asked for since: this answer is no longer wanted.
    let replaced = false;
    const gone = new AbortController();
    const key = `${by}:${year}`;
    // Reading it again (a refresh): keep what's shown until the answer.
    setState((s) => (s === "ready" || s === "empty" ? s : "loading"));
    (async () => {
      // A blip (a slow network, a server reconnecting) shouldn't end on "can't be reached": try a
      // few times, a little apart, first.
      for (let tried = 1; ; tried++) {
        const controller = new AbortController();
        const stop = () => controller.abort();
        gone.signal.addEventListener("abort", stop);
        const timer = setTimeout(stop, TIMEOUT);
        try {
          const response = await fetch(`${base}/v1/index?year=${year}&by=${by}&limit=100`, { signal: controller.signal });
          if (!response.ok) throw new Error(String(response.status));
          const index = (await response.json()) as Index;
          if (replaced) return;
          shown.current = key;
          setData(index);
          setState(index.leaderboard.length ? "ready" : "empty");
          return;
        } catch {
          if (replaced) return;
          if (tried >= TRIES) {
            // Still nothing. A quiet re-read keeps what's on the page; a new measure or year says so.
            setState((s) => (shown.current === key && (s === "ready" || s === "empty") ? s : "down"));
            return;
          }
        } finally {
          clearTimeout(timer);
          gone.signal.removeEventListener("abort", stop);
        }
        await new Promise((resolve) => setTimeout(resolve, WAITS[tried - 1]));
        if (replaced) return;
      }
    })();
    return () => {
      replaced = true;
      gone.abort();
    };
  }, [by, year, enabled, attempt]);

  const retry = useCallback(() => {
    setState("loading");
    setAttempt((n) => n + 1);
  }, []);
  /** Read it again without going back to loading: the page stays as it is until the answer. */
  const refresh = useCallback(() => setAttempt((n) => n + 1), []);

  /** `sample`: made-up people, so no GitHub pictures are fetched for them. */
  return { data, state, retry, refresh, sample: sampled };
}

/** "1 person", "1,204 people". */
export const peopleCount = (n: number) => `${Number(n || 0).toLocaleString("en-GB")} ${n === 1 ? "person" : "people"}`;

/** "Top 4%" of everyone who joined, never "top 0%". */
export const topShare = (place: number, people: number) => Math.max(1, Math.ceil((place / Math.max(1, people)) * 100));
/** "Top 4%" reads well in the upper half only; below it the place says it plainly ("#2 of 2"),
 * where "Top 100%" would only mean last. */
export const upperHalf = (place: number, people: number) => topShare(place, people) <= 50;
