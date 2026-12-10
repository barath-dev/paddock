"use client";

import { useEffect, useRef, useState } from "react";
import { SegmentedControl, SegmentedControlItem } from "@/components/base/segmented-control/segmented-control";
import { cx } from "@/utils/cx";
import { darkMedia, useThemeChoice } from "@/components/paddock/use-theme-choice";

/**
 * The four layouts in a window, taking turns on their own. A thin line under the window's bar
 * fills up until the next one: a timer without numbers. It holds while the pointer or focus is
 * on the window, a layout picked by hand starts its turn afresh, and with reduced motion they
 * don't take turns at all. The pictures follow the theme chosen in the header.
 */
const LOOKS = [
  {
    id: "player",
    name: "Player",
    alt: "The Player layout: projects down the left as playlists with generated cover art, the sessions that are open now in the middle, and a queue on the right listing what needs you, then what is working.",
    caption: "Projects as playlists, what needs you as the queue, and a bar that always shows the session to open next.",
  },
  {
    id: "classic",
    name: "Classic",
    alt: "The Classic layout: folders on the left, and every session in one list with its account, its state (working, blocked, idle) and when it was last active.",
    caption: "Every session in one list, with folders, filters by account and state, and alerts when one starts waiting for you.",
  },
  {
    id: "finder",
    name: "Finder",
    alt: "The Finder layout: a sidebar with Recents, Needs you, Open now, Usage and the accounts, and the sessions of a project folder shown like files.",
    caption: "Folders and sessions the way a Mac shows files, with Quick Look, Usage and a list, column or icon view.",
  },
  {
    id: "simple",
    name: "Simple",
    alt: "The Simple layout: one card per project with the sessions that need you first, each with an Open or Resume button.",
    caption: "One card per project, what needs you first, and one button to open or resume each session.",
  },
] as const;
type Look = (typeof LOOKS)[number]["id"];

const TURN = 6500;
const SIZES = "(max-width: 1200px) calc(100vw - 48px), 1104px";

export default function LayoutsWindow() {
  const [at, setAt] = useState<Look>("player");
  const choice = useThemeChoice();
  const win = useRef<HTMLDivElement>(null);
  const line = useRef<HTMLSpanElement>(null);
  const progress = useRef(0);

  useEffect(() => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const el = win.current;
    if (!el) return;
    let held = false;
    let last = performance.now();
    let frame = 0;
    const hold = () => {
      held = el.matches(":hover") || el.contains(document.activeElement);
    };
    const step = (now: number) => {
      const dt = Math.min(100, now - last);
      last = now;
      if (!held && !document.hidden) {
        progress.current += dt / TURN;
        if (progress.current >= 1) {
          progress.current = 0;
          setAt((current) => LOOKS[(LOOKS.findIndex((l) => l.id === current) + 1) % LOOKS.length].id);
        }
      }
      if (line.current) line.current.style.transform = `scaleX(${progress.current})`;
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    // Focus has moved on only once the next element has it.
    const left = () => setTimeout(hold);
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

  return (
    <div
      ref={win}
      className="rounded-3xl border border-border-button-default bg-background-secondary-default p-1.5 shadow-[0_40px_90px_-40px_rgba(10,18,26,0.45)] sm:p-2"
    >
      <div className="relative flex items-center gap-3 px-2 pt-1 pb-2.5 sm:gap-4 sm:px-3">
        <span className="hidden shrink-0 gap-1 sm:flex" aria-hidden>
          <i className="h-4.5 w-1.25 rounded-full bg-account-work" />
          <i className="h-4.5 w-1.25 rounded-full bg-account-personal" />
          <i className="h-4.5 w-1.25 rounded-full bg-account-client" />
        </span>
        <SegmentedControl
          aria-label="Layouts"
          selectedKeys={[at]}
          onSelectionChange={(keys) => {
            const next = [...keys][0] as Look | undefined;
            if (!next) return;
            progress.current = 0;
            setAt(next);
          }}
          className="min-w-0 overflow-x-auto [scrollbar-width:none]"
        >
          {LOOKS.map((look) => (
            <SegmentedControlItem key={look.id} id={look.id} className="px-2 sm:px-3">
              {look.name}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
        <span className="ms-auto hidden font-mono text-caption-1-regular text-text-tertiary md:block" aria-hidden>
          127.0.0.1:4777
        </span>
        <span aria-hidden className="absolute inset-x-3 bottom-0 h-0.5 overflow-hidden rounded-full">
          <span ref={line} className="block h-full origin-left scale-x-0 rounded-full bg-accent-500/70" />
        </span>
      </div>

      {/* The four share one place, so one fades out while the next fades in. */}
      <div className="grid">
        {LOOKS.map((look, i) => {
          const on = look.id === at;
          return (
            <figure
              key={look.id}
              className={cx("col-start-1 row-start-1 transition-opacity duration-500 ease-out motion-reduce:transition-none", on ? "z-10 opacity-100" : "pointer-events-none opacity-0")}
              aria-hidden={on ? undefined : true}
              inert={on ? undefined : true}
            >
              <picture className="block overflow-hidden rounded-2xl border border-separator-border bg-background-primary-default">
                <source
                  srcSet={`/shots/${look.id}-dark-1280.webp 1280w, /shots/${look.id}-dark.webp 2560w`}
                  sizes={SIZES}
                  media={darkMedia(choice)}
                />
                <img
                  src={`/shots/${look.id}-light.webp`}
                  srcSet={`/shots/${look.id}-light-1280.webp 1280w, /shots/${look.id}-light.webp 2560w`}
                  sizes={SIZES}
                  width={2560}
                  height={1600}
                  decoding="async"
                  loading={i === 0 ? "eager" : "lazy"}
                  alt={look.alt}
                  className="block h-auto w-full"
                />
              </picture>
              <figcaption className="px-2 pt-3 pb-1 text-body-regular text-text-secondary sm:px-3">{look.caption}</figcaption>
            </figure>
          );
        })}
      </div>
    </div>
  );
}
