import { Panel } from "@/components/Panel";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  DndContext,
  MouseSensor,
  TouchSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import { restrictToHorizontalAxis } from "@dnd-kit/modifiers";
import { SortableContext, horizontalListSortingStrategy, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  useTable,
  type ColumnDef,
  type ColumnSizingState,
  type Header,
  type Row,
  type SortingState,
  type Updater,
} from "@tanstack/react-table";
import {
  BetweenHorizontalEnd,
  BetweenHorizontalStart,
  Lock,
  Merge,
  Settings2,
  UnfoldHorizontal,
  Trash2,
  Users,
} from "lucide-react";
import {
  LEDGER_COLUMN_LABELS,
  LEDGER_TABLE_NAME_MAX,
  LEDGER_EMPTY_CELLS,
  ledgerRowIsBlank,
  ledgerRowKind,
  summarizeLedger,
  type LedgerAutocomplete,
  type LedgerCategory,
  type LedgerColumn,
  type LedgerLoan,
  type LedgerNameDefault,
  type LedgerRow,
  type LedgerRowCells,
  type LedgerRowPatch,
  type LedgerTable,
} from "@famtable/shared";
import { api, errorMessage } from "@/lib/api";
import { won } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  DataGrid,
  DataGridContainer,
  dataGridFeatures,
  useDataGridAtom,
  type DataGridFeatures,
} from "@/components/reui/data-grid/data-grid";
import { DataGridColumnHeader } from "@/components/reui/data-grid/data-grid-column-header";
import {
  DataGridTableBase,
  DataGridTableBody,
  DataGridTableBodyRow,
  DataGridTableBodyRowCell,
  DataGridTableFillBodyCell,
  DataGridTableFillHeadCell,
  DataGridTableFoot,
  DataGridTableFootRow,
  DataGridTableFootRowCell,
  DataGridTableHead,
  DataGridTableHeadRow,
  DataGridTableHeadRowCell,
  DataGridTableHeadRowCellResize,
  DataGridTableViewport,
} from "@/components/reui/data-grid/data-grid-table";
import { DateCell } from "./DateCell";
import { LoanPickDialog } from "./LoanPick";
import { FillDialog, FillMenu, type FillJob } from "./FillDialog";
import { categoryTint, useColumnWidths, useIsPhone, type ColumnWidths } from "./prefs";
import {
  aliasRow,
  dropRow,
  newDraftKey,
  putRow,
  putTable,
  rowKey,
  setLiveRow,
  useLiveTables,
} from "./store";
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
 *  - 열 이름을 누르면 그 열로 줄을 늘어놓는다: 오름차순 → 내림차순 → 적은 순서. 누른 그때의 값으로 한 번 늘어놓는다
 *    (엑셀의 정렬처럼. 적는 동안 줄이 저절로 옮겨 다니지 않는다. 새 줄은 맨 아래에 붙는다)
 *  - 열 이름의 오른쪽 가장자리를 끌어 열의 너비를 바꾼다 (두 번 누르면 처음 너비로). 표의 이름마다 이 기기에 적어 둔다
 *  - 이름을 적으면, 전에 그 이름으로 고른 구분과 분류를 채운다 (비어 있을 때만)
 *
 * 표의 틀은 ReUI 의 data-grid 다 (TanStack Table 의 열 정의와, data-grid 의 표·머리·줄·칸·합계 부품).
 * 열 너비 조정(tableLayout.columnsResizable)과 정렬 표시(DataGridColumnHeader)도 data-grid 의 것이다.
 * 줄을 그리는 것은 data-grid 에 맡기지 않고 그 부품들로 직접 짠다: 줄마다 적는 중인 값과 저장을 제 상태로 갖고
 * (EditableRow), 고른 줄 아래에 단추 줄을 끼워 넣어야 하기 때문이다.
 */

/** 표에 그리는 줄: 서버의 줄이거나, 아직 서버에 없는 맨 아래 빈 줄 (row 가 null) */
interface GridRow {
  key: string;
  row: LedgerRow | null;
}
type GridRowModel = Row<DataGridFeatures, GridRow>;
/** 편집 모드에서 맨 앞에 붙는, 줄을 고르는 열 */
const SELECT_COLUMN = "select";

const CELL_KEYS = [
  "date",
  "name",
  "memo",
  "kind",
  "categoryId",
  "method",
  "amount",
  "fixed",
] as const;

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
 * 열의 처음 너비와 가장 좁은 너비 (px). 휴대폰에서 기본 열(일·이름·분류·금액·고정비)이 옆으로 밀지 않고
 * 한 화면에 들어오게 잡았다. 남는 자리는 내용 열이(없으면 이름 열이) 갖고, 자리가 모자라면 표를 옆으로 밀어 본다
 */
/**
 * 너비가 고정인 두 열의 너비: 열 이름과, 그 열로 늘어놓았을 때 옆에 붙는 화살표까지 들어가는 가장 좁은 너비
 * (2026-11-25, 사용자가 정함: 정렬 아이콘이 있을 때를 고려한다).
 * 열 이름은 12px 글자(날짜 24px, 고정비 36px), 틈 2px, 화살표 12px, 양쪽에 3px 씩
 */
const FIXED_SIZE = 56;
const DATE_SIZE = 44;
/** 구분 열: "수입" · "지출" 두 글자와, 화살표가 붙은 열 이름("구분 ↑")이 들어가는 너비 (2026-11-26, 사용자가 정함) */
const KIND_SIZE = 44;
/** 너비를 바꿀 수 없는 열과 그 너비 (2026-11-24 고정비, 2026-11-25 날짜. 사용자가 정함) */
const LOCKED_SIZE: Partial<Record<LedgerColumn, number>> = {
  date: DATE_SIZE,
  kind: KIND_SIZE,
  fixed: FIXED_SIZE,
};
const COLUMN_SIZE: Record<LedgerColumn, { size: number; min: number }> = {
  // 날짜: 두 자리 수와, 화살표가 붙은 열 이름이 들어가는 가장 좁은 너비로 고정한다 (늘리거나 줄일 수 없다)
  date: { size: DATE_SIZE, min: DATE_SIZE },
  name: { size: 72, min: 48 },
  memo: { size: 96, min: 48 },
  // 구분: "수입" · "지출"이 다 보이는 가장 좁은 너비로 고정한다 (늘리거나 줄일 수 없다)
  kind: { size: KIND_SIZE, min: KIND_SIZE },
  category: { size: 80, min: 48 },
  method: { size: 84, min: 48 },
  amount: { size: 96, min: 60 },
  // 고정비: 화살표가 붙은 열 이름("고정비 ↑")이 들어가는 너비로 고정한다 (늘리거나 줄일 수 없다. 2026-11-24, 사용자가 정함)
  fixed: { size: FIXED_SIZE, min: FIXED_SIZE },
};
/** 편집 모드에서 맨 앞에 붙는 체크박스 열의 너비 */
const SELECT_SIZE = 36;
/**
 * 구분 칸의 색 (2026-11-26, 사용자가 정함): 수입은 녹색, 지출은 빨간색. 분류 칸처럼 칸을 옅게 칠한다 (글은 그대로 읽힌다).
 * 색만으로 알리지 않는다: 칸에 "수입" · "지출"이 적혀 있다
 */
const KIND_TINT = {
  income: "bg-success/20 dark:bg-success/25",
  expense: "bg-destructive/15 dark:bg-destructive/25",
} as const;
/** 열 하나가 가질 수 있는 가장 넓은 너비 */
const COLUMN_MAX = 640;
/** 셀 너비 자동 조정: 고르는 칸(select)의 화살표가 차지하는 너비, 열 이름의 좌우 여백 */
const FIT_SELECT_ARROW = 22;
const FIT_HEAD_PAD = 20;

/** 날짜 열에는 그 달의 '일'만 적는다 (표가 한 달의 것이므로) */
const COLUMN_HEAD: Record<LedgerColumn, string> = LEDGER_COLUMN_LABELS;

/** 줄을 늘어놓을 때 견주는 값. 비어 있으면 null (어느 쪽으로 늘어놓든 맨 아래로 간다) */
function sortValue(
  table: LedgerTable,
  row: LedgerRow,
  column: LedgerColumn,
  categoryOf: Map<string, LedgerCategory>,
): string | number | null {
  switch (column) {
    case "date":
      return row.date;
    case "name":
    case "memo":
    case "method":
      return row[column].trim() || null;
    case "kind":
      return ledgerRowKind(table, row) === "income" ? "수입" : "지출";
    case "category":
      return (row.categoryId && categoryOf.get(row.categoryId)?.name) || null;
    case "amount":
      return row.amount;
    case "fixed":
      return row.fixed ? 1 : 0;
  }
}

/** 그 열의 값으로 늘어놓은 줄의 id 들. 값이 같으면 적은 순서를 따른다 */
function sortedRowIds(
  table: LedgerTable,
  column: LedgerColumn,
  desc: boolean,
  categoryOf: Map<string, LedgerCategory>,
): string[] {
  const keyed = table.rows.map((row, index) => ({
    id: row.id,
    index,
    value: sortValue(table, row, column, categoryOf),
  }));
  keyed.sort((a, b) => {
    if (a.value === null || b.value === null)
      return a.value === b.value ? a.index - b.index : a.value === null ? 1 : -1;
    const order =
      typeof a.value === "number" && typeof b.value === "number"
        ? a.value - b.value
        : String(a.value).localeCompare(String(b.value), "ko", { numeric: true });
    return order === 0 ? a.index - b.index : desc ? -order : order;
  });
  return keyed.map((k) => k.id);
}

/** 치다가 이만큼 멈추면 저장한다 */
const SAVE_DELAY_MS = 800;
/** 손가락이 닿은 뒤 이 시간 안에 온 오른쪽 클릭 이벤트는 길게 누르기에서 온 것으로 본다 */
const TOUCH_RECENT_MS = 1500;
/** 단추 줄이 나온 뒤 이 시간 동안은 단추의 누름을 받지 않는다 */
const BAR_GUARD_MS = 350;
/** 단추 줄이 접히는 데 걸리는 시간 (index.css 의 ledger-bar-close 와 같다). 다 접히면 줄을 표에서 뺀다 */
const BAR_CLOSE_MS = 180;
/** 편집 모드에서 맨 앞에 붙는, 줄을 고르는 체크박스 열. 옆으로 밀리는 넓은 표에서도 왼쪽에 붙어 있다 */
const SELECT_CELL = "bg-muted sticky left-0 z-[1] w-9 min-w-9 p-0 text-center";

