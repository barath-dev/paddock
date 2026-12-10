"use client";

import { RiDownloadLine } from "@remixicon/react";
import { Chip } from "@/components/base/badges/chip";
import { ButtonLink } from "@/components/base/buttons/button";
import { Meter } from "@/components/base/meter/meter";
import { cx } from "@/utils/cx";
import { int, MEASURES, ORDER, type Index, type Measure, type Person } from "./data";
import { PersonAvatar, Profile, YouTag } from "./parts";
import { topShare } from "./use-index";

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

export function YourPlace({ me, data, by }: { me: Person; data: Index; by: Measure }) {
  const top = topShare(me.place, data.people);
  return (
    <section aria-label="Your place" data-login={me.login} className="flex flex-col gap-5 rounded-3xl border border-border-button-default bg-background-primary-default p-5 shadow-card">
      <div className="flex items-center gap-3">
        <PersonAvatar login={me.login} photo size="md" />
        <div className="min-w-0">
          <Profile login={me.login} />
          <p className="text-caption-1-regular text-text-secondary">Shown on the leaderboard</p>
        </div>
        <YouTag />
      </div>

      <div className="flex items-end justify-between gap-4">
        <div>
          <p className="text-display-2-semibold tabular-nums text-text-primary">#{me.place}</p>
          <p className="text-body-regular text-text-secondary">by {MEASURES[by].name}</p>
        </div>
        <Chip color="lime" className="mb-1">
          Top {top}%
        </Chip>
      </div>
      <Meter label="Ahead of" value={100 - top} valueLabel={`${100 - top}% of ${int(data.people)} people`} />

      <div className="grid grid-cols-2 gap-2">
        {ORDER.map((m) => {
          const Icon = MEASURES[m].icon;
          const times = timesMiddle(me[m], data.middle[m]);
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
    </section>
  );
}

export function JoinCard({ you }: { you: string }) {
  return (
    <section className="flex flex-col gap-3 rounded-3xl border border-border-button-default bg-background-primary-default p-5 shadow-card">
      <p className="text-title-3-medium text-text-primary">{you ? `@${you} isn’t shown here` : "Where are you on it?"}</p>
      <p className="text-body-regular text-text-secondary">
        Join from Paddock, in Settings › You. Paddock opens this page with your row picked out, and keeps your place up to date each day.
      </p>
      <ButtonLink href="/#install" variant="primary" size="small" leadingIcon={RiDownloadLine} className="self-start">
        Get Paddock
      </ButtonLink>
    </section>
  );
}
