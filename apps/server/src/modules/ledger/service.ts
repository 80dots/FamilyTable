import {
  LEDGER_COLUMNS,
  summarizeLedger,
  type CreateCategory,
  type CreateLedgerRow,
  type FamilyLedgerMember,
  type FamilyLedgerView,
  type LedgerAutocomplete,
  type LedgerCategory,
  type LedgerColumn,
  type LedgerKind,
  type LedgerMonthStatus,
  type LedgerMonthView,
  type LedgerRow,
  type LedgerRowPatch,
  type LedgerTable,
  type PatchCategory,
  type User,
  type Visibility,
} from "@famtable/shared";
import type { z } from "zod";
import type { createLedgerTableSchema, patchLedgerTableSchema } from "@famtable/shared";
import type { SQLInputValue } from "node:sqlite";
import { all, one, run, transaction } from "../../db/index.js";
import { newId } from "../../core/id.js";
import { publish } from "../../core/events.js";

/**
 * 가계부의 규칙은 모두 이 파일에 있다 (라우트와 AI 도구는 여기의 함수만 부른다).
 *
 * 가계부는 표로 적는다. 구성원은 달마다 표를 여러 개 갖고, 표에 줄을 적는다.
 *
 * 누가 무엇을 보는가:
 *  - 내 가계부: 내 표 전부
 *  - 통합 가계부: 누구의 것이든 visibility = 'family' 인 표만. 남의 비공개 표는 어떤 경로로도 내주지 않는다
 * 누가 무엇을 고치는가:
 *  - 표와 줄은 표의 주인만 고치고 지운다
 *  - 마감한 달의 표는 마감을 풀기 전에는 고칠 수 없다
 *  - 분류는 가족이 함께 쓰므로 누구나 만들고 고친다
 * 달이 바뀌면:
 *  - 지난달의 표가 새 달로 복제된다. '고정비'를 켠 줄만 내용까지 따라온다 (seedMonth)
 */

/** 규칙에 어긋난 요청. status 는 HTTP 상태 코드, message 는 그대로 사용자에게 보여 준다 */
export class LedgerError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

type CreateTableInput = z.output<typeof createLedgerTableSchema>;
type PatchTableInput = z.output<typeof patchLedgerTableSchema>;

const NOW_SQL = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";

// ---------------------------------------------------------------------------------------------
// 분류
// ---------------------------------------------------------------------------------------------

interface CategoryRow {
  id: string;
  kind: LedgerKind;
  name: string;
  sort: number;
  archived_at: string | null;
}

const CATEGORY_COLUMNS = "id, kind, name, sort, archived_at";

function rowToCategory(r: CategoryRow): LedgerCategory {
  return { id: r.id, kind: r.kind, name: r.name, sort: Number(r.sort), archived: r.archived_at !== null };
}

function getCategoryRow(id: string): CategoryRow | undefined {
  return one<CategoryRow>(`SELECT ${CATEGORY_COLUMNS} FROM ledger_categories WHERE id = ?`, id);
}

/** 처음 쓰는 가족을 위한 분류 */
const DEFAULT_CATEGORIES: [LedgerKind, string][] = [
  ["expense", "식비"],
  ["expense", "주거·통신"],
  ["expense", "생활용품"],
  ["expense", "교통·차량"],
  ["expense", "교육"],
  ["expense", "의료·건강"],
  ["expense", "보험·세금"],
  ["expense", "문화·여가"],
  ["expense", "경조사·선물"],
  ["expense", "기타 지출"],
  ["income", "급여"],
  ["income", "부수입"],
  ["income", "용돈"],
  ["income", "기타 수입"],
];

/** 분류가 하나도 없으면 기본 분류를 넣는다 (서버를 시작할 때 한 번 부른다) */
export function ensureDefaultCategories() {
  const count = Number(one<{ c: number }>("SELECT COUNT(*) AS c FROM ledger_categories")?.c ?? 0);
  if (count > 0) return;
  transaction(() => {
    DEFAULT_CATEGORIES.forEach(([kind, name], i) => {
      run("INSERT INTO ledger_categories(id, kind, name, sort) VALUES (?, ?, ?, ?)", newId(), kind, name, i);
    });
  });
}