/** 글자 크기: 칸과 합계는 15px, 열 이름은 13px */
const INPUT_CLASS =
  "h-8 w-full min-w-0 bg-transparent px-1.5 text-sm outline-none focus:bg-accent/50 focus:ring-2 focus:ring-inset focus:ring-ring/60 md:px-2";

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
  const input = target?.querySelector<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>(
    "input, select, button",
  );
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
  /** data-grid 의 줄 (보이는 열들의 칸을 준다) */
  gridRow: GridRowModel;
  table: LedgerTable;
  /** 서버에 있는 줄. 맨 아래의 빈 줄은 null */
  row: LedgerRow | null;
  clientKey: string;
  categories: LedgerCategory[];
  /** 내 대출들: 분류를 '원리금'으로 고르면 여기서 골라 금액을 채운다 */
  loans: LedgerLoan[];
  autoFocus: boolean;
  selected: boolean;
  /** 표의 마지막 줄인가 (맨 아래의 빈 줄). 이 줄에만 단추 줄이 나오지 않는다 */
  last: boolean;
  /** 행 메뉴의 방식: 휴대폰에서는 줄 아래의 단추 줄(bar), 타블렛 · PC 에서는 표 왼쪽의 말풍선(bubble) */
  menuStyle: "bar" | "bubble";
  /** 선택한 줄 아래의 단추(위에 삽입·아래에 삽입·삭제)를 눌렀다 */
  onAction: (action: RowMenuAction, rowId: string) => void;
  /** 아직 서버에 없는 줄을 지웠다 (화면에서만 뺀다) */
  onDiscard: (clientKey: string) => void;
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
  /** 이름(소문자) → 전에 그 이름으로 고른 구분과 분류 */
  defaults: Map<string, LedgerNameDefault>;
  onError: (message: string | null) => void;
}

