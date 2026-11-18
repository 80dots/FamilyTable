import type { LedgerCategory, LedgerCategoryTotal, LedgerKind, LedgerTotals } from "@famtable/shared";
import { won } from "@/lib/format";
import { cn } from "@/lib/utils";

/** 내 가계부와 통합 가계부가 함께 쓰는 조각들 */

/** 한 달의 합: 남은 돈을 크게, 수입과 지출을 그 옆(좁으면 아래)에 */
export function Summary({ totals, balanceLabel }: { totals: LedgerTotals; balanceLabel: string }) {
  return (
    <dl className="flex flex-col gap-4 rounded-xl border p-5 sm:flex-row sm:items-end sm:gap-10">
      <div className="flex flex-col gap-1">
        <dt className="text-muted-foreground text-sm">{balanceLabel}</dt>
        <dd className={cn("text-3xl font-semibold", totals.balance < 0 && "text-destructive")}>
          {won(totals.balance)}
        </dd>
      </div>
      <div className="grid grid-cols-2 gap-4 border-t pt-4 sm:flex sm:gap-10 sm:border-t-0 sm:pt-0 sm:pb-1">
        <div className="flex flex-col gap-1">
          <dt className="text-muted-foreground text-sm">수입</dt>
          <dd className="font-medium">{won(totals.income)}</dd>
        </div>
        <div className="flex flex-col gap-1">
          <dt className="text-muted-foreground text-sm">지출</dt>
          <dd className="font-medium">{won(totals.expense)}</dd>
        </div>
      </div>
    </dl>
  );
}

/** 분류별 합과 비중 (막대는 그 종류의 합에서 차지하는 몫). 분류를 고른 줄이 하나도 없으면 그리지 않는다 */
export function CategoryBreakdown({
  kind,
  byCategory,
  categories,
}: {
  kind: LedgerKind;
  byCategory: LedgerCategoryTotal[];
  categories: LedgerCategory[];
}) {
  const rows = byCategory.filter((c) => c.kind === kind);
  const sum = rows.reduce((s, c) => s + c.total, 0);
  if (sum === 0 || !rows.some((c) => c.categoryId !== null)) return null;
  const names = new Map(categories.map((c) => [c.id, c.name]));
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-muted-foreground text-sm font-medium">
        {kind === "expense" ? "분류별 지출" : "분류별 수입"}
      </h2>
      <ul className="flex flex-col gap-3 rounded-xl border p-4">
        {rows.map((c) => {
          const share = Math.round((c.total / sum) * 100);
          return (
            <li key={c.categoryId ?? "none"} className="flex flex-col gap-1.5">
              <div className="flex items-baseline justify-between gap-3 text-sm">
                <span className="min-w-0 truncate">
                  {c.categoryId ? (names.get(c.categoryId) ?? "지워진 분류") : "분류 없음"}
                  <span className="text-muted-foreground"> · {share}%</span>
                </span>
                <span className="shrink-0 font-medium">{won(c.total)}</span>
              </div>
              <div className="bg-muted h-1.5 overflow-hidden rounded-full" aria-hidden="true">
                <div className="bg-primary h-full rounded-full" style={{ width: `${share}%` }} />
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
