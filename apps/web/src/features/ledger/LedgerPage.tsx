import { useMemo, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, CopyPlus, Loader2, Lock, LockOpen, Plus, Settings } from "lucide-react";
import {
  summarizeLedger,
  type LedgerAutocomplete,
  type LedgerCategory,
  type LedgerTable,
} from "@famtable/shared";
import { api, errorMessage } from "@/lib/api";
import { currentYearMonth, isYearMonth, monthLabel, shiftMonth, won } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Segmented } from "@/components/Segmented";
import { CategoryBreakdown, Summary } from "./parts";
import { monthKey, useLiveTables } from "./store";
import { TableCard } from "./TableCard";
import { TableDialog, type TableTarget } from "./TableDialog";

type View = "mine" | "family";

function Loading() {
  return <Loader2 className="text-muted-foreground size-5 animate-spin" />;
}

function ErrorText({ error }: { error: unknown }) {
  return (
    <p role="alert" className="text-destructive text-sm">
      {errorMessage(error)}
    </p>
  );
}

function Empty({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="text-muted-foreground flex flex-col items-center gap-3 rounded-xl border border-dashed px-6 py-12 text-center">
      <p className="text-foreground font-medium">{title}</p>
      {children}
    </div>
  );
}

function MonthNav({ yearMonth, onChange }: { yearMonth: string; onChange: (ym: string) => void }) {
  const isCurrent = yearMonth === currentYearMonth();
  return (
    <div className="flex items-center gap-1">
      <Button
        variant="ghost"
        size="icon"
        aria-label="이전 달"
        onClick={() => onChange(shiftMonth(yearMonth, -1))}
      >
        <ChevronLeft />
      </Button>
      <h2 className="min-w-28 text-center text-lg font-semibold">{monthLabel(yearMonth)}</h2>
      <Button
        variant="ghost"
        size="icon"
        aria-label="다음 달"
        onClick={() => onChange(shiftMonth(yearMonth, 1))}
      >
        <ChevronRight />
      </Button>
      {!isCurrent && (
        <Button variant="outline" size="sm" className="ml-2" onClick={() => onChange(currentYearMonth())}>
          이번 달
        </Button>
      )}
    </div>
  );
}

/**
 * 표들을 늘어놓는다.
 *  휴대폰: 표 이름을 눌러 한 번에 하나씩 본다
 *  태블릿·PC: 여러 표를 함께 본다 (넓으면 두 줄로 나란히)
 */
function TableBoard({
  tables,
  activeId,
  onActivate,
  label,
  extra,
  render,
}: {
  tables: LedgerTable[];
  /** 휴대폰에서 보여 줄 표. 없거나 목록에 없으면 첫 표 */
  activeId: string | null;
  onActivate: (id: string) => void;
  /** 표 이름 옆에 덧붙일 말 (통합 가계부: 적은 사람) */
  label?: (table: LedgerTable) => string | undefined;
  /** 표 이름 줄 끝에 놓을 것 (표 만들기 버튼) */
  extra?: ReactNode;
  render: (table: LedgerTable) => ReactNode;
}) {
  const active = tables.find((t) => t.id === activeId) ?? tables[0];
  return (
    <div className="flex flex-col gap-3">
      <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 md:hidden">
        <div className="flex shrink-0 gap-2" role="tablist" aria-label="표">
          {tables.map((t) => {
            const who = label?.(t);
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={t.id === active?.id}
                onClick={() => onActivate(t.id)}
                className={cn(
                  "focus-visible:ring-ring/50 min-h-9 shrink-0 rounded-full border px-3 text-sm outline-none focus-visible:ring-[3px]",
                  t.id === active?.id ? "border-primary bg-primary text-primary-foreground" : "bg-background",
                )}
              >
                {t.name}
                {who && <span className="opacity-70"> · {who}</span>}
              </button>
            );
          })}
        </div>
        {extra}
      </div>
      <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-2">
        {tables.map((t) => (
          <div key={t.id} className={cn("min-w-0", t.id !== active?.id && "hidden md:block")}>
            {render(t)}
          </div>
        ))}
      </div>
    </div>
  );
}

