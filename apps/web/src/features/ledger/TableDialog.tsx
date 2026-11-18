import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2, Lock, Trash2, Users } from "lucide-react";
import {
  LEDGER_COLUMN_LABELS,
  LEDGER_COLUMNS,
  LEDGER_DEFAULT_COLUMNS,
  LEDGER_TABLE_NAME_MAX,
  type LedgerColumn,
  type LedgerKind,
  type LedgerTable,
  type Visibility,
} from "@famtable/shared";
import { api, errorMessage } from "@/lib/api";
import { monthLabel } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Segmented } from "@/components/Segmented";
import { dropTable, putTable } from "./store";

/** 열려 있는 대화상자가 다루는 것: 새 표이거나 고칠 표 */
export type TableTarget = { mode: "new" } | { mode: "edit"; table: LedgerTable };

const COLUMN_HELP: Record<LedgerColumn, string> = {
  date: "그 달의 며칠인지",
  name: "무엇인지 (예: 월세, 장보기)",
  memo: "덧붙일 말",
  kind: "수입과 지출을 한 표에 섞어 적을 때",
  category: "식비·교통처럼 나누어 볼 때",
  method: "현금, 카드 등",
  amount: "꼭 있어야 합니다",
  fixed: "켠 줄은 다음 달 표로 그대로 복사됩니다",
};

function TableForm({
  target,
  yearMonth,
  onDone,
}: {
  target: TableTarget;
  yearMonth: string;
  /** 저장하거나 지웠다. 새로 만든 표가 있으면 넘겨준다 */
  onDone: (created?: LedgerTable) => void;
}) {
  const qc = useQueryClient();
  const editing = target.mode === "edit" ? target.table : null;
  const [name, setName] = useState(editing?.name ?? "");
  const [columns, setColumns] = useState<LedgerColumn[]>(editing?.columns ?? LEDGER_DEFAULT_COLUMNS);
  const [defaultKind, setDefaultKind] = useState<LedgerKind>(editing?.defaultKind ?? "expense");
  const [visibility, setVisibility] = useState<Visibility>(editing?.visibility ?? "private");
  const [confirmDelete, setConfirmDelete] = useState(false);

  const save = useMutation({
    mutationFn: () => {
      const body = { name: name.trim(), columns, defaultKind, visibility };
      return editing
        ? api.ledger.updateTable(editing.id, body)
        : api.ledger.createTable({ yearMonth, ...body });
    },
    onSuccess: (table) => {
      putTable(qc, table);
      onDone(editing ? undefined : table);
    },
  });
  const remove = useMutation({
    mutationFn: () => api.ledger.deleteTable(editing!.id),
    onSuccess: () => {
      dropTable(qc, editing!.yearMonth, editing!.id);
      onDone();
    },
  });
  const busy = save.isPending || remove.isPending;
  const error = save.error ?? remove.error;

  function toggle(column: LedgerColumn) {
    setColumns((prev) =>
      prev.includes(column)
        ? prev.filter((c) => c !== column)
        : LEDGER_COLUMNS.filter((c) => prev.includes(c) || c === column),
    );
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (name.trim()) save.mutate();
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-5">
      <div className="flex flex-col gap-2">
        <Label htmlFor="table-name">표 이름</Label>
        <Input
          id="table-name"
          autoFocus={!editing}
          autoComplete="off"
          maxLength={LEDGER_TABLE_NAME_MAX}
          placeholder="예: 생활비, 고정 지출, 수입"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </div>

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 text-sm font-medium">열</legend>
        <ul className="flex flex-col divide-y rounded-lg border">
          {LEDGER_COLUMNS.map((c) => (
            <li key={c}>
              <label
                className={cn(
                  "flex min-h-11 items-center gap-3 px-3 py-2",
                  c !== "amount" && "hover:bg-accent/60 cursor-pointer",
                )}
              >
                <input
                  type="checkbox"
                  className="accent-primary size-4 shrink-0"
                  checked={columns.includes(c)}
                  // 금액 열은 뺄 수 없다 (합계를 낼 수 없다)
                  disabled={c === "amount"}
                  onChange={() => toggle(c)}
                />
                <span className="w-16 shrink-0 text-sm font-medium">{LEDGER_COLUMN_LABELS[c]}</span>
                <span className="text-muted-foreground min-w-0 text-xs">{COLUMN_HELP[c]}</span>
              </label>
            </li>
          ))}
        </ul>
        {editing && (
          <p className="text-muted-foreground text-xs">
            열을 빼도 적어 둔 값은 남아 있어, 다시 넣으면 돌아옵니다.
          </p>
        )}
      </fieldset>

      {!columns.includes("kind") && (
        <div className="flex flex-col gap-2">
          <span className="text-sm font-medium">이 표에 적는 금액</span>
          <Segmented<LedgerKind>
            label="이 표에 적는 금액"
            value={defaultKind}
            onChange={setDefaultKind}
            options={[
              { value: "expense", label: "지출" },
              { value: "income", label: "수입" },
            ]}
          />
        </div>
      )}

      <div className="flex flex-col gap-2">
        <span className="text-sm font-medium">공개 범위</span>
        <Segmented<Visibility>
          label="공개 범위"
          value={visibility}
          onChange={setVisibility}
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
            ? "이 표의 줄이 모두 통합 가계부에 나타나 가족이 봅니다."
            : "나만 봅니다. 통합 가계부에 들어가지 않습니다."}
        </p>
      </div>

      {error && (
        <p role="alert" className="text-destructive text-sm">
          {errorMessage(error)}
        </p>
      )}

      {confirmDelete ? (
        <div className="flex flex-wrap items-center gap-2">
          <p className="min-w-0 flex-1 text-sm">
            "{editing?.name}" 표와 그 안의 줄 {editing?.rows.length}개를 지울까요?
          </p>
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
              aria-label="표 지우기"
              disabled={busy}
              onClick={() => setConfirmDelete(true)}
            >
              <Trash2 />
            </Button>
          )}
          <Button type="submit" size="lg" className="flex-1" disabled={busy || !name.trim()}>
            {save.isPending && <Loader2 className="animate-spin" />}
            {editing ? "저장" : "표 만들기"}
          </Button>
        </div>
      )}
    </form>
  );
}

/** 표를 새로 만들거나 고치는 대화상자. target 이 null 이면 닫혀 있다 */
export function TableDialog({
  target,
  yearMonth,
  onClose,
  onCreated,
}: {
  target: TableTarget | null;
  yearMonth: string;
  onClose: () => void;
  onCreated?: (table: LedgerTable) => void;
}) {
  return (
    <Dialog open={target !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{target?.mode === "edit" ? "표 고치기" : "표 만들기"}</DialogTitle>
          <DialogDescription>{monthLabel(yearMonth)} 가계부</DialogDescription>
        </DialogHeader>
        {target && (
          <TableForm
            key={target.mode === "edit" ? target.table.id : "new"}
            target={target}
            yearMonth={yearMonth}
            onDone={(created) => {
              if (created) onCreated?.(created);
              onClose();
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