export function listCategories(): LedgerCategory[] {
  return all<CategoryRow>(
    `SELECT ${CATEGORY_COLUMNS} FROM ledger_categories ORDER BY kind, sort, created_at`,
  ).map(rowToCategory);
}

/** 같은 종류에 같은 이름의 (숨기지 않은) 분류가 이미 있는가 */
function nameTaken(kind: LedgerKind, name: string, exceptId?: string): boolean {
  return !!one(
    "SELECT 1 FROM ledger_categories WHERE kind = ? AND name = ? COLLATE NOCASE AND archived_at IS NULL AND id <> ?",
    kind,
    name,
    exceptId ?? "",
  );
}

export function createCategory(input: CreateCategory): LedgerCategory {
  if (nameTaken(input.kind, input.name)) throw new LedgerError(409, "이미 있는 분류 이름입니다");
  const id = newId();
  const sort =
    Number(
      one<{ m: number | null }>(
        "SELECT MAX(sort) AS m FROM ledger_categories WHERE kind = ?",
        input.kind,
      )?.m ?? -1,
    ) + 1;
  run(
    "INSERT INTO ledger_categories(id, kind, name, sort) VALUES (?, ?, ?, ?)",
    id,
    input.kind,
    input.name,
    sort,
  );
  publishCategories();
  return rowToCategory(getCategoryRow(id)!);
}

export function updateCategory(id: string, patch: PatchCategory): LedgerCategory {
  const row = getCategoryRow(id);
  if (!row) throw new LedgerError(404, "분류를 찾을 수 없습니다");
  const name = patch.name ?? row.name;
  const archived = patch.archived ?? row.archived_at !== null;
  // 이름을 바꾸거나 숨긴 것을 되살릴 때 같은 이름이 생기지 않게 한다
  if (!archived && nameTaken(row.kind, name, id))
    throw new LedgerError(409, "이미 있는 분류 이름입니다");
  run(
    `UPDATE ledger_categories
        SET name = ?,
            archived_at = CASE WHEN ? = 0 THEN NULL ELSE COALESCE(archived_at, ${NOW_SQL}) END,
            updated_at = ${NOW_SQL}
      WHERE id = ?`,
    name,
    archived ? 1 : 0,
    id,
  );
  publishCategories();
  return rowToCategory(getCategoryRow(id)!);
}

/** 분류는 가족이 함께 쓴다 → 바뀌면 모두에게 알린다 (어느 달의 화면이든 분류 이름을 다시 받는다) */
function publishCategories() {
  publish({ type: "ledger.changed", yearMonth: "" });
}

// ---------------------------------------------------------------------------------------------
// 달 (정산 상태)
// ---------------------------------------------------------------------------------------------

function monthLabel(yearMonth: string): string {
  const [y, m] = yearMonth.split("-");
  return `${y}년 ${Number(m)}월`;
}

