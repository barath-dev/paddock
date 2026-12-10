"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import { RiVipCrownFill } from "@remixicon/react";
import { Button } from "@/components/base/buttons/button";
import { SearchField } from "@/components/base/search-field/search-field";
import { Tab, TabList, TabPanel, Tabs } from "@/components/base/tabs/tabs";
import { Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from "@/components/base/table/table";
import { cx } from "@/utils/cx";
import { int, MEASURES, ORDER, type Measure, type Person } from "./data";
import { BoardState, isYou, matching, ModelChip, PersonAvatar, Place, Profile, SampleNote, ShareBar, SkeletonRows, YouBar, YouTag } from "./parts";
import { rememberBy, useIndex, usePageParams } from "./use-index";
import { ShareDialog } from "./share-dialog";
import { Figure, JoinCard, WaitingCard, YourPlace } from "./you-card";

/**
 * The leaderboard page: the table is the main column; beside it, the podium at the top and your
 * card below, staying in view while the table scrolls on a tall enough screen. On a phone the
 * podium and your card come first, then the table.
 */
/** How long to wait for someone who has just joined (?new=1), reading every few seconds. */
const WAIT_SECONDS = 60;
const WAIT_STEP = 3;

export default function Leaderboard() {
  const params = usePageParams();
  const [chosen, setChosen] = useState<Measure | null>(null);
  const by = chosen ?? params.by;
  const { data, state, retry, refresh, sample } = useIndex(by, params.year, params.ready);
  const [query, setQuery] = useState("");
  const [sharing, setSharing] = useState(false);
  // Who you are: from Paddock's link (?you=), or picked here with "This is me" (null: not picked).
  const [picked, setPicked] = useState<string | null>(null);
  const you = picked ?? params.you;
  const choose = (login: string | null) => {
    setPicked(login ? login.toLowerCase() : "");
    const q = new URLSearchParams(location.search);
    if (login) q.set("you", login);
    else q.delete("you");
    q.delete("new");
    const query = q.toString();
    history.replaceState(null, "", `${location.pathname}${query ? `?${query}` : ""}${location.hash}`);
  };
  const aside = useRef<HTMLElement>(null);
  const [asideHeight, setAsideHeight] = useState(0);

  // The side panel's height, so it knows where to pin (below).
  useEffect(() => {
    const el = aside.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setAsideHeight(el.offsetHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const ready = state === "ready" && data;
  const people = data ? matching(data.leaderboard, query) : [];
  const first = data?.leaderboard[0]?.[by] ?? 0;
  const me = data?.leaderboard.find((p) => isYou(p, you));
  // A shared link (/u/<login>/ lands here with ?from=): their place, for someone else to see.
  const shared = !you && params.from ? data?.leaderboard.find((p) => isYou(p, params.from)) : undefined;
  const photo = (p: Person) => !sample || isYou(p, you);

  // Just joined from Paddock: your totals are still on their way, so read again every few
  // seconds until your row is in (or a minute has passed). An empty board counts too: you
  // may be the very first.
  const [waited, setWaited] = useState(0);
  const read = (state === "ready" || state === "empty") && data;
  const expecting = params.justJoined && Boolean(params.you) && Boolean(read) && !me;
  const waiting = expecting && waited < WAIT_SECONDS;
  const late = expecting && waited >= WAIT_SECONDS;
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => {
      setWaited((w) => w + WAIT_STEP);
      refresh();
    }, WAIT_STEP * 1000);
    return () => clearTimeout(timer);
  }, [waiting, waited, refresh]);
  // In: a reload of this address shouldn't wait again.
  useEffect(() => {
    if (!params.justJoined || !me) return;
    const q = new URLSearchParams(location.search);
    q.delete("new");
    const query = q.toString();
    history.replaceState(null, "", `${location.pathname}${query ? `?${query}` : ""}${location.hash}`);
  }, [params.justJoined, me]);

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-8 px-4 py-10 sm:px-6 sm:py-12">
      <div className="flex max-w-2xl flex-col gap-3">
        <SampleNote shown={sample} />
        <h1 className="text-display-4-semibold text-text-primary">Global AI leaderboard</h1>
        <p className="text-headline-regular text-text-secondary">
          Everyone who joined from Paddock and chose to show their GitHub name, ranked by how they used Claude Code and Codex in {params.year}.
        </p>
        {data && data.people > 0 && (
          <div className="mt-3 flex flex-wrap gap-x-8 gap-y-3">
            <Figure label={data.people === 1 ? "Person" : "People"} value={int(data.people)} />
            <Figure label="Middle tokens" value={MEASURES.tokens.big(data.middle.tokens)} />
            <Figure label="Middle days used" value={int(data.middle.days)} />
            <Figure label="Middle streak" value={`${int(data.middle.streak)} days`} />
          </div>
        )}
      </div>

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_360px] xl:grid-cols-[minmax(0,1fr)_380px]">
        {/* The main column: the measure, a search, and everyone. */}
        <section className="min-w-0 overflow-hidden rounded-3xl border border-border-button-default bg-background-primary-default">
          <Tabs
            selectedKey={by}
            onSelectionChange={(key) => {
              setChosen(key as Measure);
              rememberBy(key as Measure);
            }}
            className="gap-0"
          >
            <div className="flex flex-col gap-2 px-3 pt-3 sm:px-5">
              <TabList aria-label="Rank by" className="justify-between border-b-0 sm:justify-start">
                {ORDER.map((m) => (
                  <Tab key={m} id={m} icon={MEASURES[m].icon} className="px-1.5 sm:px-2.5 [&_svg]:hidden sm:[&_svg]:block">
                    <span className="sm:hidden">{MEASURES[m].short}</span>
                    <span className="hidden sm:inline">{MEASURES[m].label}</span>
                  </Tab>
                ))}
              </TabList>
              <SearchField aria-label="Find a name" placeholder="Find a name" size="small" value={query} onChange={setQuery} className="pb-3 sm:w-72" />
            </div>

            {/* React Aria won't let an item's id change in place, so each measure gets a panel of its own. */}
            <TabPanel key={by} id={by} className="border-t border-separator-border">
              {waiting && !ready ? (
                <SkeletonRows />
              ) : !ready ? (
                <BoardState state={state} retry={retry} />
              ) : people.length === 0 ? (
                <p className="px-6 py-12 text-center text-body-regular text-text-secondary">No one shown is called “{query.trim()}”.</p>
              ) : (
                <Table aria-label={`Everyone shown, ranked by ${MEASURES[by].name}`} className="table-fixed [&_th]:border-t-0!">
                  <TableHeader>
                    <TableColumn id="place" className="w-17 ps-4! sm:w-22 sm:ps-5!">
                      Place
                    </TableColumn>
                    <TableColumn id="person" isRowHeader>
                      Person
                    </TableColumn>
                    <TableColumn id="measure" className="w-28 pe-4! text-end! text-text-primary! sm:w-40 sm:pe-5!">
                      <span className="sm:hidden">{MEASURES[by].short}</span>
                      <span className="hidden sm:inline">{MEASURES[by].label}</span>
                    </TableColumn>
                    <TableColumn id="model" className="hidden w-36 pe-5! xl:table-cell">
                      Top model
                    </TableColumn>
                  </TableHeader>
                  <TableBody>
                    {people.map((p) => {
                      const mine = isYou(p, you);
                      return (
                        <TableRow key={p.login} id={p.login} data-login={p.login} className={cx("group", (mine || p === shared) && "bg-you-row")}>
                          <TableCell className="ps-4! sm:ps-5!">
                            <Place place={p.place} />
                          </TableCell>
                          <TableCell>
                            <span className="flex min-w-0 items-center gap-2 sm:gap-2.5">
                              <PersonAvatar login={p.login} photo={photo(p)} />
                              <Profile login={p.login} />
                              {mine && <YouTag />}
                              {!you && (
                                <Button
                                  variant="ghost"
                                  size="xs"
                                  onClick={() => choose(p.login)}
                                  className="ms-auto hidden opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 lg:inline-flex"
                                >
                                  This is me
                                </Button>
                              )}
                            </span>
                          </TableCell>
                          <TableCell className="pe-4! text-end tabular-nums sm:pe-5!">
                            <span className="ms-auto flex w-full max-w-32 flex-col items-end gap-1.5">
                              <span className="text-body-semibold">{MEASURES[by].cell(p[by])}</span>
                              <ShareBar value={p[by]} max={first} />
                            </span>
                          </TableCell>
                          <TableCell className="hidden pe-5! xl:table-cell">
                            <ModelChip id={p.topModel} />
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              )}
            </TabPanel>
          </Tabs>
        </section>

        {/* The side panel: the podium, then you; first on a phone. Beside the table it stays in
            view: pinned under the header when it fits on the screen, and otherwise scrolling with
            the page until its foot is on screen, then pinned there while the table goes on. */}
        <aside
          ref={aside}
          className="order-first flex flex-col gap-4 lg:sticky lg:top-(--pin) lg:order-none"
          style={{ "--pin": `min(5.5rem, calc(100dvh - ${asideHeight}px - 1.5rem))` } as CSSProperties}
        >
          <Podium people={ready ? data.leaderboard.slice(0, 3) : []} by={by} you={you} photo={photo} loading={state === "loading"} />
          {waiting ? (
            <WaitingCard you={params.you} />
          ) : late ? (
            <JoinCard you={params.you} late />
          ) : (
            ready && data.people > 0 && (me ? (
              <YourPlace me={me} data={data} by={by} onShare={() => setSharing(true)} onNotYou={picked ? () => choose(null) : undefined} />
            ) : shared ? (
              <>
                <YourPlace me={shared} data={data} by={by} theirs />
                <JoinCard you={you} people={data.leaderboard} onChoose={choose} />
              </>
            ) : (
              <JoinCard you={you} people={data.leaderboard} onChoose={choose} />
            ))
          )}
        </aside>
      </div>

      <YouBar you={you} data={ready && !expecting ? data : null} by={by} />
      {me && data && <ShareDialog open={sharing} onOpenChange={setSharing} me={me} data={data} by={by} />}
    </div>
  );
}

/** The step each place stands on: first tallest, in its medal's colour. */
const STEPS = {
  1: { height: "h-24", tint: "bg-step-gold text-step-gold-text" },
  2: { height: "h-16", tint: "bg-step-silver text-step-silver-text" },
  3: { height: "h-12", tint: "bg-step-bronze text-step-bronze-text" },
} as const;

export function Podium({
  people,
  by,
  you,
  photo,
  loading,
}: {
  people: Person[];
  by: Measure;
  you: string;
  photo: (p: Person) => boolean;
  loading: boolean;
}) {
  // Second, first, third, so first stands in the middle. A place no one has yet keeps its
  // slot as an empty, dimmed step, so first stays in the middle with only one or two people.
  const slots = [2, 1, 3].map((place) => ({ place: place as 1 | 2 | 3, person: people[place - 1] }));
  return (
    <section aria-label={`Top three by ${MEASURES[by].name}`} className="rounded-3xl border border-border-button-default bg-background-primary-default p-5">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-title-3-medium text-text-primary">Top three</h2>
        <span className="text-caption-1-regular text-text-tertiary">by {MEASURES[by].name}</span>
      </div>
      {people.length === 0 ? (
        <div className="mt-5 grid grid-cols-3 items-end gap-2" aria-hidden>
          {[2, 1, 3].map((place) => (
            <div key={place} className={cx("relative rounded-t-xl bg-background-secondary-default", STEPS[place as 1 | 2 | 3].height, loading && "bui-skeleton")} />
          ))}
        </div>
      ) : (
        <ol className="mt-5 grid grid-cols-3 items-end gap-2">
          {slots.map(({ place, person: p }) => {
            const step = STEPS[place];
            if (!p)
              return (
                <li key={place} aria-hidden className="flex flex-col items-center justify-end">
                  <span className={cx("flex w-full items-start justify-center rounded-t-xl bg-background-secondary-default pt-2 text-title-2-semibold text-text-tertiary opacity-60", step.height)}>
                    {place}
                  </span>
                </li>
              );
            const mine = isYou(p, you);
            return (
              <li key={p.login} data-login={mine ? p.login : undefined} className="flex min-w-0 flex-col items-center text-center">
                {p.place === 1 && <RiVipCrownFill className="mb-1 size-5 text-step-gold-text" aria-hidden />}
                <PersonAvatar
                  login={p.login}
                  photo={photo(p)}
                  size="lg"
                  className={cx(
                    p.place === 1 ? "size-16 text-[24px]" : "size-12 text-[18px]",
                    mine && "ring-2 ring-accent-500 ring-offset-2 ring-offset-background-primary-default",
                  )}
                />
                <Profile login={p.login} className="mt-2 max-w-full text-caption-1-medium" />
                {mine && <YouTag />}
                <span className="mt-0.5 text-headline-semibold tabular-nums text-text-primary">{MEASURES[by].big(p[by])}</span>
                <span className={cx("mt-2 flex w-full items-start justify-center rounded-t-xl pt-2 text-title-2-semibold", step.height, step.tint)}>
                  {p.place}
                </span>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
