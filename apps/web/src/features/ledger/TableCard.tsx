import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  BetweenHorizontalEnd,
  BetweenHorizontalStart,
  Lock,
  Settings2,
  Sparkles,
  Trash2,
  Users,
} from "lucide-react";
import {
  LEDGER_COLUMN_LABELS,
  LEDGER_EMPTY_CELLS,
  ledgerRowIsBlank,
  ledgerRowKind,
  summarizeLedger,
  type LedgerAutocomplete,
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
import { aliasRow, dropRow, newDraftKey, putRow, putTable, rowKey, setLiveRow, useLiveTables } from "./store";
import { RowMenu, type RowMenuAction } from "./RowMenu";
import { SuggestInput } from "./SuggestInput";

/**
 * 가계부의 표 하나. 엑셀처럼 칸에 바로 적는다.
 *  - 칸을 벗어나면 그 줄이 저장된다 (고른 것·체크는 바로)
 *  - 맨 아래에는 늘 빈 줄이 하나 있다. 거기에 적기 시작하면 그 아래에 새 빈 줄이 생긴다
 *  - Enter 와 위·아래 화살표로 같은 열의 다음 줄·앞 줄로 옮겨 간다
 *  - 칸에 들어가면 그 줄 바로 아래에 단추 줄이 나온다: 위에 삽입, 아래에 삽입, 삭제
 *    (마우스로는 오른쪽 클릭으로도 같은 메뉴를 연다)
 *  - 제목 줄의 '편집'을 누르면 줄마다 체크박스가 나와, 여러 줄을 골라 한꺼번에 지운다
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
  for (const k of CELL_KEYS) {
    const a = from[k];
    const b = to[k];
    // 글은 앞뒤 빈칸만 다르면 같은 것으로 본다 (서버가 빈칸을 떼고 저장한다)
    const same = typeof a === "string" && typeof b === "string" ? a.trim() === b.trim() : a === b;
    if (!same) patch[k] = b;
  }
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

/** 치다가 이만큼 멈추면 저장한다 */
const SAVE_DELAY_MS = 800;
/** 손가락이 닿은 뒤 이 시간 안에 온 오른쪽 클릭 이벤트는 길게 누르기에서 온 것으로 본다 */
const TOUCH_RECENT_MS = 1500;
/** 단추 줄이 나온 뒤 이 시간 동안은 단추의 누름을 받지 않는다 */
const BAR_GUARD_MS = 350;
/** 편집 모드에서 맨 앞에 붙는, 줄을 고르는 체크박스 열. 옆으로 밀리는 넓은 표에서도 왼쪽에 붙어 있다 */
const SELECT_CELL = "bg-muted sticky left-0 z-[1] w-9 min-w-9 border-r p-0 text-center";

/** 글자 크기: 칸과 합계는 15px, 열 이름은 13px */
const INPUT_CLASS =
  "h-9 w-full min-w-0 bg-transparent px-1.5 text-[15px] outline-none focus:bg-accent/50 focus:ring-2 focus:ring-inset focus:ring-ring/60 md:px-2";

/** 같은 열의 아래(1)·위(-1) 줄로 옮겨 간다 */
function moveFocus(e: KeyboardEvent<HTMLElement>, direction: 1 | -1) {
  const td = e.currentTarget.closest("td");
  const tr = td?.parentElement;
  if (!td || !tr) return;
  const index = Array.from(tr.children).indexOf(td);
  const step = (el: Element) => (direction > 0 ? el.nextElementSibling : el.previousElementSibling);
  let next = step(tr);
  // 선택한 줄 아래의 단추 줄은 건너뛴다
  while (next?.hasAttribute("data-row-bar")) next = step(next);
  const target = next?.children[index];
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
  /** 이 행에서 오른쪽 클릭했다: 화면의 그 자리에 행 메뉴를 띄운다 */
  onMenu: (rowId: string, x: number, y: number) => void;
  /** 선택한 줄 아래의 단추(위에 삽입·아래에 삽입·삭제)를 눌렀다 */
  onAction: (action: RowMenuAction, rowId: string) => void;
  /** 줄을 넣거나 지우는 중이다 (단추를 잠근다) */
  busy: boolean;
  /** 편집 모드: 맨 앞에 줄을 고르는 체크박스를 보여 준다 */
  editMode: boolean;
  checked: boolean;
  onCheck: (rowId: string, checked: boolean) => void;
  /** 빈 줄에 처음 무언가를 적었다 → 그 아래에 새 빈 줄을 만든다 */
  onTouched: (clientKey: string) => void;
  /** 빈 줄이 서버에 만들어졌다 */
  onCreated: (clientKey: string, row: LedgerRow) => void;
  /** 이름·내용 칸의 자동 완성에 쓸, 전에 적었던 값들 */
  autocomplete: LedgerAutocomplete;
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
  onMenu,
  onAction,
  busy,
  editMode,
  checked,
  onCheck,
  onTouched,
  onCreated,
  autocomplete,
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
  const timerRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  const trRef = useRef<HTMLTableRowElement>(null);
  /** 마지막으로 손가락이 닿은 시각 (오른쪽 클릭 이벤트가 손가락에서 온 것인지 가린다) */
  const lastTouchRef = useRef(0);
  const lastDay = Number(monthBounds(table.yearMonth).max.slice(8));

  // 서버에서 이 줄의 다른 값이 왔다 (다른 기기나 탭에서 고쳤다):
  // 내가 손대지 않은 칸은 받아들이고, 고치던 칸은 내 것을 둔다
  const updatedAt = row?.updatedAt;
  useEffect(() => {
    if (!row) return;
    idRef.current = row.id;
    const server = cellsOf(row);
    const editing = trRef.current?.contains(document.activeElement) ?? false;
    const merged = { ...cellsRef.current } as Record<string, unknown>;
    for (const k of CELL_KEYS) {
      const mine = cellsRef.current[k];
      if (mine !== savedRef.current[k]) continue;
      // 서버는 글의 앞뒤 빈칸을 뗀다. 적는 중인 줄에서는 방금 친 빈칸이 사라지지 않게 내 것을 둔다
      if (editing && typeof mine === "string" && mine.trim() === server[k]) continue;
      merged[k] = server[k];
    }
    savedRef.current = server;
    cellsRef.current = merged as unknown as LedgerRowCells;
    setCells(cellsRef.current);
    syncLive();
    // row 는 updatedAt 이 바뀔 때만 새 값이다 (그래서 updatedAt 만 본다)
  }, [updatedAt]);

  useEffect(() => {
    if (autoFocus) trRef.current?.querySelector<HTMLInputElement>("input, select")?.focus();
  }, [autoFocus]);

  // 줄이 화면에서 사라지면: 미뤄 둔 저장을 취소하고, 합계에 올려 둔 값을 내린다
  useEffect(
    () => () => {
      clearTimeout(timerRef.current);
      setLiveRow(clientKey, null);
    },
    [clientKey],
  );

  /**
   * 합계가 글자를 치는 즉시 바뀌도록, 아직 저장되지 않은 값을 올려 둔다 (store.ts 의 useLiveTables 가 읽는다).
   * 서버의 값과 같아지면 내린다.
   */
  function syncLive() {
    const dirty = diffCells(savedRef.current, cellsRef.current) !== null;
    setLiveRow(
      clientKey,
      dirty ? { tableId: table.id, rowId: idRef.current, cells: cellsRef.current } : null,
    );
  }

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
          // 이제 서버의 줄이다: 올려 둔 값을 먼저 고쳐야 합계에 두 번 들어가지 않는다
          syncLive();
          onCreated(clientKey, created);
          // 이 줄에 머물러 있으면 이제 선택할 수 있는 줄이다
          if (trRef.current?.contains(document.activeElement)) onSelect(created.id);
          if (cellsRef.current !== now) againRef.current = true;
        } else {
          const patch = diffCells(savedRef.current, now);
          if (!patch) break;
          const updated = await api.ledger.updateRow(idRef.current, patch);
          savedRef.current = now;
          syncLive();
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
    // 합계에는 바로 반영한다 (저장을 기다리지 않는다)
    syncLive();
    if (!touchedRef.current) {
      touchedRef.current = true;
      onTouched(clientKey);
    }
    clearTimeout(timerRef.current);
    if (saveNow) void commit();
    // 치는 동안에는 잠깐 멈췄을 때 저장한다 (칸을 벗어나지 않고 앱을 닫아도 남도록)
    else timerRef.current = setTimeout(() => void commit(), SAVE_DELAY_MS);
  }

  /** 칸을 벗어났다: 미뤄 둔 저장을 바로 한다 */
  function flush() {
    clearTimeout(timerRef.current);
    void commit();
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
        onBlur={flush}
        onKeyDown={onTextKey}
      />
    ),
    name: () => (
      <SuggestInput
        aria-label="이름"
        className={INPUT_CLASS}
        value={cells.name}
        options={autocomplete.name}
        onChange={(v) => set("name", v)}
        onBlur={flush}
        onRowKey={onTextKey}
      />
    ),
    memo: () => (
      <SuggestInput
        aria-label="내용"
        className={INPUT_CLASS}
        value={cells.memo}
        options={autocomplete.memo}
        onChange={(v) => set("memo", v)}
        onBlur={flush}
        onRowKey={onTextKey}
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
        onBlur={flush}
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
        onBlur={flush}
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

  /** 행 메뉴를 연다. 아직 서버에 없는 맨 아래 빈 줄에는 넣고 지울 것이 없어 열지 않는다 */
  function openMenu(x: number, y: number): boolean {
    if (!idRef.current) return false;
    onMenu(idRef.current, x, y);
    return true;
  }

  const markTouch = () => {
    lastTouchRef.current = Date.now();
  };
  // 선택한 줄 아래의 단추 줄. 편집 모드에서는 체크박스로 고르므로 보여 주지 않는다
  const showBar = selected && !editMode && row !== null;
  const span = table.columns.length + (editMode ? 1 : 0);
  /** 단추 줄이 나온 시각 */
  const barShownAtRef = useRef(0);
  useEffect(() => {
    if (showBar) barShownAtRef.current = Date.now();
  }, [showBar]);

  // 오른쪽 클릭: 그 자리에 행 메뉴를 띄운다.
  // 단추 줄에서도 받는다: 다른 줄을 누르면 단추 줄이 옮겨 오면서 줄들이 밀려, 누른 자리에 이 줄의 단추 줄이 와 있다
  function onContextMenu(e: MouseEvent<HTMLTableRowElement>) {
    // 손가락으로 길게 눌러 온 것은 브라우저에 맡긴다 (글자 고르기·붙여넣기).
    // 손가락으로는 칸을 누르면 나오는 단추 줄을 쓴다
    if (Date.now() - lastTouchRef.current < TOUCH_RECENT_MS) return;
    // 자판으로 연 메뉴(Shift+F10)는 좌표가 없다 → 그 칸의 아래에 띄운다
    const rect = (e.target as HTMLElement).getBoundingClientRect();
    const byKeyboard = e.clientX === 0 && e.clientY === 0;
    if (openMenu(byKeyboard ? rect.left : e.clientX, byKeyboard ? rect.bottom : e.clientY))
      e.preventDefault();
  }

  return (
    <>
      <tr
        ref={trRef}
        className={cn("border-b", (selected || (editMode && checked)) && "bg-accent/40")}
        onFocus={() => onSelect(idRef.current)}
        onContextMenu={onContextMenu}
        onTouchStart={markTouch}
        onTouchEnd={markTouch}
      >
        {editMode && (
          <td className={SELECT_CELL}>
            {row && (
              <label className="flex h-9 cursor-pointer items-center justify-center">
                <input
                  type="checkbox"
                  aria-label="이 행 고르기"
                  className="accent-primary size-4"
                  checked={checked}
                  onChange={(e) => onCheck(row.id, e.target.checked)}
                />
              </label>
            )}
          </td>
        )}
        {table.columns.map((c) => (
          <td key={c} className="border-r p-0 last:border-r-0">
            {cell[c]()}
          </td>
        ))}
      </tr>
      {showBar && (
        <tr
          data-row-bar
          className="bg-accent/40 border-b"
          onContextMenu={onContextMenu}
          onTouchStart={markTouch}
          onTouchEnd={markTouch}
        >
          <td colSpan={span} className="p-0">
            {/* 표가 옆으로 밀리는 넓은 표여도 단추는 보이는 너비 안에 둔다 (100cqw = 표를 담은 상자의 너비) */}
            <div role="toolbar" aria-label="행" className="sticky left-0 flex w-[100cqw] max-w-full">
              {ROW_ACTIONS.map((item) => (
                <button
                  key={item.action}
                  type="button"
                  // Tab 으로는 다음 칸으로 바로 간다 (자판으로는 Shift+F10 메뉴를 쓴다)
                  tabIndex={-1}
                  disabled={busy}
                  // 단추를 눌러도 칸의 커서가 빠져나가지 않게 한다 (빠져나가면 이 줄이 먼저 사라진다)
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    // 단추 줄이 막 나온 참의 누름은 받지 않는다: 줄을 누른 손가락·마우스가,
                    // 줄들이 밀리며 그 자리에 온 단추(삭제 등)를 누른 것이 되지 않게 한다
                    if (Date.now() - barShownAtRef.current < BAR_GUARD_MS) return;
                    onAction(item.action, row.id);
                  }}
                  className={cn(
                    "hover:bg-accent flex h-9 min-w-0 flex-1 items-center justify-center gap-1.5 border-r text-[13px] font-medium whitespace-nowrap last:border-r-0 disabled:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0",
                    item.danger && "text-destructive",
                  )}
                >
                  <item.icon />
                  {item.label}
                </button>
              ))}
            </div>
          </td>
        </tr>
      )}
    </>
  );
}

