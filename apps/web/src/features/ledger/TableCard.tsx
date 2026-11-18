import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { BetweenHorizontalStart, Lock, Settings2, Sparkles, Trash2, Users } from "lucide-react";
import {
  LEDGER_COLUMN_LABELS,
  LEDGER_EMPTY_CELLS,
  ledgerRowIsBlank,
  ledgerRowKind,
  summarizeLedger,
  type LedgerCategory,
  type LedgerColumn,
  type LedgerRow,
  type LedgerRowCells,
  type LedgerRowPatch,
  type LedgerTable,
} from "@famtable/shared";
import { api, errorMessage } from "@/lib/api";
import { monthBounds, won } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Assist } from "./Assist";
import { aliasRow, dropRow, newDraftKey, putRow, putTable, rowKey } from "./store";

/**
 * 가계부의 표 하나. 엑셀처럼 칸에 바로 적는다.
 *  - 칸을 벗어나면 그 줄이 저장된다 (고른 것·체크는 바로)
 *  - 맨 아래에는 늘 빈 줄이 하나 있다. 거기에 적기 시작하면 그 아래에 새 빈 줄이 생긴다
 *  - Enter 와 위·아래 화살표로 같은 열의 다음 줄·앞 줄로 옮겨 간다
 *  - 칸을 누르면 그 줄이 선택된다. 표 아래의 단추로 선택한 줄 위에 줄을 넣거나 그 줄을 지운다
 *  - 마지막 줄은 합계다
 */

const CELL_KEYS = ["date", "name", "memo", "kind", "categoryId", "method", "amount", "fixed"] as const;

function cellsOf(row: LedgerRow): LedgerRowCells {
  return {
    date: row.date,
    name: row.name,
    memo: row.memo,
    kind: row.kind,
    categoryId: row.categoryId,
    method: row.method,
    amount: row.amount,
    fixed: row.fixed,
  };
}

/** 달라진 칸만 골라낸다. 없으면 null */
function diffCells(from: LedgerRowCells, to: LedgerRowCells): LedgerRowPatch | null {
  const patch: Record<string, unknown> = {};
  for (const k of CELL_KEYS) if (from[k] !== to[k]) patch[k] = to[k];
  return Object.keys(patch).length > 0 ? (patch as LedgerRowPatch) : null;
}

/**
 * 열의 너비. 휴대폰에서 기본 열(일·이름·분류·금액·고정비)이 옆으로 밀지 않고 한 화면에 들어오게 잡았다.
 * 이름과 내용은 남는 자리를 나눠 갖고, 열이 많아 자리가 모자라면 표를 옆으로 밀어 본다
 */
const COLUMN_WIDTH: Record<LedgerColumn, string> = {
  date: "w-10 min-w-10",
  name: "min-w-[4.5rem]",
  memo: "min-w-24",
  kind: "w-16 min-w-16",
  category: "w-20 min-w-20 md:w-24",
  method: "w-20 min-w-20",
  amount: "w-24 min-w-24 md:w-28",
  fixed: "w-11 min-w-11",
};

/** 날짜 열에는 그 달의 '일'만 적는다 (표가 한 달의 것이므로) */
const COLUMN_HEAD: Record<LedgerColumn, string> = { ...LEDGER_COLUMN_LABELS, date: "일" };

const INPUT_CLASS =
  "h-9 w-full min-w-0 bg-transparent px-1.5 text-sm outline-none focus:bg-accent/50 focus:ring-2 focus:ring-inset focus:ring-ring/60 md:px-2";

/** 같은 열의 아래(1)·위(-1) 줄로 옮겨 간다 */
function moveFocus(e: KeyboardEvent<HTMLElement>, direction: 1 | -1) {
  const td = e.currentTarget.closest("td");
  const tr = td?.parentElement;
  if (!td || !tr) return;
  const index = Array.from(tr.children).indexOf(td);
  const target = (direction > 0 ? tr.nextElementSibling : tr.previousElementSibling)?.children[index];
  const input = target?.querySelector<HTMLInputElement | HTMLSelectElement>("input, select");
  if (!input) return;
  e.preventDefault();
  input.focus();
  if (input instanceof HTMLInputElement && input.type !== "checkbox") input.select();
}