const NO_TABLES: LedgerTable[] = [];

/** 서버가 준 자동 완성 값 뒤에, 이 달의 표에 적혀 있지만 거기에 없는 값을 붙인다 */
function mergeAutocomplete(
  past: LedgerAutocomplete | undefined,
  tables: LedgerTable[],
): LedgerAutocomplete {
  const merge = (key: "name" | "memo") => {
    const known = past?.[key] ?? [];
    const seen = new Set(known);
    const fresh: string[] = [];
    for (const t of tables)
      for (const r of t.rows) {
        const v = r[key].trim();
        if (v && !seen.has(v)) {
          seen.add(v);
          fresh.push(v);
        }
      }
    return [...known, ...fresh];
  };
  return { name: merge("name"), memo: merge("memo") };
}

/** 내 가계부의 한 달: 합, 표들, 분류별 지출, 마감 */
function MyLedger({ yearMonth, categories }: { yearMonth: string; categories: LedgerCategory[] }) {
  const qc = useQueryClient();
  const [target, setTarget] = useState<TableTarget | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [confirmClose, setConfirmClose] = useState(false);
  const q = useQuery({ queryKey: monthKey(yearMonth), queryFn: () => api.ledger.month(yearMonth) });
  // AI 가 켜져 있을 때만 표에 말로 적기 단추를 둔다
  const ai = useQuery({ queryKey: ["ai", "status"], queryFn: api.ai.status, staleTime: 5 * 60_000 });
  // 이름·내용 칸의 자동 완성: 서버가 준 "전에 적은 값"(다른 표·지난 달 포함)에, 이 달에 방금 적은 값을 더한다.
  // 줄을 저장할 때마다 다시 받지 않도록 가계부의 다른 조회와 열쇠를 달리한다
  const past = useQuery({
    queryKey: ["ledger-autocomplete"],
    queryFn: api.ledger.autocomplete,
    staleTime: 10 * 60_000,
  });
  const tables = q.data?.tables ?? NO_TABLES;
  const autocomplete = useMemo(() => mergeAutocomplete(past.data, tables), [past.data, tables]);
  // 합계는 지금 적고 있는(아직 저장되지 않은) 값까지 넣어 계산한다 → 글자를 치는 즉시 바뀐다
  const liveTables = useLiveTables(tables);
  const setStatus = useMutation({
    mutationFn: (close: boolean) =>
      close ? api.ledger.closeMonth(yearMonth) : api.ledger.reopenMonth(yearMonth),
    onSuccess: (view) => {
      setConfirmClose(false);
      qc.setQueryData(monthKey(yearMonth), view);
    },
  });
  const importPrevious = useMutation({
    mutationFn: () => api.ledger.importPrevious(yearMonth),
    onSuccess: (view) => qc.setQueryData(monthKey(yearMonth), view),
  });

  if (q.isPending) return <Loading />;
  if (q.isError) return <ErrorText error={q.error} />;
  const month = q.data;
  const closed = month.status === "closed";
  const { totals, byCategory } = summarizeLedger(liveTables);
  const newTable = (
    <Button variant="outline" size="sm" className="shrink-0" onClick={() => setTarget({ mode: "new" })}>
      <Plus />표 만들기
    </Button>
  );

  return (
    <>
      <Summary totals={totals} balanceLabel="남은 돈" />

      {closed && (
        <div className="bg-muted flex flex-wrap items-center gap-3 rounded-xl p-4">
          <Lock className="size-4 shrink-0" />
          <p className="min-w-0 flex-1 text-sm">마감한 달입니다. 고치려면 마감을 풀어야 합니다.</p>
          <Button variant="outline" size="sm" disabled={setStatus.isPending} onClick={() => setStatus.mutate(false)}>
            {setStatus.isPending ? <Loader2 className="animate-spin" /> : <LockOpen />}
            마감 풀기
          </Button>
        </div>
      )}

      {month.tables.length === 0 ? (
        <Empty title={`${monthLabel(yearMonth)}에 표가 없습니다`}>
          <p className="max-w-sm text-sm">
            표를 만들어 수입과 지출을 엑셀처럼 적습니다. 표마다 쓸 열과 공개 범위를 정할 수 있습니다.
          </p>
          {!closed && (
            <div className="flex flex-wrap justify-center gap-2">
              <Button onClick={() => setTarget({ mode: "new" })}>
                <Plus />표 만들기
              </Button>
              {month.canImportPrevious && (
                <Button variant="outline" disabled={importPrevious.isPending} onClick={() => importPrevious.mutate()}>
                  {importPrevious.isPending ? <Loader2 className="animate-spin" /> : <CopyPlus />}
                  지난달 표 가져오기
                </Button>
              )}
            </div>
          )}
          {importPrevious.error && <ErrorText error={importPrevious.error} />}
        </Empty>
      ) : (
        <>
          {!closed && <div className="hidden md:flex">{newTable}</div>}
          <TableBoard
            tables={month.tables}
            activeId={activeId}
            onActivate={setActiveId}
            extra={closed ? undefined : newTable}
            render={(t) => (
              <TableCard
                table={t}
                categories={categories}
                readOnly={closed}
                aiEnabled={ai.data?.enabled ?? false}
                autocomplete={autocomplete}
                onEdit={(table) => setTarget({ mode: "edit", table })}
              />
            )}
          />
          <CategoryBreakdown kind="expense" byCategory={byCategory} categories={categories} />

          {!closed &&
            (confirmClose ? (
              <div className="flex flex-wrap items-center gap-2 rounded-xl border p-4">
                <p className="min-w-0 flex-1 text-sm">
                  {monthLabel(yearMonth)}을 마감할까요? 남은 돈 {won(totals.balance)}으로 정산하고, 마감을 풀기
                  전에는 고칠 수 없습니다.
                </p>
                <Button variant="outline" disabled={setStatus.isPending} onClick={() => setConfirmClose(false)}>
                  취소
                </Button>
                <Button disabled={setStatus.isPending} onClick={() => setStatus.mutate(true)}>
                  {setStatus.isPending && <Loader2 className="animate-spin" />}
                  마감
                </Button>
              </div>
            ) : (
              <Button variant="outline" className="self-start" onClick={() => setConfirmClose(true)}>
                <Lock />이 달 마감하기
              </Button>
            ))}
        </>
      )}
      {setStatus.error && <ErrorText error={setStatus.error} />}

      <TableDialog
        target={target}
        yearMonth={yearMonth}
        onClose={() => setTarget(null)}
        // 휴대폰에서는 방금 만든 표를 바로 보여 준다
        onCreated={(table) => setActiveId(table.id)}
      />
    </>
  );
}

