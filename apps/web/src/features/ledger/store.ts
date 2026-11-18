import type { QueryClient } from "@tanstack/react-query";
import type { LedgerMonthView, LedgerRow, LedgerTable } from "@famtable/shared";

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
