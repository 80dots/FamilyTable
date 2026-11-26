import {
  LEDGER_COLUMNS,
  LEDGER_LOAN_CATEGORY_NAME,
  LEDGER_METHODS_MAX,
  ledgerRowKind,
  LEDGER_TREND_MONTHS_MAX,
  summarizeLedger,
  type CreateCategory,
  type CreateLedgerRow,
  type FamilyLedgerMember,
  type FamilyLedgerView,
  type LedgerAutocomplete,
  type LedgerCategory,
  type LedgerFillResult,
  type LedgerImportResult,
  type LedgerImportRow,
  type LedgerNameDefault,
  type LedgerColumn,
  type LedgerKind,
  type LedgerMethod,
  type LedgerMonthView,
  type LedgerResetItem,
  type LedgerResetResult,
  type LedgerResetScope,
  type LedgerRow,
  type LedgerRowPatch,
  type LedgerSystemCategory,
  type LedgerTable,
  type LedgerTrend,
  type PatchCategory,
  type User,
  type Visibility,
} from "@famtable/shared";
import type { z } from "zod";
import type {
  createLedgerTableSchema,
  ledgerImportSchema,
  patchLedgerTableSchema,
} from "@famtable/shared";
import type { SQLInputValue } from "node:sqlite";
import { all, one, run, transaction } from "../../db/index.js";
import { newId } from "../../core/id.js";
import { publish } from "../../core/events.js";
import { sendToFamilyRoom } from "../chat/service.js";
import { ruleIcon } from "./iconRules.js";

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
 *  - 달은 잠기지 않는다 (월 마감은 없앴다). 정산을 마쳤으면 가족에게 알림을 보낸다 (settleMonth)
 *  - 분류는 가족이 함께 쓰므로 누구나 만들고 고친다
 * 달이 바뀌면:
 *  - 지난달의 표 가운데 고정비 줄이 있는 표가 새 달로 복제된다. '고정비'를 켠 줄만 내용까지 따라온다 (seedMonth)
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
type ImportInput = z.output<typeof ledgerImportSchema>;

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
  color: string | null;
  system_key: LedgerSystemCategory | null;
}

const CATEGORY_COLUMNS = "id, kind, name, sort, archived_at, color, system_key";