/** 서버가 있는 곳의 이번 달 "2026-11" (NAS 의 시간대를 따른다) */
export function currentYearMonth(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

function monthState(ownerId: string, yearMonth: string) {
  const row = one<{ status: LedgerMonthStatus; closed_at: string | null; seeded: number }>(
    "SELECT status, closed_at, seeded FROM ledger_months WHERE owner_id = ? AND year_month = ?",
    ownerId,
    yearMonth,
  );
  return {
    status: row?.status ?? ("open" as LedgerMonthStatus),
    closedAt: row?.closed_at ?? null,
    seeded: Number(row?.seeded ?? 0) === 1,
  };
}

function assertOpen(ownerId: string, yearMonth: string) {
  if (monthState(ownerId, yearMonth).status === "closed")
    throw new LedgerError(409, `${monthLabel(yearMonth)}은 마감한 달입니다. 마감을 풀고 고치세요`);
}

/** 그 달에 표가 생겼다고 적어 둔다: 이후로는 지난달 표를 자동으로 복제하지 않는다 */
function markSeeded(ownerId: string, yearMonth: string) {
  run(
    `INSERT INTO ledger_months(owner_id, year_month, seeded) VALUES (?, ?, 1)
     ON CONFLICT(owner_id, year_month) DO UPDATE SET seeded = 1, updated_at = ${NOW_SQL}`,
    ownerId,
    yearMonth,
  );
}

/** 그 달의 정산을 마친다 (잠근다). 통합 가계부에 마감 여부가 보이므로 모두에게 알린다 */
export function setMonthStatus(user: User, yearMonth: string, status: LedgerMonthStatus) {
  run(
    `INSERT INTO ledger_months(owner_id, year_month, status, closed_at)
       VALUES (?, ?, ?, CASE WHEN ? = 'closed' THEN ${NOW_SQL} END)
     ON CONFLICT(owner_id, year_month) DO UPDATE SET
       status = excluded.status, closed_at = excluded.closed_at, updated_at = ${NOW_SQL}`,
    user.id,
    yearMonth,
    status,
    status,
  );
  publish({ type: "ledger.changed", yearMonth });
}

// ---------------------------------------------------------------------------------------------
// 표와 줄 읽기
// ---------------------------------------------------------------------------------------------

interface TableRow {
  id: string;
  owner_id: string;
  year_month: string;
  name: string;
  visibility: Visibility;
  columns: string;
  default_kind: LedgerKind;
  sort: number;
}

interface RowRow {
  id: string;
  table_id: string;
  position: number;
  occurred_on: string | null;
  name: string;
  memo: string;
  kind: LedgerKind | null;
  category_id: string | null;
  method: string;
  amount: number | null;
  fixed: number;
  updated_at: string;
}

const TABLE_COLUMNS = "id, owner_id, year_month, name, visibility, columns, default_kind, sort";
const ROW_COLUMNS =
  "id, table_id, position, occurred_on, name, memo, kind, category_id, method, amount, fixed, updated_at";

function parseColumns(raw: string): LedgerColumn[] {
  try {
    const list: unknown = JSON.parse(raw);
    if (Array.isArray(list)) return LEDGER_COLUMNS.filter((c) => list.includes(c));
  } catch {
    /* 아래의 기본값으로 */
  }
  return ["amount"];
}

function rowToRow(r: RowRow): LedgerRow {
  return {
    id: r.id,
    tableId: r.table_id,
    position: Number(r.position),
    date: r.occurred_on,
    name: r.name,
    memo: r.memo,
    kind: r.kind,
    categoryId: r.category_id,
    method: r.method,
    amount: r.amount === null ? null : Number(r.amount),
    fixed: Number(r.fixed) === 1,
    updatedAt: r.updated_at,
  };
}

/** 표들에 줄을 붙여 돌려준다 */
function withRows(tables: TableRow[]): LedgerTable[] {
  if (tables.length === 0) return [];
  const marks = tables.map(() => "?").join(", ");
  const rows = all<RowRow>(
    `SELECT ${ROW_COLUMNS} FROM ledger_rows
      WHERE table_id IN (${marks}) AND deleted_at IS NULL ORDER BY position, created_at`,
    ...tables.map((t) => t.id),
  );
  const byTable = new Map<string, LedgerRow[]>();
  for (const r of rows) {
    const list = byTable.get(r.table_id) ?? [];
    list.push(rowToRow(r));
    byTable.set(r.table_id, list);
  }
  return tables.map((t) => ({
    id: t.id,
    ownerId: t.owner_id,
    yearMonth: t.year_month,
    name: t.name,
    visibility: t.visibility,
    columns: parseColumns(t.columns),
    defaultKind: t.default_kind,
    sort: Number(t.sort),
    rows: byTable.get(t.id) ?? [],
  }));
}

function ownTables(ownerId: string, yearMonth: string): TableRow[] {
  return all<TableRow>(
    `SELECT ${TABLE_COLUMNS} FROM ledger_tables
      WHERE owner_id = ? AND year_month = ? AND deleted_at IS NULL ORDER BY sort, created_at`,
    ownerId,
    yearMonth,
  );
}

/** 내 표를 찾는다. 남의 표는 없는 것과 똑같이 답한다 (있다는 사실도 알리지 않는다) */
function getOwnTable(user: User, id: string): TableRow {
  const row = one<TableRow>(
    `SELECT ${TABLE_COLUMNS} FROM ledger_tables WHERE id = ? AND owner_id = ? AND deleted_at IS NULL`,
    id,
    user.id,
  );
  if (!row) throw new LedgerError(404, "표를 찾을 수 없습니다");
  return row;
}

/** 내 표의 줄을 찾는다 (줄과 그 줄이 든 표) */
function getOwnRow(user: User, id: string): { row: RowRow; table: TableRow } {
  const row = one<RowRow>(
    `SELECT ${ROW_COLUMNS} FROM ledger_rows WHERE id = ? AND deleted_at IS NULL`,
    id,
  );
  if (!row) throw new LedgerError(404, "줄을 찾을 수 없습니다");
  try {
    return { row, table: getOwnTable(user, row.table_id) };
  } catch {
    throw new LedgerError(404, "줄을 찾을 수 없습니다");
  }
}

/** 표가 바뀌었음을 알린다: 가족 공개와 관련된 변경이면 모두에게, 아니면 주인에게만 */
function publishTableChange(table: TableRow, touchesFamily = table.visibility === "family") {
  publish(
    { type: "ledger.changed", yearMonth: table.year_month },
    touchesFamily ? "all" : [table.owner_id],
  );
}

// ---------------------------------------------------------------------------------------------
// 달이 바뀌면: 지난달 표 복제
// ---------------------------------------------------------------------------------------------

/** 이 달보다 앞선 달 가운데 표가 있는 가장 가까운 달 */
function previousMonthWithTables(ownerId: string, yearMonth: string): string | null {
  return (
    one<{ ym: string | null }>(
      `SELECT MAX(year_month) AS ym FROM ledger_tables
        WHERE owner_id = ? AND year_month < ? AND deleted_at IS NULL`,
      ownerId,
      yearMonth,
    )?.ym ?? null
  );
}

/** "2026-01-31" 을 다른 달의 같은 날로 옮긴다. 그 달에 없는 날이면 말일로 (2월 → 28일) */
function moveDate(date: string, yearMonth: string): string {
  const [y, m] = yearMonth.split("-").map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const day = Math.min(Number(date.slice(8, 10)), last);
  return `${yearMonth}-${String(day).padStart(2, "0")}`;
}

/**
 * 앞선 달의 표를 이 달로 복제한다: 표의 이름·열·공개 범위는 그대로, 줄은 '고정비'를 켠 것만 옮긴다.
 * 이 달에 표가 없을 때만 한다. 복제한 표의 수를 돌려준다.
 */
function seedMonth(ownerId: string, yearMonth: string): number {
  if (ownTables(ownerId, yearMonth).length > 0) return 0;
  const from = previousMonthWithTables(ownerId, yearMonth);
  if (!from) return 0;
  const sources = withRows(ownTables(ownerId, from));
  transaction(() => {
    for (const src of sources) {
      const id = newId();
      run(
        `INSERT INTO ledger_tables(id, owner_id, year_month, name, visibility, columns, default_kind, sort, copied_from)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        ownerId,
        yearMonth,
        src.name,
        src.visibility,
        JSON.stringify(src.columns),
        src.defaultKind,
        src.sort,
        src.id,
      );
      // 고정비 줄은 표에 '고정비' 열이 있을 때만 뜻이 있다 (열을 뺀 표에 남은 옛 표시는 따르지 않는다)
      const fixed = src.columns.includes("fixed") ? src.rows.filter((r) => r.fixed) : [];
      fixed.forEach((r, i) => {
        run(
          `INSERT INTO ledger_rows(id, table_id, position, occurred_on, name, memo, kind, category_id, method, amount, fixed)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
          newId(),
          id,
          i + 1,
          r.date ? moveDate(r.date, yearMonth) : null,
          r.name,
          r.memo,
          r.kind,
          r.categoryId,
          r.method,
          r.amount,
        );
      });
    }
    markSeeded(ownerId, yearMonth);
  });
  return sources.length;
}

