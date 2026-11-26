import { lazy, Suspense, useState } from "react";
import { ChevronDown } from "lucide-react";
import { Panel } from "@/components/Panel";
import type {
  LedgerCategory,
  LedgerCategoryTotal,
  LedgerKind,
  LedgerTotals,
} from "@famtable/shared";
import { won } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Skeleton } from "@/components/ui/skeleton";
import type { CategorySlice } from "./CategoryChart";

/** 내 가계부와 통합 가계부가 함께 쓰는 조각들 */

// 차트(recharts)는 크다: 펼쳐서 볼 때에야 받는다
const CategoryChart = lazy(() => import("./CategoryChart"));

/** 색을 정하지 않은 분류에 차례로 주는 색 (index.css 의 차트 색. 이 순서로 쓴다) */
const PALETTE = ["var(--chart-1)", "var(--chart-2)", "var(--chart-3)", "var(--chart-4)", "var(--chart-5)"];
/** 분류를 고르지 않은 금액과, 작은 조각을 모은 "그 밖"의 색: 색 없이 회색 */
const NEUTRAL = "color-mix(in oklab, var(--foreground) 32%, transparent)";
/** 차트에 따로 그리는 조각의 수. 넘으면 작은 것들을 "그 밖"으로 모은다 */
const SLICES_MAX = 7;

/**
 * 분류마다의 색: 가계부 설정에서 정한 색, 없으면 차트 색을 차례로 준다.
 * 차례는 그 달에 얼마나 썼는지가 아니라 분류의 순서를 따른다 (달이 바뀌어도 같은 분류는 같은 색이다)
 */
function categoryColors(categories: LedgerCategory[], kind: LedgerKind): Map<string, string> {
  const colors = new Map<string, string>();
  let next = 0;
  for (const c of categories) {
    if (c.kind !== kind) continue;
    colors.set(c.id, c.color ?? PALETTE[next++ % PALETTE.length]!);
  }
  return colors;
}

export interface BreakdownRow {
  key: string;
  label: string;
  total: number;
  share: number;
  color: string;
}

/** 그 종류의 분류별 합을 목록과 차트에 쓸 줄들로 (많은 것부터). 분류를 고른 줄이 하나도 없으면 빈 목록 */
function breakdownRows(
  kind: LedgerKind,
  byCategory: LedgerCategoryTotal[],
  categories: LedgerCategory[],
): BreakdownRow[] {
  const found = byCategory.filter((c) => c.kind === kind);
  const sum = found.reduce((s, c) => s + c.total, 0);
  if (sum === 0 || !found.some((c) => c.categoryId !== null)) return [];
  const byId = new Map(categories.map((c) => [c.id, c]));
  const colors = categoryColors(categories, kind);
  return found.map((c, i) => ({
    key: `c${i}`,
    label: c.categoryId ? (byId.get(c.categoryId)?.name ?? "지워진 분류") : "분류 없음",
    total: c.total,
    share: Math.round((c.total / sum) * 100),
    color: (c.categoryId && colors.get(c.categoryId)) || NEUTRAL,
  }));
}

/** 차트의 조각들: 큰 것부터 SLICES_MAX 개까지, 나머지는 "그 밖"으로 모은다 */
function slicesOf(rows: BreakdownRow[]): CategorySlice[] {
  const sorted = [...rows].filter((r) => r.total > 0).sort((a, b) => b.total - a.total);
  const shown = sorted.length > SLICES_MAX ? sorted.slice(0, SLICES_MAX - 1) : sorted;
  const rest = sorted.slice(shown.length);
  const slices = shown.map((r) => ({ key: r.key, label: r.label, value: r.total, color: r.color }));
  if (rest.length > 0)
    slices.push({
      key: "rest",
      label: `그 밖 ${rest.length}개`,
      value: rest.reduce((s, r) => s + r.total, 0),
      color: NEUTRAL,
    });
  return slices;
}

