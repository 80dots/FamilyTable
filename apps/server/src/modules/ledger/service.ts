import {
  type CreateCategory,
  type FamilyLedgerMember,
  type FamilyLedgerView,
  type LedgerCategory,
  type LedgerCategoryTotal,
  type LedgerEntry,
  type LedgerKind,
  type LedgerMonthStatus,
  type LedgerMonthView,
  type LedgerTotals,
  type PatchCategory,
  type User,
  type Visibility,
} from "@famtable/shared";
import type { z } from "zod";
import type { ledgerEntryInputSchema } from "@famtable/shared";
import { all, one, run, transaction } from "../../db/index.js";
import { newId } from "../../core/id.js";
import { publish } from "../../core/events.js";

/**
 * 가계부의 규칙은 모두 이 파일에 있다 (라우트와 나중의 AI 도구는 여기의 함수만 부른다).
 *
 * 누가 무엇을 보는가:
 *  - 내 가계부: 내가 적은 항목 전부
 *  - 통합 가계부: 누가 적었든 visibility = 'family' 인 항목만. 남의 비공개 항목은 어떤 경로로도 내주지 않는다
 * 누가 무엇을 고치는가:
 *  - 항목은 적은 사람만 고치고 지운다
 *  - 마감한 달의 항목은 마감을 풀기 전에는 고칠 수 없다
 *  - 분류는 가족이 함께 쓰므로 누구나 만들고 고친다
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

type EntryInput = z.output<typeof ledgerEntryInputSchema>;

const NOW_SQL = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";

// ---------------------------------------------------------------------------------------------
// 분류
// ---------------------------------------------------------------------------------------------

interface CategoryRow {
  id: string;
  kind: LedgerKind;
  name: string;
  default_visibility: Visibility;
  sort: number;
  archived_at: string | null;
}

const CATEGORY_COLUMNS = "id, kind, name, default_visibility, sort, archived_at";

function rowToCategory(r: CategoryRow): LedgerCategory {
  return {
    id: r.id,
    kind: r.kind,
    name: r.name,
    defaultVisibility: r.default_visibility,
    sort: Number(r.sort),
    archived: r.archived_at !== null,
  };
}

function getCategoryRow(id: string): CategoryRow | undefined {
  return one<CategoryRow>(`SELECT ${CATEGORY_COLUMNS} FROM ledger_categories WHERE id = ?`, id);
}

/**
 * 처음 쓰는 가족을 위한 분류. 살림에 드는 것은 가족 공개를, 개인적인 것은 비공개를 처음 값으로 둔다
 * (항목을 적을 때마다 바꿀 수 있고, 분류의 처음 값은 설정에서 바꾼다)
 */
const DEFAULT_CATEGORIES: [LedgerKind, string, Visibility][] = [
  ["expense", "식비", "family"],
  ["expense", "주거·통신", "family"],
  ["expense", "생활용품", "family"],
  ["expense", "교통·차량", "family"],
  ["expense", "교육", "family"],
  ["expense", "의료·건강", "family"],
  ["expense", "보험·세금", "family"],
  ["expense", "문화·여가", "private"],
  ["expense", "경조사·선물", "private"],
  ["expense", "기타 지출", "private"],
  ["income", "급여", "family"],
  ["income", "부수입", "family"],
  ["income", "용돈", "private"],
  ["income", "기타 수입", "private"],
];