function EditableRow({
  gridRow,
  table,
  row,
  clientKey,
  categories,
  loans,
  autoFocus,
  selected,
  last,
  menuStyle,
  onAction,
  onDiscard,
  busy,
  editMode,
  checked,
  onCheck,
  onTouched,
  onCreated,
  autocomplete,
  defaults,
  onError,
}: RowProps) {
  const qc = useQueryClient();
  const [cells, setCells] = useState<LedgerRowCells>(row ? cellsOf(row) : LEDGER_EMPTY_CELLS);
  /** 지금 화면의 값 (저장하는 함수가 가장 새 값을 보도록) */
  const cellsRef = useRef(cells);
  /** 서버가 알고 있는 값 */
  const savedRef = useRef<LedgerRowCells>(row ? cellsOf(row) : LEDGER_EMPTY_CELLS);
  const idRef = useRef<string | null>(row?.id ?? null);
  /** 하고 있는 저장 (끝나기를 기다릴 수 있게) */
  const savingRef = useRef<Promise<void> | null>(null);
  const againRef = useRef(false);
  /** 비어 있어도 서버에 만든다 (아직 서버에 없는 줄의 위·아래에 줄을 넣으려면 그 줄이 서버에 있어야 한다) */
  const forceRef = useRef(false);
  const touchedRef = useRef(row !== null);
  const timerRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  const trRef = useRef<HTMLTableRowElement>(null);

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

  /** 바뀐 것을 서버에 저장한다. 저장하는 사이에 또 바뀌면 끝난 뒤 한 번 더 한다. 돌려주는 약속은 저장이 다 끝나면 풀린다 */
  function commit(): Promise<void> {
    if (savingRef.current) {
      againRef.current = true;
      return savingRef.current;
    }
    const done = save().finally(() => {
      savingRef.current = null;
    });
    savingRef.current = done;
    return done;
  }
  async function save() {
    try {
      do {
        againRef.current = false;
        const now = cellsRef.current;
        if (!idRef.current) {
          // 아직 서버에 없는 줄: 무언가 적혀 있을 때 만든다 (단추 줄에서 줄을 넣으려고 할 때는 비어 있어도 만든다)
          if (ledgerRowIsBlank(now) && !forceRef.current) break;
          forceRef.current = false;
          const created = await api.ledger.createRow(table.id, now);
          idRef.current = created.id;
          savedRef.current = now;
          aliasRow(created.id, clientKey);
          // 이제 서버의 줄이다: 올려 둔 값을 먼저 고쳐야 합계에 두 번 들어가지 않는다
          syncLive();
          onCreated(clientKey, created);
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
    }
  }

  /** 단추 줄의 일을 하는 중이다 (서버에 줄을 만들고 있다: 그동안 단추를 잠근다) */
  const [acting, setActing] = useState(false);
  /**
   * 단추 줄의 단추를 눌렀다. 아직 서버에 없는 줄이면(적다가 지워 비어 있는 줄, 막 적기 시작한 줄)
   * 먼저 서버에 만든 뒤에 한다. 그런 줄을 지우는 것은 화면에서 빼기만 하면 된다
   */
  async function act(action: RowMenuAction) {
    clearTimeout(timerRef.current);
    if (action === "delete" && !idRef.current && !savingRef.current) {
      onDiscard(clientKey);
      return;
    }
    if (!idRef.current) {
      setActing(true);
      forceRef.current = true;
      await commit();
      forceRef.current = false;
      setActing(false);
    }
    if (idRef.current) onAction(action, idRef.current);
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

  /**
   * 대출 고르기 창이 열려 있다 (2026-11-26, 사용자가 정함: 항목이 원리금이면 등록된 대출 카드를 골라 원리금이 자동으로 입력되게 한다).
   * 분류를 고정 분류 '원리금'으로 고르는 순간에 뜬다 (등록한 대출이 있을 때). 대출을 고르면 이 표의 달에 낼 회차의 원리금을
   * 금액에 넣고, 사용내역에 "대출명 N회차"를 적는다
   */
  const [pickingLoan, setPickingLoan] = useState(false);

  /** 이름 칸에 들어올 때의 이름 (그대로 두고 나가면 구분·분류를 다시 채우지 않는다) */
  const nameAtFocusRef = useRef<string | null>(null);
  /**
   * 이름을 적었다: 전에 그 이름으로 고른 구분과 분류가 있으면 채운다 (여러 가지면 가장 최근 것).
   * 비어 있는 칸만 채운다. 이미 고른 것은 건드리지 않는다
   */
  function fillFromName() {
    const name = cellsRef.current.name.trim();
    if (!name || name === nameAtFocusRef.current) return;
    nameAtFocusRef.current = name;
    const known = defaults.get(name.toLowerCase());
    if (!known) return;
    let next = cellsRef.current;
    if (table.columns.includes("kind") && next.kind === null) next = { ...next, kind: known.kind };
    if (table.columns.includes("category") && next.categoryId === null && known.categoryId) {
      // 그 줄의 종류에 맞는, 지금 쓰는 분류일 때만
      const found = categories.find((c) => c.id === known.categoryId);
      if (found && !found.archived && found.kind === ledgerRowKind(table, next))
        next = { ...next, categoryId: found.id };
    }
    if (next === cellsRef.current) return;
    cellsRef.current = next;
    setCells(next);
    syncLive();
  }

  const kind = ledgerRowKind(table, cells);
  // 그 종류의 분류만 고른다. 이미 골라 둔 것은 숨긴 분류라도 보여 준다
  const choices = categories.filter(
    (c) => (c.kind === kind && !c.archived) || c.id === cells.categoryId,
  );

  const cell: Record<LedgerColumn, () => ReactNode> = {
    date: () => (
      <DateCell
        yearMonth={table.yearMonth}
        value={cells.date}
        className={cn(INPUT_CLASS, "cursor-pointer px-0 text-center md:px-0")}
        onType={(date) => set("date", date)}
        onPick={(date) => set("date", date, true)}
        onBlur={flush}
        onKeyDown={onTextKey}
      />
    ),
    name: () => (
      <SuggestInput
        aria-label={LEDGER_COLUMN_LABELS.name}
        className={INPUT_CLASS}
        value={cells.name}
        options={autocomplete.name}
        onChange={(v) => set("name", v)}
        onFocus={() => {
          nameAtFocusRef.current = cellsRef.current.name.trim();
        }}
        // 후보에서 골랐으면 바로, 손으로 적었으면 칸을 벗어날 때 구분·분류를 채운다
        onPick={fillFromName}
        onBlur={() => {
          fillFromName();
          flush();
        }}
        onRowKey={onTextKey}
      />
    ),
    memo: () => (
      <SuggestInput
        aria-label={LEDGER_COLUMN_LABELS.memo}
        className={INPUT_CLASS}
        value={cells.memo}
        options={autocomplete.memo}
        onChange={(v) => set("memo", v)}
        onBlur={flush}
        onRowKey={onTextKey}
      />
    ),
    // 표의 칸 안에서 쓰는 고르는 칸: 칸에 꼭 맞게(테두리 없이) 놓이고 휴대폰의 고르기 창이 떠야 해서
    // shadcn 의 NativeSelect(테두리와 화살표가 붙는다)를 쓰지 않고 날것의 select 를 둔다
    // 구분: 둘뿐이라 고르는 목록 대신 누르면 바뀐다 (2026-11-26, 사용자가 정함). 눌렀다 뗄 때 바뀌고 바로 저장한다.
    // 자판으로는 Enter · Space 로 바꾸고, 위 · 아래 화살표로 같은 열의 다른 줄로 간다
    kind: () => (
      <button
        type="button"
        aria-label={`구분: ${kind === "income" ? "수입" : "지출"}`}
        title="눌러서 수입 · 지출을 바꿉니다"
        className={cn(
          "focus:ring-ring/60 h-8 w-full cursor-pointer text-center text-sm outline-none hover:brightness-110 focus:ring-2 focus:ring-inset",
          // 아직 아무것도 적지 않은 맨 아래 빈 줄은 칠하지 않는다 (글도 옅게): 적기 시작하면 칠해진다
          row === null && ledgerRowIsBlank(cells) ? "text-muted-foreground" : KIND_TINT[kind],
        )}
        onClick={() => set("kind", kind === "income" ? "expense" : "income", true)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") moveFocus(e, 1);
          else if (e.key === "ArrowUp") moveFocus(e, -1);
        }}
      >
        {kind === "income" ? "수입" : "지출"}
      </button>
    ),
    category: () => (
      <select
        aria-label="분류"
        className={cn(INPUT_CLASS, "px-0.5 md:px-1", !cells.categoryId && "text-muted-foreground")}
        // 분류의 색으로 칸을 옅게 칠한다 (가계부 설정에서 분류마다 정한다)
        style={categoryTint(categories.find((c) => c.id === cells.categoryId))}
        value={cells.categoryId ?? ""}
        onChange={(e) => {
          const id = e.target.value || null;
          set("categoryId", id, true);
          if (id && loans.length > 0 && categories.find((c) => c.id === id)?.system === "loan")
            setPickingLoan(true);
        }}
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
      <SuggestInput
        aria-label="결제수단"
        className={INPUT_CLASS}
        value={cells.method}
        // 가계부 설정에 등록한 결제수단이 앞에, 그 뒤에 전에 적었던 것
        options={autocomplete.method}
        onChange={(v) => set("method", v)}
        onBlur={flush}
        onRowKey={onTextKey}
      />
    ),
    amount: () => (
      <input
        inputMode="numeric"
        aria-label="금액"
        className={cn(
          INPUT_CLASS,
          "text-right font-medium",
          kind === "income" && "text-primary-ink",
        )}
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
      <span className="flex h-8 items-center justify-center">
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

  // 선택한 줄의 행 메뉴 (2026-11-25, 사용자가 정함: 마지막 줄을 뺀 모든 줄은 칸을 누르면 언제나 나온다.
  // 아직 서버에 없는 줄도 같다). 편집 모드에서는 체크박스로 고르므로 보여 주지 않는다.
  // 방식은 화면의 크기가 정한다 (2026-11-25, 사용자가 정함. 처음에는 가계부 설정의 옵션이었는데 없앴다):
  // 휴대폰에서는 줄 아래의 단추 줄(bar. 왼쪽 여백이 좁아 말풍선이 표를 가린다), 타블렛 · PC 에서는 표 왼쪽의 세로 말풍선(bubble)
  const showBar = selected && !editMode && !last;
  // 맨 끝의 +1 은 data-grid 가 남는 자리를 채우려고 두는 칸 (열 너비를 조정할 수 있는 표에 있다)
  const span = gridRow.getVisibleCells().length + 1;
  /** 단추 줄이 나온 시각 */
  const barShownAtRef = useRef(0);
  useEffect(() => {
    if (showBar) barShownAtRef.current = Date.now();
  }, [showBar]);
  /**
   * 단추 줄은 펼쳐지며 나오고 접히며 사라진다 (표가 갈라져 그 아래의 단추가 드러나는 것처럼. 모양은 index.css 의 .ledger-bar).
   * 접히는 동안에는 줄을 표에 남겨 두었다가(barClosing) 다 접힌 뒤에 뺀다.
   * 줄을 떠난 바로 그 그리기에서 접히기 시작하게, 앞서의 값과 견주어 그리는 중에 정한다 (한 번이라도 줄이 빠졌다 다시 들어오면 표가 튄다)
   */
  const [barWas, setBarWas] = useState(showBar);
  const [barClosing, setBarClosing] = useState(false);
  if (barWas !== showBar) {
    setBarWas(showBar);
    setBarClosing(!showBar);
  }
  useEffect(() => {
    if (!barClosing) return;
    const timer = setTimeout(() => setBarClosing(false), BAR_CLOSE_MS);
    return () => clearTimeout(timer);
  }, [barClosing]);

  // 고른 줄을 옅게 칠한다 (단추 줄이 없는 말풍선 방식에서도 어느 줄인지 보이게)
  useEffect(() => {
    trRef.current?.toggleAttribute("data-row-active", showBar);
  }, [showBar]);

  /**
   * 말풍선 방식: 표의 왼쪽 여백에 세로로 긴 말풍선이 떠서, 위에서부터 위에 삽입 · 삭제 · 아래에 삽입 단추가 놓인다.
   * 표의 너비와 줄의 자리를 건드리지 않게 표 밖(body)에 그려 줄의 가운데 높이에 맞춘다 (화면과 함께 밀린다).
   * 왼쪽 여백이 좁으면(휴대폰, 메뉴가 펼쳐진 화면) 내용 칸 안에 머물도록 당겨져 표의 왼쪽 가장자리에 조금 겹친다
   */
  const bubbleOn = menuStyle === "bubble" && (showBar || barClosing);
  const bubbleRef = useRef<HTMLDivElement>(null);
  const [bubbleAt, setBubbleAt] = useState<{ top: number; left: number } | null>(null);
  useLayoutEffect(() => {
    if (!bubbleOn) return;
    const place = () => {
      const tr = trRef.current;
      const el = bubbleRef.current;
      if (!tr || !el) return;
      const row = tr.getBoundingClientRect();
      const box = (tr.closest(".overflow-x-auto") ?? tr).getBoundingClientRect();
      const mainLeft = document.querySelector("main")?.getBoundingClientRect().left ?? 0;
      const next = {
        top: Math.round(row.top + row.height / 2 + window.scrollY),
        left: Math.round(Math.max(mainLeft + 2, box.left - el.offsetWidth - 8) + window.scrollX),
      };
      setBubbleAt((prev) => (prev && prev.top === next.top && prev.left === next.left ? prev : next));
    };
    place();
    // 화면의 너비나 위쪽 내용의 높이가 바뀌면(차트를 접고 편다, 메뉴를 접는다) 자리를 다시 잰다
    window.addEventListener("resize", place);
    const main = document.querySelector("main");
    const observer = main && typeof ResizeObserver !== "undefined" ? new ResizeObserver(place) : null;
    if (main) observer?.observe(main);
    return () => {
      window.removeEventListener("resize", place);
      observer?.disconnect();
    };
    // 그릴 때마다 다시 잰다: 위의 줄이 늘고 줄면 이 줄의 자리가 바뀐다
  });

  return (
    <>
      <DataGridTableBodyRow row={gridRow} rowRef={trRef}>
        {gridRow.getVisibleCells().map((c) => (
          <DataGridTableBodyRowCell cell={c} key={c.id}>
            {c.column.id === SELECT_COLUMN
              ? row && (
                  <label className="flex h-8 cursor-pointer items-center justify-center">
                    <input
                      type="checkbox"
                      aria-label="이 행 고르기"
                      data-row-check
                      className="accent-primary size-4"
                      checked={checked}
                      onChange={(e) => onCheck(row.id, e.target.checked)}
                    />
                  </label>
                )
              : cell[c.column.id as LedgerColumn]()}
          </DataGridTableBodyRowCell>
        ))}
        <DataGridTableFillBodyCell />
      </DataGridTableBodyRow>
      {pickingLoan && (
        <LoanPickDialog
          loans={loans}
          yearMonth={table.yearMonth}
          onPick={(loan, installment) => {
            // 사용내역에 대출명과 회차를 적는다 (2026-11-26, 사용자가 정함). 대출을 고른 것이라 이미 적힌 것을 바꾼다.
            // 대출의 납입 내역과는 잇지 않는다 (같은 날 사용자가 정함: 납입 내역은 대출에서 따로 적는다)
            set("name", `${loan.name} ${installment.n}회차`);
            set("amount", installment.payment, true);
            setPickingLoan(false);
          }}
          onClose={() => setPickingLoan(false)}
        />
      )}
      {bubbleOn &&
        createPortal(
          <div
            ref={bubbleRef}
            role="toolbar"
            aria-label="행"
            aria-orientation="vertical"
            // 표 카드가 이 말풍선에서의 일을 그 줄의 것으로 안다 (줄을 고른 채로 둔다)
            data-row-menu
            data-state={showBar ? "open" : "closed"}
            aria-hidden={showBar ? undefined : true}
            className={cn(
              // 떠 있는 말풍선: 그림자, 둥근 모서리, 오른쪽의 꼬리(index.css 의 .ledger-bubble). 나오고 사라질 때 옅어진다
              "ledger-bubble bg-popover text-popover-foreground absolute z-[5] flex flex-col gap-0.5 rounded-xl border p-0.5 shadow-lg shadow-black/15 dark:shadow-black/60",
              !showBar && "pointer-events-none",
            )}
            style={bubbleAt ?? { top: 0, left: 0, visibility: "hidden" }}
          >
            {BUBBLE_ACTIONS.map((item) => (
              <button
                key={item.action}
                type="button"
                aria-label={item.label}
                title={item.label}
                tabIndex={-1}
                disabled={busy || acting || !showBar}
                // 단추를 눌러도 칸의 커서가 빠져나가지 않게 한다 (눌렀다 뗄 때 일을 한다)
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => void act(item.action)}
                className={cn(
                  "hover:bg-accent relative z-[1] flex size-7 items-center justify-center rounded-lg disabled:opacity-50 [&_svg]:size-4",
                  item.danger && "text-destructive",
                )}
              >
                <item.icon aria-hidden="true" />
              </button>
            ))}
          </div>,
          document.body,
        )}
      {menuStyle === "bar" && (showBar || barClosing) && (
        // 고른 줄 아래에 끼워 넣는 단추 줄: data-grid 에는 없는 것이라 줄을 직접 둔다.
        // data-row-id 는 표 카드가 이 줄에서의 오른쪽 클릭을 그 줄의 것으로 알게 한다.
        // data-state 는 펼쳐진 것(open)인지 접히는 중(closed)인지: 접히는 중에는 누를 수 없다
        <tr
          data-row-bar
          data-row-id={clientKey}
          data-state={showBar ? "open" : "closed"}
          aria-hidden={showBar ? undefined : true}
          // 윗줄보다 한 단 낮은 바닥처럼: 밝은 화면에서는 옅은 회색, 어두운 화면에서는 더 어둡게
          className="bg-muted/70 dark:bg-black/25"
        >
          <td colSpan={span} className="p-0">
            {/*
              펼쳐지고 접히는 상자: 높이가 0 에서 단추의 높이까지 움직이고, 위쪽 안에 그림자를 드리워
              윗줄 아래로 단추가 드러나는 것처럼 보이게 한다 (index.css 의 .ledger-bar. 아래의 줄도 거기서 긋는다)
            */}
            <div
              // 표가 옆으로 밀리는 넓은 표에서는 보이는 너비 안에 붙어 있다 (sticky. 100cqw = 표를 담은 상자의 너비)
              className={cn(
                "ledger-bar sticky left-0 w-full max-w-[100cqw]",
                !showBar && "pointer-events-none",
              )}
              data-state={showBar ? "open" : "closed"}
            >
            {/*
              단추 줄은 표의 너비를 따른다 (표를 넓히지 않는다: 이 줄 때문에 옆으로 미는 막대가 생기면 안 된다).
              표가 옆으로 밀리는 넓은 표에서는 보이는 너비 안에 둔다 (100cqw = 표를 담은 상자의 너비)
            */}
            <div
              role="toolbar"
              aria-label="행"
              className="flex w-full overflow-hidden"
            >
              {ROW_ACTIONS.map((item) => (
                <button
                  key={item.action}
                  type="button"
                  // Tab 으로는 다음 칸으로 바로 간다 (자판으로는 Shift+F10 메뉴를 쓴다)
                  tabIndex={-1}
                  disabled={busy || acting || !showBar}
                  // 단추를 눌러도 칸의 커서가 빠져나가지 않게 한다 (빠져나가면 이 줄이 먼저 사라진다)
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    // 단추 줄이 막 나온 참의 누름은 받지 않는다: 줄을 누른 손가락·마우스가,
                    // 줄들이 밀리며 그 자리에 온 단추(삭제 등)를 누른 것이 되지 않게 한다
                    if (Date.now() - barShownAtRef.current < BAR_GUARD_MS) return;
                    void act(item.action);
                  }}
                  className={cn(
                    "hover:bg-accent flex h-8 min-w-0 flex-1 items-center justify-center gap-1.5 border-r text-xs font-medium whitespace-nowrap last:border-r-0 disabled:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0",
                    item.danger && "text-destructive",
                  )}
                >
                  <item.icon />
                  {item.label}
                </button>
              ))}
            </div>
            </div>
          </td>
        </tr>
      )}
    </>
  );
}

/** 말풍선 방식의 단추: 위에서부터 위에 삽입, 삭제, 아래에 삽입 (2026-11-25, 사용자가 정함) */
const BUBBLE_ACTIONS: {
  action: RowMenuAction;
  label: string;
  icon: typeof Trash2;
  danger?: boolean;
}[] = [
  { action: "insert-above", label: "위에 행 삽입", icon: BetweenHorizontalStart },
  { action: "delete", label: "삭제", icon: Trash2, danger: true },
  { action: "insert-below", label: "아래에 행 삽입", icon: BetweenHorizontalEnd },
];

/** 선택한 줄 아래에 나란히 놓는 단추 */
const ROW_ACTIONS: {
  action: RowMenuAction;
  label: string;
  icon: typeof Trash2;
  danger?: boolean;
}[] = [
  { action: "insert-above", label: "위에 삽입", icon: BetweenHorizontalStart },
  { action: "insert-below", label: "아래에 삽입", icon: BetweenHorizontalEnd },
  { action: "delete", label: "삭제", icon: Trash2, danger: true },
];

/** 고칠 수 없는 줄 (통합 가계부): 글로만 보여 준다 */
function ReadOnlyRow({
  gridRow,
  table,
  row,
  categoryOf,
}: {
  gridRow: GridRowModel;
  table: LedgerTable;
  row: LedgerRow;
  categoryOf: Map<string, LedgerCategory>;
}) {
  const kind = ledgerRowKind(table, row);
  const text: Record<LedgerColumn, ReactNode> = {
    date: row.date ? Number(row.date.slice(8)) : "",
    name: row.name,
    memo: row.memo,
    kind: kind === "income" ? "수입" : "지출",
    category: row.categoryId ? (categoryOf.get(row.categoryId)?.name ?? "") : "",
    method: row.method,
    amount: row.amount === null ? "" : row.amount.toLocaleString("ko-KR"),
    fixed: row.fixed ? "✓" : "",
  };
  return (
    <DataGridTableBodyRow row={gridRow}>
      {gridRow.getVisibleCells().map((cell) => {
        const c = cell.column.id as LedgerColumn;
        return (
          <DataGridTableBodyRowCell cell={cell} key={cell.id}>
            <div
              className={cn(
                "h-8 truncate px-1.5 text-sm leading-8 md:px-2",
                (c === "date" || c === "kind" || c === "fixed") && "text-center",
                c === "amount" && "text-right font-medium",
                c === "amount" && kind === "income" && "text-primary-ink",
                c === "kind" && KIND_TINT[kind],
              )}
              style={
                c === "category" && row.categoryId
                  ? categoryTint(categoryOf.get(row.categoryId))
                  : undefined
              }
            >
              {text[c]}
            </div>
          </DataGridTableBodyRowCell>
        );
      })}
      <DataGridTableFillBodyCell />
    </DataGridTableBodyRow>
  );
}

/**
 * 열 이름의 칸. 끌어서 열의 순서를 바꾼다 (movable 일 때).
 * ReUI 의 data-grid 가 열을 끌어 옮길 때 쓰는 방식이다 (data-grid-table-dnd: dnd-kit 의 useSortable 을
 * DataGridTableHeadRowCell 의 dndRef · dndStyle 에 잇는다). 이 표는 줄을 직접 그리므로 그 부품(DataGridTableDnd)을
 * 통째로 쓰지 못해, 같은 방식을 열 이름의 칸에만 붙였다: 끄는 동안에는 열 이름만 움직이고, 놓으면 열이 옮겨진다.
 * 끄는 손잡이를 따로 두지 않는다 (좁은 열에 자리가 없다): 열 이름을 조금 끌면 옮기기가 시작되고, 그냥 누르면 전처럼 그 열로 늘어놓는다.
 * 너비를 바꾸는 가장자리는 끌기와 겹치지 않게 그 밖에 둔다
 */
function HeadCell({
  header,
  movable,
  dragged,
  children,
}: {
  header: Header<DataGridFeatures, GridRow, unknown>;
  movable: boolean;
  /** 끌어 옮긴 바로 뒤의 누름인가 (마우스를 뗄 때 생기는 그 누름은 늘어놓기로 받지 않는다) */
  dragged: { current: boolean };
  children: ReactNode;
}) {
  const { listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: header.column.id,
    disabled: !movable,
  });
  const style: CSSProperties | undefined = movable
    ? {
        position: "relative",
        transform: CSS.Translate.toString(transform),
        transition,
        zIndex: isDragging ? 2 : undefined,
        opacity: isDragging ? 0.85 : 1,
        cursor: isDragging ? "grabbing" : undefined,
      }
    : undefined;
  return (
    <DataGridTableHeadRowCell header={header} dndRef={setNodeRef} dndStyle={style}>
      <div
        {...(movable ? listeners : {})}
        className={cn("flex", movable && "touch-manipulation")}
        onClickCapture={(e) => {
          if (!dragged.current) return;
          e.preventDefault();
          e.stopPropagation();
        }}
      >
        {children}
      </div>
      {header.column.getCanResize() && <DataGridTableHeadRowCellResize header={header} />}
    </DataGridTableHeadRowCell>
  );
}

