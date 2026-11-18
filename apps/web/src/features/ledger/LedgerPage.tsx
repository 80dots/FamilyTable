import { useMemo, useState, type ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Loader2, Lock, LockOpen, Plus } from "lucide-react";
import type { LedgerCategory } from "@famtable/shared";
import { api, errorMessage } from "@/lib/api";
import { currentYearMonth, isYearMonth, monthLabel, shiftMonth, won } from "@/lib/format";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Segmented } from "@/components/Segmented";
import { Assist } from "./Assist";
import { EntryDialog, type EntryTarget } from "./EntryDialog";
import { CategoryBreakdown, EntryList, Summary, type CategoryMap } from "./parts";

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
    <div className="text-muted-foreground flex flex-col items-center gap-2 rounded-xl border border-dashed px-6 py-12 text-center">
      <p className="text-foreground font-medium">{title}</p>
      <p className="max-w-sm text-sm">{children}</p>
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
        <Button variant="outline" size="sm" className="ml-auto" onClick={() => onChange(currentYearMonth())}>
          이번 달
        </Button>
      )}
    </div>
  );
}

/** 내 가계부의 한 달: 합, 마감, 분류별 지출, 항목 */
function MyLedger({
  yearMonth,
  categories,
  categoryMap,
}: {
  yearMonth: string;
  categories: LedgerCategory[];
  categoryMap: CategoryMap;
}) {
  const qc = useQueryClient();
  const [target, setTarget] = useState<EntryTarget | null>(null);
  const [confirmClose, setConfirmClose] = useState(false);
  const q = useQuery({
    queryKey: ["ledger", "month", yearMonth],
    queryFn: () => api.ledger.month(yearMonth),
  });
  // AI 가 켜져 있을 때만 말로 적기 칸을 보여 준다
  const ai = useQuery({ queryKey: ["ai", "status"], queryFn: api.ai.status, staleTime: 5 * 60_000 });
  const setStatus = useMutation({
    mutationFn: (close: boolean) =>
      close ? api.ledger.closeMonth(yearMonth) : api.ledger.reopenMonth(yearMonth),
    onSuccess: () => {
      setConfirmClose(false);
      return qc.invalidateQueries({ queryKey: ["ledger"] });
    },
  });

  if (q.isPending) return <Loading />;
  if (q.isError) return <ErrorText error={q.error} />;
  const month = q.data;
  const closed = month.status === "closed";

  return (
    <>
      <Summary totals={month.totals} balanceLabel="남은 돈" />

      {closed ? (
        <div className="bg-muted flex flex-wrap items-center gap-3 rounded-xl p-4">
          <Lock className="size-4 shrink-0" />
          <p className="min-w-0 flex-1 text-sm">
            마감한 달입니다. 항목을 고치려면 마감을 풀어야 합니다.
          </p>
          <Button variant="outline" size="sm" disabled={setStatus.isPending} onClick={() => setStatus.mutate(false)}>
            {setStatus.isPending ? <Loader2 className="animate-spin" /> : <LockOpen />}
            마감 풀기
          </Button>
        </div>
      ) : (
        <>
          <Button size="lg" onClick={() => setTarget({ mode: "new" })}>
            <Plus />
            항목 적기
          </Button>
          {ai.data?.enabled && (
            <Assist
              yearMonth={yearMonth}
              categories={categoryMap}
              onEdit={(draft, onSaved) => setTarget({ mode: "new", draft, onSaved })}
            />
          )}
        </>
      )}
      {setStatus.error && <ErrorText error={setStatus.error} />}

      {month.entries.length === 0 ? (
        <Empty title={`${monthLabel(yearMonth)}에 적은 항목이 없습니다`}>
          수입과 지출을 적으면 이 달의 합이 계산됩니다. 한 달을 다 적은 뒤 마감하면 정산이 끝납니다.
        </Empty>
      ) : (
        <>
          <CategoryBreakdown kind="expense" byCategory={month.byCategory} categories={categoryMap} />
          <section className="flex flex-col gap-3">
            <h2 className="text-muted-foreground text-sm font-medium">항목 {month.entries.length}개</h2>
            <EntryList
              entries={month.entries}
              categories={categoryMap}
              onSelect={closed ? undefined : (entry) => setTarget({ mode: "edit", entry })}
            />
          </section>

          {!closed &&
            (confirmClose ? (
              <div className="flex flex-wrap items-center gap-2 rounded-xl border p-4">
                <p className="min-w-0 flex-1 text-sm">
                  {monthLabel(yearMonth)}을 마감할까요? 남은 돈 {won(month.totals.balance)}으로 정산하고,
                  마감을 풀기 전에는 항목을 고칠 수 없습니다.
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

      <EntryDialog
        target={target}
        yearMonth={yearMonth}
        categories={categories}
        onClose={() => setTarget(null)}
      />
    </>
  );
}

/** 통합 가계부의 한 달: 가족이 공개한 항목의 합, 구성원별 합과 마감 여부, 항목 */
function FamilyLedger({ yearMonth, categoryMap }: { yearMonth: string; categoryMap: CategoryMap }) {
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
      <Summary totals={family.totals} balanceLabel="남은 돈 (가족이 공개한 항목)" />

      <section className="flex flex-col gap-3">
        <h2 className="text-muted-foreground text-sm font-medium">구성원</h2>
        <ul className="flex flex-col divide-y rounded-xl border">
          {family.members.map((m) => (
            <li key={m.userId} className="flex flex-col gap-1 p-4">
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

      {family.entries.length === 0 ? (
        <Empty title={`${monthLabel(yearMonth)}에 공개한 항목이 없습니다`}>
          내 가계부에서 항목을 적을 때 "가족 공개"를 고르면 여기에 모입니다.
        </Empty>
      ) : (
        <>
          <CategoryBreakdown kind="expense" byCategory={family.byCategory} categories={categoryMap} />
          <CategoryBreakdown kind="income" byCategory={family.byCategory} categories={categoryMap} />
          <section className="flex flex-col gap-3">
            <h2 className="text-muted-foreground text-sm font-medium">
              공개한 항목 {family.entries.length}개
            </h2>
            <EntryList entries={family.entries} categories={categoryMap} ownerNames={ownerNames} />
          </section>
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
  const categoryMap = useMemo(
    () => new Map((categories.data ?? []).map((c) => [c.id, c])),
    [categories.data],
  );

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
      <h1 className="text-2xl font-semibold">가계부</h1>
      <Segmented
        label="보기"
        value={view}
        onChange={(v) => update({ view: v })}
        options={[
          { value: "mine", label: "내 가계부" },
          { value: "family", label: "통합 가계부" },
        ]}
      />
      <MonthNav yearMonth={yearMonth} onChange={(ym) => update({ yearMonth: ym })} />
      {categories.isPending ? (
        <Loading />
      ) : categories.isError ? (
        <ErrorText error={categories.error} />
      ) : view === "mine" ? (
        <MyLedger
          // 달을 옮기면 열려 있던 확인·대화상자 상태를 버린다
          key={yearMonth}
          yearMonth={yearMonth}
          categories={categories.data}
          categoryMap={categoryMap}
        />
      ) : (
        <FamilyLedger yearMonth={yearMonth} categoryMap={categoryMap} />
      )}
    </div>
  );
}