function rowToCategory(r: CategoryRow): LedgerCategory {
  return {
    id: r.id,
    kind: r.kind,
    name: r.name,
    sort: Number(r.sort),
    archived: r.archived_at !== null,
    color: r.color,
    system: r.system_key,
  };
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

/** 분류가 하나도 없으면 기본 분류를 넣는다 (서버를 시작할 때 한 번 부른다). 고정 분류는 늘 있게 한다 */
export function ensureDefaultCategories() {
  const count = Number(one<{ c: number }>("SELECT COUNT(*) AS c FROM ledger_categories")?.c ?? 0);
  transaction(() => {
    if (count === 0)
      DEFAULT_CATEGORIES.forEach(([kind, name], i) => {
        run("INSERT INTO ledger_categories(id, kind, name, sort) VALUES (?, ?, ?, ?)", newId(), kind, name, i);
      });
    ensureSystemCategories();
  });
}

/**
 * 고정 분류 '원리금'(지출)이 없으면 만든다 (2026-11-26, 사용자가 정함: 원리금은 삭제할 수 없는 고정값이다).
 * 가족이 이미 같은 이름의 지출 분류를 만들어 쓰고 있었으면 그것을 고정 분류로 삼는다 (적어 둔 줄이 그대로 이어진다).
 * 기본 분류는 분류가 하나도 없을 때만 넣으므로, 이것은 따로 늘 확인한다 (전부터 쓰던 가족에게도 생기게)
 */
function ensureSystemCategories() {
  if (one("SELECT 1 FROM ledger_categories WHERE system_key = 'loan'")) return;
  const same = one<{ id: string }>(
    "SELECT id FROM ledger_categories WHERE kind = 'expense' AND name = ? COLLATE NOCASE ORDER BY archived_at IS NOT NULL, sort LIMIT 1",
    LEDGER_LOAN_CATEGORY_NAME,
  );
  if (same) {
    run(
      "UPDATE ledger_categories SET system_key = 'loan', archived_at = NULL, name = ? WHERE id = ?",
      LEDGER_LOAN_CATEGORY_NAME,
      same.id,
    );
    return;
  }
  const sort =
    Number(
      one<{ m: number | null }>("SELECT MAX(sort) AS m FROM ledger_categories WHERE kind = 'expense'")?.m ?? -1,
    ) + 1;
  run(
    "INSERT INTO ledger_categories(id, kind, name, sort, system_key) VALUES (?, 'expense', ?, ?, 'loan')",
    newId(),
    LEDGER_LOAN_CATEGORY_NAME,
    sort,
  );
}

/** 결제수단의 처음 목록 (마이그레이션 21 이 넣는 것과 같다) */
const DEFAULT_METHODS: [string, string][] = [
  ["method-cash", "현금"],
  ["method-credit", "신용카드"],
  ["method-debit", "체크카드"],
  ["method-transfer", "계좌이체"],
];

/**
 * 가계부를 초기화한다 (2026-11-26, 사용자가 정함). 되돌릴 수 없다: 실제로 지운다.
 * 범위:
 *  - mine: 내 것만. 남의 것과 분류 · 결제수단은 건드리지 않는다
 *  - all (관리자만): 모든 구성원의 것
 * 지울 항목은 고른다 (같은 날 사용자가 정함: 어떤 항목을 초기화할지 고른다):
 *  - tables: 표와 줄(모든 달), 달의 기록(정산 완료 알림을 보낸 때 등)
 *  - loans: 대출 (납입 · 중도상환 내역째) · assets: 자산
 *  - settings (all 에서만): 분류와 결제수단을 처음 목록으로 되돌린다. 표를 남기면 줄에 고른 분류는 비워진다
 * 대출을 남기고 표를 지우면, 지운 줄에서 온 납입 내역은 대출에서 빠진다 (줄을 읽어 오는 것이라).
 * 가족 대화방에 남은 정산 완료 알림의 글은 채팅의 것이라 그대로 둔다
 */
export function resetLedger(user: User, scope: LedgerResetScope, items: LedgerResetItem[]): LedgerResetResult {
  if (scope === "all" && user.role !== "admin")
    throw new LedgerError(403, "가족 전체의 가계부는 관리자만 초기화할 수 있습니다");
  // 자산은 관리자에게만 보인다 (2026-11-26, 사용자가 정함)
  if (items.includes("assets") && user.role !== "admin") throw new LedgerError(403, "자산은 관리자만 초기화할 수 있습니다");
  if (scope === "mine" && items.includes("settings"))
    throw new LedgerError(400, "분류와 결제수단은 가족 전체 초기화에서만 되돌릴 수 있습니다");
  const mine = scope === "mine";
  // 범위에 맞는 조건 (내 것만이면 주인으로 거른다)
  const owner = mine ? " WHERE owner_id = ?" : "";
  const ownerArgs = mine ? [user.id] : [];
  const count = (table: string) =>
    Number(
      one<{ c: number }>(
        `SELECT COUNT(*) AS c FROM ${table} WHERE deleted_at IS NULL${mine ? " AND owner_id = ?" : ""}`,
        ...ownerArgs,
      )?.c ?? 0,
    );
  const result: LedgerResetResult = { scope, items: [...new Set(items)], tables: 0, loans: 0, assets: 0 };
  transaction(() => {
    if (items.includes("tables")) {
      result.tables = count("ledger_tables");
      run(`DELETE FROM ledger_rows WHERE table_id IN (SELECT id FROM ledger_tables${owner})`, ...ownerArgs);
      run(`DELETE FROM ledger_tables${owner}`, ...ownerArgs);
      run(`DELETE FROM ledger_months${owner}`, ...ownerArgs);
    }
    if (items.includes("loans")) {
      result.loans = count("ledger_loans");
      run(`DELETE FROM ledger_loans${owner}`, ...ownerArgs);
    }
    if (items.includes("assets")) {
      result.assets = count("ledger_assets");
      run(`DELETE FROM ledger_assets${owner}`, ...ownerArgs);
    }
    if (!items.includes("settings")) return;
    // 남겨 둔 줄이 지울 분류를 가리키지 않게 한다 (분류는 비워진다)
    run("UPDATE ledger_rows SET category_id = NULL WHERE category_id IS NOT NULL");
    run("DELETE FROM ledger_categories");
    DEFAULT_CATEGORIES.forEach(([kind, name], i) => {
      run("INSERT INTO ledger_categories(id, kind, name, sort) VALUES (?, ?, ?, ?)", newId(), kind, name, i);
    });
    ensureSystemCategories();
    run("DELETE FROM ledger_methods");
    DEFAULT_METHODS.forEach(([id, name], i) => {
      run("INSERT INTO ledger_methods(id, name, sort) VALUES (?, ?, ?)", id, name, i);
    });
  });
  // 공개한 표가 사라졌을 수 있다: 모두의 화면이 다시 받는다
  publish({ type: "ledger.changed", yearMonth: currentYearMonth() });
  return result;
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
  // 고정 분류(원리금)는 이름을 바꾸거나 숨길 수 없다. 색은 정할 수 있다
  if (row.system_key && (name !== row.name || archived))
    throw new LedgerError(400, `'${row.name}'은 고정 분류라 이름을 바꾸거나 숨길 수 없습니다`);
  // 이름을 바꾸거나 숨긴 것을 되살릴 때 같은 이름이 생기지 않게 한다
  if (!archived && nameTaken(row.kind, name, id))
    throw new LedgerError(409, "이미 있는 분류 이름입니다");
  run(
    `UPDATE ledger_categories
        SET name = ?,
            archived_at = CASE WHEN ? = 0 THEN NULL ELSE COALESCE(archived_at, ${NOW_SQL}) END,
            color = ?,
            updated_at = ${NOW_SQL}
      WHERE id = ?`,
    name,
    archived ? 1 : 0,
    // 색은 보낸 때만 바꾼다 (null 을 보내면 지운다)
    patch.color === undefined ? row.color : patch.color,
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
  const row = one<{ settled_at: string | null; seeded: number }>(
    "SELECT settled_at, seeded FROM ledger_months WHERE owner_id = ? AND year_month = ?",
    ownerId,
    yearMonth,
  );
  return {
    settledAt: row?.settled_at ?? null,
    seeded: Number(row?.seeded ?? 0) === 1,
  };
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

const wonText = (n: number) => `${n < 0 ? "-" : ""}${String(Math.abs(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ",")}원`;

/**
 * 그 달의 정산 완료 알림을 가족에게 보낸다 (2026-11-25, 사용자가 정함: 월 마감을 없애고 이 알림을 둔다).
 * 달을 잠그지 않는다. 몇 번이고 다시 보낼 수 있다.
 *  - 가족 대화방에 보낸 사람의 말로 적는다 (읽지 않은 수에 잡히고, 앱을 닫아 둔 사람은 다음에 열 때 본다)
 *  - 열어 둔 화면에는 바로 알림이 뜬다 (ledger.settled)
 *  - 통합 가계부에 "정산 완료"로 보인다 (ledger_months.settled_at)
 * 알림에 적는 금액은 가족에게 공개한 표의 합뿐이다 (비공개 표의 금액은 어디에도 나가지 않는다)
 */
export function settleMonth(user: User, yearMonth: string): LedgerMonthView {
  const tables = ownTables(user.id, yearMonth);
  if (tables.length === 0) throw new LedgerError(409, "표가 없는 달입니다");
  const shared = tables.filter((t) => t.visibility === "family");
  let text = `${monthLabel(yearMonth)} 가계부 정산을 마쳤습니다.`;
  if (shared.length > 0) {
    const { totals } = summarizeLedger(withRows(shared));
    text += `\n가족 공개 표: 수입 ${wonText(totals.income)} · 지출 ${wonText(totals.expense)} · 남은 돈 ${wonText(totals.balance)}`;
  }
  sendToFamilyRoom(user, text);
  run(
    `INSERT INTO ledger_months(owner_id, year_month, settled_at) VALUES (?, ?, ${NOW_SQL})
     ON CONFLICT(owner_id, year_month) DO UPDATE SET settled_at = excluded.settled_at, updated_at = ${NOW_SQL}`,
    user.id,
    yearMonth,
  );
  publish({ type: "ledger.settled", userId: user.id, name: user.name, yearMonth });
  // 통합 가계부의 "정산 완료" 표시가 바뀐다
  publish({ type: "ledger.changed", yearMonth });
  return getMonthView(user, yearMonth);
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
  /** 태블릿·PC 와 휴대폰에서 보일 열 (JSON). null 이면 columns 를 그대로 따른다 */
  columns_wide: string | null;
  columns_mobile: string | null;
  /** 열을 놓는 순서 (JSON). null 이면 정해진 순서 */
  column_order: string | null;
  default_kind: LedgerKind;
  /** AI 가 고른 이모지. 아직 없으면 null */
  icon: string | null;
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

const TABLE_COLUMNS =
  "id, owner_id, year_month, name, visibility, columns, columns_wide, columns_mobile, column_order, default_kind, icon, sort";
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

/** 열을 놓는 순서: 적어 둔 것(겹친 것은 빼고)에 빠진 열을 붙여 여덟 열이 모두 들어 있게 한다 */
function parseOrder(raw: string | null): LedgerColumn[] {
  if (raw === null) return [...LEDGER_COLUMNS];
  try {
    const list: unknown = JSON.parse(raw);
    if (Array.isArray(list)) {
      const order = LEDGER_COLUMNS.filter((c) => list.includes(c)).sort(
        (a, b) => list.indexOf(a) - list.indexOf(b),
      );
      return [...order, ...LEDGER_COLUMNS.filter((c) => !order.includes(c))];
    }
  } catch {
    /* 아래의 정해진 순서로 */
  }
  return [...LEDGER_COLUMNS];
}

/** 한 화면에서 보일 열: 적어 둔 것이 없으면 표의 열 모두, 있으면 그 가운데 표의 열인 것 (금액은 늘 보인다) */
function shownColumns(raw: string | null, columns: LedgerColumn[]): LedgerColumn[] {
  if (raw === null) return columns;
  const picked = parseColumns(raw);
  return columns.filter((c) => c === "amount" || picked.includes(c));
}

/**
 * 표의 열과 화면별로 보일 열을 저장할 모양으로 맞춘다.
 * 화면별 열을 주면 표의 열은 둘을 합친 것이다 (어느 화면에서든 보이는 열이 그 표가 쓰는 열이다).
 * 화면별 열이 표의 열과 같으면 따로 적지 않는다 (null: 표의 열을 그대로 따른다)
 */
function deviceColumns(
  columns: LedgerColumn[],
  wide: LedgerColumn[] | undefined,
  mobile: LedgerColumn[] | undefined,
): { columns: string; wide: string | null; mobile: string | null } {
  if (!wide && !mobile) return { columns: JSON.stringify(columns), wide: null, mobile: null };
  const w = wide ?? columns;
  const m = mobile ?? columns;
  const union = LEDGER_COLUMNS.filter((c) => w.includes(c) || m.includes(c));
  const store = (list: LedgerColumn[]) => (list.length === union.length ? null : JSON.stringify(list));
  return { columns: JSON.stringify(union), wide: store(w), mobile: store(m) };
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
  return tables.map((t) => {
    const columns = parseColumns(t.columns);
    return {
      id: t.id,
      ownerId: t.owner_id,
      yearMonth: t.year_month,
      name: t.name,
      visibility: t.visibility,
      columns,
      wideColumns: shownColumns(t.columns_wide, columns),
      mobileColumns: shownColumns(t.columns_mobile, columns),
      columnOrder: parseOrder(t.column_order),
      defaultKind: t.default_kind,
      // AI 가 아직 고르지 않았으면 이름에 든 말로 정한 것 (저장하지 않는다)
      icon: t.icon ?? ruleIcon(t.name),
      sort: Number(t.sort),
      rows: byTable.get(t.id) ?? [],
    };
  });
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

/** 그 표에서 새 달로 따라갈 줄: '고정비'를 켠 줄. 표에 '고정비' 열이 있을 때만 뜻이 있다 (열을 뺀 표에 남은 옛 표시는 따르지 않는다) */
const fixedRows = (table: LedgerTable) =>
  table.columns.includes("fixed") ? table.rows.filter((r) => r.fixed) : [];

/**
 * 앞선 달의 표를 이 달로 복제한다: 표의 이름·열·공개 범위는 그대로, 줄은 '고정비'를 켠 것만 옮긴다.
 * 이 달에 표가 없을 때만 한다. 복제한 표의 수를 돌려준다.
 *
 * 따라오는 표 (2026-11-26, 사용자가 정함): 고정비 줄이 있는 표뿐이다. 고정비 줄이 없는 표는 그 달에만 있다
 * (앞서는 모든 표가 따라왔다. 표마다 켜는 "모든 달에 표 자동 생성" 옵션을 두었다가 같은 날 없앴다).
 * everything 을 주면 가리지 않고 모두 복제한다 (구성원이 "지난달 표 가져오기"를 눌렀을 때).
 * 따라올 표가 하나도 없으면 아무것도 하지 않는다 (달을 복제했다고 적지도 않는다: 나중에 앞선 달에 고정비 줄을 적으면 그때 따라온다)
 */
function seedMonth(ownerId: string, yearMonth: string, everything = false): number {
  if (ownTables(ownerId, yearMonth).length > 0) return 0;
  const from = previousMonthWithTables(ownerId, yearMonth);
  if (!from) return 0;
  const raws = ownTables(ownerId, from);
  const sources = withRows(raws).filter(
    (table) => everything || fixedRows(table).length > 0,
  );
  if (sources.length === 0) return 0;
  transaction(() => {
    for (const src of sources) {
      const id = newId();
      const raw = raws.find((r) => r.id === src.id)!;
      run(
        `INSERT INTO ledger_tables(id, owner_id, year_month, name, visibility, columns, columns_wide, columns_mobile, column_order, default_kind, icon, sort, copied_from)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        ownerId,
        yearMonth,
        src.name,
        src.visibility,
        JSON.stringify(src.columns),
        raw.columns_wide,
        raw.columns_mobile,
        raw.column_order,
        src.defaultKind,
        raw.icon,
        src.sort,
        src.id,
      );
      fixedRows(src).forEach((r, i) => {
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
  if (ownTables(user.id, yearMonth).length > 0)
    throw new LedgerError(409, "이미 표가 있는 달입니다");
  // 구성원이 스스로 누른 것이다: 지난달의 표를 가리지 않고 모두 가져온다
  if (seedMonth(user.id, yearMonth, true) === 0)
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
    yearMonth <= currentYearMonth() &&
    seedMonth(user.id, yearMonth) > 0
  ) {
    tables = ownTables(user.id, yearMonth);
    state = monthState(user.id, yearMonth);
  }
  return {
    yearMonth,
    settledAt: state.settledAt,
    tables: withRows(tables),
    canImportPrevious: tables.length === 0 && previousMonthWithTables(user.id, yearMonth) !== null,
  };
}

function loadTable(user: User, id: string): LedgerTable {
  return withRows([getOwnTable(user, id)])[0]!;
}

export function createTable(user: User, input: CreateTableInput): LedgerTable {
  const id = newId();
  const sort =
    Number(
      one<{ m: number | null }>(
        "SELECT MAX(sort) AS m FROM ledger_tables WHERE owner_id = ? AND year_month = ? AND deleted_at IS NULL",
        user.id,
        input.yearMonth,
      )?.m ?? -1,
    ) + 1;
  const shown = deviceColumns(input.columns, input.wideColumns, input.mobileColumns);
  run(
    `INSERT INTO ledger_tables(id, owner_id, year_month, name, visibility, columns, columns_wide, columns_mobile, default_kind, sort)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    user.id,
    input.yearMonth,
    input.name,
    input.visibility,
    shown.columns,
    shown.wide,
    shown.mobile,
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
  const visibility = patch.visibility ?? before.visibility;
  // 열: 화면별 열을 주면 그것대로 (주지 않은 쪽은 지금 것), 표의 열만 주면 어느 화면에서나 그 열이 보인다
  const had = parseColumns(before.columns);
  const shown =
    patch.wideColumns || patch.mobileColumns
      ? deviceColumns(
          patch.columns ?? had,
          patch.wideColumns ?? shownColumns(before.columns_wide, had),
          patch.mobileColumns ?? shownColumns(before.columns_mobile, had),
        )
      : patch.columns
        ? deviceColumns(patch.columns, undefined, undefined)
        : { columns: before.columns, wide: before.columns_wide, mobile: before.columns_mobile };
  const name = patch.name ?? before.name;
  run(
    `UPDATE ledger_tables
        SET name = ?, visibility = ?, columns = ?, columns_wide = ?, columns_mobile = ?, column_order = ?,
            default_kind = ?, icon = ?, updated_at = ${NOW_SQL}
      WHERE id = ?`,
    name,
    visibility,
    shown.columns,
    shown.wide,
    shown.mobile,
    patch.columnOrder ? JSON.stringify(patch.columnOrder) : before.column_order,
    patch.defaultKind ?? before.default_kind,
    // 이름이 바뀌면 아이콘을 다시 고른다
    name === before.name ? before.icon : null,
    id,
  );
  // 공개하다가 비공개로 돌린 것도 가족의 화면에서 빠져야 하므로 모두에게 알린다
  publishTableChange(before, before.visibility === "family" || visibility === "family");
  return loadTable(user, id);
}

/** 표를 지운다. 지운 시각만 적는다 (줄은 표와 함께 보이지 않게 된다) */
export function deleteTable(user: User, id: string) {
  const before = getOwnTable(user, id);
  run(`UPDATE ledger_tables SET deleted_at = ${NOW_SQL}, updated_at = ${NOW_SQL} WHERE id = ?`, id);
  publishTableChange(before);
}

/**
 * 표 병합 (2026-11-26, 사용자가 정함): 한 표(source)의 줄을 다른 표(target)의 끝에 붙인다. 내 표끼리, 같은 달끼리만.
 *  - 줄은 가려진 열의 값까지 모두 옮긴다 (열을 보이지 않는다고 값을 버리지 않는다)
 *  - 줄의 종류(수입 · 지출)는 그대로다: 두 표의 기본 구분이 달라 섞이게 되면 받는 표에 '구분' 열을 켜고 줄마다 적는다
 *    (그러지 않으면 수입이던 줄이 지출 표로 가서 지출로 세어진다)
 *  - deleteSource 를 켜면 줄을 내준 표를 지운다. 끄면 그 표는 그대로 남는다 (줄이 두 표에 다 있다)
 */
export function mergeTables(
  user: User,
  targetId: string,
  sourceId: string,
  deleteSource: boolean,
): LedgerMonthView {
  if (targetId === sourceId) throw new LedgerError(400, "같은 표끼리는 병합할 수 없습니다");
  const targetRaw = getOwnTable(user, targetId);
  const sourceRaw = getOwnTable(user, sourceId);
  if (targetRaw.year_month !== sourceRaw.year_month)
    throw new LedgerError(400, "같은 달의 표끼리만 병합할 수 있습니다");
  const [target, source] = withRows([targetRaw, sourceRaw]) as [LedgerTable, LedgerTable];
  const sourceHasKind = source.columns.includes("kind");
  const moved = source.rows.map((row) => ({ row, kind: ledgerRowKind(source, row) }));
  // 받는 표에 '구분' 열이 없는데 종류가 다른 줄이 들어온다 → 열을 켠다
  const turnOnKind =
    !target.columns.includes("kind") && moved.some((m) => m.kind !== target.defaultKind);
  const hasKind = target.columns.includes("kind") || turnOnKind;
  transaction(() => {
    if (turnOnKind) {
      // 열이 없던 동안 받는 표의 줄은 모두 기본 구분이었다: 줄에 남아 있던 옛 값이 되살아나지 않게 지운다
      run("UPDATE ledger_rows SET kind = NULL WHERE table_id = ? AND deleted_at IS NULL", target.id);
      const add = (columns: LedgerColumn[]) =>
        LEDGER_COLUMNS.filter((c) => c === "kind" || columns.includes(c));
      const shown = deviceColumns(add(target.columns), add(target.wideColumns), add(target.mobileColumns));
      run(
        "UPDATE ledger_tables SET columns = ?, columns_wide = ?, columns_mobile = ? WHERE id = ?",
        shown.columns,
        shown.wide,
        shown.mobile,
        target.id,
      );
    }
    let position = Number(
      one<{ p: number | null }>(
        "SELECT MAX(position) AS p FROM ledger_rows WHERE table_id = ? AND deleted_at IS NULL",
        target.id,
      )?.p ?? 0,
    );
    for (const { row, kind } of moved) {
      position += 1;
      run(
        `INSERT INTO ledger_rows(id, table_id, position, occurred_on, name, memo, kind, category_id, method, amount, fixed)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        newId(),
        target.id,
        position,
        row.date,
        row.name,
        row.memo,
        // 받는 표의 기본 구분과 다르면 적어 둔다. 같으면 내준 표에서 고른 것만 따른다 (고르지 않은 줄은 그대로 비워 둔다)
        !hasKind ? null : kind !== target.defaultKind ? kind : sourceHasKind ? row.kind : null,
        row.categoryId,
        row.method,
        row.amount,
        row.fixed ? 1 : 0,
      );
    }
    run(`UPDATE ledger_tables SET updated_at = ${NOW_SQL} WHERE id = ?`, target.id);
    if (deleteSource)
      run(
        `UPDATE ledger_tables SET deleted_at = ${NOW_SQL}, updated_at = ${NOW_SQL} WHERE id = ?`,
        source.id,
      );
  });
  publishTableChange(targetRaw, targetRaw.visibility === "family" || sourceRaw.visibility === "family");
  return getMonthView(user, targetRaw.year_month);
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
  // 결제수단: 설정에 등록한 것이 앞에, 그 뒤에 내가 적었던 것 (등록한 것과 같은 것은 뺀다)
  const presets = listMethods().map((m) => m.name);
  const known = new Set(presets.map((p) => p.toLowerCase()));
  const used = all<{ v: string }>(
    `SELECT r.method AS v
       FROM ledger_rows r JOIN ledger_tables t ON t.id = r.table_id
      WHERE t.owner_id = ? AND t.deleted_at IS NULL AND r.deleted_at IS NULL AND r.method <> ''
      GROUP BY r.method
      ORDER BY COUNT(*) DESC, MAX(r.updated_at) DESC
      LIMIT 100`,
    user.id,
  )
    .map((r) => r.v)
    .filter((v) => !known.has(v.toLowerCase()));
  return {
    name: values("name"),
    memo: values("memo"),
    method: [...presets, ...used],
    defaults: nameDefaults(user),
  };
}

// ---------------------------------------------------------------------------------------------
// 결제수단 프리셋 (가족이 함께 쓴다)
// ---------------------------------------------------------------------------------------------

export function listMethods(): LedgerMethod[] {
  return all<LedgerMethod>(
    "SELECT id, name FROM ledger_methods WHERE deleted_at IS NULL ORDER BY sort, created_at",
  );
}

export function createMethod(name: string): LedgerMethod {
  const had = listMethods();
  if (had.some((m) => m.name.toLowerCase() === name.toLowerCase()))
    throw new LedgerError(409, "이미 있는 결제수단입니다");
  if (had.length >= LEDGER_METHODS_MAX)
    throw new LedgerError(400, `결제수단은 ${LEDGER_METHODS_MAX}개까지 등록할 수 있습니다`);
  const id = newId();
  const sort =
    Number(one<{ m: number | null }>("SELECT MAX(sort) AS m FROM ledger_methods")?.m ?? -1) + 1;
  run("INSERT INTO ledger_methods(id, name, sort) VALUES (?, ?, ?)", id, name, sort);
  publishCategories();
  return { id, name };
}

/** 프리셋에서 뺀다. 그 결제수단으로 적어 둔 줄은 그대로다 (줄에는 글로 적혀 있다) */
export function deleteMethod(id: string) {
  const had = one<{ id: string }>("SELECT id FROM ledger_methods WHERE id = ? AND deleted_at IS NULL", id);
  if (!had) throw new LedgerError(404, "결제수단을 찾을 수 없습니다");
  run(`UPDATE ledger_methods SET deleted_at = ${NOW_SQL} WHERE id = ?`, id);
  publishCategories();
}

/** 이름별 기본값을 찾느라 살펴보는 줄의 수 (최근 것부터) 와 내주는 이름의 수 */
const DEFAULTS_SCAN_MAX = 20_000;
const DEFAULTS_MAX = 1500;

/**
 * 이름마다, 전에 그 이름으로 적었을 때의 구분과 분류. 여러 가지로 적었으면 가장 최근 것이다
 * (달이 늦은 것, 날짜가 늦은 것, 나중에 고친 것 순서).
 * 분류를 고른 줄이 있으면 그 줄의 것을, 없으면 구분을 고른 줄의 것을 쓴다. 둘 다 없는 이름은 내주지 않는다.
 * 대소문자는 가리지 않는다. 남의 표는 보지 않는다
 */
function nameDefaults(user: User): LedgerNameDefault[] {
  const rows = all<{
    name: string;
    kind: LedgerKind | null;
    category_id: string | null;
    columns: string;
    default_kind: LedgerKind;
  }>(
    `SELECT r.name AS name, r.kind AS kind, r.category_id AS category_id,
            t.columns AS columns, t.default_kind AS default_kind
       FROM ledger_rows r JOIN ledger_tables t ON t.id = r.table_id
      WHERE t.owner_id = ? AND t.deleted_at IS NULL AND r.deleted_at IS NULL AND r.name <> ''
        AND (r.category_id IS NOT NULL OR r.kind IS NOT NULL)
      ORDER BY t.year_month DESC, COALESCE(r.occurred_on, '') DESC, r.updated_at DESC
      LIMIT ${DEFAULTS_SCAN_MAX}`,
    user.id,
  );
  const columnsOf = new Map<string, LedgerColumn[]>();
  const found = new Map<string, LedgerNameDefault>();
  for (const r of rows) {
    let columns = columnsOf.get(r.columns);
    if (!columns) columnsOf.set(r.columns, (columns = parseColumns(r.columns)));
    // 표에서 뺀 열에 남아 있는 옛 값은 따르지 않는다
    const kind = columns.includes("kind") ? r.kind : null;
    const categoryId = columns.includes("category") ? r.category_id : null;
    if (kind === null && categoryId === null) continue;
    const key = r.name.toLowerCase();
    const had = found.get(key);
    // 최근 것부터 온다: 이미 분류까지 아는 이름은 그대로 둔다. 구분만 알던 이름은 분류를 고른 줄을 만나면 바꾼다
    if (had && (had.categoryId !== null || categoryId === null)) continue;
    if (!had && found.size >= DEFAULTS_MAX) continue;
    found.set(key, { name: r.name, kind: kind ?? r.default_kind, categoryId });
  }
  return [...found.values()];
}

// ---------------------------------------------------------------------------------------------
// 한꺼번에 만들기와 채우기 (Excel 에서 가져오기, AI 가 구분·분류 채우기)
// ---------------------------------------------------------------------------------------------

/** 한 번의 가져오기에서 새로 만드는 분류의 수 */
const IMPORT_NEW_CATEGORIES_MAX = 40;

/**
 * 분류를 이름으로 잇는다 (transaction 안에서 쓴다): 같은 종류에 같은 이름의 분류가 있으면 그것을,
 * 없으면 create 일 때 새로 만든다 (아니면 null). 숨긴 분류보다 쓰는 분류를 먼저 잇는다
 */
function categoryResolver(create: boolean) {
  const categories = listCategories();
  const byName = new Map<string, string>();
  for (const c of [...categories].sort((a, b) => Number(a.archived) - Number(b.archived))) {
    const key = `${c.kind}:${c.name.toLowerCase()}`;
    if (!byName.has(key)) byName.set(key, c.id);
  }
  const nextSort: Record<LedgerKind, number> = { expense: 0, income: 0 };
  for (const c of categories) nextSort[c.kind] = Math.max(nextSort[c.kind], c.sort + 1);
  let created = 0;
  return {
    find(kind: LedgerKind, name: string): string | null {
      if (!name) return null;
      const key = `${kind}:${name.toLowerCase()}`;
      const had = byName.get(key);
      if (had) return had;
      if (!create || created >= IMPORT_NEW_CATEGORIES_MAX) return null;
      const id = newId();
      run(
        "INSERT INTO ledger_categories(id, kind, name, sort) VALUES (?, ?, ?, ?)",
        id,
        kind,
        name,
        nextSort[kind]++,
      );
      byName.set(key, id);
      created++;
      return id;
    },
    created: () => created,
  };
}

/**
 * 이미 있는 내 표의 맨 아래에 줄들을 덧붙인다 (표에 가져오기: Excel · CSV · 이미지에서 읽은 것).
 * 줄의 모든 칸을 적는다: 표에서 가려 둔 열의 값도 버리지 않는다 (열은 가려질 뿐이고, 켜면 다시 보인다).
 * 줄의 분류는 이름으로 온다 (importTables 와 같다). 날짜는 표의 달 안의 것만 받는다 (밖의 것은 비운다).
 * 모두 되거나 아무것도 되지 않는다
 */
export function appendRows(
  user: User,
  tableId: string,
  input: { rows: LedgerImportRow[]; createCategories?: boolean },
): LedgerFillResult {
  const table = getOwnTable(user, tableId);
  let created = 0;
  transaction(() => {
    const resolver = categoryResolver(input.createCategories ?? false);
    let position =
      Number(
        one<{ p: number | null }>(
          "SELECT MAX(position) AS p FROM ledger_rows WHERE table_id = ? AND deleted_at IS NULL",
          tableId,
        )?.p ?? 0,
      ) + 1;
    for (const r of input.rows) {
      run(
        `INSERT INTO ledger_rows(id, table_id, position, occurred_on, name, memo, kind, category_id, method, amount, fixed)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        newId(),
        tableId,
        position++,
        r.date && r.date.startsWith(`${table.year_month}-`) ? r.date : null,
        r.name,
        r.memo,
        r.kind,
        // 분류는 줄의 구분에 맞는 것에서 찾는다. 구분을 모르면 표의 종류
        resolver.find(r.kind ?? table.default_kind, r.category),
        r.method,
        r.amount,
        r.fixed ? 1 : 0,
      );
    }
    created = resolver.created();
  });
  publishTableChange(table);
  if (created > 0) publishCategories();
  return { month: getMonthView(user, table.year_month), rows: input.rows.length, categories: created };
}

/**
 * 표와 그 줄들을 한꺼번에 만든다 (Excel 에서 가져오기). 줄의 분류는 이름으로 온다:
 * 같은 종류에 같은 이름의 분류가 있으면 잇고, 없으면 createCategories 일 때 새로 만든다 (아니면 비워 둔다).
 * 날짜는 그 달 안의 것만 받는다 (밖의 것은 비운다). 모두 되거나 아무것도 되지 않는다
 */
export function importTables(user: User, input: ImportInput): LedgerImportResult {
  let rowCount = 0;
  let created = 0;
  transaction(() => {
    const resolver = categoryResolver(input.createCategories ?? true);
    const categoryFor = (kind: LedgerKind, name: string) => {
      const id = resolver.find(kind, name);
      created = resolver.created();
      return id;
    };

    let sort =
      Number(
        one<{ m: number | null }>(
          "SELECT MAX(sort) AS m FROM ledger_tables WHERE owner_id = ? AND year_month = ? AND deleted_at IS NULL",
          user.id,
          input.yearMonth,
        )?.m ?? -1,
      ) + 1;
    for (const t of input.tables) {
      const tableId = newId();
      run(
        `INSERT INTO ledger_tables(id, owner_id, year_month, name, visibility, columns, default_kind, sort)
         VALUES (?, ?, ?, ?, 'private', ?, ?, ?)`,
        tableId,
        user.id,
        input.yearMonth,
        t.name,
        JSON.stringify(t.columns),
        t.defaultKind,
        sort++,
      );
      const hasKind = t.columns.includes("kind");
      t.rows.forEach((r, i) => {
        const kind = hasKind ? r.kind : null;
        run(
          `INSERT INTO ledger_rows(id, table_id, position, occurred_on, name, memo, kind, category_id, method, amount, fixed)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          newId(),
          tableId,
          i + 1,
          r.date && r.date.startsWith(`${input.yearMonth}-`) ? r.date : null,
          r.name,
          r.memo,
          kind,
          categoryFor(kind ?? t.defaultKind, r.category),
          r.method,
          r.amount,
          r.fixed ? 1 : 0,
        );
        rowCount++;
      });
    }
    markSeeded(user.id, input.yearMonth);
  });
  publish({ type: "ledger.changed", yearMonth: input.yearMonth }, [user.id]);
  // 분류는 가족이 함께 쓴다: 새로 생겼으면 모두에게 알린다
  if (created > 0) publishCategories();
  return {
    month: getMonthView(user, input.yearMonth),
    tables: input.tables.length,
    rows: rowCount,
    categories: created,
  };
}

/** AI 가 정한 구분·분류를 줄에 적는다. 비어 있던 칸만 채운다 (그 사이에 구성원이 고른 것은 건드리지 않는다) */
export function fillRowKinds(
  user: User,
  yearMonth: string,
  fills: { rowId: string; kind?: LedgerKind; categoryId?: string }[],
): number {
  let filled = 0;
  const touched = new Map<string, TableRow>();
  transaction(() => {
    for (const f of fills) {
      let found: { row: RowRow; table: TableRow };
      try {
        found = getOwnRow(user, f.rowId);
      } catch {
        continue;
      }
      if (found.table.year_month !== yearMonth) continue;
      const sets: string[] = [];
      const values: SQLInputValue[] = [];
      if (f.kind && found.row.kind === null) {
        sets.push("kind = ?");
        values.push(f.kind);
      }
      if (f.categoryId && found.row.category_id === null && getCategoryRow(f.categoryId)) {
        sets.push("category_id = ?");
        values.push(f.categoryId);
      }
      if (sets.length === 0) continue;
      run(
        `UPDATE ledger_rows SET ${sets.join(", ")}, updated_at = ${NOW_SQL} WHERE id = ?`,
        ...values,
        f.rowId,
      );
      touched.set(found.table.id, found.table);
      filled++;
    }
  });
  for (const table of touched.values()) publishTableChange(table);
  return filled;
}

/** 내 표들을 줄과 함께 준다 (AI 의 채우기와 조언이 읽는다). 달을 처음 열 때의 복제는 하지 않는다 */
export function getOwnTables(user: User, yearMonth: string): LedgerTable[] {
  return withRows(ownTables(user.id, yearMonth));
}

/** 이 달보다 앞선, 표가 있는 가장 가까운 달 (조언에서 견줄 달) */
export function previousLedgerMonth(user: User, yearMonth: string): string | null {
  return previousMonthWithTables(user.id, yearMonth);
}

/** 이 달의 내 표 가운데 AI 가 아이콘을 아직 고르지 않은 것 */
export function tablesWithoutIcon(user: User, yearMonth: string): { id: string; name: string }[] {
  return ownTables(user.id, yearMonth)
    .filter((t) => t.icon === null)
    .map((t) => ({ id: t.id, name: t.name }));
}

/**
 * AI 가 고른 아이콘을 적는다. 그 사이에 이름이 바뀌었거나 지워진 표는 건드리지 않는다.
 * 적은 것이 있으면 화면에 알린다 (공개한 표가 있으면 가족에게도)
 */
export function saveTableIcons(
  user: User,
  yearMonth: string,
  icons: { id: string; name: string; icon: string }[],
): number {
  let saved = 0;
  let family = false;
  for (const i of icons) {
    const table = one<TableRow>(
      `SELECT ${TABLE_COLUMNS} FROM ledger_tables
        WHERE id = ? AND owner_id = ? AND name = ? AND icon IS NULL AND deleted_at IS NULL`,
      i.id,
      user.id,
      i.name,
    );
    if (!table) continue;
    run("UPDATE ledger_tables SET icon = ? WHERE id = ?", i.icon, i.id);
    family ||= table.visibility === "family";
    saved++;
  }
  if (saved > 0) publish({ type: "ledger.changed", yearMonth }, family ? "all" : [user.id]);
  return saved;
}

/** 이름별 기본값 (AI 에게 "전에는 이렇게 분류했다"고 알려 주는 데 쓴다) */
export function getNameDefaults(user: User): LedgerNameDefault[] {
  return nameDefaults(user);
}

/** 말로 적기와 표에 가져오기가 쓴다: 내 표의 달·열·이름·종류를 알려 준다 (남의 표면 404) */
export function getOwnTableInfo(
  user: User,
  id: string,
): { yearMonth: string; columns: LedgerColumn[]; name: string; defaultKind: LedgerKind } {
  const t = getOwnTable(user, id);
  return {
    yearMonth: t.year_month,
    columns: parseColumns(t.columns),
    name: t.name,
    defaultKind: t.default_kind,
  };
}

// ---------------------------------------------------------------------------------------------
// 통합 가계부
// ---------------------------------------------------------------------------------------------

/** 한 달의 통합 가계부. 로그인한 구성원이면 누구에게나 같은 내용이다 */
/** 그 달에 가족이 공개한 표들 */
function familyTables(yearMonth: string): LedgerTable[] {
  return withRows(
    all<TableRow>(
      `SELECT ${TABLE_COLUMNS} FROM ledger_tables
        WHERE year_month = ? AND visibility = 'family' AND deleted_at IS NULL
        ORDER BY owner_id, sort, created_at`,
      yearMonth,
    ),
  );
}

/**
 * 가계부 통계의 분류별 월별 추이: 고른 기간(시작 달 ~ 끝 달, 둘 다 넣는다)의 지출을 분류마다 준다 (가족이 공개한 표만).
 * 로그인한 구성원이면 누구에게나 같은 내용이다. 기간은 60달까지 (2026-11-25, 사용자가 정함: 달 하나가 아니라 기간으로 본다)
 */
export function getFamilyTrend(from: string, to: string): LedgerTrend {
  if (from > to) throw new LedgerError(400, "기간의 시작 달이 끝 달보다 뒤입니다");
  const [y, m] = from.split("-").map(Number) as [number, number];
  const months: string[] = [];
  for (let step = 0; ; step++) {
    const d = new Date(Date.UTC(y, m - 1 + step, 1));
    const ym = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
    if (ym > to) break;
    if (months.length >= LEDGER_TREND_MONTHS_MAX)
      throw new LedgerError(400, `기간은 ${LEDGER_TREND_MONTHS_MAX}달까지 볼 수 있습니다`);
    months.push(ym);
  }
  const total: number[] = [];
  const byCategory = new Map<string | null, number[]>();
  months.forEach((ym, i) => {
    const summary = summarizeLedger(familyTables(ym));
    total.push(summary.totals.expense);
    for (const c of summary.byCategory) {
      if (c.kind !== "expense" || c.total === 0) continue;
      let totals = byCategory.get(c.categoryId);
      if (!totals) byCategory.set(c.categoryId, (totals = months.map(() => 0)));
      totals[i] = c.total;
    }
  });
  return {
    months,
    total,
    categories: [...byCategory].map(([categoryId, totals]) => ({ categoryId, totals })),
  };
}

export function getFamilyView(yearMonth: string): FamilyLedgerView {
  const tables = familyTables(yearMonth);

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
      settledAt: monthState(u.id, yearMonth).settledAt,
      income: totals.income,
      expense: totals.expense,
    });
  }
  // 표는 구성원 순서(가입한 순서)대로 놓는다
  return { yearMonth, tables: ordered, ...summarizeLedger(ordered), members };
}
