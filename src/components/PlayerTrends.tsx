"use client";

import { useMemo, useState } from "react";
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  buildCumulativeSeries,
  niceTicks,
  type PlayerGameResults,
  type SeriesInterval,
  type SeriesPoint,
} from "@/lib/playerSeries";
import { formatInt, formatMonth, formatMonthShort, formatShortDate, POINTS_UNIT } from "@/lib/format";

/**
 * סדר הצבעים קבוע ונבדק לעיוורון צבעים על רקע הפאנל — לא לערבב ולא להוסיף גוונים.
 * לכן אפשר להשוות עד 8 שחקנים בו־זמנית.
 */
const SERIES_COLORS = [
  "#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2", "#ec4647",
];
const SURFACE = "#fffdf4";
const AXIS_STYLE = { fontSize: 11, fill: "#4a5d50" };
/** מרווח מינימלי בין נקודות סימון (px) — צפוף מזה הקו נראה מקווקו. */
const MIN_DOT_SPACING = 20;
const PLOT_HEIGHT = 340;
const END_LABEL_WIDTH = 104;

const INTERVALS: { key: SeriesInterval; label: string }[] = [
  { key: "game", label: "לפי משחק" },
  { key: "week", label: "לפי שבוע" },
  { key: "month", label: "לפי חודש" },
];

/** מספר חתום; dir=ltr כדי שהסימן יישאר משמאל למספר גם בתוך טקסט עברי. */
function Signed({ value, className = "" }: { value: number; className?: string }) {
  const rounded = Math.round(value);
  const sign = rounded > 0 ? "+" : rounded < 0 ? "-" : "";
  return (
    <span dir="ltr" className={className}>
      {sign}
      {formatInt(Math.abs(rounded))}
    </span>
  );
}

function LineKey({ color }: { color: string }) {
  return (
    <span
      aria-hidden
      className="inline-block h-[3px] w-4 shrink-0 rounded-full"
      style={{ backgroundColor: color }}
    />
  );
}

function pointTitle(point: SeriesPoint, interval: SeriesInterval): string {
  if (!point.start) return "תחילת הטווח";
  const date = new Date(point.start);
  if (interval === "game") return `משחק ${formatShortDate(date)}`;
  const games = point.games === 1 ? "משחק אחד" : `${formatInt(point.games)} משחקים`;
  const name =
    interval === "month"
      ? formatMonth(point.start.slice(0, 7))
      : `שבוע שמתחיל ב־${formatShortDate(date)}`;
  return `${name} · ${games}`;
}

function tickLabel(point: SeriesPoint | undefined, interval: SeriesInterval, withYear: boolean) {
  if (!point?.start) return "";
  if (interval === "month") return formatMonthShort(point.start.slice(0, 7));
  const d = new Date(point.start);
  const dayMonth = `${d.getUTCDate()}.${d.getUTCMonth() + 1}`;
  return withYear ? `${dayMonth}.${String(d.getUTCFullYear()).slice(2)}` : dayMonth;
}