/** 표가 없는 달에 지난달 표를 가져온다 (다음 달을 미리 준비하거나, 다 지운 뒤 다시 가져올 때) */
export function importPreviousMonth(user: User, yearMonth: string): LedgerMonthView {
  assertOpen(user.id, yearMonth);
  if (ownTables(user.id, yearMonth).length > 0)
    throw new LedgerError(409, "이미 표가 있는 달입니다");
  if (seedMonth(user.id, yearMonth) === 0)
    throw new LedgerError(404, "가져올 지난달 표가 없습니다");
  publish({ type: "ledger.changed", yearMonth });
  return getMonthView(user, yearMonth);
}

// ---------------------------------------------------------------------------------------------
// 내 가계부
// ---------------------------------------------------------------------------------------------

export function getMonthView(user: User, yearMonth: string): LedgerMonthView {
  let state = monthState(user.id, yearMonth);
  let tables = ownTables(user.id, yearMonth);
  // 달이 바뀌었다: 이번 달(이나 지나간 달)을 처음 열면 지난달 표가 따라온다.
  // 아직 오지 않은 달은 스스로 만들지 않는다 (달을 넘겨 보기만 해도 표가 생기지 않게)
  if (
    tables.length === 0 &&
    !state.seeded &&
    state.status === "open" &&
    yearMonth <= currentYearMonth() &&
    seedMonth(user.id, yearMonth) > 0
  ) {
    tables = ownTables(user.id, yearMonth);
    state = monthState(user.id, yearMonth);
  }
  return {
    yearMonth,
    status: state.status,
    closedAt: state.closedAt,
    tables: withRows(tables),
    canImportPrevious:
      tables.length === 0 &&
      state.status === "open" &&
      previousMonthWithTables(user.id, yearMonth) !== null,
  };
}

