"use client";

import { RiTrophyLine } from "@remixicon/react";
import { ButtonLink } from "@/components/base/buttons/button";
import { int, MEASURES, type Person } from "@/components/paddock/data";
import { Podium } from "@/components/paddock/leaderboard";
import { SampleNote } from "@/components/paddock/parts";
import { useIndex, usePageParams } from "@/components/paddock/use-index";
import { Figure } from "@/components/paddock/you-card";

/**
 * The homepage's leaderboard band: what it is and how to join, beside this year's top three by
 * tokens, read live from the index (made-up people on this computer).
 */
export default function BoardTeaser() {
  const params = usePageParams();
  const { data, state, sample } = useIndex("tokens", params.year, params.ready);
  const some = state === "ready" && data && data.people > 0;
  const photo = (_: Person) => !sample;

  return (
    <div className="grid items-center gap-10 lg:grid-cols-[minmax(0,1fr)_400px] lg:gap-14">
      <div className="flex flex-col gap-5">
        <SampleNote shown={sample} />
        <h2 id="board-title" className="text-title-1-semibold text-text-primary sm:text-display-4-semibold">
          The global AI leaderboard
        </h2>
        <p className="max-w-2xl text-headline-regular text-text-secondary">
          Where your year with Claude Code and Codex sits among everyone who joined, and the people who chose to show their GitHub name.
        </p>
        {some && (
          <div className="flex flex-wrap gap-x-8 gap-y-3">
            <Figure label={`${data.people === 1 ? "Person" : "People"} in ${data.year}`} value={int(data.people)} />
            <Figure label="Middle tokens" value={MEASURES.tokens.big(data.middle.tokens)} />
            <Figure label="Middle days used" value={int(data.middle.days)} />
            <Figure label="Middle streak" value={`${int(data.middle.streak)} days`} />
          </div>
        )}
        <p className="max-w-2xl text-body-regular text-text-secondary">
          Paddock asks when it opens: sign in with GitHub, then <b className="font-medium text-text-primary">Join</b>. Only this year’s totals are sent, once a
          day, never prompts or project names. Your name shows only if you choose, and only once GitHub confirms it’s yours. Leave any time, in{" "}
          <b className="font-medium text-text-primary">Settings › You</b>, to delete what you sent. The server is open source, in{" "}
          <a className="text-accent-600 underline-offset-2 hover:underline" href="https://github.com/barath-dev/paddock/tree/main/index">
            index/
          </a>
          .
        </p>
        <ButtonLink href="/leaderboard/" variant="primary" leadingIcon={RiTrophyLine} className="self-start">
          See the full leaderboard
        </ButtonLink>
      </div>
      {state === "down" ? (
        <p className="rounded-3xl border border-border-button-default bg-background-primary-default p-6 text-body-regular text-text-secondary">
          The leaderboard can’t be reached just now. Try again in a minute.
        </p>
      ) : state === "empty" ? (
        <p className="rounded-3xl border border-border-button-default bg-background-primary-default p-6 text-body-regular text-text-secondary">
          {data && data.people
            ? `${int(data.people)} ${data.people === 1 ? "person has" : "people have"} joined, and no one has chosen to be shown yet.`
            : "No one has joined yet. Be the first: Paddock asks when it opens."}
        </p>
      ) : (
        <Podium people={state === "ready" && data ? data.leaderboard.slice(0, 3) : []} by="tokens" you="" photo={photo} loading={state === "loading"} />
      )}
    </div>
  );
}
