import { useMemo, useSyncExternalStore } from "react";
import type { QueryClient } from "@tanstack/react-query";
import {
  ledgerRowIsBlank,
  type LedgerMonthView,
  type LedgerRow,
  type LedgerRowCells,
  type LedgerTable,
} from "@famtable/shared";

/**
 * 내 가계부의 한 달은 react-query 캐시에 있다. 칸을 고칠 때마다 달 전체를 다시 받으면 느리고 입력이 끊기므로,
 * 서버가 돌려준 표·줄로 캐시를 직접 고친다 (합계도 이 캐시에서 바로 다시 계산된다).
 */
export const monthKey = (yearMonth: string) => ["ledger", "month", yearMonth];

function patchTables(
  qc: QueryClient,
  yearMonth: string,
  fn: (tables: LedgerTable[]) => LedgerTable[],
) {
  qc.setQueryData<LedgerMonthView>(monthKey(yearMonth), (prev) =>
    prev ? { ...prev, tables: fn(prev.tables) } : prev,
  );
}

/** 표를 넣거나(새 표) 바꾼다 */
export function putTable(qc: QueryClient, table: LedgerTable) {
  patchTables(qc, table.yearMonth, (tables) =>
    tables.some((t) => t.id === table.id)
      ? tables.map((t) => (t.id === table.id ? table : t))
      : [...tables, table],
  );
}

export function dropTable(qc: QueryClient, yearMonth: string, tableId: string) {
  patchTables(qc, yearMonth, (tables) => tables.filter((t) => t.id !== tableId));
}

/** 줄을 넣거나(새 줄) 바꾼다. 순서는 position 을 따른다 */
export function putRow(qc: QueryClient, yearMonth: string, row: LedgerRow) {
  patchTables(qc, yearMonth, (tables) =>
    tables.map((t) => {
      if (t.id !== row.tableId) return t;
      const rows = t.rows.some((r) => r.id === row.id)
        ? t.rows.map((r) => (r.id === row.id ? row : r))
        : [...t.rows, row];
      return { ...t, rows: rows.sort((a, b) => a.position - b.position) };
    }),
  );
}

export function dropRow(qc: QueryClient, yearMonth: string, tableId: string, rowId: string) {
  patchTables(qc, yearMonth, (tables) =>
    tables.map((t) => (t.id === tableId ? { ...t, rows: t.rows.filter((r) => r.id !== rowId) } : t)),
  );
}

/**
 * 화면에서 줄을 가리키는 열쇠 (React key).
 * 맨 아래의 빈 줄은 서버에 만들어지기 전부터 화면에 있다. 적기 시작해 서버의 id 를 받은 뒤에도 같은 열쇠를 써야
 * 입력하던 칸이 다시 그려지지 않는다 (커서가 사라지지 않는다).
 */
const aliases = new Map<string, string>();
export const rowKey = (rowId: string) => aliases.get(rowId) ?? rowId;
export const aliasRow = (rowId: string, key: string) => void aliases.set(rowId, key);

let draftCount = 0;
/** 아직 서버에 없는 빈 줄의 열쇠 */
export const newDraftKey = () => `draft-${++draftCount}`;

// ---------------------------------------------------------------------------------------------
// 적고 있는 값 (아직 서버에 저장되지 않은 것)
// ---------------------------------------------------------------------------------------------
//
// 합계는 글자를 치는 즉시 바뀌어야 한다. 저장을 기다리지 않도록, 줄마다 "지금 화면에 적혀 있는 값"을
// 여기에 올려 두고 합계를 낼 때 서버의 값 위에 덮어쓴다. 저장이 끝나 서버와 같아지면 내린다.

interface LiveRow {
  tableId: string;
  /** 서버에 있는 줄이면 그 id. 맨 아래의 빈 줄에 적고 있는 중이면 null */
  rowId: string | null;
  cells: LedgerRowCells;
}

/** 줄의 화면 열쇠 → 적고 있는 값 */
const liveRows = new Map<string, LiveRow>();
const liveListeners = new Set<() => void>();
let liveVersion = 0;

/** 줄에 적고 있는 값을 올린다. null 이면 내린다 (저장됐거나 줄이 사라졌다) */
export function setLiveRow(key: string, value: LiveRow | null) {
  if (value) liveRows.set(key, value);
  else if (!liveRows.delete(key)) return;
  liveVersion++;
  liveListeners.forEach((fn) => fn());
}

function subscribeLive(fn: () => void) {
  liveListeners.add(fn);
  return () => liveListeners.delete(fn);
}

function overlay(tables: LedgerTable[]): LedgerTable[] {
  if (liveRows.size === 0) return tables;
  const byRow = new Map<string, LedgerRowCells>();
  const drafts = new Map<string, LedgerRowCells[]>();
  for (const v of liveRows.values()) {
    if (v.rowId) byRow.set(v.rowId, v.cells);
    else if (!ledgerRowIsBlank(v.cells)) drafts.set(v.tableId, [...(drafts.get(v.tableId) ?? []), v.cells]);
  }
  return tables.map((t) => {
    const extra = drafts.get(t.id) ?? [];
    if (extra.length === 0 && !t.rows.some((r) => byRow.has(r.id))) return t;
    return {
      ...t,
      rows: [
        ...t.rows.map((r) => (byRow.has(r.id) ? { ...r, ...byRow.get(r.id)! } : r)),
        // 아직 서버에 없는 줄도 합계에는 들어간다
        ...extra.map((cells, i) => ({ id: `live-${i}`, tableId: t.id, position: 0, updatedAt: "", ...cells })),
      ],
    };
  });
}

/**
 * 합계를 내는 데 쓸 표들: 서버의 값 위에 지금 적고 있는 값을 덮어쓴 것.
 * 화면에 줄을 그리는 데는 쓰지 않는다 (아직 서버에 없는 줄이 섞여 있다).
 */
export function useLiveTables(tables: LedgerTable[]): LedgerTable[] {
  const version = useSyncExternalStore(subscribeLive, () => liveVersion);
  // version 이 바뀌면 다시 계산한다 (값 자체는 liveRows 에서 읽는다)
  return useMemo(() => overlay(tables), [tables, version]);
}
