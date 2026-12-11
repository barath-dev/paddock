"use client";

import { useState } from "react";
import { RiDownloadLine, RiRefreshLine, RiShareLine } from "@remixicon/react";
import { Chip } from "@/components/base/badges/chip";
import { Button, ButtonLink } from "@/components/base/buttons/button";
import { Meter } from "@/components/base/meter/meter";
import { SearchField } from "@/components/base/search-field/search-field";
import { ProgressBar } from "@/components/base/progress/progress";
import { cx } from "@/utils/cx";
import { MEASURES, ORDER, type Index, type Measure, type Person } from "./data";
import { matching, PersonAvatar, Profile, YouTag } from "./parts";
import { peopleCount, topShare, upperHalf } from "./use-index";

/**
 * Your place, for the person Paddock sent here (?you=): rank, how many you're ahead of, and each
 * of your numbers against the middle person's. Or, when you aren't shown, how to join.
 */

export function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col">
      <span className="text-title-2-semibold tabular-nums text-text-primary">{value}</span>
      <span className="text-caption-1-regular text-text-secondary">{label}</span>
    </div>
  );
}

/** How many times the middle person's number: "24×", or "0.6×". */
function timesMiddle(value: number, middle: number) {
  if (!middle) return null;
  const x = value / middle;
  return x >= 10 ? `${Math.round(x)}×` : `${x.toFixed(1).replace(/\.0$/, "")}×`;
}

export function YourPlace({
  me,
  data,
  by,
  onShare,
  onNotYou,
  theirs = false,
}: {
  me: Person;
  data: Index;
  by: Measure;
  onShare?: () => void;
  /** Picked on this page with "This is me": a way to take it back. */
  onNotYou?: () => void;
  /** Someone else's place, from the link they shared: no "You", nothing to share. */
  theirs?: boolean;
}) {
  const top = topShare(me.place, data.people);
  // The only one so far: no share to be ahead of, and you are the middle.
  const alone = data.people <= 1;
  return (
    <section aria-label={theirs ? `@${me.login}'s place` : "Your place"} data-login={me.login} className="flex flex-col gap-5 rounded-3xl border border-border-button-default bg-background-primary-default p-5 shadow-card">
      <div className="flex items-center gap-3">
        <PersonAvatar login={me.login} photo size="md" />
        <div className="min-w-0">
          <Profile login={me.login} />
          <p className="text-caption-1-regular text-text-secondary">{theirs ? "Shared their place with you" : "Shown on the leaderboard"}</p>
        </div>
        {!theirs && <YouTag />}
      </div>

      <div className="flex items-end justify-between gap-4">
        <div>
          <p className="text-display-2-semibold tabular-nums text-text-primary">#{me.place}</p>
          <p className="text-body-regular text-text-secondary">by {MEASURES[by].name}</p>
        </div>
        <Chip color="lime" className="mb-1">
          {alone ? "The first one here" : upperHalf(me.place, data.people) ? `Top ${top}%` : `of ${peopleCount(data.people)}`}
        </Chip>
      </div>
      {!alone && top < 100 && <Meter label="Ahead of" value={100 - top} valueLabel={`${100 - top}% of ${peopleCount(data.people)}`} />}

      <div className="grid grid-cols-2 gap-2">
        {ORDER.map((m) => {
          const Icon = MEASURES[m].icon;
          const times = alone ? null : timesMiddle(me[m], data.middle[m]);
          return (
            <div key={m} className={cx("flex flex-col gap-1 rounded-2xl p-3", m === by ? "bg-you-row" : "bg-background-secondary-default")}>
              <span className="flex items-center gap-1.5 text-caption-1-medium text-text-secondary">
                <Icon className="size-3.5" aria-hidden />
                {MEASURES[m].short}
              </span>
              <span className="text-title-3-semibold tabular-nums text-text-primary">{MEASURES[m].cell(me[m])}</span>
              {times && (
                <span className="text-caption-1-regular text-text-tertiary">
                  {times} the middle
                </span>
              )}
            </div>
          );
        })}
      </div>
      {onShare && (
        <Button variant="secondary" size="small" leadingIcon={RiShareLine} onClick={onShare} className="w-full justify-center">
          Share my place
        </Button>
      )}
      {onNotYou && (
        <button
          type="button"
          onClick={onNotYou}
          className="-mt-2 self-center rounded-sm text-caption-1-medium text-text-tertiary outline-none hover:text-text-primary focus-visible:ring-2 focus-visible:ring-border-focus-ring"
        >
          Not you?
        </button>
      )}
    </section>
  );
}

