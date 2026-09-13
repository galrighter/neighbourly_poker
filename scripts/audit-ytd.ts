/**
 * בדיקת שפיות לסכומי "מתחילת השנה" — קריאה בלבד, לא משנה שום דבר במסד.
 *
 *   npx tsx scripts/audit-ytd.ts
 *   npx tsx scripts/audit-ytd.ts --year 2026 --db file:/opt/playgames/data/prod.db
 *
 * הסקריפט מחשב את סכומי השנה בשתי דרכים בלתי תלויות — כמו הדשבורד (לפי
 * משחקים שהתחילו בטווח) וכסכום גולמי לפי תאריך השורה — ומפרק את ההפרש
 * ביניהן שורה־שורה, כדי שאפשר יהיה לראות אם מספר חריג הוא באג או תכנון.
 * בנוסף הוא מדפיס דגלים לחריגות שמעוותות סכומים בשקט.
 */
import { PrismaClient } from "@prisma/client";
import {
  buildGamesFromTransactions,
  assignTransactionsToGames,
  computeDashboardStats,
  ENTRY_FEE,
  type TransactionForStats,
} from "../src/lib/stats";
import { rangeToBounds } from "../src/lib/dateRange";
import { buildIdentityKey } from "../src/lib/importExcel";
import { israelToday, ymd } from "../src/lib/dateRange";

function arg(name: string): string | null {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : null;
}

const shekel = (n: number) =>
  `${Math.round(n).toLocaleString("he-IL")} ₪`;
const iso = (d: Date) => d.toISOString().slice(0, 16).replace("T", " ");

