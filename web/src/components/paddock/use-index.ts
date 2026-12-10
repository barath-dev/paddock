"use client";

import { useCallback, useEffect, useState } from "react";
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

export type PageParams = { you: string; justJoined: boolean; by: Measure; year: number; ready: boolean };

export function usePageParams(): PageParams {
  const [params, setParams] = useState<PageParams>({ you: "", justJoined: false, by: "tokens", year: new Date().getFullYear(), ready: false });
  useEffect(() => {
    const q = new URLSearchParams(location.search);
    const thisYear = new Date().getFullYear();
    const by = q.get("by");
    setParams({
      you: (q.get("you") ?? "").trim().toLowerCase(),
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

export function useIndex(by: Measure, year: number, enabled: boolean) {
  const [data, setData] = useState<Index | null>(null);
  const [state, setState] = useState<LoadState>("loading");
  const [attempt, setAttempt] = useState(0);
  const [sampled, setSampled] = useState(false);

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
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    // Reading it again (a refresh): keep what's shown until the answer.
    setState((s) => (s === "ready" || s === "empty" ? s : "loading"));
    fetch(`${base}/v1/index?year=${year}&by=${by}&limit=100`, { signal: controller.signal })
      .then((response) => {
        if (!response.ok) throw new Error(String(response.status));
        return response.json() as Promise<Index>;
      })
      .then((index) => {
        if (replaced) return;
        setData(index);
        setState(index.leaderboard.length ? "ready" : "empty");
      })
      .catch(() => {
        if (!replaced) setState("down");
      })
      .finally(() => clearTimeout(timer));
    return () => {
      replaced = true;
      clearTimeout(timer);
      controller.abort();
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