function onTextKey(e: KeyboardEvent<HTMLInputElement>) {
  // 한글을 조합하는 중의 Enter 는 글자를 확정하는 것이다
  if (e.nativeEvent.isComposing) return;
  if (e.key === "Enter" || e.key === "ArrowDown") moveFocus(e, 1);
  else if (e.key === "ArrowUp") moveFocus(e, -1);
}

function onChoiceKey(e: KeyboardEvent<HTMLElement>) {
  // 고르는 칸에서는 화살표가 값을 바꾸는 데 쓰인다 → Enter 만 아래로
  if (e.key === "Enter") moveFocus(e, 1);
}

interface RowProps {
  table: LedgerTable;
  /** 서버에 있는 줄. 맨 아래의 빈 줄은 null */
  row: LedgerRow | null;
  clientKey: string;
  categories: LedgerCategory[];
  autoFocus: boolean;
  selected: boolean;
  /** 이 줄의 칸에 들어왔다 (서버에 아직 없는 줄이면 null) */
  onSelect: (rowId: string | null) => void;
  /** 빈 줄에 처음 무언가를 적었다 → 그 아래에 새 빈 줄을 만든다 */
  onTouched: (clientKey: string) => void;
  /** 빈 줄이 서버에 만들어졌다 */
  onCreated: (clientKey: string, row: LedgerRow) => void;
  onError: (message: string | null) => void;
}

