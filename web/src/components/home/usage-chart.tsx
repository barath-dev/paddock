"use client";

import { useMemo, useRef, useState } from "react";
import { ToggleButton } from "react-aria-components";
import { SegmentedControl, SegmentedControlItem } from "@/components/base/segmented-control/segmented-control";
import { cx } from "@/utils/cx";

/**
 * Where the tokens went: thirty made-up days for three accounts, stacked by account. Count all
 * tokens, leave out cache reads, or only what was written back. Point at a day (or focus the
 * chart and use the arrow keys) to read it; the legend hides and shows accounts; the numbers
 * are also there as a table.
 */
const ACCOUNTS = ["work", "personal", "client"] as const;
type Account = (typeof ACCOUNTS)[number];
type Measure = "all" | "fresh" | "out";
type Day = { date: Date; values: Record<Account, Record<Measure, number>> };

const DAYS = 30;
const FILL: Record<Account, string> = { work: "fill-account-work", personal: "fill-account-personal", client: "fill-account-client" };
const SWATCH: Record<Account, string> = { work: "bg-account-work", personal: "bg-account-personal", client: "bg-account-client" };
const MEASURE_NAMES: Record<Measure, string> = { all: "All tokens", fresh: "Without cache reads", out: "Output only" };

const trim = (v: number, digits: number) => v.toFixed(digits).replace(/\.0+$/, "");
const tok = (n: number) =>
  n >= 1e9 ? `${trim(n / 1e9, 2)}B` : n >= 1e7 ? `${Math.round(n / 1e6)}M` : n >= 1e6 ? `${trim(n / 1e6, 1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : String(n);
const dayName = (d: Date, opts: Intl.DateTimeFormatOptions = { weekday: "short", day: "numeric", month: "short" }) => d.toLocaleDateString("en-GB", opts);

/** Made-up days, the same on every visit: a seeded random walk per account. */
function makeDays(): Day[] {
  let seed = 20261124;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
  const today = new Date();
  today.setHours(12, 0, 0, 0);
  return Array.from({ length: DAYS }, (_, i) => {
    const date = new Date(today);
    date.setDate(today.getDate() - (DAYS - 1 - i));
    const weekend = date.getDay() === 0 || date.getDay() === 6;
    const zero = { all: 0, fresh: 0, out: 0 };
    // Now and then a day off altogether.
    if (rand() < (weekend ? 0.3 : 0.05)) return { date, values: { work: zero, personal: zero, client: zero } };
    const all: Record<Account, number> = {
      work: weekend ? (rand() < 0.2 ? 0.8e6 + rand() * 1.2e6 : 0) : 3.2e6 + rand() * 4.6e6 + (rand() < 0.08 ? 6e6 : 0),
      personal: weekend ? 1.6e6 + rand() * 2.8e6 : rand() < 0.55 ? 0.3e6 + rand() * 1.1e6 : 0,
      client: rand() < 0.5 ? 1.2e6 + rand() * 3.4e6 : 0,
    };
    const values = {} as Day["values"];
    for (const a of ACCOUNTS) {
      const v = Math.round(all[a]);
      values[a] = { all: v, fresh: Math.round(v * (0.024 + rand() * 0.018)), out: Math.round(v * (0.004 + rand() * 0.004)) };
    }
    return { date, values };
  });
}

function niceMax(v: number) {
  const raw = v / 3;
  const p = 10 ** Math.floor(Math.log10(raw || 1));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * p).find((x) => x >= raw)!;
  return { max: step * 3, step };
}

// The plot, in the SVG's own units.
const W = 640;
const H = 250;
const PAD = { l: 46, r: 6, t: 10, b: 28 };
const SLOT = (W - PAD.l - PAD.r) / DAYS;
const BAR = Math.min(13, SLOT - 5);

export default function UsageChart() {
  // Built in the browser, so the days end today wherever the page is read.
  const days = useMemo(makeDays, []);
  const [measure, setMeasure] = useState<Measure>("all");
  const [shown, setShown] = useState<Set<Account>>(new Set(ACCOUNTS));
  const [at, setAt] = useState(-1);
  const plot = useRef<HTMLDivElement>(null);

  const valueOf = (d: Day, a: Account) => (shown.has(a) ? d.values[a][measure] : 0);
  const totalOf = (d: Day) => ACCOUNTS.reduce((n, a) => n + valueOf(d, a), 0);
  const totals = days.map(totalOf);
  const { max, step } = niceMax(Math.max(1, ...totals));
  const y = (v: number) => PAD.t + (H - PAD.t - PAD.b) * (1 - v / max);
  const sum = totals.reduce((n, v) => n + v, 0);
  const top = totals.indexOf(Math.max(...totals));
  const used = totals.filter((v) => v > 0).length;
  const showing = ACCOUNTS.filter((a) => shown.has(a));

  // Where the tip sits: over the day's bar, kept inside the chart.
  const tip = (() => {
    if (at < 0 || !plot.current) return null;
    const box = plot.current.getBoundingClientRect();
    const k = box.width / W;
    return { left: Math.min(box.width - 90, Math.max(90, (PAD.l + at * SLOT + SLOT / 2) * k)), top: Math.max(70, y(totals[at]) * k - 10) };
  })();

  return (
    <figure className="flex flex-col gap-5 rounded-3xl border border-border-button-default bg-background-primary-default p-4 shadow-[0_30px_60px_-36px_rgba(10,18,26,0.35)] sm:p-6">
      <SegmentedControl
        aria-label="What to count"
        selectedKeys={[measure]}
        onSelectionChange={(keys) => {
          const next = [...keys][0] as Measure | undefined;
          if (next) setMeasure(next);
        }}
        className="max-w-full self-start overflow-x-auto [scrollbar-width:none]"
      >
        {(Object.keys(MEASURE_NAMES) as Measure[]).map((m) => (
          <SegmentedControlItem key={m} id={m} className="px-2 sm:px-2.5">
            {MEASURE_NAMES[m]}
          </SegmentedControlItem>
        ))}
      </SegmentedControl>

      <dl className="grid grid-cols-3 gap-4">
        {[
          { label: "Last 30 days", value: tok(sum), note: measure === "all" ? "tokens" : measure === "fresh" ? "without cache reads" : "output tokens" },
          { label: "Busiest day", value: dayName(days[top].date), note: tok(totals[top]) },
          { label: "Days used", value: `${used} of ${DAYS}`, note: "with any tokens" },
        ].map((kpi) => (
          <div key={kpi.label} className="flex min-w-0 flex-col">
            <dt className="text-caption-1-regular text-text-secondary">{kpi.label}</dt>
            <dd className="text-title-2-semibold tabular-nums text-text-primary sm:text-title-1-semibold">{kpi.value}</dd>
            <dd className="truncate text-caption-1-regular text-text-tertiary">{kpi.note}</dd>
          </div>
        ))}
      </dl>

      <div
        ref={plot}
        className="relative rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring focus-visible:ring-offset-4 focus-visible:ring-offset-background-primary-default"
        tabIndex={0}
        role="img"
        aria-label={`Tokens each day for the last 30 days, by account. ${MEASURE_NAMES[measure]}. The left and right arrow keys read each day.`}
        onPointerLeave={() => setAt(-1)}
        onFocus={() => at < 0 && setAt(DAYS - 1)}
        onBlur={() => setAt(-1)}
        onKeyDown={(e) => {
          const to = ({ ArrowRight: at + 1, ArrowLeft: at < 0 ? DAYS - 1 : at - 1, Home: 0, End: DAYS - 1 } as Record<string, number>)[e.key];
          if (to === undefined) return;
          e.preventDefault();
          setAt(Math.max(0, Math.min(DAYS - 1, to)));
        }}
      >
        <svg viewBox={`0 0 ${W} ${H}`} aria-hidden className="block h-auto w-full overflow-visible">
          {Array.from({ length: Math.floor(max / step) + 1 }, (_, k) => k * step).map((v) => (
            <g key={v}>
              <line x1={PAD.l} x2={W - PAD.r} y1={y(v)} y2={y(v)} className={v === 0 ? "stroke-text-tertiary" : "stroke-separator-border"} strokeWidth={1} />
              <text x={PAD.l - 8} y={y(v) + 4} textAnchor="end" className="fill-text-tertiary text-[11px] tabular-nums">
                {v === 0 ? "0" : tok(v)}
              </text>
            </g>
          ))}
          {days.map((d, i) => {
            const x = PAD.l + i * SLOT + (SLOT - BAR) / 2;
            const parts = ACCOUNTS.filter((a) => valueOf(d, a) > 0);
            let base = 0;
            return (
              <g key={i} className={cx("transition-opacity duration-150", at >= 0 && at !== i && "opacity-40")}>
                {parts.map((a, k) => {
                  const v = valueOf(d, a);
                  const y0 = y(base);
                  const y1 = y(base + v);
                  base += v;
                  // A 2px gap of the card between stacked parts; the top part gets rounded corners.
                  const h = Math.max(0, y0 - y1 - (k > 0 ? 2 : 0));
                  if (h <= 0) return null;
                  const t = y0 - (k > 0 ? 2 : 0) - h;
                  if (k === parts.length - 1) {
                    const r = Math.min(4, h, BAR / 2);
                    return <path key={a} className={FILL[a]} d={`M${x},${t + h} V${t + r} Q${x},${t} ${x + r},${t} H${x + BAR - r} Q${x + BAR},${t} ${x + BAR},${t + r} V${t + h} Z`} />;
                  }
                  return <rect key={a} className={FILL[a]} x={x} y={t} width={BAR} height={h} />;
                })}
                {/* Week labels under every seventh day, counting back from today. */}
                {(DAYS - 1 - i) % 7 === 0 && (
                  <text x={x + BAR / 2} y={H - 8} textAnchor="middle" className="fill-text-tertiary text-[11px]">
                    {i === DAYS - 1 ? "Today" : dayName(d.date, { day: "numeric", month: "short" })}
                  </text>
                )}
                {/* What the pointer catches: the whole column, wider than the bar. */}
                <rect x={PAD.l + i * SLOT} y={PAD.t} width={SLOT} height={H - PAD.t - PAD.b} className="cursor-crosshair fill-transparent" onPointerMove={() => setAt(i)} />
              </g>
            );
          })}
        </svg>
        {tip && (
          <div
            className="pointer-events-none absolute z-10 min-w-44 -translate-x-1/2 -translate-y-full rounded-xl border border-border-button-default bg-background-primary-default px-3 py-2.5 text-caption-1-regular shadow-dropdown"
            style={{ left: tip.left, top: tip.top }}
          >
            <p className="mb-1 text-caption-1-semibold text-text-primary">
              {dayName(days[at].date, { weekday: "long", day: "numeric", month: "long" })}: {tok(totals[at])}
            </p>
            {showing.map((a) => (
              <p key={a} className="flex items-center gap-2 tabular-nums text-text-secondary">
                <i className={cx("size-2.5 rounded-[3px]", SWATCH[a])} />
                {a}
                <span className="ms-auto font-medium text-text-primary">{days[at].values[a][measure] ? tok(days[at].values[a][measure]) : "–"}</span>
              </p>
            ))}
          </div>
        )}
      </div>

      <div className="flex flex-wrap gap-2" role="group" aria-label="Accounts shown">
        {ACCOUNTS.map((a) => (
          <ToggleButton
            key={a}
            isSelected={shown.has(a)}
            onChange={(on) => {
              // One account always stays shown.
              if (!on && shown.size === 1) return;
              const next = new Set(shown);
              if (on) next.add(a);
              else next.delete(a);
              setShown(next);
            }}
            className={({ isSelected }) =>
              cx(
                "inline-flex cursor-pointer items-center gap-2 rounded-full bg-background-secondary-default px-3 py-1.5 text-body-medium outline-none transition-colors duration-150 hover:bg-background-secondary-hover focus-visible:ring-2 focus-visible:ring-border-focus-ring",
                isSelected ? "text-text-primary" : "text-text-tertiary line-through",
              )
            }
          >
            {({ isSelected }) => (
              <>
                <i className={cx("size-2.5 rounded-[3px]", SWATCH[a], !isSelected && "opacity-30")} />
                {a}
              </>
            )}
          </ToggleButton>
        ))}
      </div>

      <details className="group rounded-2xl border border-separator-border">
        <summary className="cursor-pointer list-none rounded-2xl px-4 py-2.5 text-body-medium text-text-primary outline-none hover:bg-background-secondary-default focus-visible:ring-2 focus-visible:ring-border-focus-ring">
          <span className="group-open:hidden">Show the numbers</span>
          <span className="hidden group-open:inline">Hide the numbers</span>
        </summary>
        <div className="max-h-72 overflow-auto border-t border-separator-border">
          <table className="bui-table bui-table-sm tabular-nums">
            <thead>
              <tr>
                <th scope="col">Day</th>
                {showing.map((a) => (
                  <th key={a} scope="col" className="text-end!">
                    {a}
                  </th>
                ))}
                <th scope="col" className="text-end!">
                  Total
                </th>
              </tr>
            </thead>
            <tbody>
              {[...days].reverse().map((d) => (
                <tr key={d.date.toISOString()}>
                  <th scope="row" className="border-0! bg-transparent! text-start font-normal text-text-secondary!">
                    {dayName(d.date)}
                  </th>
                  {showing.map((a) => (
                    <td key={a} className="text-end">
                      {d.values[a][measure] ? tok(d.values[a][measure]) : "–"}
                    </td>
                  ))}
                  <td className="text-end font-medium">{tok(totalOf(d))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>

      <figcaption className="text-caption-1-regular text-text-tertiary">
        Made-up numbers for three accounts. Paddock shows yours, from the conversations on your computer.
      </figcaption>
    </figure>
  );
}
