import {
  LOAN_PAYMENTS_MAX,
  LOANS_MAX,
  loanPaidBy,
  loanStatus,
  type AddLoanPayment,
  type LedgerLoan,
  type LoanMethod,
  type LoanPayment,
  type LoanPrepayment,
  type User,
} from "@famtable/shared";
import type { z } from "zod";
import type {
  createLoanSchema,
  patchLoanSchema,
} from "@famtable/shared";
import { all, one, run } from "../../db/index.js";
import { newId } from "../../core/id.js";
import { publish } from "../../core/events.js";
import { LedgerError } from "./service.js";

/**
 * 가계부의 대출과 자산 (2026-11-26, 사용자가 정함).
 *
 * 누가 무엇을 보는가: 대출은 **주인만** 보고 고친다 (통합 가계부에도 나오지 않는다).
 * 다만 **남은 원금의 합계**는 자산 보기의 구성원 칸에서 가족 모두가 본다 (2026-11-26, 사용자가 정함: 대출의 원금을 빼서 순자산을 보인다.
 * 구성원별로 모두 보인다). 대출의 이름과 조건은 여전히 주인만 본다
 * 자산은 assets.ts 에 있다.
 * 서버는 적어 둔 조건과 납입 내역만 간직한다: 월 원리금 · 남은 원금 · 회차표는 화면이 공용 함수(shared 의 loan.ts)로 계산한다.
 * 납입 내역은 가계부와 잇지 않는다 (2026-11-26, 사용자가 정함: 대출의 납입 내역은 따로 적는다)
 * 대출이 바뀌면 가족 모두의 화면에 알린다 (자산 보기의 순자산이 바뀐다. 알림에는 대출의 내용이 들어 있지 않다: 화면이 다시 받을 뿐이다)
 */

const NOW_SQL = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";

/** 대출이 바뀌었다: 남은 원금의 합계는 가족의 자산 보기에도 나오므로 모두에게 알린다 */
function publishMine(_user: User) {
  publish({ type: "ledger.changed", yearMonth: "" });
}

// ---------------------------------------------------------------------------------------------
// 대출
// ---------------------------------------------------------------------------------------------

interface LoanRow {
  id: string;
  name: string;
  principal: number;
  rate: number;
  months: number;
  method: LoanMethod;
  /** 납입 내역을 적기 전에 마친 회차 */
  paid: number;
  prepayments: string;
  payments: string;
  updated_at: string;
}

const LOAN_COLUMNS = "id, name, principal, rate, months, method, paid, prepayments, payments, updated_at";

/** DB 에 둔 납입 내역의 한 줄: 낸 날과 낸 돈 */
type StoredPayment = LoanPayment;

function parseJsonArray(text: string): Record<string, unknown>[] {
  try {
    const value: unknown = JSON.parse(text);
    return Array.isArray(value) ? value.filter((v) => !!v && typeof v === "object") : [];
  } catch {
    return [];
  }
}

function parsePrepayments(text: string): LoanPrepayment[] {
  return parseJsonArray(text)
    .filter((p) => Number.isInteger(p.amount) && (Number.isInteger(p.after) || typeof p.date === "string"))
    .map((p) => ({
      after: Number.isInteger(p.after) ? Number(p.after) : 0,
      amount: Number(p.amount),
      date: typeof p.date === "string" ? p.date : null,
    }));
}

function parsePayments(text: string): StoredPayment[] {
  return parseJsonArray(text)
    .filter((p) => typeof p.id === "string" && typeof p.date === "string" && Number.isInteger(p.amount))
    .map((p) => ({ id: String(p.id), date: String(p.date), amount: Number(p.amount) }));
}

function rowToLoan(r: LoanRow): LedgerLoan {
  // 날짜 순서로 회차를 받는다 (같은 날이면 적은 순서)
  const payments = parsePayments(r.payments).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const paidBefore = Number(r.paid);
  const base = { paidBefore, payments };
  // 날짜를 적은 중도상환은 그 날짜까지 낸 회차 뒤에 갚은 것이다 (내역이 바뀌면 함께 바뀐다)
  const prepayments = parsePrepayments(r.prepayments)
    .map((p) => (p.date ? { ...p, after: loanPaidBy(base, p.date) } : p))
    .sort((a, b) => a.after - b.after);
  return {
    id: r.id,
    name: r.name,
    principal: Number(r.principal),
    rate: Number(r.rate),
    months: Number(r.months),
    method: r.method,
    paidBefore,
    payments,
    paid: paidBefore + payments.length,
    prepayments,
    updatedAt: r.updated_at,
  };
}

function getLoanRow(user: User, id: string): LoanRow {
  const row = one<LoanRow>(
    `SELECT ${LOAN_COLUMNS} FROM ledger_loans WHERE id = ? AND owner_id = ? AND deleted_at IS NULL`,
    id,
    user.id,
  );
  // 남의 대출은 있는지도 알려 주지 않는다
  if (!row) throw new LedgerError(404, "대출을 찾을 수 없습니다");
  return row;
}

function getLoan(user: User, id: string): LedgerLoan {
  return rowToLoan(getLoanRow(user, id));
}

