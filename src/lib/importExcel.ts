import * as XLSX from "xlsx";
import { createHash } from "node:crypto";
import { normalizeName, normalizePhone, playerKeyOf } from "./normalize";

export type TxType = "payment" | "redeem" | "unknown";

export interface ParsedRow {
  playerName: string;
  phone: string | null;
  playerKey: string;
  type: TxType;
  rawAmount: number;
  occurredAt: Date;
  rawDateText: string | null;
  notes: string | null;
  rowHash: string;
  identityKey: string;
}

export interface ParseResult {
  rows: ParsedRow[];
  totalRows: number;
  invalidRows: number;
  errors: string[];
}

/** מיפוי שמות עמודות בעברית (ואנגלית) לשדות. */
const HEADER_MAP: Record<string, string> = {
  "שם": "name",
  "שם שחקן": "name",
  "שם מלא": "name",
  "name": "name",
  "פלאפון": "phone",
  "טלפון": "phone",
  "נייד": "phone",
  "phone": "phone",
  "סוג": "type",
  "type": "type",
  "סכום": "amount",
  "amount": "amount",
  "תאריך": "date",
  "date": "date",
  "הערות": "notes",
  "הערה": "notes",
  "notes": "notes",
};

function normalizeHeader(header: string): string | null {
  const key = String(header).trim().toLowerCase();
  return HEADER_MAP[key] ?? null;
}

/** המרת תאריך סריאלי של Excel לתאריך (שעון קיר, נשמר כ־UTC). */
export function excelSerialToDate(serial: number): Date {
  // עידן האקסל: 1899-12-30 (כולל באג שנת 1900 המובנה בפורמט)
  const ms = Math.round((serial - 25569) * 86400 * 1000);
  return new Date(ms);
}

const DMY_RE =
  /^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/;
const YMD_RE =
  /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/;

/** המרת ערך תאריך מהאקסל (מספר סריאלי, טקסט או Date) לתאריך תקין. */
export function parseExcelDate(value: unknown): Date | null {
  if (value === null || value === undefined || value === "") return null;
  if (value instanceof Date && !isNaN(value.getTime())) {
    // ספריית xlsx מחזירה Date לפי שעון קיר — משמרים אותו כ־UTC
    return new Date(
      Date.UTC(
        value.getFullYear(),
        value.getMonth(),
        value.getDate(),
        value.getHours(),
        value.getMinutes(),
        value.getSeconds()
      )
    );
  }
  if (typeof value === "number" && isFinite(value)) {
    return excelSerialToDate(value);
  }
  const text = String(value).trim();
  let m = text.match(YMD_RE);
  if (m) {
    return new Date(
      Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0))
    );
  }
  m = text.match(DMY_RE);
  if (m) {
    let year = +m[3];
    if (year < 100) year += 2000;
    return new Date(
      Date.UTC(year, +m[2] - 1, +m[1], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0))
    );
  }
  const parsed = new Date(text);
  if (!isNaN(parsed.getTime())) return parsed;
  return null;
}

/** המרת ערך סכום למספר (תומך בפסיקים, סימן ₪ ורווחים). */
export function parseAmount(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number") return isFinite(value) ? value : null;
  const cleaned = String(value)
    .replace(/[₪,\s]/g, "")
    .replace(/−/g, "-");
  if (!cleaned) return null;
  const n = Number(cleaned);
  return isFinite(n) ? n : null;
}

/** קביעת סוג השורה לפי עמודת "סוג" והסכום. */
export function resolveType(typeText: unknown, amount: number): TxType {
  const t = String(typeText ?? "").trim().toLowerCase();
  if (t === "payment" || t === "תשלום" || t === "כניסה") return "payment";
  if (t === "redeem" || t === "זכייה" || t === "משיכה") return "redeem";
  if (amount > 0) return "payment";
  if (amount < 0) return "redeem";
  return "unknown";
}

/** ISO עד שנייה — הבסיס היציב ל־rowHash ולהתאמת תיקונים. */
export function toIsoSecond(date: Date): string {
  return date.toISOString().slice(0, 19);
}

/**
 * rowHash יציב: שם מנורמל + טלפון מנורמל + סוג + סכום + תאריך ISO עד שנייה + הערות.
 * אותה שורה תמיד תקבל אותו hash — גם בהעלאה חוזרת של אותו קובץ.
 */