/** 마지막 줄: 금액의 합. '구분' 열이 있는 표는 수입과 지출을 따로 보여 주고 차이를 적는다 */
function TotalRow({
  table,
  shown,
  lead = 0,
}: {
  table: LedgerTable;
  /** 지금 화면에 보이는 열 */
  shown: LedgerColumn[];
  lead?: number;
}) {
  const { totals } = summarizeLedger([table]);
  const mixed = table.columns.includes("kind");
  /** 금액 열의 앞에 있는 칸 수 (lead: 편집 모드의 체크박스 열) */
  const before = shown.indexOf("amount") + lead;
  const after = shown.length - shown.indexOf("amount") - 1;
  const total = mixed ? totals.balance : totals[table.defaultKind];
  return (
    <DataGridTableFootRow>
      {before > 0 && (
        <DataGridTableFootRowCell colSpan={before} className="h-9 px-2 text-sm">
          {mixed ? (
            <span className="text-muted-foreground font-normal">
              수입 {won(totals.income)} · 지출 {won(totals.expense)}
            </span>
          ) : (
            "합계"
          )}
        </DataGridTableFootRowCell>
      )}
      <DataGridTableFootRowCell
        className={cn(
          "h-9 px-1.5 text-right text-sm whitespace-nowrap text-foreground md:px-2",
          mixed && total < 0 && "text-destructive",
          !mixed && table.defaultKind === "income" && "text-primary-ink",
        )}
      >
        {won(total)}
      </DataGridTableFootRowCell>
      {after > 0 && <DataGridTableFootRowCell colSpan={after} />}
    </DataGridTableFootRow>
  );
}

const NO_AUTOCOMPLETE: LedgerAutocomplete = { name: [], memo: [], method: [], defaults: [] };
const NO_DEFAULTS = new Map<string, LedgerNameDefault>();
const NO_LOANS: LedgerLoan[] = [];