/** 통합 가계부의 한 달: 가족이 공개한 표의 합, 구성원별 합과 마감 여부, 표들 */
function FamilyLedger({ yearMonth, categories }: { yearMonth: string; categories: LedgerCategory[] }) {
  const [activeId, setActiveId] = useState<string | null>(null);
  const q = useQuery({
    queryKey: ["ledger", "family", yearMonth],
    queryFn: () => api.ledger.family(yearMonth),
  });
  if (q.isPending) return <Loading />;
  if (q.isError) return <ErrorText error={q.error} />;
  const family = q.data;
  const ownerNames = new Map(family.members.map((m) => [m.userId, m.name]));

  return (
    <>
      <Summary totals={family.totals} balanceLabel="남은 돈 (가족이 공개한 표)" />

      <section className="flex flex-col gap-3">
        <h2 className="text-muted-foreground text-sm font-medium">구성원</h2>
        <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {family.members.map((m) => (
            <li key={m.userId} className="flex flex-col gap-1 rounded-xl border p-4">
              <div className="flex items-center gap-2">
                <span className="min-w-0 truncate font-medium">{m.name}</span>
                <Badge variant={m.status === "closed" ? "default" : "secondary"}>
                  {m.status === "closed" ? "마감" : "작성 중"}
                </Badge>
              </div>
              <p className="text-muted-foreground text-sm">
                수입 {won(m.income)} · 지출 {won(m.expense)}
              </p>
            </li>
          ))}
        </ul>
      </section>

      {family.tables.length === 0 ? (
        <Empty title={`${monthLabel(yearMonth)}에 공개한 표가 없습니다`}>
          <p className="max-w-sm text-sm">내 가계부에서 표를 "가족 공개"로 두면 여기에 모입니다.</p>
        </Empty>
      ) : (
        <>
          <TableBoard
            tables={family.tables}
            activeId={activeId}
            onActivate={setActiveId}
            label={(t) => ownerNames.get(t.ownerId)}
            render={(t) => (
              <TableCard table={t} categories={categories} readOnly ownerName={ownerNames.get(t.ownerId) ?? ""} />
            )}
          />
          <div className="grid items-start gap-5 xl:grid-cols-2">
            <CategoryBreakdown kind="expense" byCategory={family.byCategory} categories={categories} />
            <CategoryBreakdown kind="income" byCategory={family.byCategory} categories={categories} />
          </div>
        </>
      )}
    </>
  );
}