export default function PlayerTrends({ data }: { data: PlayerGameResults }) {
  const [interval, setInterval] = useState<SeriesInterval>("game");
  // מקום קבוע לכל שחקן שנבחר: הסרת שחקן אינה צובעת מחדש את האחרים
  const [slots, setSlots] = useState<(string | null)[]>(() =>
    SERIES_COLORS.map((_, i) => (i === 0 ? (data.players[0]?.playerKey ?? null) : null))
  );
  // השם נשמר גם כשעוברים לטווח שבו השחקן לא שיחק
  const [names, setNames] = useState<Record<string, string>>({});
  const [chartWidth, setChartWidth] = useState(0);

  const byKey = useMemo(() => new Map(data.players.map((p) => [p.playerKey, p])), [data]);
  const nameOf = (key: string) => byKey.get(key)?.playerName ?? names[key] ?? key;

  const selected = slots.flatMap((key, i) => (key ? [{ key, color: SERIES_COLORS[i] }] : []));
  const isFull = selected.length === SERIES_COLORS.length;
  const selectedKeys = selected.map((s) => s.key).join("|");
  const points = useMemo(
    () => buildCumulativeSeries(data, selectedKeys ? selectedKeys.split("|") : [], interval),
    [data, selectedKeys, interval]
  );

  const toggle = (key: string) => {
    setNames((prev) => ({ ...prev, [key]: nameOf(key) }));
    setSlots((prev) => {
      if (prev.includes(key)) return prev.map((k) => (k === key ? null : k));
      const free = prev.indexOf(null);
      return free === -1 ? prev : prev.map((k, i) => (i === free ? key : k));
    });
  };

  const chips = [
    ...data.players.map((p) => p.playerKey),
    ...selected.map((s) => s.key).filter((key) => !byKey.has(key)),
  ];

  const ticks = niceTicks(
    points.flatMap((p) => selected.map((s) => p.values[s.key]?.total ?? 0))
  );
  const lastPoint = points[points.length - 1];
  const withYear =
    points.length > 1 && points[1].start!.slice(0, 4) !== lastPoint.start!.slice(0, 4);
  const showDots = chartWidth / points.length >= MIN_DOT_SPACING;

  // שמות בקצות הקווים — רק כשיש מקום והם לא נערמים; אחרת המקרא שמעל הגרף מספיק
  const span = ticks[ticks.length - 1] - ticks[0];
  const ends = selected
    .map((s) => ((lastPoint?.values[s.key]?.total ?? 0) / span) * (PLOT_HEIGHT - 50))
    .sort((a, b) => a - b);
  const showEndLabels =
    chartWidth >= 640 &&
    selected.length >= 2 &&
    selected.length <= 4 &&
    ends.every((y, i) => i === 0 || y - ends[i - 1] >= 16);

  if (data.games.length === 0) {
    return (
      <div className="poker-card p-8 text-center text-sm text-poker-text/60">
        אין משחקים בטווח שנבחר
      </div>
    );
  }

  return (
    <>
      <div className="mb-6 space-y-3 rounded-2xl border border-poker-gold/40 bg-black/25 p-3 sm:p-4">
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="מרווח הגרף">
          <span className="text-sm font-bold text-poker-cream/90">מרווח:</span>
          {INTERVALS.map((option) => (
            <button
              key={option.key}
              type="button"
              aria-pressed={interval === option.key}
              onClick={() => setInterval(option.key)}
              className={`quick-range-btn ${interval === option.key ? "quick-range-btn-active" : ""}`}
            >
              {option.label}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="בחירת שחקנים">
          <span className="text-sm font-bold text-poker-cream/90">שחקנים:</span>
          {chips.map((key) => {
            const color = selected.find((s) => s.key === key)?.color;
            return (
              <button
                key={key}
                type="button"
                aria-pressed={Boolean(color)}
                disabled={!color && isFull}
                onClick={() => toggle(key)}
                className={`flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-40 ${
                  color
                    ? "border-poker-panel bg-poker-panel text-poker-text"
                    : "border-poker-gold/50 text-poker-cream/90 hover:bg-poker-gold/20"
                }`}
              >
                {color ? <LineKey color={color} /> : null}
                {nameOf(key)}
              </button>
            );
          })}
        </div>
        <p className="text-xs text-poker-cream/50">
          לוחצים על שם כדי להוסיף או להסיר. אפשר להשוות עד {SERIES_COLORS.length} שחקנים.
        </p>
      </div>

      <div className="poker-card p-4">
        <h2 className="text-sm font-extrabold text-poker-text/80">
          רווח/הפסד מצטבר מתחילת הטווח ({POINTS_UNIT})
        </h2>
        {selected.length === 0 ? (
          <p className="py-20 text-center text-sm text-poker-text/60">בחר שחקן אחד או יותר</p>
        ) : (
          <>
            <ul className="mb-3 mt-2 flex flex-wrap gap-x-5 gap-y-1.5 text-sm">
              {selected.map((s) => {
                const games = byKey.get(s.key)?.gamesAttended ?? 0;
                return (
                  <li key={s.key} className="flex items-center gap-1.5">
                    <LineKey color={s.color} />
                    <span className="text-poker-text/75">{nameOf(s.key)}</span>
                    <Signed value={lastPoint.values[s.key].total} className="font-extrabold" />
                    <span className="text-xs text-poker-text/50">
                      {games === 0 ? "לא שיחק בטווח" : `${formatInt(games)} משחקים`}
                    </span>
                  </li>
                );
              })}
            </ul>
            <div dir="ltr" style={{ height: PLOT_HEIGHT }}>
              <ResponsiveContainer width="100%" height="100%" onResize={(w) => setChartWidth(w)}>
                <LineChart
                  data={points}
                  margin={{ top: 8, right: showEndLabels ? END_LABEL_WIDTH : 10, bottom: 0, left: 0 }}
                >
                  <CartesianGrid vertical={false} stroke="#ece6d2" />
                  <XAxis
                    dataKey={(p: SeriesPoint) => points.indexOf(p)}
                    tick={AXIS_STYLE}
                    tickLine={false}
                    stroke="#d8d1ba"
                    minTickGap={18}
                    tickFormatter={(i: number) => tickLabel(points[i], interval, withYear)}
                  />
                  <YAxis
                    tick={AXIS_STYLE}
                    tickLine={false}
                    axisLine={false}
                    width={48}
                    ticks={ticks}
                    domain={[ticks[0], ticks[ticks.length - 1]]}
                    tickFormatter={(v: number) => formatInt(v)}
                  />
                  <ReferenceLine y={0} stroke="#8d9a90" />
                  <Tooltip
                    isAnimationActive={false}
                    cursor={{ stroke: "#8d9a90", strokeWidth: 1 }}
                    content={({ active, payload }) => {
                      const point = payload?.[0]?.payload as SeriesPoint | undefined;
                      if (!active || !point) return null;
                      const rows = selected
                        .map((s) => ({ ...s, ...point.values[s.key] }))
                        .sort((a, b) => b.total - a.total);
                      return (
                        <div
                          dir="rtl"
                          className="gold-border rounded-lg bg-poker-panel px-3 py-2 text-xs shadow-lg"
                        >
                          <p className="mb-1.5 text-poker-text/60">{pointTitle(point, interval)}</p>
                          {rows.map((r) => (
                            <div key={r.key} className="flex items-center gap-1.5 py-0.5">
                              <LineKey color={r.color} />
                              <Signed value={r.total} className="font-extrabold text-poker-text" />
                              <span className="text-poker-text/70">{nameOf(r.key)}</span>
                              {point.start ? (
                                <span className="ms-auto ps-3 text-poker-text/50">
                                  {r.attended || r.change !== 0 ? (
                                    <>
                                      שינוי <Signed value={r.change} />
                                    </>
                                  ) : (
                                    "לא שיחק"
                                  )}
                                </span>
                              ) : null}
                            </div>
                          ))}
                        </div>
                      );
                    }}
                  />
                  {selected.map((s) => (
                    <Line
                      key={s.key}
                      type="linear"
                      dataKey={(p: SeriesPoint) => p.values[s.key]?.total}
                      name={nameOf(s.key)}
                      stroke={s.color}
                      strokeWidth={2}
                      strokeLinejoin="round"
                      strokeLinecap="round"
                      isAnimationActive={false}
                      activeDot={{ r: 5, stroke: SURFACE, strokeWidth: 2 }}
                      dot={({ cx, cy, index, payload }) =>
                        (showDots && (payload as SeriesPoint).values[s.key]?.attended) ||
                        index === points.length - 1 ? (
                          <circle
                            key={index}
                            cx={cx}
                            cy={cy}
                            r={4}
                            fill={s.color}
                            stroke={SURFACE}
                            strokeWidth={2}
                          />
                        ) : (
                          <g key={index} />
                        )
                      }
                      label={
                        showEndLabels
                          ? ({ x, y, index }) =>
                              index === points.length - 1 ? (
                                <text key={index} x={x + 10} y={y + 4} fontSize={12} fill="#102015">
                                  {nameOf(s.key)}
                                </text>
                              ) : (
                                <g key={index} />
                              )
                          : false
                      }
                    />
                  ))}
                </LineChart>
              </ResponsiveContainer>
            </div>

            <details className="mt-3 border-t border-poker-goldBorder/30 pt-3">
              <summary className="cursor-pointer text-sm font-bold text-poker-text/70">
                הנתונים בטבלה
              </summary>
              <div className="mt-2 max-h-96 overflow-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="sticky top-0 bg-poker-panel2 text-xs font-bold text-poker-text/60">
                      <th className="px-3 py-2 text-right">
                        {interval === "game" ? "משחק" : interval === "week" ? "שבוע מ־" : "חודש"}
                      </th>
                      {selected.map((s) => (
                        <th key={s.key} className="whitespace-nowrap px-3 py-2 text-right">
                          {nameOf(s.key)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-poker-goldBorder/20 [font-variant-numeric:tabular-nums]">
                    {points
                      .slice(1)
                      .reverse()
                      .map((p) => (
                        <tr key={p.start}>
                          <td className="whitespace-nowrap px-3 py-1.5 text-poker-text/70">
                            {interval === "month"
                              ? formatMonth(p.start!.slice(0, 7))
                              : formatShortDate(new Date(p.start!))}
                          </td>
                          {selected.map((s) => {
                            const v = p.values[s.key];
                            return (
                              <td key={s.key} className="whitespace-nowrap px-3 py-1.5">
                                <Signed value={v.total} className="font-bold" />{" "}
                                {v.attended || v.change !== 0 ? (
                                  <span className="text-xs text-poker-text/50">
                                    (<Signed value={v.change} />)
                                  </span>
                                ) : null}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
              <p className="mt-2 text-xs text-poker-text/50">בסוגריים: השינוי באותו מרווח.</p>
            </details>
          </>
        )}
      </div>
    </>
  );
}