/** 분류별 합과 비중의 목록 (막대는 그 종류의 합에서 차지하는 몫. 색은 차트의 조각과 같다) */
export function BreakdownList({ title, rows }: { title: string; rows: BreakdownRow[] }) {
  return (
    <section className="flex min-w-0 flex-col gap-3">
      <h3 className="text-muted-foreground text-sm font-medium">{title}</h3>
      <ul className="flex flex-col gap-3">
        {rows.map((r) => (
          <li key={r.key} className="flex flex-col gap-1.5">
            <div className="flex items-baseline justify-between gap-3 text-sm">
              <span className="flex min-w-0 items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className="size-2.5 shrink-0 rounded-xs"
                  style={{ backgroundColor: r.color }}
                />
                <span className="truncate">
                  {r.label}
                  <span className="text-muted-foreground"> · {r.share}%</span>
                </span>
              </span>
              <span className="shrink-0 font-medium tabular-nums">{won(r.total)}</span>
            </div>
            <div className="bg-muted h-1.5 overflow-hidden rounded-full" aria-hidden="true">
              <div className="h-full rounded-full" style={{ width: `${r.share}%`, backgroundColor: r.color }} />
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

const OPEN_KEY = "famtable.ledgerSummaryOpen";
/** 펼쳐 둘 것인가: 적어 둔 것을 따르고, 고른 적이 없으면 넓은 화면에서는 펼치고 휴대폰에서는 접는다 (표가 차트에 밀려 내려가지 않게) */
function readOpen(): boolean {
  const wide = typeof window === "undefined" || window.innerWidth >= 768;
  try {
    const saved = localStorage.getItem(OPEN_KEY);
    return saved === null ? wide : saved !== "0";
  } catch {
    return wide;
  }
}

/**
 * 한 달의 합을 적은 맨 위의 카드: 남은 돈을 크게, 수입과 지출을 그 옆(좁으면 아래)에.
 * 그 아래에 분류별 비중을 그린 차트와 분류별 목록이 있고, 접었다 폈다 할 수 있다 (2026-11-24, 사용자가 정함:
 * 아래에 따로 있던 '분류별 지출'을 이 카드로 옮겨 차트와 함께 보인다). 접어 둔 것은 이 기기에 적어 둔다.
 * 접고 펴는 것은 shadcn 의 Collapsible 이다.
 * incomeToo: 분류별 수입의 목록도 보인다 (통합 가계부). 차트는 지출만 그린다
 */
export function Summary({
  totals,
  balanceLabel,
  byCategory,
  categories,
  incomeToo = false,
}: {
  totals: LedgerTotals;
  balanceLabel: string;
  byCategory: LedgerCategoryTotal[];
  categories: LedgerCategory[];
  incomeToo?: boolean;
}) {
  const [open, setOpen] = useState(readOpen);
  const expense = breakdownRows("expense", byCategory, categories);
  const income = incomeToo ? breakdownRows("income", byCategory, categories) : [];
  const hasDetail = expense.length > 0 || income.length > 0;
  const change = (next: boolean) => {
    setOpen(next);
    try {
      localStorage.setItem(OPEN_KEY, next ? "1" : "0");
    } catch {
      /* 적어 두지 못해도 이번에는 그렇게 보인다 */
    }
  };
  return (
    <Panel spacing="lg">
      <Collapsible open={open && hasDetail} onOpenChange={change} className="flex flex-col">
        <div className="flex items-start gap-2">
          <dl className="flex min-w-0 flex-1 flex-col gap-4 sm:flex-row sm:items-end sm:gap-10">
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
          {hasDetail && (
            <CollapsibleTrigger asChild>
              <Button variant="ghost" size="sm" className="shrink-0">
                분류별 보기
                <ChevronDown
                  className={cn("transition-transform duration-200", open && "rotate-180")}
                  aria-hidden="true"
                />
              </Button>
            </CollapsibleTrigger>
          )}
        </div>
        <CollapsibleContent>
          {/*
            넓은 화면에서는 도넛과 목록을 나란히, 가운데에 모아 놓는다 (2026-11-25, 사용자가 정함):
            도넛은 크게 (카드의 절반 남짓, 440px 까지: 휴대폰에서의 두 배), 목록은 좁게 (목록 하나에 24rem 까지. 막대가 길게 늘어지지 않게)
          */}
          <div className="mt-5 flex flex-col gap-6 border-t pt-5 md:flex-row md:items-center md:justify-center md:gap-6 lg:gap-10">
            {expense.length > 0 && (
              <div className="w-full shrink-0 md:w-1/2 md:max-w-[440px] lg:w-[55%]">
                <Suspense
                  fallback={
                    <Skeleton className="mx-auto aspect-square w-full max-w-[220px] rounded-full md:max-w-[440px]" />
                  }
                >
                  <CategoryChart slices={slicesOf(expense)} />
                </Suspense>
              </div>
            )}
            <div
              className={cn(
                "grid min-w-0 flex-1 gap-6",
                income.length > 0 && expense.length > 0 ? "md:max-w-3xl xl:grid-cols-2" : "md:max-w-sm",
              )}
            >
              {expense.length > 0 && <BreakdownList title="분류별 지출" rows={expense} />}
              {income.length > 0 && <BreakdownList title="분류별 수입" rows={income} />}
            </div>
          </div>
        </CollapsibleContent>
      </Collapsible>
    </Panel>
  );
}