/** 가계부: 보는 달(?m=2026-11)과 보기(?view=family)는 주소에 둔다 → 새로 고쳐도, 뒤로 가도 그대로다 */
export function LedgerPage() {
  const [params, setParams] = useSearchParams();
  const m = params.get("m");
  const yearMonth = isYearMonth(m) ? m : currentYearMonth();
  const view: View = params.get("view") === "family" ? "family" : "mine";
  const categories = useQuery({ queryKey: ["ledger", "categories"], queryFn: api.ledger.categories });

  function update(next: { yearMonth?: string; view?: View }) {
    const p = new URLSearchParams(params);
    const ym = next.yearMonth ?? yearMonth;
    const v = next.view ?? view;
    if (ym === currentYearMonth()) p.delete("m");
    else p.set("m", ym);
    if (v === "mine") p.delete("view");
    else p.set("view", v);
    setParams(p, { replace: true });
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-3 md:flex-row md:items-center md:gap-6">
        <div className="flex items-center justify-between gap-2 md:order-last md:ml-auto">
          <h1 className="text-2xl font-semibold md:hidden">가계부</h1>
          <Button asChild variant="ghost" size="sm">
            <Link to="/ledger/settings">
              <Settings />
              가계부 설정
            </Link>
          </Button>
        </div>
        <h1 className="hidden shrink-0 text-2xl font-semibold whitespace-nowrap md:block">가계부</h1>
        <Segmented
          label="보기"
          className="md:w-72"
          value={view}
          onChange={(v) => update({ view: v })}
          options={[
            { value: "mine", label: "내 가계부" },
            { value: "family", label: "통합 가계부" },
          ]}
        />
        <MonthNav yearMonth={yearMonth} onChange={(ym) => update({ yearMonth: ym })} />
      </div>
      {categories.isPending ? (
        <Loading />
      ) : categories.isError ? (
        <ErrorText error={categories.error} />
      ) : view === "mine" ? (
        // 달을 옮기면 열려 있던 확인·대화상자 상태를 버린다
        <MyLedger key={yearMonth} yearMonth={yearMonth} categories={categories.data} />
      ) : (
        <FamilyLedger key={yearMonth} yearMonth={yearMonth} categories={categories.data} />
      )}
    </div>
  );
}
