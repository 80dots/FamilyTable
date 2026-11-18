import { Lock, Users } from "lucide-react";
import type {
  LedgerCategory,
  LedgerCategoryTotal,
  LedgerEntry,
  LedgerKind,
  LedgerTotals,
} from "@famtable/shared";
import { dayLabel, won } from "@/lib/format";
import { cn } from "@/lib/utils";

/** 내 가계부와 통합 가계부가 함께 쓰는 조각들 */

export type CategoryMap = Map<string, LedgerCategory>;

/** 한 달의 합: 남은 돈을 크게, 수입과 지출을 그 아래에 */
export function Summary({ totals, balanceLabel }: { totals: LedgerTotals; balanceLabel: string }) {
  return (
    <dl className="flex flex-col gap-4 rounded-xl border p-5">
      <div className="flex flex-col gap-1">
        <dt className="text-muted-foreground text-sm">{balanceLabel}</dt>
        <dd className={cn("text-3xl font-semibold", totals.balance < 0 && "text-destructive")}>
          {won(totals.balance)}
        </dd>
      </div>
      <div className="grid grid-cols-2 gap-4 border-t pt-4">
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

/** 분류별 합과 비중 (막대는 그 종류의 합에서 차지하는 몫) */
export function CategoryBreakdown({
  kind,
  byCategory,
  categories,
}: {
  kind: LedgerKind;
  byCategory: LedgerCategoryTotal[];
  categories: CategoryMap;
}) {
  const rows = byCategory.filter((c) => c.kind === kind);
  const sum = rows.reduce((s, c) => s + c.total, 0);
  if (rows.length === 0 || sum === 0) return null;
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-muted-foreground text-sm font-medium">
        {kind === "expense" ? "분류별 지출" : "분류별 수입"}
      </h2>
      <ul className="flex flex-col gap-3 rounded-xl border p-4">
        {rows.map((c) => {
          const share = Math.round((c.total / sum) * 100);
          return (
            <li key={c.categoryId} className="flex flex-col gap-1.5">
              <div className="flex items-baseline justify-between gap-3 text-sm">
                <span className="min-w-0 truncate">
                  {categories.get(c.categoryId)?.name ?? "지워진 분류"}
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

function EntryRow({
  entry,
  categories,
  ownerName,
}: {
  entry: LedgerEntry;
  categories: CategoryMap;
  ownerName?: string;
}) {
  const Icon = entry.visibility === "family" ? Users : Lock;
  return (
    <>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex items-center gap-1.5 font-medium">
          <span className="truncate">{categories.get(entry.categoryId)?.name ?? "지워진 분류"}</span>
          {/* 통합 가계부에서는 모두 공개 항목이라 표시를 생략하고, 대신 적은 사람을 보여 준다 */}
          {ownerName === undefined && (
            <Icon
              className="text-muted-foreground size-3.5 shrink-0"
              aria-label={entry.visibility === "family" ? "가족 공개" : "비공개"}
            />
          )}
        </span>
        {(ownerName || entry.memo) && (
          <span className="text-muted-foreground truncate text-sm">
            {[ownerName, entry.memo].filter(Boolean).join(" · ")}
          </span>
        )}
      </span>
      <span className={cn("shrink-0 font-medium", entry.kind === "income" && "text-primary")}>
        {entry.kind === "income" ? "+" : ""}
        {won(entry.amount)}
      </span>
    </>
  );
}

/**
 * 항목 목록. 날짜별로 묶는다 (서버가 준 순서 그대로: 날짜 없는 것 먼저, 그다음 최근 날짜부터).
 * onSelect 를 주면 줄을 눌러 고칠 수 있다.
 */
export function EntryList({
  entries,
  categories,
  ownerNames,
  onSelect,
}: {
  entries: LedgerEntry[];
  categories: CategoryMap;
  /** 주면 줄마다 적은 사람의 이름을 보여 준다 (통합 가계부) */
  ownerNames?: Map<string, string>;
  onSelect?: (entry: LedgerEntry) => void;
}) {
  const groups: { key: string; label: string; entries: LedgerEntry[] }[] = [];
  for (const e of entries) {
    const key = e.occurredOn ?? "";
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.entries.push(e);
    else groups.push({ key, label: e.occurredOn ? dayLabel(e.occurredOn) : "날짜 없음", entries: [e] });
  }
  return (
    <div className="flex flex-col gap-4">
      {groups.map((g) => (
        <section key={g.key} className="flex flex-col gap-2">
          <h3 className="text-muted-foreground text-sm">{g.label}</h3>
          <ul className="flex flex-col divide-y rounded-xl border">
            {g.entries.map((e) => {
              const ownerName = ownerNames ? (ownerNames.get(e.ownerId) ?? "") : undefined;
              const row = <EntryRow entry={e} categories={categories} ownerName={ownerName} />;
              return (
                <li key={e.id}>
                  {onSelect ? (
                    <button
                      type="button"
                      onClick={() => onSelect(e)}
                      className="hover:bg-accent/60 focus-visible:ring-ring/50 flex w-full items-center gap-3 p-4 text-left outline-none focus-visible:ring-[3px]"
                    >
                      {row}
                    </button>
                  ) : (
                    <div className="flex items-center gap-3 p-4">{row}</div>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}