/** 구성원마다 대출의 남은 원금 합계 (자산 보기의 순자산). 대출의 다른 것은 내주지 않는다 */
export function loanBalancesByOwner(): Map<string, number> {
  const out = new Map<string, number>();
  for (const r of all<LoanRow & { owner_id: string }>(
    `SELECT owner_id, ${LOAN_COLUMNS} FROM ledger_loans WHERE deleted_at IS NULL`,
  ))
    out.set(r.owner_id, (out.get(r.owner_id) ?? 0) + loanStatus(rowToLoan(r)).balance);
  return out;
}

export function listLoans(user: User): LedgerLoan[] {
  return all<LoanRow>(
    `SELECT ${LOAN_COLUMNS} FROM ledger_loans WHERE owner_id = ? AND deleted_at IS NULL ORDER BY sort, created_at`,
    user.id,
  ).map(rowToLoan);
}

/** 중도상환을 저장할 모양으로: 날짜를 적은 것은 날짜만 (after 는 읽을 때 정한다), 아닌 것은 상환기간 안의 회차만 */
function storedPrepayments(
  list: { after?: number; amount: number; date?: string | null }[],
  months: number,
): { after?: number; amount: number; date?: string }[] {
  return list
    .filter((p) => !!p.date || (p.after !== undefined && p.after < months))
    .map((p) => (p.date ? { amount: p.amount, date: p.date } : { after: p.after!, amount: p.amount }));
}

export function createLoan(user: User, input: z.infer<typeof createLoanSchema>): LedgerLoan {
  const count = Number(
    one<{ c: number }>(
      "SELECT COUNT(*) AS c FROM ledger_loans WHERE owner_id = ? AND deleted_at IS NULL",
      user.id,
    )?.c ?? 0,
  );
  if (count >= LOANS_MAX) throw new LedgerError(400, `대출은 ${LOANS_MAX}개까지 등록할 수 있습니다`);
  const id = newId();
  const sort =
    Number(
      one<{ m: number | null }>("SELECT MAX(sort) AS m FROM ledger_loans WHERE owner_id = ?", user.id)?.m ?? -1,
    ) + 1;
  run(
    `INSERT INTO ledger_loans(id, owner_id, name, principal, rate, months, method, paid, prepayments, sort)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    user.id,
    input.name,
    input.principal,
    input.rate,
    input.months,
    input.method,
    input.paidBefore,
    JSON.stringify(storedPrepayments(input.prepayments, input.months)),
    sort,
  );
  publishMine(user);
  return getLoan(user, id);
}

export function updateLoan(user: User, id: string, patch: z.infer<typeof patchLoanSchema>): LedgerLoan {
  const had = getLoan(user, id);
  const months = patch.months ?? had.months;
  const paidBefore = patch.paidBefore ?? had.paidBefore;
  if (paidBefore > months) throw new LedgerError(400, "기록 전 납입 회차는 상환기간을 넘을 수 없습니다");
  run(
    `UPDATE ledger_loans
        SET name = ?, principal = ?, rate = ?, months = ?, method = ?, paid = ?, prepayments = ?,
            updated_at = ${NOW_SQL}
      WHERE id = ?`,
    patch.name ?? had.name,
    patch.principal ?? had.principal,
    patch.rate ?? had.rate,
    months,
    patch.method ?? had.method,
    paidBefore,
    JSON.stringify(storedPrepayments(patch.prepayments ?? had.prepayments, months)),
    id,
  );
  publishMine(user);
  return getLoan(user, id);
}

export function deleteLoan(user: User, id: string) {
  getLoanRow(user, id);
  run(`UPDATE ledger_loans SET deleted_at = ${NOW_SQL} WHERE id = ?`, id);
  publishMine(user);
}

// ---- 납입 내역 ----

function savePayments(loanId: string, payments: StoredPayment[]) {
  run(
    `UPDATE ledger_loans SET payments = ?, updated_at = ${NOW_SQL} WHERE id = ?`,
    JSON.stringify(payments),
    loanId,
  );
}

/** 납입 내역에 원리금 한 줄을 더한다: 낸 날과 낸 돈 */
export function addLoanPayment(user: User, loanId: string, input: AddLoanPayment): LedgerLoan {
  const row = getLoanRow(user, loanId);
  const stored = parsePayments(row.payments);
  if (stored.length >= LOAN_PAYMENTS_MAX)
    throw new LedgerError(400, `납입 내역은 ${LOAN_PAYMENTS_MAX}줄까지 적을 수 있습니다`);
  savePayments(loanId, [...stored, { id: newId(), date: input.date, amount: input.amount }]);
  publishMine(user);
  return getLoan(user, loanId);
}

/** 납입 내역에서 한 줄을 뺀다 */
export function deleteLoanPayment(user: User, loanId: string, paymentId: string): LedgerLoan {
  const row = getLoanRow(user, loanId);
  const stored = parsePayments(row.payments);
  const kept = stored.filter((p) => p.id !== paymentId);
  if (kept.length === stored.length) throw new LedgerError(404, "납입 내역을 찾을 수 없습니다");
  savePayments(loanId, kept);
  publishMine(user);
  return getLoan(user, loanId);
}
