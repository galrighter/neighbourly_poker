import { normalizePlayerName } from "./normalize";
import {
  assignTransactionsToGames,
  buildGamesFromTransactions,
  type TransactionForStats,
} from "./stats";

/**
 * חלון שבו משיכה נחשבת לתשלום מאוחר על המשחק הקודם. לעיתים קרובות מחלקים את
 * הקופה של המשחק הקודם רק כשמתיישבים למשחק הבא — והמשיכה נרשמת דקות אחרי
 * הכניסה הראשונה שלו.
 */
export const LATE_REDEEM_MINUTES = 60;

export type SeriesInterval = "game" | "week" | "month";

/** תוצאות נטו לפי משחק. ניתן לסריאליזציה — עובר מהשרת לקומפוננטת לקוח. */
export interface PlayerGameResults {
  /** זמן תחילת כל משחק (ISO), מהישן לחדש. */
  games: string[];
  players: PlayerResults[];
}

export interface PlayerResults {
  playerKey: string;
  playerName: string;
  gamesAttended: number;
  net: number;
  /** [אינדקס המשחק, נטו במשחק, האם השתתף] — רק משחקים שיש בהם תנועה לשחקן. */
  results: [gameIndex: number, net: number, attended: boolean][];
}

/**
 * תוצאת נטו של כל שחקן בכל משחק שהתחיל בטווח [fromDate, toExclusive).
 * משחקים, שיוך עסקאות וזהות שחקן — בדיוק כמו בדשבורד, ולכן סכום התוצאות של
 * שחקן שווה תמיד לנטו שלו בדירוג המלא לאותו טווח. ההבדל היחיד: משיכה מאוחרת
 * (ראו LATE_REDEEM_MINUTES) נרשמת על המשחק הקודם — רק אם גם הוא בטווח והשחקן
 * שילם בו, כך שהסכום לטווח אינו משתנה.
 */
export function computePlayerGameResults(
  transactions: TransactionForStats[],
  bounds: { fromDate: Date; toExclusive: Date }
): PlayerGameResults {
  const active = transactions.filter((t) => !t.excludedFromStats);
  const { games, transactionGameMap } = assignTransactionsToGames(
    active,
    buildGamesFromTransactions(active)
  );
  const selected = games.filter(
    (g) => g.startAt >= bounds.fromDate && g.startAt < bounds.toExclusive
  );
  const gameIndex = new Map(selected.map((g, i) => [g.id, i]));

  const byId = new Map(active.map((t) => [t.id, t]));
  const attendedKeys = selected.map(
    (g) =>
      new Set(g.paymentTransactionIds.map((id) => normalizePlayerName(byId.get(id)!.playerName)))
  );

  const byPlayer = new Map<string, { name: string; nets: Map<number, number> }>();
  for (const t of active) {
    let index = gameIndex.get(transactionGameMap.get(t.id) ?? "");
    if (index === undefined) continue;
    const key = normalizePlayerName(t.playerName);

    if (t.effectiveAmount < 0 && index > 0 && attendedKeys[index - 1].has(key)) {
      const sinceStart = t.occurredAt.getTime() - selected[index].startAt.getTime();
      if (sinceStart < LATE_REDEEM_MINUTES * 60_000) index -= 1;
    }

    let player = byPlayer.get(key);
    if (!player) {
      player = { name: t.playerName, nets: new Map() };
      byPlayer.set(key, player);
    }
    player.nets.set(index, (player.nets.get(index) ?? 0) - t.effectiveAmount);
  }

  const players = [...byPlayer.entries()].map(([playerKey, p]): PlayerResults => {
    const results = [...p.nets.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([i, net]): [number, number, boolean] => [i, net, attendedKeys[i].has(playerKey)]);
    return {
      playerKey,
      playerName: p.name,
      gamesAttended: results.filter(([, , attended]) => attended).length,
      net: results.reduce((s, [, net]) => s + net, 0),
      results,
    };
  });
  players.sort(
    (a, b) => b.gamesAttended - a.gamesAttended || a.playerKey.localeCompare(b.playerKey, "he")
  );

  return { games: selected.map((g) => g.startAt.toISOString()), players };
}

export interface SeriesPoint {
  /** תחילת המרווח (ISO): המשחק עצמו, יום ראשון של השבוע או ה־1 בחודש. null = נקודת ההתחלה. */
  start: string | null;
  games: number;
  values: Record<string, { total: number; change: number; attended: boolean }>;
}

function bucketStart(iso: string, interval: SeriesInterval): Date {
  const d = new Date(iso);
  if (interval === "game") return d;
  if (interval === "month") return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
  // השבוע מתחיל ביום ראשון (הזמנים נשמרים כשעון קיר ב־UTC)
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - d.getUTCDay()));
}

function nextBucket(d: Date, interval: "week" | "month"): Date {
  return interval === "month"
    ? new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1))
    : new Date(d.getTime() + 7 * 86_400_000);
}

/**
 * סדרה מצטברת לשחקנים שנבחרו: נקודת התחלה באפס, ואחריה נקודה לכל מרווח.
 * שבועות וחודשים בלי משחקים נשארים על הציר (הקו שטוח), כדי שהזמן לא יתכווץ.
 */
export function buildCumulativeSeries(
  data: PlayerGameResults,
  playerKeys: string[],
  interval: SeriesInterval
): SeriesPoint[] {
  if (data.games.length === 0) return [];

  const starts: string[] = [];
  const gamesInBucket: number[] = [];
  const bucketOfGame: number[] = [];
  for (const iso of data.games) {
    const start = bucketStart(iso, interval);
    if (interval !== "game" && starts.length > 0) {
      let next = nextBucket(new Date(starts[starts.length - 1]), interval);
      while (next <= start) {
        starts.push(next.toISOString());
        gamesInBucket.push(0);
        next = nextBucket(next, interval);
      }
    }
    if (interval === "game" || starts.length === 0) {
      starts.push(start.toISOString());
      gamesInBucket.push(0);
    }
    gamesInBucket[starts.length - 1] += 1;
    bucketOfGame.push(starts.length - 1);
  }

  const points: SeriesPoint[] = [
    { start: null, games: 0, values: {} },
    ...starts.map((start, i): SeriesPoint => ({ start, games: gamesInBucket[i], values: {} })),
  ];
  const byKey = new Map(data.players.map((p) => [p.playerKey, p]));
  for (const key of playerKeys) {
    const change = new Array<number>(starts.length).fill(0);
    const attended = new Array<boolean>(starts.length).fill(false);
    for (const [game, net, played] of byKey.get(key)?.results ?? []) {
      change[bucketOfGame[game]] += net;
      attended[bucketOfGame[game]] ||= played;
    }
    points[0].values[key] = { total: 0, change: 0, attended: false };
    let total = 0;
    for (let i = 0; i < starts.length; i++) {
      total += change[i];
      points[i + 1].values[key] = { total, change: change[i], attended: attended[i] };
    }
  }
  return points;
}

/** גבולות וסימוני ציר עגולים שכוללים תמיד את האפס. */
export function niceTicks(values: number[], target = 6): number[] {
  const min = Math.min(0, ...values);
  const max = Math.max(0, ...values);
  if (min === max) return [-25, 0, 25];
  const raw = (max - min) / target;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = ([1, 2, 2.5, 5, 10].find((m) => m * pow >= raw) ?? 10) * pow;
  const ticks: number[] = [];
  for (let i = Math.floor(min / step); i <= Math.ceil(max / step); i++) ticks.push(i * step);
  return ticks;
}
