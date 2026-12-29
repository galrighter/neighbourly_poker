import PokerLayout from "@/components/PokerLayout";
import DateRangeFilter from "@/components/DateRangeFilter";
import PlayerTrends from "@/components/PlayerTrends";
import { requireAuth } from "@/lib/auth";
import { resolveRange, yearToDateRange } from "@/lib/dateRange";
import { playerResultsForRange } from "@/lib/statsService";
import { formatYmdDisplay } from "@/lib/format";

export const dynamic = "force-dynamic";

export default async function TrendsPage({
  searchParams,
}: {
  searchParams: Promise<{ from?: string; to?: string }>;
}) {
  await requireAuth();
  const params = await searchParams;
  const resolved = resolveRange(params.from, params.to);
  // חודש בודד קצר מדי למגמה — ברירת המחדל כאן היא מתחילת השנה
  const range = resolved.isDefault ? yearToDateRange() : resolved.range;
  const data = await playerResultsForRange(range);

  return (
    <PokerLayout active="/trends">
      <header className="mb-6 text-center">
        <h1 className="text-2xl font-extrabold text-white sm:text-3xl">גרפים לפי שחקן</h1>
        <p className="gold-heading mt-1 text-sm font-bold">
          {resolved.allTime
            ? "כל התקופה"
            : `מתאריך ${formatYmdDisplay(range.from)} ועד ${formatYmdDisplay(range.to)}`}
        </p>
      </header>
      <DateRangeFilter from={range.from} to={range.to} allTime={resolved.allTime} />
      <PlayerTrends data={data} />
    </PokerLayout>
  );
}