/** 분류가 하나도 없으면 기본 분류를 넣는다 (서버를 시작할 때 한 번 부른다) */
export function ensureDefaultCategories() {
  const count = Number(one<{ c: number }>("SELECT COUNT(*) AS c FROM ledger_categories")?.c ?? 0);
  if (count > 0) return;
  transaction(() => {
    DEFAULT_CATEGORIES.forEach(([kind, name, visibility], i) => {
      run(
        "INSERT INTO ledger_categories(id, kind, name, default_visibility, sort) VALUES (?, ?, ?, ?, ?)",
        newId(),
        kind,
        name,
        visibility,
        i,
      );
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

export function createCategory(input: Required<CreateCategory>): LedgerCategory {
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
    "INSERT INTO ledger_categories(id, kind, name, default_visibility, sort) VALUES (?, ?, ?, ?, ?)",
    id,
    input.kind,
    input.name,
    input.defaultVisibility,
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
        SET name = ?, default_visibility = ?,
            archived_at = CASE WHEN ? = 0 THEN NULL ELSE COALESCE(archived_at, ${NOW_SQL}) END,
            updated_at = ${NOW_SQL}
      WHERE id = ?`,
    name,
    patch.defaultVisibility ?? row.default_visibility,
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
// 월 (정산 상태)
// ---------------------------------------------------------------------------------------------

function monthState(
  ownerId: string,
  yearMonth: string,
): { status: LedgerMonthStatus; closedAt: string | null } {
  const row = one<{ status: LedgerMonthStatus; closed_at: string | null }>(
    "SELECT status, closed_at FROM ledger_months WHERE owner_id = ? AND year_month = ?",
    ownerId,
    yearMonth,
  );
  return { status: row?.status ?? "open", closedAt: row?.closed_at ?? null };
}

function assertOpen(ownerId: string, yearMonth: string) {
  if (monthState(ownerId, yearMonth).status === "closed")
    throw new LedgerError(409, `${monthLabel(yearMonth)}은 마감한 달입니다. 마감을 풀고 고치세요`);
}

function monthLabel(yearMonth: string): string {
  const [y, m] = yearMonth.split("-");
  return `${y}년 ${Number(m)}월`;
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
// 항목
// ---------------------------------------------------------------------------------------------

interface EntryRow {
  id: string;
  owner_id: string;
  year_month: string;
  occurred_on: string | null;
  kind: LedgerKind;
  amount: number;
  category_id: string;
  memo: string;
  visibility: Visibility;
  created_at: string;
  updated_at: string;
}

const ENTRY_COLUMNS =
  "id, owner_id, year_month, occurred_on, kind, amount, category_id, memo, visibility, created_at, updated_at";
/** 날짜 없는 항목이 먼저, 그다음 최근 날짜부터. 같은 날은 나중에 적은 것부터 */
const ENTRY_ORDER = "ORDER BY occurred_on IS NOT NULL, occurred_on DESC, created_at DESC";

function rowToEntry(r: EntryRow): LedgerEntry {
  return {
    id: r.id,
    ownerId: r.owner_id,
    yearMonth: r.year_month,
    occurredOn: r.occurred_on,
    kind: r.kind,
    amount: Number(r.amount),
    categoryId: r.category_id,
    memo: r.memo,
    visibility: r.visibility,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function summarize(entries: LedgerEntry[]): {
  totals: LedgerTotals;
  byCategory: LedgerCategoryTotal[];
} {
  const totals: LedgerTotals = { income: 0, expense: 0, balance: 0 };
  const map = new Map<string, LedgerCategoryTotal>();
  for (const e of entries) {
    totals[e.kind] += e.amount;
    const c = map.get(e.categoryId) ?? {
      categoryId: e.categoryId,
      kind: e.kind,
      total: 0,
      count: 0,
    };
    c.total += e.amount;
    c.count++;
    map.set(e.categoryId, c);
  }
  totals.balance = totals.income - totals.expense;
  return { totals, byCategory: [...map.values()].sort((a, b) => b.total - a.total) };
}

/** 항목에 쓸 수 있는 분류인가. keepId: 이미 그 분류로 적혀 있던 항목이면 숨긴 분류라도 그대로 둘 수 있다 */
function assertCategory(categoryId: string, kind: LedgerKind, keepId?: string) {
  const cat = getCategoryRow(categoryId);
  if (!cat) throw new LedgerError(400, "분류를 찾을 수 없습니다");
  if (cat.kind !== kind)
    throw new LedgerError(400, "수입 분류와 지출 분류를 바꿔 쓸 수 없습니다");
  if (cat.archived_at && categoryId !== keepId)
    throw new LedgerError(400, "숨긴 분류에는 새로 적을 수 없습니다");
}

/** 내 항목을 찾는다. 남의 항목은 없는 것과 똑같이 답한다 (있다는 사실도 알리지 않는다) */
function getOwnEntry(user: User, id: string): EntryRow {
  const row = one<EntryRow>(
    `SELECT ${ENTRY_COLUMNS} FROM ledger_entries WHERE id = ? AND owner_id = ? AND deleted_at IS NULL`,
    id,
    user.id,
  );
  if (!row) throw new LedgerError(404, "항목을 찾을 수 없습니다");
  return row;
}

/** 항목이 바뀌었음을 알린다: 가족 공개와 관련된 변경이면 모두에게, 아니면 본인에게만 */
function publishEntryChange(ownerId: string, yearMonths: string[], touchesFamily: boolean) {
  for (const yearMonth of new Set(yearMonths))
    publish({ type: "ledger.changed", yearMonth }, touchesFamily ? "all" : [ownerId]);
}

export function getMonthView(user: User, yearMonth: string): LedgerMonthView {
  const entries = all<EntryRow>(
    `SELECT ${ENTRY_COLUMNS} FROM ledger_entries
      WHERE owner_id = ? AND year_month = ? AND deleted_at IS NULL ${ENTRY_ORDER}`,
    user.id,
    yearMonth,
  ).map(rowToEntry);
  return { yearMonth, ...monthState(user.id, yearMonth), entries, ...summarize(entries) };
}

export function createEntry(user: User, input: EntryInput): LedgerEntry {
  assertOpen(user.id, input.yearMonth);
  assertCategory(input.categoryId, input.kind);
  const id = newId();
  run(
    `INSERT INTO ledger_entries(id, owner_id, year_month, occurred_on, kind, amount, category_id, memo, visibility)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    user.id,
    input.yearMonth,
    input.occurredOn,
    input.kind,
    input.amount,
    input.categoryId,
    input.memo,
    input.visibility,
  );
  publishEntryChange(user.id, [input.yearMonth], input.visibility === "family");
  return rowToEntry(getOwnEntry(user, id));
}

export function updateEntry(user: User, id: string, input: EntryInput): LedgerEntry {
  const before = getOwnEntry(user, id);
  // 다른 달로 옮길 때는 떠나는 달과 들어가는 달이 모두 열려 있어야 한다
  assertOpen(user.id, before.year_month);
  if (input.yearMonth !== before.year_month) assertOpen(user.id, input.yearMonth);
  assertCategory(input.categoryId, input.kind, before.category_id);
  run(
    `UPDATE ledger_entries
        SET year_month = ?, occurred_on = ?, kind = ?, amount = ?, category_id = ?, memo = ?,
            visibility = ?, updated_at = ${NOW_SQL}
      WHERE id = ?`,
    input.yearMonth,
    input.occurredOn,
    input.kind,
    input.amount,
    input.categoryId,
    input.memo,
    input.visibility,
    id,
  );
  publishEntryChange(
    user.id,
    [before.year_month, input.yearMonth],
    before.visibility === "family" || input.visibility === "family",
  );
  return rowToEntry(getOwnEntry(user, id));
}

/** 지운 시각만 적는다 (줄은 남긴다: 나중에 오프라인 클라이언트와 맞출 때 "지워졌다"를 전할 수 있게) */
export function deleteEntry(user: User, id: string) {
  const before = getOwnEntry(user, id);
  assertOpen(user.id, before.year_month);
  run(
    `UPDATE ledger_entries SET deleted_at = ${NOW_SQL}, updated_at = ${NOW_SQL} WHERE id = ?`,
    id,
  );
  publishEntryChange(user.id, [before.year_month], before.visibility === "family");
}

// ---------------------------------------------------------------------------------------------
// 통합 가계부
// ---------------------------------------------------------------------------------------------

/** 한 달의 통합 가계부. 로그인한 구성원이면 누구에게나 같은 내용이다 */
export function getFamilyView(yearMonth: string): FamilyLedgerView {
  const entries = all<EntryRow>(
    `SELECT ${ENTRY_COLUMNS} FROM ledger_entries
      WHERE year_month = ? AND visibility = 'family' AND deleted_at IS NULL ${ENTRY_ORDER}`,
    yearMonth,
  ).map(rowToEntry);

  // 지금 활동하는 구성원과, 비활성이더라도 이 달에 공개 항목을 남긴 구성원
  const users = all<{ id: string; name: string; status: string }>(
    "SELECT id, name, status FROM users ORDER BY created_at",
  );
  const members: FamilyLedgerMember[] = [];
  for (const u of users) {
    const own = entries.filter((e) => e.ownerId === u.id);
    if (u.status !== "active" && own.length === 0) continue;
    const { totals } = summarize(own);
    members.push({
      userId: u.id,
      name: u.name,
      status: monthState(u.id, yearMonth).status,
      income: totals.income,
      expense: totals.expense,
    });
  }
  return { yearMonth, entries, ...summarize(entries), members };
}