async function main() {
  const dbUrl = arg("db") ?? process.env.DATABASE_URL;
  if (!dbUrl) {
    console.error("חסר DATABASE_URL (או --db file:/path/to/prod.db)");
    process.exit(1);
  }
  const prisma = new PrismaClient({ datasources: { db: { url: dbUrl } } });

  const today = israelToday();
  const year = Number(arg("year") ?? today.y);
  const to = arg("to") ?? (year === today.y ? ymd(today.y, today.m, today.d) : ymd(year, 12, 31));
  const range = { from: ymd(year, 1, 1), to };
  const bounds = rangeToBounds(range);

  const rows = await prisma.transaction.findMany({
    orderBy: [{ occurredAt: "asc" }, { createdAt: "asc" }, { id: "asc" }],
  });
  const txs: TransactionForStats[] = rows.map((r) => ({
    id: r.id,
    playerName: r.playerName,
    phone: r.phone,
    type: r.type,
    rawAmount: r.rawAmount,
    effectiveAmount: r.effectiveAmount,
    occurredAt: r.occurredAt,
    excludedFromStats: r.excludedFromStats,
  }));
  const byId = new Map(rows.map((r) => [r.id, r]));

  console.log(`\n=== בדיקת סכומים ${range.from} .. ${range.to} ===`);
  console.log(`מסד: ${dbUrl}`);
  console.log(`סה"כ שורות במסד: ${rows.length} (מוחרגות: ${rows.filter((r) => r.excludedFromStats).length})`);

  // ---------- 1. הקובץ האחרון שעלה ----------
  const lastBatch = await prisma.importBatch.findFirst({ orderBy: { uploadedAt: "desc" } });
  if (!lastBatch) {
    console.log("\n[1] אין אף ייבוא במסד.");
  } else {
    const batchRows = rows.filter((r) => r.importBatchId === lastBatch.id);
    const inYear = batchRows.filter(
      (r) => r.occurredAt >= bounds.fromDate && r.occurredAt < bounds.toExclusive
    );
    const pay = (rs: typeof rows) => rs.filter((r) => r.effectiveAmount > 0).reduce((s, r) => s + r.effectiveAmount, 0);
    const red = (rs: typeof rows) => Math.abs(rs.filter((r) => r.effectiveAmount < 0).reduce((s, r) => s + r.effectiveAmount, 0));
    console.log(`\n[1] הקובץ האחרון: "${lastBatch.fileName}" (${iso(lastBatch.uploadedAt)})`);
    console.log(`    דיווח הייבוא: נקראו ${lastBatch.totalRows}, נוספו ${lastBatch.insertedRows}, ` +
      `דולגו ככפילות ${lastBatch.skippedDuplicateRows}, לא תקינות ${lastBatch.invalidRows}, תיקונים ${lastBatch.correctionRows}`);
    console.log(`    שורות בפועל במסד מהאצווה: ${batchRows.length}` +
      (batchRows.length === lastBatch.insertedRows ? " ✓ תואם" : " ✗ לא תואם לדיווח!"));
    console.log(`    מתוכן בתוך ${year}: ${inYear.length} — תשלומים ${shekel(pay(inYear))}, זכיות ${shekel(red(inYear))}`);
    if (batchRows.length > 0) {
      console.log(`    טווח תאריכים באצווה: ${iso(batchRows[0].occurredAt)} .. ${iso(batchRows[batchRows.length - 1].occurredAt)}`);
    }
    if (lastBatch.invalidRows > 0) {
      console.log(`    ⚠ ${lastBatch.invalidRows} שורות נזרקו כלא־תקינות — הן לא נספרות בשום סכום.`);
    }
  }

  // ---------- 2. שתי דרכי חישוב ----------
  const stats = computeDashboardStats(txs, bounds);
  const active = txs.filter((t) => !t.excludedFromStats);
  const inYearActive = active.filter(
    (t) => t.occurredAt >= bounds.fromDate && t.occurredAt < bounds.toExclusive
  );
  const rawPayments = inYearActive.filter((t) => t.effectiveAmount > 0).reduce((s, t) => s + t.effectiveAmount, 0);
  const rawRedeems = Math.abs(inYearActive.filter((t) => t.effectiveAmount < 0).reduce((s, t) => s + t.effectiveAmount, 0));

  console.log(`\n[2] סכומי השנה בשתי שיטות`);
  console.log(`    דשבורד (לפי משחקים שהתחילו בטווח): תשלומים ${shekel(stats.totalPayments)}, ` +
    `זכיות ${shekel(stats.totalRedeems)}, פער ${shekel(stats.accountingDiff)}, משחקים ${stats.gamesCount}`);
  console.log(`    גולמי (לפי תאריך השורה):            תשלומים ${shekel(rawPayments)}, זכיות ${shekel(rawRedeems)}`);
  console.log(`    הפרש: תשלומים ${shekel(stats.totalPayments - rawPayments)}, זכיות ${shekel(stats.totalRedeems - rawRedeems)}`);

  // פירוק ההפרש: מי נכנס לדשבורד ולא לגולמי, ולהיפך
  const allGames = buildGamesFromTransactions(active);
  const { games: assigned, transactionGameMap, unassignedTransactionIds } =
    assignTransactionsToGames(active, allGames);
  const selectedGameIds = new Set(
    assigned
      .filter((g) => g.startAt >= bounds.fromDate && g.startAt < bounds.toExclusive)
      .map((g) => g.id)
  );
  const inSelected = (t: TransactionForStats) => {
    const g = transactionGameMap.get(t.id);
    return g !== undefined && selectedGameIds.has(g);
  };
  const inYear = (t: TransactionForStats) =>
    t.occurredAt >= bounds.fromDate && t.occurredAt < bounds.toExclusive;

  const onlyDashboard = active.filter((t) => inSelected(t) && !inYear(t));
  const onlyRaw = active.filter((t) => !inSelected(t) && inYear(t));
  const sum = (ts: TransactionForStats[]) => ts.reduce((s, t) => s + t.effectiveAmount, 0);

  console.log(`\n    פירוק ההפרש:`);
  console.log(`    • ${onlyDashboard.length} שורות מחוץ לשנה שנספרות בדשבורד ` +
    `(משויכות למשחק שהתחיל בטווח), סכום נטו ${shekel(sum(onlyDashboard))}`);
  for (const t of onlyDashboard.slice(0, 5)) {
    console.log(`        ${iso(t.occurredAt)} ${t.playerName} ${t.type} ${shekel(t.effectiveAmount)}`);
  }
  console.log(`    • ${onlyRaw.length} שורות בתוך השנה שלא נספרות בדשבורד ` +
    `(משויכות למשחק שהתחיל לפני הטווח / ללא שיוך), סכום נטו ${shekel(sum(onlyRaw))}`);
  for (const t of onlyRaw.slice(0, 5)) {
    console.log(`        ${iso(t.occurredAt)} ${t.playerName} ${t.type} ${shekel(t.effectiveAmount)}`);
  }

  // ---------- 3. חריגות ----------
  console.log(`\n[3] חריגות שמעוותות סכומים`);

  // 3א. כפילויות־זהות שעדיין פעילות (לפני התיקון של #17 נכנסו פעמיים)
  const seen = new Map<string, string[]>();
  for (const r of rows) {
    if (r.excludedFromStats) continue;
    const key = buildIdentityKey(r);
    seen.set(key, [...(seen.get(key) ?? []), r.id]);
  }
  const dupGroups = [...seen.entries()].filter(([, ids]) => ids.length > 1);
  const dupExtraRows = dupGroups.reduce((s, [, ids]) => s + ids.length - 1, 0);
  const dupExtraAmount = dupGroups.reduce((s, [, ids]) => {
    return s + ids.slice(1).reduce((a, id) => a + (byId.get(id)?.effectiveAmount ?? 0), 0);
  }, 0);
  if (dupGroups.length === 0) {
    console.log(`    ✓ אין כפילויות־זהות פעילות.`);
  } else {
    console.log(`    ✗ ${dupGroups.length} קבוצות זהות כפולות, ${dupExtraRows} שורות עודפות שעדיין נספרות, ` +
      `נטו ${shekel(dupExtraAmount)}.`);
    console.log(`      (אלו שורות שנכנסו פעמיים לפני תיקון הכפילויות. POST /api/maintenance/dedupe מנטרל אותן.)`);
    for (const [key, ids] of dupGroups.slice(0, 5)) console.log(`        ${key}  ×${ids.length}`);
  }

  // 3ב. סוג וסימן לא מסכימים — totalPayments/totalRedeems מסווגים לפי הסימן בלבד
  const signMismatch = rows.filter(
    (r) => !r.excludedFromStats &&
      ((r.type === "redeem" && r.effectiveAmount > 0) || (r.type === "payment" && r.effectiveAmount < 0))
  );
  if (signMismatch.length === 0) {
    console.log(`    ✓ לכל השורות הסימן תואם לסוג.`);
  } else {
    console.log(`    ✗ ${signMismatch.length} שורות שבהן הסוג והסימן לא מסכימים — הן מסווגות לפי הסימן, ` +
      `כלומר זכייה חיובית נספרת כתשלום ומנפחת את הקופה:`);
    for (const r of signMismatch.slice(0, 5)) {
      console.log(`        ${iso(r.occurredAt)} ${r.playerName} type=${r.type} ${shekel(r.effectiveAmount)}`);
    }
  }

  // 3ג. שורות type=unknown
  const unknown = rows.filter((r) => !r.excludedFromStats && r.type === "unknown");
  console.log(unknown.length === 0
    ? `    ✓ אין שורות ללא סוג.`
    : `    ⚠ ${unknown.length} שורות type=unknown (נספרות לפי הסימן בלבד).`);

  // 3ד. תשלומים שאינם כפולה של 25 — מעוותים את ספירת הכניסות
  // (הסיווג לפי הסימן, כמו במנוע; שורות שכבר דווחו כסוג־מול־סימן לא נספרות פעמיים)
  const mismatchIds = new Set(signMismatch.map((r) => r.id));
  const oddPayments = rows.filter(
    (r) => !r.excludedFromStats && !mismatchIds.has(r.id) &&
      r.effectiveAmount > 0 && Math.abs(r.effectiveAmount % ENTRY_FEE) > 1e-9
  );
  if (oddPayments.length === 0) {
    console.log(`    ✓ כל התשלומים כפולה של ${ENTRY_FEE} ₪.`);
  } else {
    console.log(`    ⚠ ${oddPayments.length} תשלומים שאינם כפולה של ${ENTRY_FEE} ₪ — ספירת הכניסות תצא שברית:`);
    for (const r of oddPayments.slice(0, 5)) {
      console.log(`        ${iso(r.occurredAt)} ${r.playerName} ${shekel(r.effectiveAmount)}`);
    }
  }

  // 3ה. שורות ללא שיוך למשחק — נופלות מכל החישובים
  if (unassignedTransactionIds.length === 0) {
    console.log(`    ✓ כל השורות משויכות למשחק.`);
  } else {
    console.log(`    ⚠ ${unassignedTransactionIds.length} שורות שקדמו למשחק הראשון ולכן לא נספרות בשום טווח:`);
    for (const id of unassignedTransactionIds.slice(0, 5)) {
      const r = byId.get(id)!;
      console.log(`        ${iso(r.occurredAt)} ${r.playerName} ${r.type} ${shekel(r.effectiveAmount)}`);
    }
  }

  // 3ו. זכיות שנרשמו הרבה אחרי סיום המשחק שאליו שויכו
  const gameById = new Map(assigned.map((g) => [g.id, g]));
  const lateRedeems = active
    .filter((t) => t.effectiveAmount < 0)
    .map((t) => {
      const g = gameById.get(transactionGameMap.get(t.id) ?? "");
      if (!g) return null;
      const hours = (t.occurredAt.getTime() - g.endAt.getTime()) / 3600000;
      return hours > 12 ? { t, g, hours } : null;
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);
  if (lateRedeems.length === 0) {
    console.log(`    ✓ אין זכיות שנרשמו יותר מ־12 שעות אחרי המשחק ששויך להן.`);
  } else {
    console.log(`    ⚠ ${lateRedeems.length} זכיות נרשמו >12 שעות אחרי סיום המשחק ששויך להן — ` +
      `סביר שהן שייכות למשחק קודם ומשויכות למשחק הלא נכון:`);
    for (const x of lateRedeems.slice(0, 5)) {
      console.log(`        ${iso(x.t.occurredAt)} ${x.t.playerName} ${shekel(x.t.effectiveAmount)} ` +
        `→ משחק שהסתיים ${iso(x.g.endAt)} (${Math.round(x.hours)} שעות קודם)`);
    }
  }

  // 3ז. משחקים שחוצים את גבול השנה
  const crossing = assigned.filter(
    (g) => g.startAt < bounds.fromDate && g.endAt >= bounds.fromDate
  );
  if (crossing.length > 0) {
    console.log(`    ⚠ ${crossing.length} משחקים התחילו לפני 1.1 ונמשכו לתוך השנה — כל הסכום שלהם ` +
      `שייך לשנה הקודמת בדשבורד (כולל שורות שנרשמו ב־1.1).`);
  }

  // 3ח. שמות שנראים כמו אותו שחקן בכתיב שונה
  const names = new Map<string, Set<string>>();
  for (const r of rows) {
    if (r.excludedFromStats) continue;
    const loose = r.playerName.replace(/[\s'"׳״.-]/g, "").toLocaleLowerCase("he-IL");
    names.set(loose, new Set([...(names.get(loose) ?? []), r.playerName.trim()]));
  }
  const variants = [...names.values()].filter((s) => s.size > 1);
  if (variants.length === 0) {
    console.log(`    ✓ אין שמות בכתיב כפול.`);
  } else {
    console.log(`    ⚠ ${variants.length} שחקנים מופיעים בכמה כתיבים — כל כתיב נספר כשחקן נפרד:`);
    for (const s of variants.slice(0, 5)) console.log(`        ${[...s].join("  |  ")}`);
  }

  await prisma.$disconnect();
  console.log("");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