export function buildRowHash(input: {
  playerName: string;
  phone: string | number | null | undefined;
  type: TxType;
  rawAmount: number;
  occurredAt: Date;
  notes: string | null | undefined;
}): string {
  const parts = [
    normalizeName(input.playerName),
    normalizePhone(input.phone),
    input.type,
    String(input.rawAmount),
    toIsoSecond(input.occurredAt),
    String(input.notes ?? "").trim(),
  ].join("|");
  return createHash("sha256").update(parts, "utf8").digest("hex");
}

/**
 * מפתח זהות של עסקה לצורך זיהוי כפילויות — שם מנורמל + טלפון מנורמל + סוג +
 * סכום + תאריך ISO עד שנייה. **בכוונה אינו כולל את עמודת ההערות**: יצוא חוזר
 * של אותו קובץ עשוי לכלול הערה שונה (או ריקה) לאותה עסקה בדיוק, וזה לא הופך
 * אותה לעסקה חדשה. חיבור ההערות ל-hash הוא שגרם לאותה עסקה להיכנס פעמיים.
 */
export function buildIdentityKey(input: {
  playerName: string;
  phone: string | number | null | undefined;
  type: TxType | string;
  rawAmount: number;
  occurredAt: Date;
}): string {
  return [
    normalizeName(input.playerName),
    normalizePhone(input.phone),
    input.type,
    String(input.rawAmount),
    toIsoSecond(input.occurredAt),
  ].join("|");
}

type RawRecord = Record<string, unknown>;

function mapRecord(record: RawRecord): RawRecord {
  const mapped: RawRecord = {};
  for (const [key, value] of Object.entries(record)) {
    const field = normalizeHeader(key);
    if (field && mapped[field] === undefined) mapped[field] = value;
  }
  return mapped;
}

function isEmptyRecord(record: RawRecord): boolean {
  return Object.values(record).every(
    (v) => v === null || v === undefined || String(v).trim() === ""
  );
}

/** קריאת כל הגיליונות בקובץ Excel והמרתם לשורות עסקה מנורמלות. */
export function parseWorkbook(buffer: Buffer | ArrayBuffer): ParseResult {
  const workbook = XLSX.read(buffer, { type: "buffer", cellDates: true });
  const rows: ParsedRow[] = [];
  const errors: string[] = [];
  let totalRows = 0;
  let invalidRows = 0;

  for (const sheetName of workbook.SheetNames) {
    const sheet = workbook.Sheets[sheetName];
    if (!sheet) continue;
    const records = XLSX.utils.sheet_to_json<RawRecord>(sheet, {
      defval: null,
      raw: true,
    });

    for (const [index, rawRecord] of records.entries()) {
      if (isEmptyRecord(rawRecord)) continue;
      totalRows++;

      const record = mapRecord(rawRecord);
      const name = String(record.name ?? "").trim();
      const amount = parseAmount(record.amount);
      const occurredAt = parseExcelDate(record.date);

      if (!name || amount === null || !occurredAt) {
        invalidRows++;
        errors.push(
          `גיליון "${sheetName}" שורה ${index + 2}: ` +
            (!name ? "חסר שם" : amount === null ? "סכום לא תקין" : "תאריך לא תקין")
        );
        continue;
      }

      const type = resolveType(record.type, amount);
      const phoneNormalized = normalizePhone(record.phone as string | number | null);
      const notes =
        record.notes === null || record.notes === undefined
          ? null
          : String(record.notes).trim() || null;

      rows.push({
        playerName: name,
        phone: phoneNormalized || null,
        playerKey: playerKeyOf(name, record.phone as string | number | null),
        type,
        rawAmount: amount,
        occurredAt,
        rawDateText:
          typeof record.date === "string" ? record.date : null,
        notes,
        rowHash: buildRowHash({
          playerName: name,
          phone: record.phone as string | number | null,
          type,
          rawAmount: amount,
          occurredAt,
          notes,
        }),
        identityKey: buildIdentityKey({
          playerName: name,
          phone: record.phone as string | number | null,
          type,
          rawAmount: amount,
          occurredAt,
        }),
      });
    }
  }

  return { rows, totalRows, invalidRows, errors };
}

export interface ImportPlan {
  toInsert: ParsedRow[];
  skippedDuplicates: number;
}