/** 선택한 줄 아래에 나란히 놓는 단추 */
const ROW_ACTIONS: { action: RowMenuAction; label: string; icon: typeof Trash2; danger?: boolean }[] = [
  { action: "insert-above", label: "위에 삽입", icon: BetweenHorizontalStart },
  { action: "insert-below", label: "아래에 삽입", icon: BetweenHorizontalEnd },
  { action: "delete", label: "삭제", icon: Trash2, danger: true },
];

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
            "h-9 truncate border-r px-1.5 text-[15px] last:border-r-0 md:px-2",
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
function TotalRow({ table, lead = 0 }: { table: LedgerTable; lead?: number }) {
  const { totals } = summarizeLedger([table]);
  const mixed = table.columns.includes("kind");
  /** 금액 열의 앞에 있는 칸 수 (lead: 편집 모드의 체크박스 열) */
  const before = table.columns.indexOf("amount") + lead;
  const after = table.columns.length - table.columns.indexOf("amount") - 1;
  const total = mixed ? totals.balance : totals[table.defaultKind];
  return (
    <tr className="bg-muted/60 font-medium">
      {before > 0 && (
        <td colSpan={before} className="h-10 px-2 text-[15px]">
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
          "h-10 px-1.5 text-right text-[15px] whitespace-nowrap md:px-2",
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

const NO_AUTOCOMPLETE: LedgerAutocomplete = { name: [], memo: [] };

export function TableCard({
  table,
  categories,
  readOnly = false,
  ownerName,
  aiEnabled = false,
  autocomplete = NO_AUTOCOMPLETE,
  onEdit,
}: {
  table: LedgerTable;
  categories: LedgerCategory[];
  /** 통합 가계부와 마감한 달에서는 보기만 한다 */
  readOnly?: boolean;
  /** 통합 가계부에서: 이 표를 적은 사람 */
  ownerName?: string;
  aiEnabled?: boolean;
  autocomplete?: LedgerAutocomplete;
  /** 표의 이름·열·공개 범위 고치기 (대화상자를 연다) */
  onEdit?: (table: LedgerTable) => void;
}) {
  const qc = useQueryClient();
  /** 아직 서버에 없는 맨 아래 빈 줄들의 열쇠 */
  const [drafts, setDrafts] = useState<string[]>(() => [newDraftKey()]);
  /** 커서가 있는 줄. 그 줄 아래에 단추 줄(위에 삽입·아래에 삽입·삭제)이 나온다 */
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [assistOpen, setAssistOpen] = useState(false);
  /** 편집 모드: 줄마다 체크박스가 나와 여러 줄을 골라 지운다 */
  const [editMode, setEditMode] = useState(false);
  const [checkedIds, setCheckedIds] = useState<ReadonlySet<string>>(() => new Set());
  /** 열려 있는 행 메뉴: 어느 행의 것이고 화면의 어디에 띄웠는가 */
  const [menu, setMenu] = useState<{ rowId: string; x: number; y: number } | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const categoryNames = new Map(categories.map((c) => [c.id, c.name]));
  // 고른 줄 가운데 아직 표에 있는 것 (다른 기기에서 지운 줄은 뺀다)
  const checkedRows = table.rows.filter((r) => checkedIds.has(r.id));
  const allChecked = table.rows.length > 0 && checkedRows.length === table.rows.length;
  // 그릴 줄: 서버의 줄, 그 아래에 아직 서버에 없는 빈 줄 (방금 서버에 만들어져 위쪽에 이미 있는 것은 뺀다)
  const serverRows = table.rows.map((row) => ({ key: rowKey(row.id), row: row as LedgerRow | null }));
  const used = new Set(serverRows.map((r) => r.key));
  const editableRows = [
    ...serverRows,
    ...drafts.filter((key) => !used.has(key)).map((key) => ({ key, row: null })),
  ];
  // 합계 줄은 지금 적고 있는 값까지 넣어 계산한다 (글자를 치는 즉시 바뀐다)
  const liveTable = useLiveTables(useMemo(() => [table], [table]))[0] ?? table;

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

  /** 빈 행을 넣는다: beforeRowId 의 바로 위에, null 이면 맨 아래에 */
  const insert = useMutation({
    mutationFn: (beforeRowId: string | null) =>
      api.ledger.createRow(table.id, beforeRowId ? { beforeRowId } : {}),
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

  /** 편집 모드에서 고른 줄들을 지운다. 하나씩 지우고, 도중에 실패해도 지워진 것까지는 화면에서 뺀다 */
  const removeChecked = useMutation({
    mutationFn: async (rowIds: string[]) => {
      for (const rowId of rowIds) {
        await api.ledger.deleteRow(rowId);
        dropRow(qc, table.yearMonth, table.id, rowId);
      }
    },
    onSuccess: () => {
      leaveEditMode();
      setError(null);
    },
    onError: (err) => setError(errorMessage(err)),
  });

  function leaveEditMode() {
    setEditMode(false);
    setCheckedIds(new Set());
  }

  /** 선택한 줄 아래의 단추나 오른쪽 클릭 메뉴에서 고른 일을 한다 */
  function runMenu(action: RowMenuAction, rowId: string) {
    if (action === "delete") remove.mutate(rowId);
    else if (action === "insert-above") insert.mutate(rowId);
    else {
      // 아래에 넣기 = 다음 행의 위에 넣기. 마지막 행이면 맨 아래에 붙인다
      const at = table.rows.findIndex((r) => r.id === rowId);
      insert.mutate(table.rows[at + 1]?.id ?? null);
    }
  }

  const family = table.visibility === "family";
  const VisibilityIcon = family ? Users : Lock;
  const busy = insert.isPending || remove.isPending || removeChecked.isPending;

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
        ) : editMode ? (
          <>
            <Button
              variant="destructive"
              size="sm"
              className="h-7 gap-1 px-2 text-xs"
              disabled={checkedRows.length === 0 || busy}
              onClick={() => removeChecked.mutate(checkedRows.map((r) => r.id))}
            >
              <Trash2 className="size-3.5" />
              {checkedRows.length > 0 ? `${checkedRows.length}개 삭제` : "삭제"}
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="h-7 px-2 text-xs"
              disabled={removeChecked.isPending}
              onClick={leaveEditMode}
            >
              완료
            </Button>
          </>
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
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs"
              title="행을 여러 개 골라 지웁니다"
              disabled={table.rows.length === 0}
              onClick={() => {
                setSelectedId(null);
                setEditMode(true);
              }}
            >
              편집
            </Button>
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

      <div className="@container overflow-x-auto">
        <table className="w-full border-collapse">
          <thead>
            <tr className="bg-muted/60 border-b">
              {editMode && (
                <th scope="col" className={SELECT_CELL}>
                  <label className="flex h-8 cursor-pointer items-center justify-center">
                    <input
                      type="checkbox"
                      aria-label="모든 행 고르기"
                      className="accent-primary size-4"
                      checked={allChecked}
                      onChange={(e) =>
                        setCheckedIds(new Set(e.target.checked ? table.rows.map((r) => r.id) : []))
                      }
                    />
                  </label>
                </th>
              )}
              {table.columns.map((c) => (
                <th
                  key={c}
                  scope="col"
                  className={cn(
                    "text-muted-foreground h-8 border-r px-1.5 text-[13px] font-medium whitespace-nowrap last:border-r-0 md:px-2",
                    COLUMN_WIDTH[c],
                    c === "amount" ? "text-right" : c === "date" || c === "fixed" ? "text-center" : "text-left",
                  )}
                >
                  {COLUMN_HEAD[c]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody
            onBlur={(e) => {
              // 커서가 표의 줄들 밖으로 나갔다 → 단추 줄을 거둔다.
              // 오른쪽 클릭 메뉴로 옮겨 간 것은 그 줄을 다루는 중이므로 둔다
              const to = e.relatedTarget as Element | null;
              if (to && (e.currentTarget.contains(to) || to.closest('[role="menu"]'))) return;
              setSelectedId(null);
            }}
          >
            {readOnly ? (
              table.rows.map((row) => (
                <ReadOnlyRow key={row.id} table={table} row={row} categoryNames={categoryNames} />
              ))
            ) : (
              // 서버의 줄과 맨 아래 빈 줄을 한 목록으로 그린다. 빈 줄이 서버에 만들어지면 같은 열쇠로
              // 서버의 줄 쪽으로 넘어오는데, 한 목록 안에서 옮겨 가야 React 가 그 줄을 다시 만들지 않는다
              // (다시 만들면 적고 있던 칸의 커서가 사라진다)
              editableRows.map(({ key, row }) => (
                <EditableRow
                  key={key}
                  clientKey={key}
                  table={table}
                  row={row}
                  categories={categories}
                  autoFocus={focusKey === key}
                  selected={row !== null && selectedId === row.id}
                  onSelect={setSelectedId}
                  onMenu={(rowId, x, y) => {
                    setSelectedId(rowId);
                    setMenu({ rowId, x, y });
                  }}
                  onAction={runMenu}
                  busy={busy}
                  editMode={editMode}
                  checked={row !== null && checkedIds.has(row.id)}
                  onCheck={(rowId, on) =>
                    setCheckedIds((prev) => {
                      const next = new Set(prev);
                      if (on) next.add(rowId);
                      else next.delete(rowId);
                      return next;
                    })
                  }
                  onTouched={(k) =>
                    // 맨 아래 빈 줄에 적기 시작했다 → 그 아래에 새 빈 줄
                    setDrafts((d) => (d[d.length - 1] === k ? [...d, newDraftKey()] : d))
                  }
                  onCreated={(k, created) => {
                    // 서버에 만들어진 줄은 이제 표의 줄이다
                    putRow(qc, table.yearMonth, created);
                    setDrafts((d) => {
                      const rest = d.filter((x) => x !== k);
                      return rest.length > 0 ? rest : [newDraftKey()];
                    });
                  }}
                  autocomplete={autocomplete}
                  onError={setError}
                />
              ))
            )}
            {readOnly && table.rows.length === 0 && (
              <tr className="border-b">
                <td colSpan={table.columns.length} className="text-muted-foreground h-9 px-2 text-[15px]">
                  적은 줄이 없습니다
                </td>
              </tr>
            )}
          </tbody>
          <tfoot>
            <TotalRow table={liveTable} lead={editMode && !readOnly ? 1 : 0} />
          </tfoot>
        </table>
      </div>

      {menu && (
        <RowMenu
          x={menu.x}
          y={menu.y}
          onPick={(action) => runMenu(action, menu.rowId)}
          onClose={closeMenu}
        />
      )}

      {error && (
        <p role="alert" className="text-destructive border-t px-3 py-2 text-sm">
          {error}
        </p>
      )}
    </section>
  );
}