function loadTable(user: User, id: string): LedgerTable {
  return withRows([getOwnTable(user, id)])[0]!;
}

export function createTable(user: User, input: CreateTableInput): LedgerTable {
  assertOpen(user.id, input.yearMonth);
  const id = newId();
  const sort =
    Number(
      one<{ m: number | null }>(
        "SELECT MAX(sort) AS m FROM ledger_tables WHERE owner_id = ? AND year_month = ? AND deleted_at IS NULL",
        user.id,
        input.yearMonth,
      )?.m ?? -1,
    ) + 1;
  run(
    `INSERT INTO ledger_tables(id, owner_id, year_month, name, visibility, columns, default_kind, sort)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    user.id,
    input.yearMonth,
    input.name,
    input.visibility,
    JSON.stringify(input.columns),
    input.defaultKind,
    sort,
  );
  markSeeded(user.id, input.yearMonth);
  const table = getOwnTable(user, id);
  publishTableChange(table);
  return loadTable(user, id);
}

export function updateTable(user: User, id: string, patch: PatchTableInput): LedgerTable {
  const before = getOwnTable(user, id);
  assertOpen(user.id, before.year_month);
  const visibility = patch.visibility ?? before.visibility;
  run(
    `UPDATE ledger_tables
        SET name = ?, visibility = ?, columns = ?, default_kind = ?, updated_at = ${NOW_SQL}
      WHERE id = ?`,
    patch.name ?? before.name,
    visibility,
    patch.columns ? JSON.stringify(patch.columns) : before.columns,
    patch.defaultKind ?? before.default_kind,
    id,
  );
  // 공개하다가 비공개로 돌린 것도 가족의 화면에서 빠져야 하므로 모두에게 알린다
  publishTableChange(before, before.visibility === "family" || visibility === "family");
  return loadTable(user, id);
}

/** 표를 지운다. 지운 시각만 적는다 (줄은 표와 함께 보이지 않게 된다) */
export function deleteTable(user: User, id: string) {
  const before = getOwnTable(user, id);
  assertOpen(user.id, before.year_month);
  run(`UPDATE ledger_tables SET deleted_at = ${NOW_SQL}, updated_at = ${NOW_SQL} WHERE id = ?`, id);
  publishTableChange(before);
}

// ---------------------------------------------------------------------------------------------
// 줄
// ---------------------------------------------------------------------------------------------

/** 줄의 값이 이 표에 적을 수 있는 것인지 확인한다 */
function checkCells(table: TableRow, cells: LedgerRowPatch) {
  if (cells.date) {
    const d = new Date(`${cells.date}T00:00:00Z`);
    const real = !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === cells.date;
    if (!real || !cells.date.startsWith(`${table.year_month}-`))
      throw new LedgerError(400, `날짜는 ${monthLabel(table.year_month)} 안이어야 합니다`);
  }
  if (cells.categoryId && !getCategoryRow(cells.categoryId))
    throw new LedgerError(400, "분류를 찾을 수 없습니다");
}

/** 칸 이름 → DB 열 이름 */
const CELL_SQL: Record<keyof LedgerRowPatch, string> = {
  date: "occurred_on",
  name: "name",
  memo: "memo",
  kind: "kind",
  categoryId: "category_id",
  method: "method",
  amount: "amount",
  fixed: "fixed",
};

function cellValue(value: LedgerRowPatch[keyof LedgerRowPatch]): SQLInputValue {
  return typeof value === "boolean" ? (value ? 1 : 0) : (value ?? null);
}

/** 새 줄이 들어갈 자리: beforeRowId 의 바로 위, 없으면 맨 아래 */
function positionFor(tableId: string, beforeRowId: string | null | undefined): number {
  if (beforeRowId) {
    const next = one<{ position: number }>(
      "SELECT position FROM ledger_rows WHERE id = ? AND table_id = ? AND deleted_at IS NULL",
      beforeRowId,
      tableId,
    );
    if (!next) throw new LedgerError(404, "끼워 넣을 자리를 찾을 수 없습니다");
    const prev = one<{ p: number | null }>(
      "SELECT MAX(position) AS p FROM ledger_rows WHERE table_id = ? AND position < ? AND deleted_at IS NULL",
      tableId,
      next.position,
    )?.p;
    // 두 줄의 한가운데. 맨 위에 넣을 때는 첫 줄보다 1 앞
    return prev === null || prev === undefined
      ? Number(next.position) - 1
      : (Number(prev) + Number(next.position)) / 2;
  }
  const last = one<{ p: number | null }>(
    "SELECT MAX(position) AS p FROM ledger_rows WHERE table_id = ? AND deleted_at IS NULL",
    tableId,
  )?.p;
  return Number(last ?? 0) + 1;
}

export function createRow(user: User, tableId: string, input: CreateLedgerRow): LedgerRow {
  const table = getOwnTable(user, tableId);
  assertOpen(user.id, table.year_month);
  const { beforeRowId, ...cells } = input;
  checkCells(table, cells);
  const id = newId();
  const keys = Object.keys(cells) as (keyof LedgerRowPatch)[];
  run(
    `INSERT INTO ledger_rows(id, table_id, position${keys.map((k) => `, ${CELL_SQL[k]}`).join("")})
     VALUES (?, ?, ?${keys.map(() => ", ?").join("")})`,
    id,
    tableId,
    positionFor(tableId, beforeRowId),
    ...keys.map((k) => cellValue(cells[k])),
  );
  publishTableChange(table);
  return rowToRow(getOwnRow(user, id).row);
}

export function updateRow(user: User, id: string, patch: LedgerRowPatch): LedgerRow {
  const { table } = getOwnRow(user, id);
  assertOpen(user.id, table.year_month);
  checkCells(table, patch);
  const keys = Object.keys(patch) as (keyof LedgerRowPatch)[];
  if (keys.length > 0) {
    run(
      `UPDATE ledger_rows SET ${keys.map((k) => `${CELL_SQL[k]} = ?`).join(", ")}, updated_at = ${NOW_SQL} WHERE id = ?`,
      ...keys.map((k) => cellValue(patch[k])),
      id,
    );
    publishTableChange(table);
  }
  return rowToRow(getOwnRow(user, id).row);
}

/** 지운 시각만 적는다 (나중에 오프라인 클라이언트와 맞출 때 "지워졌다"를 전할 수 있게) */
export function deleteRow(user: User, id: string) {
  const { table } = getOwnRow(user, id);
  assertOpen(user.id, table.year_month);
  run(`UPDATE ledger_rows SET deleted_at = ${NOW_SQL}, updated_at = ${NOW_SQL} WHERE id = ?`, id);
  publishTableChange(table);
}

/** 한 칸의 자동 완성에 내주는 값의 수 */
const AUTOCOMPLETE_MAX = 500;

/**
 * 이름·내용 칸의 자동 완성에 쓸 값: 내 모든 표(다른 표, 지난 달들)에 적어 둔 것.
 * 자주 적은 것부터, 같으면 최근에 적은 것부터. 남의 표의 값은 넣지 않는다 (공개한 표라도)
 */
export function getAutocomplete(user: User): LedgerAutocomplete {
  const values = (column: "name" | "memo") =>
    all<{ v: string }>(
      `SELECT r.${column} AS v
         FROM ledger_rows r JOIN ledger_tables t ON t.id = r.table_id
        WHERE t.owner_id = ? AND t.deleted_at IS NULL AND r.deleted_at IS NULL AND r.${column} <> ''
        GROUP BY r.${column}
        ORDER BY COUNT(*) DESC, MAX(r.updated_at) DESC
        LIMIT ${AUTOCOMPLETE_MAX}`,
      user.id,
    ).map((r) => r.v);
  return { name: values("name"), memo: values("memo") };
}

/** 말로 적기가 쓴다: 내 표의 달과 열을 알려 준다 (남의 표면 404) */
export function getOwnTableInfo(user: User, id: string): { yearMonth: string; columns: LedgerColumn[] } {
  const t = getOwnTable(user, id);
  return { yearMonth: t.year_month, columns: parseColumns(t.columns) };
}

// ---------------------------------------------------------------------------------------------
// 통합 가계부
// ---------------------------------------------------------------------------------------------

/** 한 달의 통합 가계부. 로그인한 구성원이면 누구에게나 같은 내용이다 */
export function getFamilyView(yearMonth: string): FamilyLedgerView {
  const tables = withRows(
    all<TableRow>(
      `SELECT ${TABLE_COLUMNS} FROM ledger_tables
        WHERE year_month = ? AND visibility = 'family' AND deleted_at IS NULL
        ORDER BY owner_id, sort, created_at`,
      yearMonth,
    ),
  );

  // 지금 활동하는 구성원과, 비활성이더라도 이 달에 공개한 표를 남긴 구성원
  const users = all<{ id: string; name: string; status: string }>(
    "SELECT id, name, status FROM users ORDER BY created_at",
  );
  const members: FamilyLedgerMember[] = [];
  const ordered: LedgerTable[] = [];
  for (const u of users) {
    const own = tables.filter((t) => t.ownerId === u.id);
    if (u.status !== "active" && own.length === 0) continue;
    ordered.push(...own);
    const { totals } = summarizeLedger(own);
    members.push({
      userId: u.id,
      name: u.name,
      status: monthState(u.id, yearMonth).status,
      income: totals.income,
      expense: totals.expense,
    });
  }
  // 표는 구성원 순서(가입한 순서)대로 놓는다
  return { yearMonth, tables: ordered, ...summarizeLedger(ordered), members };
}