/** הערה שמסמנת זכייה שהוזנה ידנית לפני שהכסף נמשך בפועל מהקבוצה. */
export const PENDING_PAYOUT_NOTE = "הוזן ידנית - טרם נמשך";
const PENDING_PAYOUT_WINDOW_MS = 30 * 86_400_000;

/** שורה קיימת במסד שהוזנה מצילומי מסך — התאריך שלה מדויק לדקה, בלי שניות. */
export interface ManualRow {
  playerName: string;
  phone: string | null;
  type: TxType | string;
  rawAmount: number;
  occurredAt: Date;
  notes: string | null;
}

/** האם טקסט התאריך המקורי הגיע בלי שניות (יצוא אמיתי תמיד כולל שניות). */
export function isMinutePrecision(rawDateText: string | null): boolean {
  return rawDateText !== null && /^\S+[ T]\d{1,2}:\d{2}$/.test(rawDateText.trim());
}

type MatchableRow = Pick<ManualRow, "playerName" | "type" | "rawAmount" | "occurredAt">;

// בלי טלפון: בשורות redeem הוא אינו מזהה את השחקן (ראו normalizePlayerName)
const sameTransaction = (a: MatchableRow, b: MatchableRow) =>
  a.type === b.type &&
  a.rawAmount === b.rawAmount &&
  normalizeName(a.playerName) === normalizeName(b.playerName);

/**
 * השורות מהקובץ שהן אותה עסקה כמו שורה שהוזנה ידנית. ההתאמה היא אחת־לאחת
 * ולפי סדר הזמן, כך ששתי עסקאות אמיתיות לא נבלעות בשורה ידנית אחת.
 */
function matchManualRows(rows: ParsedRow[], manualRows: ManualRow[]): Set<ParsedRow> {
  const matched = new Set<ParsedRow>();
  const free = new Set(manualRows);
  const byTime = [...rows].sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime());

  const matchBy = (isMatch: (row: ParsedRow, manual: ManualRow) => boolean) => {
    for (const row of byTime) {
      if (matched.has(row)) continue;
      for (const manual of free) {
        if (!sameTransaction(row, manual) || !isMatch(row, manual)) continue;
        matched.add(row);
        free.delete(manual);
        break;
      }
    }
  };

  const minute = (d: Date) => Math.floor(d.getTime() / 60_000);
  matchBy((row, manual) => minute(row.occurredAt) === minute(manual.occurredAt));
  // זכייה שהוזנה מראש: המשיכה האמיתית מגיעה מאוחר יותר, באותו סכום
  matchBy((row, manual) => {
    const delay = row.occurredAt.getTime() - manual.occurredAt.getTime();
    return manual.notes === PENDING_PAYOUT_NOTE && delay >= 0 && delay <= PENDING_PAYOUT_WINDOW_MS;
  });
  return matched;
}

/**
 * תכנון ייבוא מול מפתחות-זהות קיימים: שורה שזהותה כבר קיימת (או חוזרת בתוך
 * הקובץ) מדולגת — לעולם לא מתעדכנת ולא נמחקת. הזיהוי הוא לפי `identityKey`
 * (ללא ההערות), כך שאותה עסקה ביצוא חוזר עם הערה שונה לא נכנסת פעמיים.
 * `manualRows` — שורות קיימות שהוזנו מצילומי מסך, שאין להן זהות מדויקת לשנייה.
 */
export function planImport(
  rows: ParsedRow[],
  existingIdentityKeys: Set<string>,
  manualRows: ManualRow[] = []
): ImportPlan {
  const candidates: ParsedRow[] = [];
  const seen = new Set(existingIdentityKeys);

  for (const row of rows) {
    if (seen.has(row.identityKey)) continue;
    seen.add(row.identityKey);
    candidates.push(row);
  }

  // שורה ידנית שכבר זוהתה במדויק בקובץ "נוצלה" — אסור שתבלע עוד עסקה מאותה דקה
  const keysInFile = new Set(rows.map((row) => row.identityKey));
  const unmatchedManual = manualRows.filter((m) => !keysInFile.has(buildIdentityKey(m)));
  const alreadyEntered = matchManualRows(candidates, unmatchedManual);
  const toInsert = candidates.filter((row) => !alreadyEntered.has(row));
  return { toInsert, skippedDuplicates: rows.length - toInsert.length };
}