export function TableCard({
  table,
  categories,
  loans = NO_LOANS,
  readOnly = false,
  ownerName,
  autocomplete = NO_AUTOCOMPLETE,
  defaults = NO_DEFAULTS,
  onEdit,
  onMerge,
}: {
  table: LedgerTable;
  categories: LedgerCategory[];
  /** 내 대출들 (분류를 '원리금'으로 고르면 여기서 골라 금액을 채운다). 읽기만 하는 표에는 주지 않는다 */
  loans?: LedgerLoan[];
  /** 통합 가계부에서는 보기만 한다 */
  readOnly?: boolean;
  /** 통합 가계부에서: 이 표를 적은 사람 */
  ownerName?: string;
  autocomplete?: LedgerAutocomplete;
  /** 이름(소문자) → 전에 그 이름으로 고른 구분과 분류. 이름을 적으면 이것으로 채운다 */
  defaults?: Map<string, LedgerNameDefault>;
  /** 표 속성 (이름 · 표시 항목 · 기본 구분 · 공개 범위. 대화상자를 연다) */
  onEdit?: (table: LedgerTable) => void;
  /** 표 병합 (대화상자를 연다). 합칠 다른 표가 있을 때만 준다 */
  onMerge?: (table: LedgerTable) => void;
}) {
  const qc = useQueryClient();
  /** 아직 서버에 없는 맨 아래 빈 줄들의 열쇠 */
  const [drafts, setDrafts] = useState<string[]>(() => [newDraftKey()]);
  /** 커서가 있는 줄의 열쇠 (서버에 아직 없는 줄도 고른다). 그 줄 아래에 단추 줄(위에 삽입·아래에 삽입·삭제)이 나온다 */
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** 편집 모드: 줄마다 체크박스가 나와 여러 줄을 골라 지운다 */
  const [editMode, setEditMode] = useState(false);
  const [checkedIds, setCheckedIds] = useState<ReadonlySet<string>>(() => new Set());
  /** 열려 있는 행 메뉴: 어느 행의 것이고 화면의 어디에 띄웠는가 */
  const [menu, setMenu] = useState<{ rowId: string; x: number; y: number } | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const categoryOf = useMemo(() => new Map(categories.map((c) => [c.id, c])), [categories]);
  /** 구성원이 끌어서 정한 열 너비 (이 기기에, 표의 이름마다 적어 둔다) */
  const [widths, saveWidths] = useColumnWidths(table.name);
  /** 늘어놓는 기준 (열과 방향). 비어 있으면 적은 순서 */
  const [sorting, setSorting] = useState<SortingState>([]);
  /** 늘어놓은 순서: 열 이름을 누른 그때의 값으로 정한 줄의 id 들. 그 뒤에 생긴 줄은 맨 아래에 붙는다 */
  const [order, setOrder] = useState<string[] | null>(null);
  /**
   * 열 이름을 눌러 늘어놓을 때 화면의 자리를 그대로 둔다 (2026-11-25, 사용자가 정함: 맨 위로 밀려서는 안 된다).
   * 줄들이 한꺼번에 자리를 바꾸면 브라우저가 스스로 화면을 옮기는 일이 있다 (보고 있던 줄을 따라가거나, 커서를 따라가거나).
   * 사용자가 본 곳은 iPad 의 Chrome (iOS 의 브라우저는 모두 WebKit 이다). 거기서는 단추를 눌러도 커서가 칸에 그대로 남는다
   * (PC 에서는 누른 단추로 옮겨 간다). 커서가 있는 줄이 늘어놓기로 멀리 옮겨지면 브라우저가 그 칸을 보이려고 화면을 옮긴다:
   * 그 줄이 표의 맨 위로 가면 화면도 위로 간다. 그래서
   *  - 늘어놓기 전에 표의 칸에 있는 커서를 뺀다 (적던 것은 그때 저장된다)
   *  - 누르기 직전의 화면 자리를 적어 두었다가, 줄을 다시 놓은 직후와 그 뒤 잠깐 동안(자판이 내려가는 동안까지)
   *    달라져 있으면 되돌린다. 그 사이에 사용자가 화면을 만지면(손가락, 휠, 자판) 그만둔다
   */
  const keepScrollRef = useRef<{ x: number; y: number } | null>(null);
  function changeSorting(updater: Updater<SortingState>) {
    keepScrollRef.current = { x: window.scrollX, y: window.scrollY };
    const active = document.activeElement;
    if (active instanceof HTMLElement && active.closest("tbody") && scrollRef.current?.contains(active))
      active.blur();
    const next = typeof updater === "function" ? updater(sorting) : updater;
    setSorting(next);
    const by = next[0];
    setOrder(by ? sortedRowIds(table, by.id as LedgerColumn, by.desc, categoryOf) : null);
  }
  useLayoutEffect(() => {
    const at = keepScrollRef.current;
    if (!at) return;
    keepScrollRef.current = null;
    let stopped = false;
    const restore = () => {
      if (stopped) return;
      if (Math.abs(window.scrollY - at.y) > 1 || Math.abs(window.scrollX - at.x) > 1)
        window.scrollTo({ left: at.x, top: at.y, behavior: "instant" });
    };
    // 사용자가 스스로 화면을 옮기기 시작하면 더는 되돌리지 않는다
    const stop = () => {
      stopped = true;
    };
    const inputs = ["touchstart", "wheel", "keydown", "pointerdown"] as const;
    for (const type of inputs) window.addEventListener(type, stop, { passive: true, once: true });
    restore();
    const frame = requestAnimationFrame(() => {
      restore();
      requestAnimationFrame(restore);
    });
    const timers = [150, 350, 600].map((ms) => setTimeout(restore, ms));
    const done = setTimeout(() => {
      for (const type of inputs) window.removeEventListener(type, stop);
    }, 650);
    return () => {
      stopped = true;
      cancelAnimationFrame(frame);
      for (const timer of timers) clearTimeout(timer);
      clearTimeout(done);
      for (const type of inputs) window.removeEventListener(type, stop);
    };
  }, [sorting, order]);
  // 고른 줄 가운데 아직 표에 있는 것 (다른 기기에서 지운 줄은 뺀다)
  const checkedRows = table.rows.filter((r) => checkedIds.has(r.id));
  const allChecked = table.rows.length > 0 && checkedRows.length === table.rows.length;
  // 그릴 줄: 서버의 줄, 그 아래에 아직 서버에 없는 빈 줄 (방금 서버에 만들어져 위쪽에 이미 있는 것은 뺀다)
  const rank = order ? new Map(order.map((id, i) => [id, i])) : null;
  const shownRows = rank
    ? [...table.rows].sort(
        (a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity) || a.position - b.position,
      )
    : table.rows;
  const serverRows = shownRows.map((row) => ({
    key: rowKey(row.id),
    row: row as LedgerRow | null,
  }));
  const used = new Set(serverRows.map((r) => r.key));
  const editableRows = [
    ...serverRows,
    ...drafts.filter((key) => !used.has(key)).map((key) => ({ key, row: null })),
  ];
  /** 표에 그릴 줄들: 고칠 수 없을 때는 서버의 줄만 */
  const gridRows = useMemo(
    (): GridRow[] => (readOnly ? serverRows : editableRows),
    // 줄의 목록은 열쇠와 서버의 줄이 그대로면 같은 것이다
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [readOnly, table.rows, drafts, order],
  );
  const selectable = editMode && !readOnly;
  /**
   * 지금 화면에 보이는 열: 휴대폰과 태블릿·PC 에서 보일 열을 표마다 따로 정한다 (표 속성).
   * 화면의 너비가 바뀌어 다른 쪽이 되면 바로 그쪽의 열로 바뀐다. 가려진 열의 값은 그대로 있다
   */
  const phone = useIsPhone();
  const shownSet = phone ? table.mobileColumns : table.wideColumns;
  // 표마다 정해 둔 순서로 놓는다 (열 이름을 끌어 바꾼다)
  const shown = useMemo(
    () => table.columnOrder.filter((c) => shownSet.includes(c)),
    [table.columnOrder, shownSet],
  );
  /** 남는 자리를 갖는 열: 내용 열, 없으면 이름 열 */
  const fillColumn = shown.includes("memo") ? "memo" : shown.includes("name") ? "name" : null;
  const columns = useMemo((): ColumnDef<DataGridFeatures, GridRow>[] => {
    const data: ColumnDef<DataGridFeatures, GridRow>[] = shown.map((c) => ({
      id: c,
      // 값은 줄이 스스로 그린다. 정렬 단추가 나오려면 값을 읽는 함수가 있어야 해서 둔다 (실제로 늘어놓는 것은 아래의 order)
      accessorFn: (r) => r.key,
      header: COLUMN_HEAD[c],
      // 휴대폰에서는 남는 자리를 갖는 열이 가장 좁은 너비에서 시작한다: 자리가 빠듯할 때 그 열이 줄어,
      // 기본 열(날짜·사용내역·분류·금액·고정비)이 옆으로 밀지 않고 한 화면에 들어온다 (남는 자리는 어차피 그 열이 갖는다)
      size: phone && c === fillColumn ? COLUMN_SIZE[c].min : COLUMN_SIZE[c].size,
      minSize: COLUMN_SIZE[c].min,
      // 남는 자리를 갖는 열에는 가장 넓은 너비를 두지 않는다: 넓은 화면에서 그 너비에 걸리면,
      // data-grid 가 기억하는 너비와 실제 너비가 어긋나 화면이 좁아질 때 표가 상자에 맞게 줄지 않는다
      ...(c === fillColumn ? {} : { maxSize: LOCKED_SIZE[c] ?? COLUMN_MAX }),
      // 날짜 열과 고정비 열은 너비를 바꿀 수 없다
      enableResizing: LOCKED_SIZE[c] === undefined,
      enableSorting: true,
      meta: {
        // 남는 자리를 이 열이 갖는다. 구성원이 이 열의 너비를 끌어서 정하면 그 너비를 따른다 (data-grid 의 autoSize)
        autoSize: c === fillColumn,
        headerClassName: cn(
          "text-muted-foreground h-8 px-1.5 text-xs font-medium whitespace-nowrap md:px-2",
          // 열 이름의 단추(data-grid 의 DataGridColumnHeader)를 칸의 글과 같은 쪽에 맞춘다
          c === "amount"
            ? "text-right [&>div]:justify-end [&>div>div]:ms-0 [&>div>div]:-me-1"
            : c === "date" || c === "kind" || c === "fixed"
              ? "px-0 text-center md:px-0 [&>div]:justify-center [&>div>div]:ms-0"
              : "text-left [&>div>div]:-ms-1",
        ),
        // 칸은 적는 칸이 꽉 채운다 (여백은 적는 칸이 갖는다)
        cellClassName: "p-0",
      },
    }));
    return selectable
      ? [
          {
            id: SELECT_COLUMN,
            header: "",
            size: SELECT_SIZE,
            enableResizing: false,
            enableSorting: false,
            meta: { headerClassName: SELECT_CELL, cellClassName: SELECT_CELL },
          },
          ...data,
        ]
      : data;
  }, [shown, selectable, fillColumn, phone]);
  const grid = useTable({
    features: dataGridFeatures,
    data: gridRows,
    columns,
    getRowId: (r) => r.key,
    // 한 달의 줄을 모두 그린다 (쪽을 나누지 않는다)
    manualPagination: true,
    rowCount: gridRows.length,
    // 줄을 늘어놓는 것은 위의 order 가 한다. 여기서는 어느 열을 어느 쪽으로 늘어놓았는지만 든다
    manualSorting: true,
    // 열 너비는 표가 쥔다: data-grid 가 남는 자리를 채우느라 한 열의 너비를 스스로 고치기 때문이다
    // (화면이 쥐고 있으면 그 사이에 값이 어긋나 표가 상자에 맞지 않는다). 구성원이 정해 둔 너비로 시작한다
    initialState: { columnSizing: widths },
    state: { sorting },
    onSortingChange: changeSorting,
  });
  /** 지금 화면의 열 너비 (구성원이 정한 것 + data-grid 가 남는 자리를 채우느라 늘린 열) */
  const sizing = useDataGridAtom<ColumnSizingState>(grid.atoms.columnSizing);
  /** 구성원이 지금 끌고 있는 열 */
  const dragging = useDataGridAtom(grid.atoms.columnResizing, (r) =>
    typeof r?.isResizingColumn === "string" ? r.isResizingColumn : null,
  );
  /** 구성원이 마지막으로 끈 열. 끌기 시작할 때 바로 적는다 (빠르게 끌면 그 사이에 화면이 다시 그려지지 않는다) */
  const draggedRef = useRef<string | null>(null);
  const resizingAtom = grid.atoms.columnResizing;
  useEffect(() => {
    if (!resizingAtom) return;
    const subscription = resizingAtom.subscribe(() => {
      const id = resizingAtom.get()?.isResizingColumn;
      if (typeof id === "string") draggedRef.current = id;
    });
    return () => subscription.unsubscribe();
  }, [resizingAtom]);
  // 적어 두는 것은 구성원이 끌어서 정한 열의 너비뿐이다 (남는 자리를 채우느라 늘어난 너비는 화면의 크기에 따라
  // 달라지므로 적지 않는다): 끌기를 마친 열의 너비를 넣고, 처음 너비로 되돌린 열(손잡이를 두 번 눌렀다)은 뺀다
  useEffect(() => {
    if (!sizing || dragging !== null) return;
    const ended = draggedRef.current;
    draggedRef.current = null;
    // 편집 모드에서 줄여 둔 열을 구성원이 끌어 바꿨다: 그 너비가 구성원의 것이다 (나갈 때 되돌리지 않는다)
    if (ended && ended === shrunkRef.current?.id) shrunkRef.current = null;
    const saved = Object.fromEntries(
      Object.entries(widths).filter(([id]) => sizing[id] !== undefined),
    );
    const size = ended ? sizing[ended] : undefined;
    if (ended && size !== undefined) saved[ended] = Math.round(size);
    const same =
      Object.keys(saved).length === Object.keys(widths).length &&
      Object.entries(saved).every(([id, px]) => widths[id] === px);
    if (!same) saveWidths(saved);
  }, [sizing, dragging, widths, saveWidths]);
  /**
   * 편집 모드에서는 맨 앞에 체크박스 열이 붙는다. 그 너비만큼 설명 열(남는 자리를 갖는 열)을 잠깐 줄여
   * 표가 옆으로 늘어나지 않게 하고, 편집 모드에서 나가면 되돌린다 (2026-11-25, 사용자가 정함).
   * 구성원이 그 열의 너비를 정해 두지 않았으면 data-grid 가 남는 자리를 스스로 다시 나누므로 손대지 않는다.
   * 정해 둔 너비일 때만 여기서 줄였다가 되돌린다 (적어 둔 너비는 바꾸지 않는다)
   */
  const shrunkRef = useRef<{ id: string; size: number } | null>(null);
  useEffect(() => {
    if (selectable) {
      if (!fillColumn || widths[fillColumn] === undefined) return;
      const now = grid.atoms.columnSizing?.get()?.[fillColumn] ?? widths[fillColumn];
      shrunkRef.current = { id: fillColumn, size: now };
      const next = Math.max(COLUMN_SIZE[fillColumn].min, now - SELECT_SIZE);
      grid.setColumnSizing((old) => ({ ...old, [fillColumn]: next }));
    } else if (shrunkRef.current) {
      const { id, size } = shrunkRef.current;
      shrunkRef.current = null;
      grid.setColumnSizing((old) => ({ ...old, [id]: size }));
    }
    // 편집 모드에 들어가고 나올 때만 한다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectable]);

  /** 표를 옆으로 미는 상자 (셀 너비 자동 조정이 너비와 칸의 글을 여기서 잰다) */
  const scrollRef = useRef<HTMLDivElement>(null);
  /**
   * 셀 너비 자동 조정 (2026-11-25, 사용자가 정함): 옆으로 밀지 않고 모든 열이 보이게 열의 너비를 다시 나눈다.
   * 열마다 칸에 적힌 것의 평균 너비를 재고, 그 비율대로 표의 너비를 나눈다.
   *  - 날짜 · 고정비 열은 너비가 고정이라 그대로 두고, 남은 너비를 나머지 열이 나눈다
   *  - 열 이름이 들어가는 너비보다 좁아지는 열은 그 너비로 두고, 나머지를 다시 나눈다
   *  - 그래도 자리가 모자라면(열이 아주 많은 좁은 화면) 모든 열이 가장 좁은 너비가 된다
   * 나눈 너비는 끌어서 정한 것처럼 이 기기에 적어 둔다
   */
  function autoFit() {
    const box = scrollRef.current;
    const ctx = document.createElement("canvas").getContext("2d");
    if (!box || !ctx) return;
    const textWidth = (el: Element, text: string) => {
      const cs = getComputedStyle(el);
      ctx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
      return ctx.measureText(text).width;
    };
    const padOf = (el: Element) => {
      const cs = getComputedStyle(el);
      return parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight);
    };
    const heads = box.querySelectorAll("thead tr:first-child > th");
    const rows = box.querySelectorAll("tbody > tr[data-row-id]:not([data-row-bar])");
    let locked = 0;
    const flexible: { id: LedgerColumn; min: number; want: number }[] = [];
    grid.getVisibleLeafColumns().forEach((column, index) => {
      if (column.id === SELECT_COLUMN) return void (locked += SELECT_SIZE);
      const id = column.id as LedgerColumn;
      const fixedSize = LOCKED_SIZE[id];
      if (fixedSize !== undefined) return void (locked += fixedSize);
      const head = heads[index];
      const min = Math.max(
        COLUMN_SIZE[id].min,
        head ? Math.ceil(textWidth(head, COLUMN_HEAD[id]) + FIT_HEAD_PAD) : 0,
      );
      // 칸에 적힌 것의 평균 너비 (빈 칸은 세지 않는다)
      let sum = 0;
      let count = 0;
      for (const tr of rows) {
        const td = tr.children[index];
        if (!td) continue;
        const control = td.querySelector<HTMLInputElement | HTMLSelectElement>(
          "input:not([type=checkbox]), select",
        );
        const choice = control instanceof HTMLSelectElement;
        // 고르지 않은 칸(값이 비어 있다)은 빈 칸이다
        const text = !control
          ? (td.textContent ?? "")
          : choice
            ? control.value
              ? (control.selectedOptions[0]?.text ?? "")
              : ""
            : control.value;
        if (!text.trim()) continue;
        const el = control ?? td.firstElementChild ?? td;
        sum += textWidth(el, text) + padOf(el) + (choice ? FIT_SELECT_ARROW : 0);
        count++;
      }
      flexible.push({ id, min, want: count > 0 ? Math.max(min, sum / count) : min });
    });
    if (flexible.length === 0) return;

    // 평균 너비의 비율대로 나눈다. 가장 좁은 너비에 못 미치는 열은 그 너비로 두고 나머지를 다시 나눈다
    const room = Math.floor(box.clientWidth) - locked;
    const sizes = new Map<LedgerColumn, number>();
    let rest = flexible;
    let left = room;
    while (rest.length > 0) {
      const total = rest.reduce((sum, c) => sum + c.want, 0);
      const tight = rest.filter((c) => (left * c.want) / total < c.min);
      if (tight.length === 0) {
        for (const c of rest) sizes.set(c.id, Math.floor((left * c.want) / total));
        break;
      }
      for (const c of tight) {
        sizes.set(c.id, c.min);
        left -= c.min;
      }
      rest = rest.filter((c) => !tight.includes(c));
    }
    // 분류 열 (2026-11-26, 사용자가 정함): 고를 수 있는 분류 가운데 가장 긴 이름이 다 보이는 너비보다 넓을 필요가 없다.
    // 비율로 나눈 너비와 그 너비 가운데 작은 것을 쓰고, 남는 만큼은 아래에서 설명 열(남는 자리를 갖는 열)에 더한다
    const category = flexible.find((c) => c.id === "category");
    const categoryAt = grid.getVisibleLeafColumns().findIndex((c) => c.id === "category");
    const names = categories.filter((c) => !c.archived).map((c) => c.name);
    if (category && categoryAt >= 0 && names.length > 0) {
      const td = rows[0]?.children[categoryAt] ?? heads[categoryAt];
      const control = td?.querySelector("select");
      const el = control ?? td?.firstElementChild ?? td;
      if (el) {
        const longest = Math.max(...names.map((name) => textWidth(el, name)));
        const enough = Math.ceil(longest + padOf(el) + (control ? FIT_SELECT_ARROW : 0)) + 2;
        sizes.set("category", Math.min(sizes.get("category")!, Math.max(category.min, enough)));
      }
    }
    // 가장 넓은 너비를 넘는 열은 거기까지만. 남은 것(버림으로 남은 몇 px 도)은 남는 자리를 갖는 열에, 없으면 마지막 열에 준다
    for (const [id, px] of sizes) if (id !== fillColumn) sizes.set(id, Math.min(px, COLUMN_MAX));
    const used = [...sizes.values()].reduce((sum, px) => sum + px, 0);
    const spare = room - used;
    const taker = fillColumn ?? flexible[flexible.length - 1]!.id;
    if (spare > 0) sizes.set(taker, sizes.get(taker)! + spare);

    const next: ColumnWidths = Object.fromEntries(sizes);
    // 남는 자리를 갖는 열의 몫이 처음 너비보다 넓으면 너비를 정하지 않고 둔다: data-grid 가 남는 자리를 그 열에 주어
    // 같은 너비가 되고, 화면의 너비가 바뀌면 그 열이 따라 늘고 준다
    if (fillColumn && sizes.get(fillColumn)! > COLUMN_SIZE[fillColumn].size) delete next[fillColumn];
    shrunkRef.current = null;
    grid.setColumnSizing(() => next);
    saveWidths(next);
  }

  /** 줄의 열쇠 → 서버의 줄 id (아직 서버에 없는 빈 줄은 null) */
  const serverIdOf = (key: string | null | undefined) =>
    gridRows.find((r) => r.key === key)?.row?.id ?? null;
  /** 이 요소가 든 줄의 열쇠 (단추 줄도 그 줄의 열쇠를 갖는다) */
  const rowKeyAt = (el: EventTarget | null) =>
    (el as Element | null)?.closest?.("tr[data-row-id]")?.getAttribute("data-row-id");
  /** 마지막으로 손가락이 닿은 시각 (오른쪽 클릭 이벤트가 손가락에서 온 것인지 가린다) */
  const lastTouchRef = useRef(0);
  const markTouch = () => {
    lastTouchRef.current = Date.now();
  };

  // 합계 줄은 지금 적고 있는 값까지 넣어 계산한다 (글자를 치는 즉시 바뀐다)
  const liveTable = useLiveTables(useMemo(() => [table], [table]))[0] ?? table;

  /** 열 이름을 끌어 놓았다: 그 열을 놓은 자리의 열 앞(왼쪽으로 옮길 때)이나 뒤(오른쪽으로 옮길 때)로 옮긴다 */
  const reorder = useMutation({
    mutationFn: (columnOrder: LedgerColumn[]) => api.ledger.updateTable(table.id, { columnOrder }),
    onSuccess: (next) => {
      putTable(qc, next);
      setError(null);
    },
    onError: (err) => {
      setError(errorMessage(err));
      // 먼저 바꿔 둔 화면을 서버의 것으로 되돌린다
      void qc.invalidateQueries({ queryKey: ["ledger"] });
    },
  });
  /** 끌어 옮긴 바로 뒤의 누름(마우스를 뗄 때 생긴다)은 늘어놓기로 받지 않는다 */
  const draggedHeadRef = useRef(false);
  function moveColumn(e: DragEndEvent) {
    setTimeout(() => (draggedHeadRef.current = false), 0);
    const from = e.active.id as LedgerColumn;
    const to = e.over?.id as LedgerColumn | undefined;
    if (!to || from === to) return;
    const right = shown.indexOf(from) < shown.indexOf(to);
    // 가려진 열도 순서 안에 있다: 보이는 열끼리만 바꾸지 않고 전체 순서에서 옮긴다 (다른 화면에서 보이는 열의 자리가 흐트러지지 않게)
    const rest = table.columnOrder.filter((c) => c !== from);
    const at = rest.indexOf(to) + (right ? 1 : 0);
    const next = [...rest.slice(0, at), from, ...rest.slice(at)];
    // 서버의 답을 기다리지 않고 먼저 옮겨 보인다
    putTable(qc, { ...table, columnOrder: next });
    reorder.mutate(next);
  }
  const sensors = useSensors(
    // 조금 끌어야 옮기기가 시작된다: 그냥 누르면 늘어놓기다
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    // 손가락은 잠깐 누르고 있다가 끈다 (표를 옆으로 미는 것과 가르기 위해)
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 6 } }),
  );
  const movable = !readOnly && !editMode;

  /** 표의 제목을 두 번 눌러 그 자리에서 고친다 */
  const [renaming, setRenaming] = useState(false);
  const rename = useMutation({
    mutationFn: (name: string) => api.ledger.updateTable(table.id, { name }),
    onSuccess: (next) => {
      putTable(qc, next);
      setError(null);
    },
    onError: (err) => setError(errorMessage(err)),
  });
  function finishRename(value: string, save: boolean) {
    setRenaming(false);
    const name = value.trim();
    if (save && name && name !== table.name) rename.mutate(name);
  }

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

  /**
   * 빈 행을 넣는다: beforeRowId 의 바로 위에, null 이면 맨 아래에.
   * near 는 화면에서 그 줄을 어느 줄의 위·아래에 보일지 (열 이름을 눌러 늘어놓은 동안에만 쓴다)
   */
  const insert = useMutation({
    mutationFn: ({ beforeRowId }: { beforeRowId: string | null; near: { id: string; below: boolean } }) =>
      api.ledger.createRow(table.id, beforeRowId ? { beforeRowId } : {}),
    onSuccess: (row, { near }) => {
      putRow(qc, table.yearMonth, row);
      setOrder((old) => {
        if (!old) return old;
        const at = old.indexOf(near.id);
        if (at < 0) return old;
        const next = [...old];
        next.splice(at + (near.below ? 1 : 0), 0, row.id);
        return next;
      });
      setFocusKey(rowKey(row.id));
      setError(null);
    },
    onError: (err) => setError(errorMessage(err)),
  });

  const remove = useMutation({
    mutationFn: (rowId: string) => api.ledger.deleteRow(rowId),
    onSuccess: (_data, rowId) => {
      dropRow(qc, table.yearMonth, table.id, rowId);
      setSelectedKey(null);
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
    else if (action === "insert-above")
      insert.mutate({ beforeRowId: rowId, near: { id: rowId, below: false } });
    else {
      // 아래에 넣기 = 다음 행의 위에 넣기. 마지막 행이면 맨 아래에 붙인다
      // (방금 서버에 만든 줄은 아직 여기의 목록에 없다: 그 줄은 맨 아래에 만들어졌다)
      const at = table.rows.findIndex((r) => r.id === rowId);
      insert.mutate({
        beforeRowId: at < 0 ? null : (table.rows[at + 1]?.id ?? null),
        near: { id: rowId, below: true },
      });
    }
  }

  const family = table.visibility === "family";
  const VisibilityIcon = family ? Users : Lock;
  const busy = insert.isPending || remove.isPending || removeChecked.isPending;
  // 표에 가져오기 (Excel · CSV · 이미지): 고른 파일. 있으면 읽고 미리 보는 창이 뜬다
  const [fillJob, setFillJob] = useState<FillJob | null>(null);

  return (
    <Panel as="section" flush className="flex min-w-0 flex-col">
      {/* 제목과 단추들. 휴대폰처럼 좁아 한 줄에 놓이지 않으면 단추들이 묶음째 아랫줄로 간다 (제목이 잘리지 않게) */}
      <header className="flex flex-wrap items-center gap-x-2 gap-y-1.5 border-b px-3 py-2">
        <h3
          className={cn("flex min-w-24 flex-1 items-center font-semibold", !readOnly && "cursor-text")}
          title={readOnly || renaming ? undefined : "두 번 눌러 이름을 고칩니다"}
          onDoubleClick={() => !readOnly && setRenaming(true)}
        >
          {table.icon && (
            <span aria-hidden="true" className="mr-1.5 shrink-0">
              {table.icon}
            </span>
          )}
          {renaming ? (
            <input
              aria-label="표 이름"
              autoFocus
              defaultValue={table.name}
              maxLength={LEDGER_TABLE_NAME_MAX}
              className="bg-background ring-ring/60 -my-1 h-7 w-full min-w-0 rounded-sm px-1.5 font-semibold ring-2 outline-none"
              onFocus={(e) => e.currentTarget.select()}
              // 칸을 벗어나거나 Enter 를 누르면 저장하고, Esc 를 누르면 그만둔다
              onBlur={(e) => finishRename(e.currentTarget.value, true)}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
                else if (e.key === "Escape") finishRename("", false);
              }}
            />
          ) : (
            <span className="truncate">
              {rename.isPending ? rename.variables : table.name}
              {ownerName && <span className="text-muted-foreground font-normal"> · {ownerName}</span>}
            </span>
          )}
        </h3>
        <div className="ml-auto flex items-center gap-2">
        {readOnly ? (
          !ownerName && (
            <span className="text-muted-foreground flex items-center gap-1 text-xs">
              <VisibilityIcon className="size-3.5" />
              {family ? "가족 공개 중" : "비공개"}
            </span>
          )
        ) : editMode ? (
          <>
            <Button
              variant="destructive"
              size="sm"
              disabled={checkedRows.length === 0 || busy}
              onClick={() => removeChecked.mutate(checkedRows.map((r) => r.id))}
            >
              <Trash2 className="size-3.5" />
              {checkedRows.length > 0 ? `${checkedRows.length}개 삭제` : "삭제"}
            </Button>
            <Button
              variant="outline"
              size="sm"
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
              {family ? "가족 공개 중" : "비공개"}
            </Button>
            <FillMenu table={table} onPicked={setFillJob} />
            <Button
              variant="ghost"
              size="sm"
              title="행을 여러 개 골라 지웁니다"
              disabled={table.rows.length === 0}
              onClick={() => {
                setSelectedKey(null);
                setEditMode(true);
              }}
            >
              편집
            </Button>
            {onEdit && (
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={`${table.name} 표 속성`}
                title="표 속성"
                onClick={() => onEdit(table)}
              >
                <Settings2 />
              </Button>
            )}
            {onMerge && (
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={`${table.name} 표 병합`}
                title="표 병합: 이 표를 다른 표와 합칩니다"
                onClick={() => onMerge(table)}
              >
                <Merge />
              </Button>
            )}
          </>
        )}
        {!editMode && (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="셀 너비 자동 조정"
            title="셀 너비 자동 조정: 옆으로 밀지 않고 모든 열이 보이게 너비를 맞춥니다"
            onClick={autoFit}
          >
            <UnfoldHorizontal />
          </Button>
        )}
        </div>
      </header>
      {!readOnly && (
        <FillDialog job={fillJob} categories={categories} onClose={() => setFillJob(null)} />
      )}

      <DataGrid
        table={grid}
        recordCount={gridRows.length}
        tableLayout={{
          // 열마다 너비를 정해 두고(COLUMN_SIZE), 열 이름의 가장자리를 끌어 바꾼다
          width: "fixed",
          columnsResizable: true,
          dense: true,
          cellBorder: true,
          headerBackground: true,
          footerBackground: true,
        }}
        tableClassNames={{
          // 커서가 있는 줄(그 아래에 단추 줄이 붙는다)과 편집 모드에서 고른 줄을 옅게 칠한다
          bodyRow:
            "data-[row-active]:bg-accent/40 has-[[data-row-check]:checked]:bg-accent/40 hover:bg-transparent",
          headerRow: "bg-muted/60",
        }}
      >
        <DataGridContainer>
          {/* 열이 많아 자리가 모자라면 표를 옆으로 밀어 본다. 줄의 tr 에는 직접 달 수 없는 것들(커서, 오른쪽 클릭, 손가락)을 여기서 받는다 */}
          <div
            ref={scrollRef}
            // overflow-anchor: 줄들이 자리를 바꿀 때 브라우저가 표 안의 줄을 따라 화면을 옮기지 않게 한다
            className="@container overflow-x-auto [overflow-anchor:none]"
            onFocus={(e) => {
              if (readOnly) return;
              const tr = (e.target as Element).closest("tr");
              // 단추 줄 안으로 간 커서는 줄을 바꾸지 않는다
              if (!tr || tr.hasAttribute("data-row-bar") || !tr.hasAttribute("data-row-id")) return;
              setSelectedKey(tr.getAttribute("data-row-id"));
            }}
            onClick={(e) => {
              if (readOnly) return;
              // 칸의 빈 곳이나, 눌러도 커서가 가지 않는 것(Safari 의 체크박스)을 눌렀다:
              // 그 칸에 커서를 둔다 → 그 줄이 골라져 단추 줄이 나온다 (칸을 누르면 언제나 나오게)
              const td = (e.target as Element).closest("td");
              const tr = td?.closest("tr");
              if (!td || !tr || tr.hasAttribute("data-row-bar") || !tr.hasAttribute("data-row-id")) return;
              if (td.contains(document.activeElement)) return;
              td.querySelector<HTMLElement>("input, select, button")?.focus();
            }}
            onBlur={(e) => {
              // 커서가 표의 줄들 밖으로 나갔다 → 단추 줄을 거둔다.
              // 오른쪽 클릭 메뉴로 옮겨 간 것은 그 줄을 다루는 중이므로 둔다
              const to = e.relatedTarget as Element | null;
              if (to && (e.currentTarget.contains(to) || to.closest("[data-row-menu]"))) return;
              setSelectedKey(null);
            }}
            onContextMenu={(e) => {
              if (readOnly) return;
              // 손가락으로 길게 눌러 온 것은 브라우저에 맡긴다 (글자 고르기·붙여넣기).
              // 손가락으로는 칸을 누르면 나오는 단추 줄을 쓴다
              if (Date.now() - lastTouchRef.current < TOUCH_RECENT_MS) return;
              // 아직 서버에 없는 맨 아래 빈 줄에는 넣고 지울 것이 없어 열지 않는다
              const key = rowKeyAt(e.target);
              const rowId = serverIdOf(key);
              if (!key || !rowId) return;
              // 자판으로 연 메뉴(Shift+F10)는 좌표가 없다 → 그 칸의 아래에 띄운다
              const rect = (e.target as HTMLElement).getBoundingClientRect();
              const byKeyboard = e.clientX === 0 && e.clientY === 0;
              e.preventDefault();
              setSelectedKey(key);
              setMenu({
                rowId,
                x: byKeyboard ? rect.left : e.clientX,
                y: byKeyboard ? rect.bottom : e.clientY,
              });
            }}
            onTouchStart={markTouch}
            onTouchEnd={markTouch}
          >
            {/*
              표의 너비를 재는 상자: 너비를 소수점 아래를 버린 정수로 둔다. data-grid 는 이 상자의 너비를 정수로 읽어
              표를 거기에 맞추는데, 실제 너비가 소수이면(화면 배율에 따라 테두리가 1px 이 아닐 때) 올림한 만큼 표가 넘쳐
              옆으로 미는 막대가 생긴다. round() 를 모르는 브라우저에서는 이 줄이 무시되어 앞서와 같다
            */}
            <div className="w-[round(down,100%,1px)]">
            {/* 열 이름을 끌어 순서를 바꾼다. 옆으로만 움직인다 */}
            <DndContext
              sensors={sensors}
              collisionDetection={closestCenter}
              modifiers={[restrictToHorizontalAxis]}
              // 열 이름을 끄는 동안 저절로 밀리는 것은 표의 옆 방향뿐이다 (화면 위쪽 가까이에서 끌어도 화면이 위로 밀려 올라가지 않게)
              autoScroll={{ canScroll: (element) => element === scrollRef.current }}
              onDragStart={() => (draggedHeadRef.current = true)}
              onDragCancel={() => (draggedHeadRef.current = false)}
              onDragEnd={moveColumn}
            >
            <DataGridTableViewport>
              <DataGridTableBase>
                <DataGridTableHead>
                  {grid.getHeaderGroups().map((group) => (
                    <DataGridTableHeadRow key={group.id} rowId={group.id}>
                      <SortableContext items={shown} strategy={horizontalListSortingStrategy}>
                        {group.headers.map((header) =>
                          header.column.id === SELECT_COLUMN ? (
                            <DataGridTableHeadRowCell header={header} key={header.id}>
                              <label className="flex h-8 cursor-pointer items-center justify-center">
                                <input
                                  type="checkbox"
                                  aria-label="모든 행 고르기"
                                  className="accent-primary size-4"
                                  checked={allChecked}
                                  onChange={(e) =>
                                    setCheckedIds(
                                      new Set(e.target.checked ? table.rows.map((r) => r.id) : []),
                                    )
                                  }
                                />
                              </label>
                            </DataGridTableHeadRowCell>
                          ) : (
                            <HeadCell
                              header={header}
                              movable={movable}
                              dragged={draggedHeadRef}
                              key={header.id}
                            >
                              {/* 누르면 그 열로 늘어놓는다: 오름차순 → 내림차순 → 적은 순서. 늘어놓지 않은 열에는 화살표를 그리지 않는다 (좁은 열에 자리가 없다) */}
                              <DataGridColumnHeader
                                title={COLUMN_HEAD[header.column.id as LedgerColumn]}
                                column={header.column}
                                className={cn(
                                  "text-muted-foreground min-w-0 gap-0.5 px-1 text-xs font-medium [&_.lucide-chevrons-up-down]:hidden",
                                  // 너비가 고정인 좁은 열: 늘어놓았을 때의 화살표까지 들어가게 여백을 없애고 화살표를 줄인다
                                  LOCKED_SIZE[header.column.id as LedgerColumn] !== undefined &&
                                    "px-0 [&_svg]:size-3",
                                )}
                              />
                            </HeadCell>
                          ),
                        )}
                      </SortableContext>
                      <DataGridTableFillHeadCell />
                    </DataGridTableHeadRow>
                  ))}
                </DataGridTableHead>
                <DataGridTableBody>
                  {grid.getRowModel().rows.map((gridRow, index, all) => {
                    const { key, row } = gridRow.original;
                    if (readOnly)
                      return (
                        row && (
                          <ReadOnlyRow
                            key={key}
                            gridRow={gridRow}
                            table={table}
                            row={row}
                            categoryOf={categoryOf}
                          />
                        )
                      );
                    // 서버의 줄과 맨 아래 빈 줄을 한 목록으로 그린다. 빈 줄이 서버에 만들어지면 같은 열쇠로
                    // 서버의 줄 쪽으로 넘어오는데, 한 목록 안에서 옮겨 가야 React 가 그 줄을 다시 만들지 않는다
                    // (다시 만들면 적고 있던 칸의 커서가 사라진다)
                    return (
                      <EditableRow
                        key={key}
                        gridRow={gridRow}
                        clientKey={key}
                        table={table}
                        row={row}
                        categories={categories}
                        loans={loans}
                        autoFocus={focusKey === key}
                        selected={selectedKey === key}
                        last={index === all.length - 1}
                        menuStyle={phone ? "bar" : "bubble"}
                        onAction={runMenu}
                        onDiscard={(k) => {
                          // 서버에 없는 줄은 화면에서만 뺀다 (맨 아래의 빈 줄 하나는 늘 남긴다)
                          setSelectedKey(null);
                          setDrafts((d) => {
                            const rest = d.filter((x) => x !== k);
                            return rest.length > 0 ? rest : [newDraftKey()];
                          });
                        }}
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
                        defaults={defaults}
                        onError={setError}
                      />
                    );
                  })}
                  {readOnly && table.rows.length === 0 && (
                    <tr>
                      <td
                        colSpan={shown.length + 1}
                        className="text-muted-foreground h-8 px-2 text-sm"
                      >
                        적은 줄이 없습니다
                      </td>
                    </tr>
                  )}
                </DataGridTableBody>
                <DataGridTableFoot>
                  <TotalRow table={liveTable} shown={shown} lead={selectable ? 1 : 0} />
                </DataGridTableFoot>
              </DataGridTableBase>
            </DataGridTableViewport>
            </DndContext>
            </div>
          </div>
        </DataGridContainer>
      </DataGrid>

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
    </Panel>
  );
}