function EditableRow({
  table,
  row,
  clientKey,
  categories,
  autoFocus,
  selected,
  onSelect,
  onTouched,
  onCreated,
  onError,
}: RowProps) {
  const qc = useQueryClient();
  const [cells, setCells] = useState<LedgerRowCells>(row ? cellsOf(row) : LEDGER_EMPTY_CELLS);
  /** 지금 화면의 값 (저장하는 함수가 가장 새 값을 보도록) */
  const cellsRef = useRef(cells);
  /** 서버가 알고 있는 값 */
  const savedRef = useRef<LedgerRowCells>(row ? cellsOf(row) : LEDGER_EMPTY_CELLS);
  const idRef = useRef<string | null>(row?.id ?? null);
  const savingRef = useRef(false);
  const againRef = useRef(false);
  const touchedRef = useRef(row !== null);
  const trRef = useRef<HTMLTableRowElement>(null);
  const lastDay = Number(monthBounds(table.yearMonth).max.slice(8));

  // 서버에서 이 줄의 다른 값이 왔다 (다른 기기나 탭에서 고쳤다):
  // 내가 손대지 않은 칸은 받아들이고, 고치던 칸은 내 것을 둔다
  const updatedAt = row?.updatedAt;
  useEffect(() => {
    if (!row) return;
    idRef.current = row.id;
    const server = cellsOf(row);
    const merged = { ...cellsRef.current } as Record<string, unknown>;
    for (const k of CELL_KEYS) if (cellsRef.current[k] === savedRef.current[k]) merged[k] = server[k];
    savedRef.current = server;
    cellsRef.current = merged as unknown as LedgerRowCells;
    setCells(cellsRef.current);
    // row 는 updatedAt 이 바뀔 때만 새 값이다 (그래서 updatedAt 만 본다)
  }, [updatedAt]);

  useEffect(() => {
    if (autoFocus) trRef.current?.querySelector<HTMLInputElement>("input, select")?.focus();
  }, [autoFocus]);

  /** 바뀐 것을 서버에 저장한다. 저장하는 사이에 또 바뀌면 끝난 뒤 한 번 더 한다 */
  async function commit() {
    if (savingRef.current) {
      againRef.current = true;
      return;
    }
    savingRef.current = true;
    try {
      do {
        againRef.current = false;
        const now = cellsRef.current;
        if (!idRef.current) {
          // 아직 서버에 없는 줄: 무언가 적혀 있을 때 만든다
          if (ledgerRowIsBlank(now)) break;
          const created = await api.ledger.createRow(table.id, now);
          idRef.current = created.id;
          savedRef.current = now;
          aliasRow(created.id, clientKey);
          onCreated(clientKey, created);
          // 이 줄에 머물러 있으면 이제 선택할 수 있는 줄이다
          if (trRef.current?.contains(document.activeElement)) onSelect(created.id);
          if (cellsRef.current !== now) againRef.current = true;
        } else {
          const patch = diffCells(savedRef.current, now);
          if (!patch) break;
          const updated = await api.ledger.updateRow(idRef.current, patch);
          savedRef.current = now;
          putRow(qc, table.yearMonth, updated);
          if (cellsRef.current !== now) againRef.current = true;
        }
        onError(null);
      } while (againRef.current);
    } catch (err) {
      onError(errorMessage(err));
    } finally {
      savingRef.current = false;
    }
  }

  function set<K extends keyof LedgerRowCells>(key: K, value: LedgerRowCells[K], saveNow = false) {
    cellsRef.current = { ...cellsRef.current, [key]: value };
    setCells(cellsRef.current);
    if (!touchedRef.current) {
      touchedRef.current = true;
      onTouched(clientKey);
    }
    if (saveNow) void commit();
  }

  const kind = ledgerRowKind(table, cells);
  // 그 종류의 분류만 고른다. 이미 골라 둔 것은 숨긴 분류라도 보여 준다
  const choices = categories.filter(
    (c) => (c.kind === kind && !c.archived) || c.id === cells.categoryId,
  );

  const cell: Record<LedgerColumn, () => ReactNode> = {
    date: () => (
      <input
        inputMode="numeric"
        aria-label="일"
        className={cn(INPUT_CLASS, "px-0 text-center md:px-0")}
        value={cells.date ? String(Number(cells.date.slice(8))) : ""}
        onChange={(e) => {
          const day = Number(e.target.value.replace(/\D/g, "").slice(0, 2));
          set("date", day >= 1 ? `${table.yearMonth}-${String(Math.min(day, lastDay)).padStart(2, "0")}` : null);
        }}
        onBlur={commit}
        onKeyDown={onTextKey}
      />
    ),
    name: () => (
      <input
        aria-label="이름"
        className={INPUT_CLASS}
        maxLength={100}
        value={cells.name}
        onChange={(e) => set("name", e.target.value)}
        onBlur={commit}
        onKeyDown={onTextKey}
      />
    ),
    memo: () => (
      <input
        aria-label="내용"
        className={INPUT_CLASS}
        maxLength={100}
        value={cells.memo}
        onChange={(e) => set("memo", e.target.value)}
        onBlur={commit}
        onKeyDown={onTextKey}
      />
    ),
    kind: () => (
      <select
        aria-label="구분"
        className={cn(INPUT_CLASS, "px-0.5 md:px-1", kind === "income" && "text-primary")}
        value={kind}
        onChange={(e) => set("kind", e.target.value as "income" | "expense", true)}
        onKeyDown={onChoiceKey}
      >
        <option value="expense">지출</option>
        <option value="income">수입</option>
      </select>
    ),
    category: () => (
      <select
        aria-label="분류"
        className={cn(INPUT_CLASS, "px-0.5 md:px-1", !cells.categoryId && "text-muted-foreground")}
        value={cells.categoryId ?? ""}
        onChange={(e) => set("categoryId", e.target.value || null, true)}
        onKeyDown={onChoiceKey}
      >
        <option value="">—</option>
        {choices.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </select>
    ),
    method: () => (
      <input
        aria-label="결제수단"
        className={INPUT_CLASS}
        maxLength={100}
        value={cells.method}
        onChange={(e) => set("method", e.target.value)}
        onBlur={commit}
        onKeyDown={onTextKey}
      />
    ),
    amount: () => (
      <input
        inputMode="numeric"
        aria-label="금액"
        className={cn(INPUT_CLASS, "text-right font-medium", kind === "income" && "text-primary")}
        value={cells.amount === null ? "" : cells.amount.toLocaleString("ko-KR")}
        onChange={(e) => {
          const digits = e.target.value.replace(/\D/g, "").slice(0, 12);
          set("amount", digits ? Number(digits) : null);
        }}
        onBlur={commit}
        onKeyDown={onTextKey}
      />
    ),
    fixed: () => (
      <span className="flex h-9 items-center justify-center">
        <input
          type="checkbox"
          aria-label="고정비"
          className="accent-primary size-4"
          checked={cells.fixed}
          onChange={(e) => set("fixed", e.target.checked, true)}
          onKeyDown={onChoiceKey}
        />
      </span>
    ),
  };

  return (
    <tr
      ref={trRef}
      className={cn("border-b", selected && "bg-accent/40")}
      onFocus={() => onSelect(idRef.current)}
    >
      {table.columns.map((c) => (
        <td key={c} className="border-r p-0 last:border-r-0">
          {cell[c]()}
        </td>
      ))}
    </tr>
  );
}

/** 고칠 수 없는 줄 (통합 가계부, 마감한 달): 글로만 보여 준다 */
function ReadOnlyRow({
  table,
  row,
  categoryNames,
}: {
  table: LedgerTable;
  row: LedgerRow;
  categoryNames: Map<string, string>;
}) {
  const kind = ledgerRowKind(table, row);
  const text: Record<LedgerColumn, ReactNode> = {
    date: row.date ? Number(row.date.slice(8)) : "",
    name: row.name,
    memo: row.memo,
    kind: kind === "income" ? "수입" : "지출",
    category: row.categoryId ? (categoryNames.get(row.categoryId) ?? "") : "",
    method: row.method,
    amount: row.amount === null ? "" : row.amount.toLocaleString("ko-KR"),
    fixed: row.fixed ? "✓" : "",
  };
  return (
    <tr className="border-b">
      {table.columns.map((c) => (
        <td
          key={c}
          className={cn(
            "h-9 truncate border-r px-1.5 text-sm last:border-r-0 md:px-2",
            (c === "date" || c === "fixed") && "text-center",
            c === "amount" && "text-right font-medium",
            (c === "amount" || c === "kind") && kind === "income" && "text-primary",
          )}
        >
          {text[c]}
        </td>
      ))}
    </tr>
  );
}

/** 마지막 줄: 금액의 합. '구분' 열이 있는 표는 수입과 지출을 따로 보여 주고 차이를 적는다 */
function TotalRow({ table }: { table: LedgerTable }) {
  const { totals } = summarizeLedger([table]);
  const mixed = table.columns.includes("kind");
  const before = table.columns.indexOf("amount");
  const after = table.columns.length - before - 1;
  const total = mixed ? totals.balance : totals[table.defaultKind];
  return (
    <tr className="bg-muted/60 font-medium">
      {before > 0 && (
        <td colSpan={before} className="h-10 px-2 text-sm">
          {mixed ? (
            <span className="text-muted-foreground font-normal">
              수입 {won(totals.income)} · 지출 {won(totals.expense)}
            </span>
          ) : (
            "합계"
          )}
        </td>
      )}
      <td
        className={cn(
          "h-10 px-1.5 text-right text-sm whitespace-nowrap md:px-2",
          mixed && total < 0 && "text-destructive",
          !mixed && table.defaultKind === "income" && "text-primary",
        )}
      >
        {won(total)}
      </td>
      {after > 0 && <td colSpan={after} />}
    </tr>
  );
}

export function TableCard({
  table,
  categories,
  readOnly = false,
  ownerName,
  aiEnabled = false,
  onEdit,
}: {
  table: LedgerTable;
  categories: LedgerCategory[];
  /** 통합 가계부와 마감한 달에서는 보기만 한다 */
  readOnly?: boolean;
  /** 통합 가계부에서: 이 표를 적은 사람 */
  ownerName?: string;
  aiEnabled?: boolean;
  /** 표의 이름·열·공개 범위 고치기 (대화상자를 연다) */
  onEdit?: (table: LedgerTable) => void;
}) {
  const qc = useQueryClient();
  /** 아직 서버에 없는 맨 아래 빈 줄들의 열쇠 */
  const [drafts, setDrafts] = useState<string[]>(() => [newDraftKey()]);
  /** 마지막으로 칸을 누른 줄 (줄 넣기·지우기의 대상). 표 아래의 단추를 눌러도 남아 있다 */
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [assistOpen, setAssistOpen] = useState(false);
  const categoryNames = new Map(categories.map((c) => [c.id, c.name]));
  const selected = table.rows.find((r) => r.id === selectedId) ?? null;

  const toggleVisibility = useMutation({
    mutationFn: () =>
      api.ledger.updateTable(table.id, {
        visibility: table.visibility === "family" ? "private" : "family",
      }),
    onSuccess: (next) => {
      putTable(qc, next);
      setError(null);
    },
    onError: (err) => setError(errorMessage(err)),
  });

  const insert = useMutation({
    mutationFn: (beforeRowId: string) => api.ledger.createRow(table.id, { beforeRowId }),
    onSuccess: (row) => {
      putRow(qc, table.yearMonth, row);
      setFocusKey(rowKey(row.id));
      setError(null);
    },
    onError: (err) => setError(errorMessage(err)),
  });

  const remove = useMutation({
    mutationFn: (rowId: string) => api.ledger.deleteRow(rowId),
    onSuccess: (_data, rowId) => {
      dropRow(qc, table.yearMonth, table.id, rowId);
      setSelectedId(null);
      setError(null);
    },
    onError: (err) => setError(errorMessage(err)),
  });

  const family = table.visibility === "family";
  const VisibilityIcon = family ? Users : Lock;
  const busy = insert.isPending || remove.isPending;

  return (
    <section className="bg-card flex min-w-0 flex-col overflow-hidden rounded-xl border">
      <header className="flex items-center gap-2 border-b px-3 py-2">
        <h3 className="min-w-0 flex-1 truncate font-semibold">
          {table.name}
          {ownerName && <span className="text-muted-foreground font-normal"> · {ownerName}</span>}
        </h3>
        {readOnly ? (
          !ownerName && (
            <span className="text-muted-foreground flex items-center gap-1 text-xs">
              <VisibilityIcon className="size-3.5" />
              {family ? "가족 공개" : "비공개"}
            </span>
          )
        ) : (
          <>
            <Button
              variant="outline"
              size="sm"
              className="h-7 gap-1 px-2 text-xs"
              aria-pressed={family}
              title={
                family
                  ? "통합 가계부에 들어갑니다. 누르면 비공개로 바꿉니다"
                  : "나만 봅니다. 누르면 가족에게 공개합니다"
              }
              disabled={toggleVisibility.isPending}
              onClick={() => toggleVisibility.mutate()}
            >
              <VisibilityIcon className="size-3.5" />
              {family ? "가족 공개" : "비공개"}
            </Button>
            {aiEnabled && (
              <Button
                variant={assistOpen ? "secondary" : "ghost"}
                size="icon"
                className="size-7"
                aria-label="말로 적기"
                title="말로 적기"
                aria-pressed={assistOpen}
                onClick={() => setAssistOpen((v) => !v)}
              >
                <Sparkles />
              </Button>
            )}
            {onEdit && (
              <Button
                variant="ghost"
                size="icon"
                className="size-7"
                aria-label={`${table.name} 표 고치기`}
                title="표 고치기"
                onClick={() => onEdit(table)}
              >
                <Settings2 />
              </Button>
            )}
          </>
        )}
      </header>

      {assistOpen && !readOnly && (
        <div className="border-b p-3">
          <Assist table={table} categories={categories} />
        </div>
      )}

      <div className="overflow-x-auto">
        <table className="w-full border-collapse">
          <thead>
            <tr className="bg-muted/60 border-b">
              {table.columns.map((c) => (
                <th
                  key={c}
                  scope="col"
                  className={cn(
                    "text-muted-foreground h-8 border-r px-1.5 text-xs font-medium whitespace-nowrap last:border-r-0 md:px-2",
                    COLUMN_WIDTH[c],
                    c === "amount" ? "text-right" : c === "date" || c === "fixed" ? "text-center" : "text-left",
                  )}
                >
                  {COLUMN_HEAD[c]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {readOnly ? (
              table.rows.map((row) => (
                <ReadOnlyRow key={row.id} table={table} row={row} categoryNames={categoryNames} />
              ))
            ) : (
              <>
                {table.rows.map((row) => {
                  const key = rowKey(row.id);
                  return (
                    <EditableRow
                      key={key}
                      clientKey={key}
                      table={table}
                      row={row}
                      categories={categories}
                      autoFocus={focusKey === key}
                      selected={selectedId === row.id}
                      onSelect={setSelectedId}
                      onTouched={() => {}}
                      onCreated={() => {}}
                      onError={setError}
                    />
                  );
                })}
                {drafts.map((key) => (
                  <EditableRow
                    key={key}
                    clientKey={key}
                    table={table}
                    row={null}
                    categories={categories}
                    autoFocus={false}
                    selected={false}
                    onSelect={setSelectedId}
                    onTouched={(k) =>
                      // 맨 아래 빈 줄에 적기 시작했다 → 그 아래에 새 빈 줄
                      setDrafts((d) => (d[d.length - 1] === k ? [...d, newDraftKey()] : d))
                    }
                    onCreated={(k, row) => {
                      // 서버에 만들어진 줄은 이제 표의 줄이다 (같은 열쇠로 그려져 입력하던 칸이 그대로 남는다)
                      putRow(qc, table.yearMonth, row);
                      setDrafts((d) => {
                        const rest = d.filter((x) => x !== k);
                        return rest.length > 0 ? rest : [newDraftKey()];
                      });
                    }}
                    onError={setError}
                  />
                ))}
              </>
            )}
            {readOnly && table.rows.length === 0 && (
              <tr className="border-b">
                <td colSpan={table.columns.length} className="text-muted-foreground h-9 px-2 text-sm">
                  적은 줄이 없습니다
                </td>
              </tr>
            )}
          </tbody>
          <tfoot>
            <TotalRow table={table} />
          </tfoot>
        </table>
      </div>

      {!readOnly && (
        <div className="flex items-center gap-1 border-t px-2 py-1.5">
          <Button
            variant="ghost"
            size="sm"
            className="h-8"
            disabled={!selected || busy}
            title="칸을 눌러 줄을 고른 뒤, 그 줄 위에 빈 줄을 넣습니다"
            onClick={() => selected && insert.mutate(selected.id)}
          >
            <BetweenHorizontalStart />
            위에 줄 넣기
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="h-8"
            disabled={!selected || busy}
            title="칸을 눌러 줄을 고른 뒤, 그 줄을 지웁니다"
            onClick={() => selected && remove.mutate(selected.id)}
          >
            <Trash2 />줄 지우기
          </Button>
          {!selected && (
            <span className="text-muted-foreground ml-1 truncate text-xs">칸을 눌러 줄을 고르세요</span>
          )}
        </div>
      )}

      {error && (
        <p role="alert" className="text-destructive border-t px-3 py-2 text-sm">
          {error}
        </p>
      )}
    </section>
  );
}