/**
 * When you aren't on it: how to join. `late`: you've just joined, but your totals still hadn't
 * arrived after a minute of waiting. With `people` and `onChoose`, a visitor can also find their
 * own name and pick it ("This is me"), to see their card and share it.
 */
export function JoinCard({
  you,
  late = false,
  people,
  onChoose,
}: {
  you: string;
  late?: boolean;
  people?: Person[];
  onChoose?: (login: string) => void;
}) {
  const [query, setQuery] = useState("");
  const found = people && query.trim() ? matching(people, query).slice(0, 5) : [];
  return (
    <section className="flex flex-col gap-3 rounded-3xl border border-border-button-default bg-background-primary-default p-5 shadow-card">
      <p className="text-title-3-medium text-text-primary">{you ? `@${you} isn’t shown yet` : "Where are you on it?"}</p>
      {late ? (
        <>
          <p className="text-body-regular text-text-secondary">
            Your totals haven’t arrived yet. If you just joined, refresh this page in a minute. Paddock also shows your place in Settings › You.
          </p>
          <Button variant="secondary" size="small" leadingIcon={RiRefreshLine} className="self-start" onClick={() => location.reload()}>
            Refresh
          </Button>
        </>
      ) : (
        <>
          {onChoose && people && !you ? (
            <>
              <p className="text-body-regular text-text-secondary">Already on it? Find your GitHub name to see your card and share it.</p>
              <SearchField aria-label="Find your name" placeholder="Your GitHub name" size="small" value={query} onChange={setQuery} />
              {query.trim() && (
                <ul className="flex flex-col gap-1" aria-label="Matching names">
                  {found.length ? (
                    found.map((p) => (
                      <li key={p.login}>
                        <button
                          type="button"
                          onClick={() => onChoose(p.login)}
                          className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-start outline-none transition-colors duration-150 hover:bg-background-secondary-default focus-visible:ring-2 focus-visible:ring-border-focus-ring"
                        >
                          <PersonAvatar login={p.login} photo={false} size="xs" />
                          <span className="min-w-0 flex-1 truncate text-body-medium text-text-primary">@{p.login}</span>
                          <span className="text-caption-1-medium text-text-tertiary tabular-nums">#{p.place}</span>
                          <span className="text-caption-1-semibold text-accent-600">This is me</span>
                        </button>
                      </li>
                    ))
                  ) : (
                    <li className="px-2.5 py-1 text-caption-1-regular text-text-tertiary">No one shown by that name.</li>
                  )}
                </ul>
              )}
              <p className="text-caption-1-regular text-text-tertiary">Not on it yet? Join from Paddock, in Settings › You.</p>
            </>
          ) : (
            <p className="text-body-regular text-text-secondary">
              Join from Paddock, in Settings › You. Paddock opens this page with your row picked out, and keeps your place up to date each day.
            </p>
          )}
          <ButtonLink href="/#install" variant={onChoose && !you ? "secondary" : "primary"} size="small" leadingIcon={RiDownloadLine} className="self-start">
            Get Paddock
          </ButtonLink>
        </>
      )}
    </section>
  );
}

/** You've just joined from Paddock (?new=1): your totals are on their way. */
export function WaitingCard({ you }: { you: string }) {
  return (
    <section aria-live="polite" className="flex flex-col gap-4 rounded-3xl border border-border-button-default bg-background-primary-default p-5 shadow-card">
      <div className="flex items-center gap-3">
        <PersonAvatar login={you} photo size="md" />
        <div className="min-w-0">
          <Profile login={you} />
          <p className="text-caption-1-regular text-text-secondary">Just joined</p>
        </div>
        <YouTag />
      </div>
      <div className="flex flex-col gap-1">
        <p className="text-title-3-semibold text-text-primary">Putting you on the leaderboard…</p>
        <p className="text-body-regular text-text-secondary">
          Paddock is sending this year’s totals. It takes a few seconds, and your place shows here as soon as they’re in.
        </p>
      </div>
      <ProgressBar isIndeterminate aria-label="Waiting for your totals" />
    </section>
  );
}
