"use client";

import { useEffect, useState, type ReactNode } from "react";
import { RiCloudOffLine, RiFocus3Line, RiMedalFill, RiRefreshLine, RiTrophyLine, RiVipCrownFill } from "@remixicon/react";
import { Avatar } from "@/components/base/avatar/avatar";
import { Chip } from "@/components/base/badges/chip";
import { Counter } from "@/components/base/badges/counter";
import { Button } from "@/components/base/buttons/button";
import { Skeleton } from "@/components/base/skeleton/skeleton";
import { cx } from "@/utils/cx";
import { MEASURES, model, type Index, type Measure, type Person } from "./data";
import { peopleCount, topShare, upperHalf, type LoadState } from "./use-index";

/** The pieces every leaderboard sample shares, built from BoardUI's own components. */

// Not BoardUI's neutral tint: in the dark theme it is the colour of the card behind it.
const TINTS = ["blue", "lime", "pink"] as const;
const tint = (login: string) => TINTS[[...login].reduce((sum, c) => sum + c.charCodeAt(0), 0) % TINTS.length];

/**
 * GitHub's picture, or the first letter when GitHub has none. Made-up people (`photo` false)
 * always get the letter; pass `photo` for the person Paddock sent here, who is real.
 */
export function PersonAvatar({
  login,
  photo,
  size = "sm",
  className,
}: {
  login: string;
  photo: boolean;
  size?: "xs" | "sm" | "md" | "lg";
  className?: string;
}) {
  const [failed, setFailed] = useState(false);
  const src = photo && !failed ? `https://github.com/${encodeURIComponent(login)}.png?size=144` : undefined;
  useEffect(() => {
    if (!src) return;
    const img = new Image();
    img.onerror = () => setFailed(true);
    img.src = src;
  }, [src]);
  return <Avatar size={size} color={tint(login)} src={src} initials={login.slice(0, 1).toUpperCase()} className={className} />;
}

const MEDALS = [
  { word: "1st", color: "yellow" as const, icon: RiVipCrownFill },
  { word: "2nd", color: "neutral" as const, icon: RiMedalFill },
  { word: "3rd", color: "orange" as const, icon: RiMedalFill },
];

/** First, second and third get their medal; everyone else their number. */
export function Place({ place, className }: { place: number; className?: string }) {
  const medal = MEDALS[place - 1];
  if (!medal) return <span className={cx("text-body-medium text-text-tertiary tabular-nums", className)}>{place}</span>;
  return (
    <Chip variant="caption" color={medal.color} className={cx("gap-1", className)}>
      <medal.icon className="size-3.5" aria-hidden />
      {medal.word}
    </Chip>
  );
}

export const medalColor = (place: number) => MEDALS[place - 1]?.color;

export function ModelChip({ id }: { id: string }) {
  return (
    <Chip variant="caption" color="soft">
      {model(id)}
    </Chip>
  );
}

export function YouTag() {
  return (
    <Counter color="primary" className="px-1.5">
      You
    </Counter>
  );
}

export function Profile({ login, className }: { login: string; className?: string }) {
  return (
    <a
      href={`https://github.com/${encodeURIComponent(login)}`}
      className={cx(
        "min-w-0 truncate rounded-sm text-body-medium text-text-primary outline-none transition-colors duration-150 hover:text-accent-600 focus-visible:ring-2 focus-visible:ring-border-focus-ring",
        className,
      )}
    >
      @{login}
    </a>
  );
}

/** A thin bar for a number's share of first place. Decorative: the number beside it says it. */
export function ShareBar({ value, max, className }: { value: number; max: number; className?: string }) {
  const share = max > 0 ? Math.max(2, Math.round((value / max) * 100)) : 0;
  return (
    <span aria-hidden className={cx("block h-1 w-full overflow-hidden rounded-full bg-chart-track", className)}>
      <span className="block h-full rounded-full bg-accent-500" style={{ width: `${share}%` }} />
    </span>
  );
}

export function SampleNote({ shown }: { shown: boolean }) {
  if (!shown) return null;
  return (
    <Chip variant="caption" color="purple" className="self-start">
      Sample data: made-up people
    </Chip>
  );
}

/** The page's opening: what this is, for which year. */
export function Intro({ year, sample, children }: { year: number; sample: boolean; children?: ReactNode }) {
  return (
    <div className="flex flex-col gap-5 md:flex-row md:items-end md:justify-between">
      <div className="flex max-w-2xl flex-col gap-3">
        <SampleNote shown={sample} />
        <h1 className="text-display-4-semibold text-text-primary">Global AI leaderboard</h1>
        <p className="text-headline-regular text-text-secondary">
          Everyone who joined from Paddock and chose to show their GitHub name, ranked by how they used Claude Code and Codex in {year}.
        </p>
      </div>
      {children}
    </div>
  );
}

// ------------------------------------------------------------------ waiting, empty, unreachable

export function SkeletonRows({ rows = 8 }: { rows?: number }) {
  return (
    <div aria-busy="true" aria-label="Loading the leaderboard" className="flex flex-col">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex items-center gap-4 border-b border-separator-border px-4 py-3.5 last:border-b-0 sm:px-6">
          <Skeleton shape="text" className="h-4 w-6" />
          <Skeleton shape="circle" className="size-6" />
          <Skeleton shape="text" className="h-4 w-36" />
          <Skeleton shape="text" className="ms-auto h-4 w-20" />
        </div>
      ))}
    </div>
  );
}

export function Empty() {
  return (
    <Notice icon={RiTrophyLine} title="No one is on the leaderboard yet">
      Be the first: in Paddock, open Settings › You and choose Join.
    </Notice>
  );
}

