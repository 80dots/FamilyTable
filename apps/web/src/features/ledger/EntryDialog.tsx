import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2, Lock, Trash2, Users } from "lucide-react";
import {
  LEDGER_AMOUNT_MAX,
  LEDGER_MEMO_MAX,
  type LedgerCategory,
  type LedgerEntry,
  type LedgerEntryInput,
  type LedgerKind,
  type LedgerSuggestion,
  type Visibility,
} from "@famtable/shared";
import { api, errorMessage } from "@/lib/api";
import { currentYearMonth, monthBounds, monthLabel, todayString } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Segmented } from "@/components/Segmented";

/**
 * 열려 있는 대화상자가 다루는 것: 새 항목이거나 고칠 항목.
 * draft: AI 가 만든 제안으로 칸을 채우고 시작한다 (적으면 onSaved 를 부른다)
 */
export type EntryTarget =
  | { mode: "new"; draft?: LedgerSuggestion; onSaved?: () => void }
  | { mode: "edit"; entry: LedgerEntry };

const MAX_DIGITS = String(LEDGER_AMOUNT_MAX).length;

function EntryForm({
  target,
  yearMonth,
  categories,
  onDone,
}: {
  target: EntryTarget;
  yearMonth: string;
  categories: LedgerCategory[];
  onDone: () => void;
}) {
  const qc = useQueryClient();
  const editing = target.mode === "edit" ? target.entry : null;
  const draft = target.mode === "new" ? (target.draft ?? null) : null;
  // 처음 값: 고칠 항목이나 제안이 있으면 그것으로 채운다
  const from = editing ?? draft;
  const [kind, setKind] = useState<LedgerKind>(from?.kind ?? "expense");
  const [digits, setDigits] = useState(from ? String(from.amount) : "");
  const [categoryId, setCategoryId] = useState(from?.categoryId ?? "");
  // 새 항목: 이번 달이면 오늘, 지난 달·다음 달이면 날짜 없이 시작한다
  const [date, setDate] = useState(
    from ? (from.occurredOn ?? "") : yearMonth === currentYearMonth() ? todayString() : "",
  );
  const [memo, setMemo] = useState(from?.memo ?? "");
  const [visibility, setVisibility] = useState<Visibility>(from?.visibility ?? "private");
  // 공개 범위를 직접 고르기 전에는 분류의 처음 값을 따라간다 (제안에 분류가 없을 때도)
  const [visibilityTouched, setVisibilityTouched] = useState(
    editing !== null || !!draft?.categoryId,
  );
  const [confirmDelete, setConfirmDelete] = useState(false);

  // 숨긴 분류는 고르지 못한다. 고치는 항목이 이미 쓰고 있는 분류만 예외
  const choices = categories.filter(
    (c) => c.kind === kind && (!c.archived || c.id === editing?.categoryId),
  );
  const amount = Number(digits || "0");
  const bounds = monthBounds(yearMonth);

  const done = () => {
    void qc.invalidateQueries({ queryKey: ["ledger"] });
    onDone();
  };
  const save = useMutation({
    mutationFn: (input: LedgerEntryInput) =>
      editing ? api.ledger.updateEntry(editing.id, input) : api.ledger.createEntry(input),
    onSuccess: () => {
      if (target.mode === "new") target.onSaved?.();
      done();
    },
  });
  const remove = useMutation({
    mutationFn: () => api.ledger.deleteEntry(editing!.id),
    onSuccess: done,
  });
  const busy = save.isPending || remove.isPending;
  const error = save.error ?? remove.error;

  function pickKind(next: LedgerKind) {
    setKind(next);
    // 수입 분류와 지출 분류는 따로다 → 종류를 바꾸면 분류를 다시 고른다
    if (categories.find((c) => c.id === categoryId)?.kind !== next) setCategoryId("");
  }

  function pickCategory(c: LedgerCategory) {
    setCategoryId(c.id);
    if (!visibilityTouched) setVisibility(c.defaultVisibility);
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (amount < 1 || !categoryId) return;
    save.mutate({
      yearMonth,
      occurredOn: date || null,
      kind,
      amount,
      categoryId,
      memo: memo.trim(),
      visibility,
    });
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-5">
      <Segmented
        label="종류"
        value={kind}
        onChange={pickKind}
        options={[
          { value: "expense", label: "지출" },
          { value: "income", label: "수입" },
        ]}
      />

      <div className="flex flex-col gap-2">
        <Label htmlFor="amount">금액</Label>
        <div className="relative">
          <Input
            id="amount"
            inputMode="numeric"
            autoComplete="off"
            autoFocus={!from}
            placeholder="0"
            className="h-12 pr-10 text-right text-xl font-semibold"
            value={digits ? Number(digits).toLocaleString("ko-KR") : ""}
            onChange={(e) =>
              setDigits(e.target.value.replace(/\D/g, "").replace(/^0+/, "").slice(0, MAX_DIGITS))
            }
          />
          <span className="text-muted-foreground pointer-events-none absolute inset-y-0 right-3 flex items-center">
            원
          </span>
        </div>
      </div>

      <div className="flex flex-col gap-2">
        <span id="category-label" className="text-sm font-medium">
          분류
        </span>
        <div role="radiogroup" aria-labelledby="category-label" className="flex flex-wrap gap-2">
          {choices.map((c) => (
            <button
              key={c.id}
              type="button"
              role="radio"
              aria-checked={categoryId === c.id}
              onClick={() => pickCategory(c)}
              className={cn(
                "focus-visible:ring-ring/50 min-h-9 rounded-full border px-3 text-sm outline-none focus-visible:ring-[3px]",
                categoryId === c.id
                  ? "border-primary bg-primary text-primary-foreground"
                  : "hover:bg-accent",
              )}
            >
              {c.name}
            </button>
          ))}
        </div>
      </div>

      <div className="flex flex-col gap-2">
        <Label htmlFor="date">날짜</Label>
        <div className="flex gap-2">
          <Input
            id="date"
            type="date"
            min={bounds.min}
            max={bounds.max}
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
          {date && (
            <Button type="button" variant="outline" className="h-10" onClick={() => setDate("")}>
              날짜 없이
            </Button>
          )}
        </div>
        {!date && (
          <p className="text-muted-foreground text-xs">
            날짜 없이 {monthLabel(yearMonth)}의 항목으로 적습니다.
          </p>
        )}
      </div>

      <div className="flex flex-col gap-2">
        <Label htmlFor="memo">내용</Label>
        <Input
          id="memo"
          autoComplete="off"
          maxLength={LEDGER_MEMO_MAX}
          placeholder="예: 마트 장보기"
          value={memo}
          onChange={(e) => setMemo(e.target.value)}
        />
      </div>

      <div className="flex flex-col gap-2">
        <Segmented
          label="공개 범위"
          value={visibility}
          onChange={(v) => {
            setVisibility(v);
            setVisibilityTouched(true);
          }}
          options={[
            {
              value: "private",
              label: (
                <>
                  <Lock /> 비공개
                </>
              ),
            },
            {
              value: "family",
              label: (
                <>
                  <Users /> 가족 공개
                </>
              ),
            },
          ]}
        />
        <p className="text-muted-foreground text-xs">
          {visibility === "family"
            ? "통합 가계부에 나타나 가족 모두가 봅니다."
            : "나만 봅니다. 통합 가계부에 들어가지 않습니다."}
        </p>
      </div>

      {error && (
        <p role="alert" className="text-destructive text-sm">
          {errorMessage(error)}
        </p>
      )}

      {confirmDelete ? (
        <div className="flex items-center gap-2">
          <p className="flex-1 text-sm">이 항목을 지울까요?</p>
          <Button type="button" variant="outline" disabled={busy} onClick={() => setConfirmDelete(false)}>
            취소
          </Button>
          <Button type="button" variant="destructive" disabled={busy} onClick={() => remove.mutate()}>
            {remove.isPending && <Loader2 className="animate-spin" />}
            지우기
          </Button>
        </div>
      ) : (
        <div className="flex gap-2">
          {editing && (
            <Button
              type="button"
              variant="outline"
              size="lg"
              aria-label="항목 지우기"
              disabled={busy}
              onClick={() => setConfirmDelete(true)}
            >
              <Trash2 />
            </Button>
          )}
          <Button type="submit" size="lg" className="flex-1" disabled={busy || amount < 1 || !categoryId}>
            {save.isPending && <Loader2 className="animate-spin" />}
            {editing ? "고친 내용 저장" : "적기"}
          </Button>
        </div>
      )}
    </form>
  );
}

/** 항목을 새로 적거나 고치는 대화상자. target 이 null 이면 닫혀 있다 */
export function EntryDialog({
  target,
  yearMonth,
  categories,
  onClose,
}: {
  target: EntryTarget | null;
  yearMonth: string;
  categories: LedgerCategory[];
  onClose: () => void;
}) {
  // 제안은 제 달을 따로 갖는다 (보고 있는 달과 다른 날짜를 말했을 수 있다)
  const month = (target?.mode === "new" && target.draft?.yearMonth) || yearMonth;
  return (
    <Dialog open={target !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{target?.mode === "edit" ? "항목 고치기" : "항목 적기"}</DialogTitle>
          <DialogDescription>{monthLabel(month)} 가계부</DialogDescription>
        </DialogHeader>
        {target && (
          <EntryForm
            // 다른 항목을 열면 입력값을 처음부터 다시 잡는다
            key={target.mode === "edit" ? target.entry.id : "new"}
            target={target}
            yearMonth={month}
            categories={categories}
            onDone={onClose}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
