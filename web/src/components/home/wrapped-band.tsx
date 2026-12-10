"use client";

import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import "@/styles/wrapped.css";

/**
 * "Your year, wrapped": what Wrapped is, beside a made-up one that plays by itself like the real
 * one. Its bars across the top are its timer. Pointing at it or focusing it holds it; tapping a
 * side or the arrow keys move between slides.
 */
const GLOW = ["#7209b7", "#2fd36f", "#ffd166", "#ff9f1c", "#c9184a"];
const SLIDES = 5;
const TURN = 4800;
const MONTHS = [0.22, 0.3, 0.28, 0.41, 0.47, 0.38, 0.55, 0.63, 0.71, 1, 0.84, 0.6];

const d = (n: number) => ({ "--d": n }) as CSSProperties;

export default function WrappedBand() {
  const [at, setAt] = useState(0);
  const story = useRef<HTMLDivElement>(null);
  const bars = useRef<(HTMLElement | null)[]>([]);
  const progress = useRef(0);
  const atRef = useRef(0);
  atRef.current = at;

  // A year of made-up days, with a 31-day run in white: the same on every visit.
  const dots = useMemo(() => {
    let seed = 7;
    const rand = () => {
      seed = (seed * 9301 + 49297) % 233280;
      return seed / 233280;
    };
    return Array.from({ length: 21 * 13 }, (_, i) => (i >= 150 && i < 181 ? "run" : rand() < 0.68 ? "on" : ""));
  }, []);

  const show = (i: number) => {
    progress.current = 0;
    setAt(((i % SLIDES) + SLIDES) % SLIDES);
  };

  useEffect(() => {
    const el = story.current;
    if (!el) return;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    let held = false;
    let last = performance.now();
    let frame = 0;
    const hold = () => {
      held = el.matches(":hover") || el.contains(document.activeElement);
    };
    const left = () => setTimeout(hold);
    const step = (now: number) => {
      const dt = Math.min(100, now - last);
      last = now;
      if (!reduced && !held && !document.hidden) {
        progress.current += dt / TURN;
        if (progress.current >= 1) show(atRef.current + 1);
      }
      bars.current.forEach((bar, k) => bar?.style.setProperty("--f", k < atRef.current ? "1" : k > atRef.current ? "0" : progress.current.toFixed(4)));
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    el.addEventListener("pointerenter", hold);
    el.addEventListener("pointerleave", hold);
    el.addEventListener("focusin", hold);
    el.addEventListener("focusout", left);
    return () => {
      cancelAnimationFrame(frame);
      el.removeEventListener("pointerenter", hold);
      el.removeEventListener("pointerleave", hold);
      el.removeEventListener("focusin", hold);
      el.removeEventListener("focusout", left);
    };
  }, []);

  const slide = (i: number, className: string) => ({
    className: `slide ${className}${i === at ? " is-on" : ""}`,
    hidden: i !== at,
    "aria-label": `Slide ${i + 1} of ${SLIDES}`,
  });

  return (
    <div className="band-wrapped" style={{ "--glow": GLOW[at] } as CSSProperties}>
      <div className="relative mx-auto grid w-full max-w-6xl items-center gap-12 px-4 py-20 sm:px-6 sm:py-24 lg:grid-cols-[minmax(0,6fr)_minmax(0,5fr)] lg:gap-14">
        <div className="flex flex-col gap-5">
          <h2 id="wrapped-title" className="text-title-1-semibold text-white sm:text-display-4-semibold">
            Your year, wrapped
          </h2>
          <p className="max-w-[34em] text-headline-regular text-white/75">
            Paddock turns your year with Claude Code and Codex into a story that plays by itself, with sound: the tokens and your biggest month, the days you
            showed up and your longest streak, your top projects, the commits Claude co-wrote, your model of the year, when you work, the words you typed most,
            and who that makes you.
          </p>
          <ul className="mt-2 flex flex-col gap-3 text-body-regular text-white/85">
            {[
              "Made on your computer from your own sessions and git history. Nothing is uploaded.",
              "Three cards to post, at story size: your numbers, your top projects and your persona.",
            ].map((text) => (
              <li key={text} className="flex gap-3">
                <span className="mt-1.5 size-2 shrink-0 rounded-full bg-[#2fd36f]" aria-hidden />
                {text}
              </li>
            ))}
            <li className="flex gap-3">
              <span className="mt-1.5 size-2 shrink-0 rounded-full bg-[#2fd36f]" aria-hidden />
              <span>
                Open <b className="text-white">Wrapped</b> in any layout. In December it waits for you on the Player’s Home.
              </span>
            </li>
          </ul>
        </div>

        <div
          ref={story}
          className="story"
          data-at={at}
          tabIndex={0}
          role="group"
          aria-roledescription="story"
          aria-label="A made-up Wrapped. The left and right arrow keys move between its slides."
          onKeyDown={(e) => {
            const to = ({ ArrowRight: at + 1, ArrowLeft: at - 1 } as Record<string, number>)[e.key];
            if (to === undefined) return;
            e.preventDefault();
            show(to);
          }}
        >
          <div className="story-bars" aria-hidden>
            {Array.from({ length: SLIDES }, (_, k) => (
              <i key={k} ref={(el) => void (bars.current[k] = el)} />
            ))}
          </div>
          <div className="story-top" aria-hidden>
            <span>Paddock</span>
            <span>2026 Wrapped</span>
          </div>

          <section {...slide(0, "s-intro")}>
            <p className="in" style={d(1)}>Your year with Claude Code</p>
            <p className="big in" style={d(2)}>2026</p>
            <p className="green in" style={d(3)}>Wrapped</p>
            <p className="chips in" style={d(4)}>
              <span><b>412</b> conversations</span>
              <span><b>18</b> projects</span>
              <span><b>4.21B</b> tokens</span>
            </p>
          </section>

          <section {...slide(1, "s-tokens")}>
            <p className="in" style={d(1)}>You and your AIs went through</p>
            <p className="big in" style={d(2)}>4.21B</p>
            <p className="mid in" style={d(2)}>tokens</p>
            <p className="small in" style={d(3)}>That’s about 5,380 copies of War and Peace, read and written.</p>
            <div className="months in" style={d(4)} aria-label="Biggest month: October">
              {MONTHS.map((h, k) => (
                <i key={k} style={{ "--h": h } as CSSProperties} />
              ))}
            </div>
            <p className="small in" style={d(5)}>Your biggest month: October.</p>
          </section>

          <section {...slide(2, "s-days")}>
            <p className="in" style={d(1)}>You showed up on</p>
            <p className="big in" style={d(2)}>214 days</p>
            <div className="dots in" style={d(3)} aria-hidden>
              {dots.map((c, k) => (
                <i key={k} className={c || undefined} />
              ))}
            </div>
            <div className="card in" style={d(4)}>
              <small>Longest streak</small>
              <b>31 days in a row</b>
              <span>2 September to 2 October</span>
            </div>
          </section>

          <section {...slide(3, "s-commits")}>
            <p className="in" style={d(1)}>Claude co-wrote</p>
            <p className="big in" style={d(2)}>1,284</p>
            <p className="mid in" style={d(2)}>of your commits</p>
            <p className="small in" style={d(3)}>That’s 74% of the ones you made in your project folders, adding 402K lines.</p>
            <div className="pair in" style={d(4)}>
              <div>
                <small>Model of the year</small>
                <b>Opus 5.5</b>
              </div>
              <div>
                <small>You’re</small>
                <b>a night owl</b>
              </div>
            </div>
          </section>

          <section {...slide(4, "s-persona")}>
            <p className="in" style={d(1)}>My 2026 in AI</p>
            <p className="mid in" style={d(2)}>I’m</p>
            <p className="big in" style={d(2)}>The Night Shipper</p>
            <p className="small in" style={d(3)}>Short sessions, quick turns, things that shipped.</p>
            <div className="tiles in" style={d(4)}>
              <div><b>4.21B</b><small>tokens</small></div>
              <div><b>214</b><small>days used</small></div>
              <div><b>31</b><small>day streak</small></div>
              <div><b>23:00</b><small>busiest hour</small></div>
            </div>
          </section>

          <button type="button" className="story-zone story-prev" aria-label="Previous slide" onClick={() => show(at - 1)} />
          <button type="button" className="story-zone story-next" aria-label="Next slide" onClick={() => show(at + 1)} />
          <p className="story-note">Made-up numbers</p>
        </div>
      </div>
    </div>
  );
}