export function Unreachable({ retry }: { retry: () => void }) {
  return (
    <Notice icon={RiCloudOffLine} title="The leaderboard can’t be reached right now">
      <span className="block">Check your connection, then try again.</span>
      <Button variant="secondary" size="small" leadingIcon={RiRefreshLine} onClick={retry} className="mt-4">
        Try again
      </Button>
    </Notice>
  );
}

function Notice({ icon: Icon, title, children }: { icon: typeof RiTrophyLine; title: string; children: ReactNode }) {
  return (
    <div className="flex flex-col items-center px-6 py-16 text-center">
      <span className="mb-4 flex size-12 items-center justify-center rounded-2xl bg-background-secondary-default">
        <Icon className="size-6 text-foreground-icon-secondary" aria-hidden />
      </span>
      <p className="text-title-3-medium text-text-primary">{title}</p>
      <div className="mt-1 max-w-sm text-body-regular text-text-secondary">{children}</div>
    </div>
  );
}

export function BoardState({ state, retry, rows }: { state: LoadState; retry: () => void; rows?: number }) {
  if (state === "loading") return <SkeletonRows rows={rows} />;
  if (state === "empty") return <Empty />;
  if (state === "down") return <Unreachable retry={retry} />;
  return null;
}

// ------------------------------------------------------------------ your place

/** Scroll to your row and give it a moment's outline. */
export function jumpTo(login: string) {
  const row = document.querySelector<HTMLElement>(`[data-login="${CSS.escape(login)}"]`);
  if (!row) return;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  row.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "center" });
  row.classList.add("ring-2", "ring-inset", "ring-accent-500");
  setTimeout(() => row.classList.remove("ring-2", "ring-inset", "ring-accent-500"), 1600);
}

/**
 * A bar at the foot of the screen when Paddock sent you here (?you=): your place, and a way to
 * your row. It steps aside while your row is on screen.
 */
export function YouBar({ you, data, by }: { you: string; data: Index | null; by: Measure }) {
  const [rowShown, setRowShown] = useState(false);
  const me = data?.leaderboard.find((p) => p.login.toLowerCase() === you);

  useEffect(() => {
    setRowShown(false);
    if (!me) return;
    // React Aria draws a table's rows a frame or two after the table, so look until it's there.
    // Anything marked with your name counts: your row, or a card about you.
    let io: IntersectionObserver | undefined;
    let frame = 0;
    const find = (tries: number) => {
      const yours = document.querySelectorAll(`[data-login="${CSS.escape(me.login)}"]`);
      if (yours.length) {
        const onScreen = new Set<Element>();
        io = new IntersectionObserver(
          (entries) => {
            for (const entry of entries) {
              if (entry.isIntersecting) onScreen.add(entry.target);
              else onScreen.delete(entry.target);
            }
            setRowShown(onScreen.size > 0);
          },
          { threshold: 0.6 },
        );
        yours.forEach((el) => io!.observe(el));
      } else if (tries < 60) frame = requestAnimationFrame(() => find(tries + 1));
    };
    find(0);
    return () => {
      cancelAnimationFrame(frame);
      io?.disconnect();
    };
  }, [me?.login, by, data]);

  if (!you || !data || data.people === 0) return null;
  const m = MEASURES[by];
  const full = data.leaderboard.length >= 100;
  return (
    <div
      className={cx(
        "pointer-events-none fixed inset-x-0 bottom-4 z-20 flex justify-center px-4 transition-[opacity,translate] duration-200 ease-out",
        rowShown ? "translate-y-3 opacity-0" : "opacity-100",
      )}
      aria-hidden={rowShown || undefined}
    >
      <div className="pointer-events-auto flex max-w-full items-center gap-3 rounded-2xl border border-border-button-default bg-background-primary-default py-2 ps-2.5 pe-2 shadow-dropdown">
        {me ? (
          <>
            <PersonAvatar login={me.login} photo size="md" />
            <div className="min-w-0">
              <p className="truncate text-body-medium text-text-primary">
                You’re #{me.place} by {m.name}
              </p>
              <p className="truncate text-caption-1-regular text-text-secondary">
                {data.people <= 1
                  ? `The first one here in ${data.year}`
                  : upperHalf(me.place, data.people)
                    ? `Top ${topShare(me.place, data.people)}% of ${peopleCount(data.people)} in ${data.year}`
                    : `Of ${peopleCount(data.people)} in ${data.year}`}
              </p>
            </div>
            <Button size="small" variant="secondary" leadingIcon={RiFocus3Line} onClick={() => jumpTo(me.login)} tabIndex={rowShown ? -1 : 0}>
              <span className="hidden sm:inline">Jump to me</span>
              <span className="sm:hidden">Find</span>
            </Button>
          </>
        ) : (
          <div className="px-1.5 py-1">
            <p className="text-body-medium text-text-primary">
              {full ? `@${you} isn’t in the top 100 by ${m.name}` : `@${you} isn’t shown on the leaderboard`}
            </p>
            <p className="text-caption-1-regular text-text-secondary">
              {full ? "Your own place is in Paddock, in Settings › You." : "To show your name, turn on Show me on the leaderboard in Paddock’s Settings › You."}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

export const isYou = (person: Person, you: string) => Boolean(you) && person.login.toLowerCase() === you;

/** Rows whose name has the search in it. */
export const matching = (people: Person[], query: string) => {
  const q = query.trim().toLowerCase().replace(/^@/, "");
  return q ? people.filter((p) => p.login.toLowerCase().includes(q)) : people;
};
