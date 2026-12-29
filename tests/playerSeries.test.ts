import { describe, expect, it } from "vitest";
import {
  buildCumulativeSeries,
  computePlayerGameResults,
  niceTicks,
  type PlayerGameResults,
} from "@/lib/playerSeries";
import { computeDashboardStats, type TransactionForStats } from "@/lib/stats";
import { rangeToBounds } from "@/lib/dateRange";

let seq = 0;
function tx(playerName: string, amount: number, iso: string, excluded = false): TransactionForStats {
  return {
    id: `t${++seq}`,
    playerName,
    type: amount > 0 ? "payment" : "redeem",
    rawAmount: amount,
    effectiveAmount: amount,
    occurredAt: new Date(`${iso}Z`),
    excludedFromStats: excluded,
  };
}

const JULY = rangeToBounds({ from: "2026-07-01", to: "2026-07-31" });

// שלושה משחקים: 4.7, 7.7, 21.7. דנה מקבלת את הזכייה של 4.7 רק בתחילת 7.7.
const TXS = [
  tx("דנה", 25, "2026-07-04T21:00:00"),
  tx("יוסי", 50, "2026-07-04T21:10:00"),
  tx("יוסי", 25, "2026-07-07T21:00:00"),
  tx("דנה", -75, "2026-07-07T21:05:00"),
  tx("דנה", 25, "2026-07-07T21:06:00"),
  tx("יוסי", -50, "2026-07-08T01:00:00"),
  tx("יוסי", 25, "2026-07-21T21:00:00"),
  tx("יוסי", 1000, "2026-07-21T21:01:00", true),
];

describe("תוצאות שחקן לפי משחק", () => {
  it("משיכה בתחילת משחק נרשמת על המשחק הקודם שבו השחקן שילם", () => {
    const { games, players } = computePlayerGameResults(TXS, JULY);
    expect(games).toHaveLength(3);
    expect(players.find((p) => p.playerKey === "דנה")!.results).toEqual([
      [0, 50, true],
      [1, -25, true],
    ]);
  });

  it("משיכה בתחילת משחק נשארת בו אם השחקן לא שילם במשחק הקודם", () => {
    const { players } = computePlayerGameResults(
      [
        tx("יוסי", 25, "2026-07-04T21:00:00"),
        tx("יוסי", 25, "2026-07-07T21:00:00"),
        tx("דנה", -10, "2026-07-07T21:05:00"),
      ],
      JULY
    );
    const dana = players.find((p) => p.playerKey === "דנה")!;
    expect(dana.results).toEqual([[1, 10, false]]);
    expect(dana.gamesAttended).toBe(0);
  });

  it("משיכה מאוחרת יותר מחלון הזמן נשארת במשחק שלה", () => {
    const { players } = computePlayerGameResults(TXS, JULY);
    expect(players.find((p) => p.playerKey === "יוסי")!.results).toEqual([
      [0, -50, true],
      [1, 25, true],
      [2, -25, true],
    ]);
  });

  it("הנטו והנוכחות זהים לדשבורד בכל טווח, גם כשהמשחק הקודם מחוץ לטווח", () => {
    for (const range of [
      { from: "2026-07-01", to: "2026-07-31" },
      { from: "2026-07-05", to: "2026-07-31" },
      { from: "2026-07-07", to: "2026-07-07" },
    ]) {
      const bounds = rangeToBounds(range);
      const dashboard = computeDashboardStats(TXS, bounds).players;
      const { players } = computePlayerGameResults(TXS, bounds);
      const pick = (list: { playerKey: string; net: number; gamesAttended: number }[]) =>
        list
          .map((p) => [p.playerKey, p.net, p.gamesAttended])
          .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
      expect(pick(players)).toEqual(pick(dashboard));
    }
  });
});

describe("סדרה מצטברת", () => {
  const data = computePlayerGameResults(TXS, JULY);
  const totals = (interval: "game" | "week" | "month", key: string) =>
    buildCumulativeSeries(data, [key], interval).map((p) => p.values[key].total);

  it("לפי משחק — מתחילה באפס ונשארת שטוחה במשחק שהשחקן נעדר ממנו", () => {
    expect(totals("game", "דנה")).toEqual([0, 50, 25, 25]);
    const last = buildCumulativeSeries(data, ["דנה"], "game")[3];
    expect(last.values["דנה"]).toEqual({ total: 25, change: 0, attended: false });
  });

  it("לפי שבוע — מתחיל ביום ראשון, ושבוע בלי משחקים נשאר על הציר", () => {
    const points = buildCumulativeSeries(data, ["יוסי"], "week");
    // 4.7.2026 הוא שבת, ולכן שייך לשבוע של 28.6
    expect(points.map((p) => p.start?.slice(0, 10) ?? null)).toEqual([
      null, "2026-06-28", "2026-07-05", "2026-07-12", "2026-07-19",
    ]);
    expect(points.map((p) => p.games)).toEqual([0, 1, 1, 0, 1]);
    expect(totals("week", "יוסי")).toEqual([0, -50, -25, -25, -50]);
  });

  it("לפי חודש — חוצה שנה ומשלים חודשים ריקים", () => {
    const acrossYear: PlayerGameResults = {
      games: ["2025-11-30T21:00:00.000Z", "2026-02-01T21:00:00.000Z"],
      players: [
        { playerKey: "א", playerName: "א", gamesAttended: 2, net: 5, results: [[0, 10, true], [1, -5, true]] },
      ],
    };
    const points = buildCumulativeSeries(acrossYear, ["א"], "month");
    expect(points.map((p) => p.start?.slice(0, 7) ?? null)).toEqual([
      null, "2025-11", "2025-12", "2026-01", "2026-02",
    ]);
    expect(points.map((p) => p.values["א"].total)).toEqual([0, 10, 10, 10, 5]);
  });

  it("הנקודה האחרונה זהה בכל המרווחים", () => {
    for (const key of ["דנה", "יוסי"]) {
      const finals = (["game", "week", "month"] as const).map((i) => totals(i, key).at(-1));
      expect(new Set(finals).size).toBe(1);
    }
  });

  it("שחקן שלא קיים בטווח מקבל קו אפס, וטווח ריק מחזיר סדרה ריקה", () => {
    expect(totals("month", "לא קיים")).toEqual([0, 0]);
    expect(buildCumulativeSeries({ games: [], players: [] }, ["דנה"], "game")).toEqual([]);
  });
});

describe("סימוני ציר", () => {
  it("עגולים, כוללים אפס ומכסים את כל הערכים", () => {
    for (const values of [[0, 6408], [-6706, 0], [-320, 5236], [12, 40], [-1, -2]]) {
      const ticks = niceTicks(values);
      expect(ticks).toContain(0);
      expect(ticks[0]).toBeLessThanOrEqual(Math.min(...values));
      expect(ticks[ticks.length - 1]).toBeGreaterThanOrEqual(Math.max(...values));
      expect(ticks.length).toBeLessThanOrEqual(8);
    }
    expect(niceTicks([0, 0])).toEqual([-25, 0, 25]);
  });
});
