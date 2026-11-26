import { z } from "zod";

/**
 * 가계부의 대출과 자산 (2026-11-26, 사용자가 정함).
 *
 * 대출: 원금 · 이율 · 상환기간 · 상환방식과 납입을 마친 회차를 적어 두면, 월 원리금과 남은 원금을 계산해 보여 준다.
 * 계산은 모두 이 파일에 있다 (서버는 적어 둔 조건만 간직하고, 화면과 시험이 같은 함수로 계산한다).
 *
 * 계산의 규칙:
 *  - 이자는 달마다 (남은 원금 × 연 이율 ÷ 12) 를 원 단위로 반올림한다
 *  - 원리금균등: 달마다 내는 돈이 같다. 마지막 회차에서 남은 원금을 모두 갚는다 (반올림으로 남은 몇 원을 거기서 맞춘다)
 *  - 원금균등: 달마다 갚는 원금이 같다 (원 미만은 버리고, 남은 것은 마지막 회차에)
 *  - 만기일시: 달마다 이자만 내고 마지막 회차에 원금을 모두 갚는다
 *  - 중도상환: 몇 회차까지 낸 뒤에 얼마를 갚았는지 적는다. 그만큼 원금이 줄고, **만기는 그대로 두고**
 *    남은 회차의 원리금을 다시 계산한다 (달마다 내는 돈이 줄어든다). 남은 원금을 다 갚으면 거기서 끝난다
 *
 * 납입 내역 (2026-11-26, 사용자가 정함: 날짜별 원리금과 중도상환 내역을 적는다):
 *  - 원리금을 낼 때마다 날짜와 낸 돈을 한 줄씩 적는다. **납입 완료 회차 = 기록 전 납입 회차 + 내역의 줄 수**
 *    (내역은 날짜 순서로 회차를 받는다: 기록 전 회차가 24면 첫 줄이 25회차)
 *  - 낸 돈이 계산과 달라도 **기록만 한다**: 회차표와 남은 원금은 원래 조건으로 계산한다 (사용자가 고름)
 *  - 가계부에서 분류 '원리금'으로 대출을 고른 줄은 그 대출의 내역이 된다 (날짜와 금액은 그 줄의 것. 줄을 지우거나
 *    분류를 바꾸면 내역에서 빠진다. 서버가 읽을 때마다 줄에서 가져온다)
 *  - 중도상환에도 날짜를 적는다: **그 날짜까지 낸 회차 뒤에** 갚은 것으로 본다 (내역이 바뀌면 다시 정해진다)
 */

export const LOAN_METHODS = ["equal_payment", "equal_principal", "bullet"] as const;
export const loanMethodSchema = z.enum(LOAN_METHODS);
export type LoanMethod = z.infer<typeof loanMethodSchema>;
export const LOAN_METHOD_LABELS: Record<LoanMethod, string> = {
  equal_payment: "원리금균등",
  equal_principal: "원금균등",
  bullet: "만기일시",
};

export const LOAN_NAME_MAX = 30;
export const LOAN_AMOUNT_MAX = 999_999_999_999;
/** 연 이율 (%) 의 가장 큰 값. 소수 셋째 자리까지 적는다 */
export const LOAN_RATE_MAX = 100;
/** 상환기간 (개월) 의 가장 큰 값: 50년 */
export const LOAN_MONTHS_MAX = 600;
export const LOAN_PREPAYMENTS_MAX = 60;
/** 한 사람이 등록할 수 있는 대출의 수 */
export const LOANS_MAX = 30;

/**
 * 중도상환: after 회차까지 낸 뒤에 amount 원을 갚았다 (0 이면 첫 회차를 내기 전).
 * date 가 있으면 after 는 서버가 그 날짜로 정한다 (그 날짜까지의 납입 완료 회차). 날짜를 적지 않던 때의 것은 null
 */
export interface LoanPrepayment {
  after: number;
  amount: number;
  date?: string | null;
}

/**
 * 납입 내역의 한 줄: 원리금을 낸 날과 낸 돈. 가계부와 잇지 않는다 (2026-11-26, 사용자가 정함: 대출의 납입 내역은 따로 적는다)
 */
export interface LoanPayment {
  id: string;
  /** "2026-11-25" */
  date: string;
  amount: number;
}

/** 대출의 조건: 회차표는 이것만으로 정해진다 */
export interface LoanTerms {
  /** 원금 (원) */
  principal: number;
  /** 연 이율 (%) */
  rate: number;
  /** 상환기간 (개월) */
  months: number;
  method: LoanMethod;
  prepayments: LoanPrepayment[];
}

/** 대출 카드. 주인만 본다 */
export interface LedgerLoan extends LoanTerms {
  id: string;
  name: string;
  /** 납입 내역을 적기 전에 이미 마친 회차 */
  paidBefore: number;
  /** 납입 내역 (날짜 순서) */
  payments: LoanPayment[];
  /** 납입을 마친 회차 = paidBefore + 내역의 줄 수 (서버가 정해 준다) */
  paid: number;
  updatedAt: string;
}

/** 그 날짜까지 납입을 마친 회차 (그날 낸 것도 넣는다): 중도상환을 몇 회차 뒤로 볼지 정한다 */
export function loanPaidBy(loan: Pick<LedgerLoan, "paidBefore" | "payments">, date: string): number {
  return loan.paidBefore + loan.payments.filter((p) => p.date <= date).length;
}

/** 회차표의 한 줄 */
export interface LoanInstallment {
  /** 회차 (1부터) */
  n: number;
  /** 이 회차에 내는 돈 (원금 + 이자) */
  payment: number;
  principal: number;
  interest: number;
  /** 이 회차를 낸 뒤에 남는 원금 */
  balance: number;
  /** 이 회차를 내기 전에 (앞 회차를 낸 뒤에) 중도상환한 돈. 없으면 0 */
  prepaid: number;
}

/** 원리금균등의 달마다 내는 돈: 원금 P, 월 이율 r, n 개월 */
function annuity(balance: number, r: number, n: number): number {
  if (n <= 0) return balance;
  if (r === 0) return Math.round(balance / n);
  return Math.round((balance * r) / (1 - Math.pow(1 + r, -n)));
}

/**
 * 회차표를 만든다. 중도상환으로 원금을 다 갚으면 그 뒤의 회차는 없다 (months 보다 짧을 수 있다).
 * 조건이 어긋나면(원금이나 기간이 0 이하) 빈 표다
 */
export function loanSchedule(terms: LoanTerms): LoanInstallment[] {
  const months = Math.floor(terms.months);
  let balance = Math.floor(terms.principal);
  if (!(months > 0) || !(balance > 0)) return [];
  const r = Math.max(0, terms.rate) / 100 / 12;
  // 회차마다(그 회차를 낸 뒤) 중도상환한 돈의 합
  const prepaid = new Map<number, number>();
  for (const p of terms.prepayments) {
    if (!(p.amount > 0)) continue;
    const after = Math.min(Math.max(0, Math.floor(p.after)), months - 1);
    prepaid.set(after, (prepaid.get(after) ?? 0) + Math.floor(p.amount));
  }

  const out: LoanInstallment[] = [];
  /** 원리금균등의 달마다 내는 돈, 원금균등의 달마다 갚는 원금. 처음과 중도상환 뒤에 다시 정한다 */
  let unit = 0;
  let fresh = true;
  for (let n = 1; n <= months; n++) {
    const extra = Math.min(prepaid.get(n - 1) ?? 0, balance);
    if (extra > 0) {
      balance -= extra;
      fresh = true;
    }
    if (balance <= 0) break;
    const remaining = months - n + 1;
    const interest = Math.round(balance * r);
    if (fresh) {
      unit =
        terms.method === "equal_payment"
          ? annuity(balance, r, remaining)
          : terms.method === "equal_principal"
            ? Math.floor(balance / remaining)
            : 0;
      fresh = false;
    }
    let principal: number;
    if (n === months) principal = balance;
    else if (terms.method === "equal_payment") principal = Math.min(balance, Math.max(0, unit - interest));
    else if (terms.method === "equal_principal") principal = Math.min(balance, unit);
    else principal = 0;
    balance -= principal;
    out.push({ n, payment: principal + interest, principal, interest, balance, prepaid: extra });
  }
  return out;
}

/** 대출 카드에 보여 줄 것 */
export interface LoanStatus {
  schedule: LoanInstallment[];
  /** 납입을 마친 회차 (회차표의 길이를 넘지 않게 맞춘 값) */
  paid: number;
  /** 회차표의 길이: 중도상환으로 일찍 끝나면 상환기간보다 짧다 */
  total: number;
  /** 다 갚았다 */
  done: boolean;
  /** 다음에 낼 회차 (다 갚았으면 null). 월 원리금은 이 회차의 payment 다 */
  next: LoanInstallment | null;
  /** 지금 남은 원금: 마친 회차와 그때까지의 중도상환을 뺀 것 */
  balance: number;
  /** 지금까지 중도상환한 돈의 합 (마친 회차까지) */
  prepaid: number;
  /** 앞으로 낼 이자의 합 */
  interestLeft: number;
}

export function loanStatus(loan: LoanTerms & { paid: number }): LoanStatus {
  const schedule = loanSchedule(loan);
  const paid = Math.min(Math.max(0, Math.floor(loan.paid)), schedule.length);
  const next = schedule[paid] ?? null;
  // 다음 회차를 내기 직전의 원금: 그 회차 앞에 한 중도상환은 이미 빠져 있다
  const balance = next ? next.balance + next.principal : 0;
  let prepaid = 0;
  for (const p of loan.prepayments) if (p.amount > 0 && p.after <= paid) prepaid += p.amount;
  let interestLeft = 0;
  for (let i = paid; i < schedule.length; i++) interestLeft += schedule[i]!.interest;
  return {
    schedule,
    paid,
    total: schedule.length,
    done: next === null,
    next,
    balance,
    prepaid: Math.min(prepaid, Math.floor(loan.principal)),
    interestLeft,
  };
}

/** "2026-11" 에 달을 더한다 */
function addMonths(yearMonth: string, delta: number): string {
  const [y, m] = yearMonth.split("-").map(Number) as [number, number];
  const at = y * 12 + (m - 1) + delta;
  return `${Math.floor(at / 12)}-${String((at % 12) + 1).padStart(2, "0")}`;
}
function monthsBetween(from: string, to: string): number {
  const [fy, fm] = from.split("-").map(Number) as [number, number];
  const [ty, tm] = to.split("-").map(Number) as [number, number];
  return (ty - fy) * 12 + (tm - fm);
}

/**
 * 회차가 어느 달의 것인가. 대출에는 시작한 달을 적지 않는다: **다음에 낼 회차(마친 회차 + 1)가 이번 달**이라고 본다.
 * 그래서 마친 회차를 그때그때 고쳐 두어야 달이 맞는다
 */
export function loanInstallmentMonth(n: number, paid: number, thisMonth: string): string {
  return addMonths(thisMonth, n - paid - 1);
}

/**
 * 가계부의 그 달(yearMonth)에 낼 회차. 이번 달이 다음 회차이므로, 지난달의 표에는 이미 낸 회차가 온다.
 * 그 달이 회차표를 벗어나면(대출이 끝난 뒤, 시작하기 전) 다음에 낼 회차를 준다. 다 갚았으면 null
 */
export function loanInstallmentFor(
  loan: LoanTerms & { paid: number },
  yearMonth: string,
  thisMonth: string,
): LoanInstallment | null {
  const status = loanStatus(loan);
  const n = status.paid + 1 + monthsBetween(thisMonth, yearMonth);
  return status.schedule[n - 1] ?? status.next;
}

/** 해마다의 원금: 그 해에 갚은 원금 · 낸 이자와 그 해 끝에 남은 원금 */
export interface LoanYear {
  year: number;
  /** 그 해에 갚은 원금 (중도상환 포함) */
  principal: number;
  interest: number;
  /** 그 해의 마지막 회차를 낸 뒤에 남은 원금 */
  balance: number;
}

/** 회차표를 해마다 묶는다 (회차의 달은 loanInstallmentMonth 의 규칙으로 정한다) */
export function loanYears(schedule: LoanInstallment[], paid: number, thisMonth: string): LoanYear[] {
  const out: LoanYear[] = [];
  for (const row of schedule) {
    const year = Number(loanInstallmentMonth(row.n, paid, thisMonth).slice(0, 4));
    let last = out[out.length - 1];
    if (!last || last.year !== year) out.push((last = { year, principal: 0, interest: 0, balance: 0 }));
    last.principal += row.principal + row.prepaid;
    last.interest += row.interest;
    last.balance = row.balance;
  }
  return out;
}

/** "2026-11-25" */
export const loanDateSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/);

/** 중도상환: 날짜를 적으면 after 는 서버가 정한다 (적지 않으면 after 를 적어야 한다) */
const loanPrepaymentSchema = z
  .object({
    after: z.number().int().min(0).max(LOAN_MONTHS_MAX).optional(),
    amount: z.number().int().min(1).max(LOAN_AMOUNT_MAX),
    date: loanDateSchema.nullable().optional(),
  })
  .refine((p) => !!p.date || p.after !== undefined);

/** 한 대출의 납입 내역은 상환기간의 가장 긴 것만큼까지 */
export const LOAN_PAYMENTS_MAX = LOAN_MONTHS_MAX;

/** 납입 내역에 원리금 한 줄을 더한다: 낸 날과 낸 돈 */
export const addLoanPaymentSchema = z.object({
  date: loanDateSchema,
  amount: z.number().int().min(1).max(LOAN_AMOUNT_MAX),
});
export type AddLoanPayment = z.input<typeof addLoanPaymentSchema>;

const loanFields = {
  name: z.string().trim().min(1).max(LOAN_NAME_MAX),
  principal: z.number().int().min(1).max(LOAN_AMOUNT_MAX),
  // 소수 셋째 자리까지 (3.456%)
  rate: z
    .number()
    .min(0)
    .max(LOAN_RATE_MAX)
    .transform((v) => Math.round(v * 1000) / 1000),
  months: z.number().int().min(1).max(LOAN_MONTHS_MAX),
  method: loanMethodSchema,
  /** 납입 내역을 적기 전에 이미 마친 회차 */
  paidBefore: z.number().int().min(0).max(LOAN_MONTHS_MAX),
  prepayments: z.array(loanPrepaymentSchema).max(LOAN_PREPAYMENTS_MAX),
};

export const createLoanSchema = z
  .object({
    ...loanFields,
    paidBefore: loanFields.paidBefore.default(0),
    prepayments: loanFields.prepayments.default([]),
  })
  .refine((v) => v.paidBefore <= v.months);
export type CreateLoan = z.input<typeof createLoanSchema>;

export const patchLoanSchema = z
  .object(loanFields)
  .partial()
  .refine((v) => Object.values(v).some((x) => x !== undefined));
export type PatchLoan = z.input<typeof patchLoanSchema>;

// ---- 자산 ----

/**
 * 자산의 종류 (2026-11-26, 사용자가 정함: 예금 · 부동산(아파트, 실거래가) · 주식(yfinance) 에서 시작해,
 * 같은 날 "그 외 추가할만한 자산을 모두 등록할 수 있도록" 늘렸다).
 *  - 값을 찾아 오는 것: real_estate (아파트 실거래가), stock (주식: 현재가 × 수량), crypto (가상자산: 현재가 × 수량, 같은 Yahoo Finance)
 *  - 퇴직연금(DB) 는 예상 액수를 직접 적는다 (같은 날 사용자가 정함). 그 밖의 종류도 값을 직접 적는다 (balance)
 * 종류를 더하면 여기와 이름표 · 묶음 · 금액 칸의 이름에 더한다
 */
export const ASSET_KINDS = [
  "deposit",
  "savings",
  "subscription",
  "cash",
  "stock",
  "crypto",
  "fund",
  "bond",
  "pension_db",
  "pension_other",
  "insurance",
  "real_estate",
  "real_estate_other",
  "lease_deposit",
  "car",
  "gold",
  "receivable",
  "other",
] as const;
export const assetKindSchema = z.enum(ASSET_KINDS);
export type AssetKind = z.infer<typeof assetKindSchema>;
export const ASSET_KIND_LABELS: Record<AssetKind, string> = {
  deposit: "예금",
  savings: "적금",
  subscription: "주택청약",
  cash: "현금 · CMA",
  stock: "주식",
  crypto: "가상자산",
  fund: "펀드",
  bond: "채권",
  pension_db: "퇴직연금(DB)",
  pension_other: "연금저축 · 연금보험",
  insurance: "저축성 보험",
  real_estate: "아파트",
  real_estate_other: "기타 부동산",
  lease_deposit: "전 · 월세 보증금",
  car: "자동차",
  gold: "금 · 귀금속",
  receivable: "빌려준 돈",
  other: "기타 자산",
};

/** 자산 추가 창의 종류 고르기 묶음 */
export const ASSET_KIND_GROUPS: { label: string; kinds: AssetKind[] }[] = [
  { label: "예금 · 현금", kinds: ["deposit", "savings", "subscription", "cash"] },
  { label: "투자", kinds: ["stock", "crypto", "fund", "bond"] },
  { label: "연금 · 보험", kinds: ["pension_db", "pension_other", "insurance"] },
  { label: "부동산", kinds: ["real_estate", "real_estate_other", "lease_deposit"] },
  { label: "그 밖", kinds: ["car", "gold", "receivable", "other"] },
];

/** 값을 찾아 오지 않고 직접 적는 종류인가 */
export function isManualAssetKind(kind: AssetKind): boolean {
  return kind !== "real_estate" && kind !== "stock" && kind !== "crypto";
}

/**
 * 주식의 계좌 구분 (2026-11-26, 사용자가 정함: 주식은 일반주식 · 퇴직연금(DC) · 개인연금주식 · 퇴직연금(DB) 로 제공한다.
 * DB 는 종목이 아니라 예상 액수를 직접 적으므로 자산의 종류 pension_db 다. IRP · ISA 도 주식을 담는 계좌라 함께 둔다)
 */
export const STOCK_ACCOUNTS = ["general", "dc", "personal_pension", "irp", "isa"] as const;
export type StockAccount = (typeof STOCK_ACCOUNTS)[number];
export const STOCK_ACCOUNT_LABELS: Record<StockAccount, string> = {
  general: "일반주식",
  dc: "퇴직연금(DC)",
  personal_pension: "개인연금",
  irp: "IRP",
  isa: "ISA",
};

export const ASSET_NAME_MAX = 30;
/** 한 사람이 등록할 수 있는 자산의 수 */
export const ASSETS_MAX = 100;

/**
 * 부동산(아파트)을 국토교통부 실거래가 자료에서 찾는 열쇠: 시군구 코드 + 법정동 + 단지명 + 지번 + 전용면적.
 * 같은 단지 · 같은 전용면적(± 0.5㎡)의 거래를 그 집의 거래로 본다
 */
export interface RealEstateTarget {
  /** 시군구 법정동코드 앞 5자리 (regions.ts) */
  lawdCd: string;
  /** 법정동 (예: 대치동) */
  umdNm: string;
  /** 단지명 */
  aptNm: string;
  /** 지번 (없을 수 있다) */
  jibun: string;
  /** 전용면적 (㎡, 소수 둘째 자리) */
  area: number;
}

/** 실거래 한 건 */
export interface RealEstateDeal {
  /** 계약일 "2026-10-12" */
  date: string;
  /** 거래금액 (원) */
  amount: number;
  floor: number | null;
  /** 전용면적 (㎡) */
  area: number;
}

/**
 * 실거래가를 보는 기간 (달). 2026-11-26 사용자가 정함: 처음에는 최근 1년이었다가 10년으로 늘렸다.
 * 최근 1년은 찾을 때 바로 받고, 그 앞의 달은 뒤에서 받아 둔다
 */
export const REAL_ESTATE_MONTHS = 120;

/** 실거래가 자료에서 찾은 단지 (최근 10년 동안 거래가 있었던 단지) */
export interface RealEstateComplex {
  umdNm: string;
  aptNm: string;
  jibun: string;
  /** 도로명 주소 (상세 자료에서만. 예: 정자일로 95) */
  road: string | null;
  /** 거래가 있었던 전용면적들 (작은 것부터) */
  areas: number[];
  /** 받아 둔 기간의 거래 수 */
  deals: number;
  buildYear: number | null;
  /** 가장 최근 거래일 */
  lastDeal: string | null;
}

/** 단지 찾기의 결과 */
export interface RealEstateSearch {
  /** 찾은 시군구 (주소에 적힌 시군구를 알아들었으면 그것) */
  lawdCd: string;
  complexes: RealEstateComplex[];
  /** 아직 받지 못한 달이 있다 (뒤에서 받는 중: 조금 뒤에 다시 찾으면 더 나온다) */
  partial: boolean;
  /** 도로명 주소로 찾았는가 */
  byRoad: boolean;
  /** 알려 줄 것 (도로명으로 찾으려면 상세 자료를 활용신청해야 한다 따위) */
  notice: string | null;
}

/** 부동산의 실거래가 (최근 10년, 같은 단지 · 같은 전용면적) */
export interface RealEstateDealsView {
  deals: RealEstateDeal[];
  /** 아직 받지 못한 달이 있다 (뒤에서 받는 중) */
  partial: boolean;
  /** 가져오지 못했으면 그 까닭 (적어 둔 자료가 있으면 그것을 보인다) */
  error: string | null;
}

/** 전용면적이 같은 집으로 보는 차이 (㎡) */
export const REAL_ESTATE_AREA_TOLERANCE = 0.5;

/**
 * 주식의 종목 (2026-11-26, 사용자가 정함: 주식은 yfinance(Yahoo Finance)로 등록하고 현재가를 받는다. 해외 주식도 원화로 환산한다)
 */
export interface StockTarget {
  /** Yahoo Finance 의 심볼 (예: 005930.KS, 035720.KQ, AAPL) */
  symbol: string;
  /** 보이는 종목코드 (국내는 6자리 005930, 해외는 티커 AAPL) */
  srtnCd: string;
  /** 종목명 (국내는 한글 이름) */
  itmsNm: string;
  /** 시장 (KOSPI / KOSDAQ / KONEX / NASDAQ / NYSE …) */
  mrktCtg: string;
  /** 주식을 담은 계좌 (없으면 일반주식). 가상자산에는 없다 */
  account?: StockAccount;
}

/** 시세를 어디서 받았나: yahoo (Yahoo Finance). 예전 판이 남긴 값은 fsc(금융위원회) · kiwoom 일 수 있다 (다시 받으면 yahoo) */
export type StockPriceSource = "yahoo" | "fsc" | "kiwoom";

/** 종목의 값 */
export interface StockPrice {
  /** 그 시장의 통화로 본 값 (예: 173700, 232.15) */
  price: number;
  /** 통화 (KRW, USD …) */
  currency: string;
  /** 원화로 본 한 주의 값 (KRW 면 price 그대로, 아니면 그때의 환율로 바꾼 값) */
  krw: number;
  /** 시장의 시각 (ISO): 장중이면 지금쯤의 값, 장이 끝났으면 종가의 시각 */
  marketTime: string;
  /** 전일 대비 등락률 (%) */
  changeRate: number | null;
  source: StockPriceSource;
  /** 받은 때 (ISO) */
  fetchedAt: string;
}

/** 종목 찾기의 한 줄. 값은 앞의 몇 줄만 함께 온다 */
export interface StockSearchItem extends StockTarget {
  price: StockPrice | null;
}

export const stockTargetSchema = z.object({
  symbol: z.string().regex(/^[A-Za-z0-9.\-=^]{1,24}$/),
  srtnCd: z.string().regex(/^[A-Za-z0-9.\-]{1,24}$/),
  itmsNm: z.string().trim().min(1).max(80),
  mrktCtg: z.string().trim().max(40),
  account: z.enum(STOCK_ACCOUNTS).optional(),
});

/** 주식 · 가상자산의 수량: 소수점 거래 · 코인을 생각해 소수 여덟째 자리까지 */
export const STOCK_QUANTITY_MAX = 100_000_000;

/** 한 계좌에 담을 수 있는 종목의 수 */
export const PORTFOLIO_HOLDINGS_MAX = 100;

/** 계좌에 담긴 종목 하나 (값은 서버가 붙인다) */
export interface PortfolioHolding extends Omit<StockTarget, "account"> {
  quantity: number;
  /** 최근 값 (받지 못했으면 null) */
  price: StockPrice | null;
  /** 원화로 본 평가액 (값을 모르면 0) */
  value: number;
}

/**
 * 주식 계좌 (2026-11-26, 사용자가 정함: 주식은 계좌 단위로 입력한다. 주식을 고르면 그 안에 여러 주식과 각각의 보유 수량을
 * 입력 · 관리한다. 계좌를 연동하지 않고 손으로 적는다. 퇴직연금(DC) 도 계좌로, 그 안에 ETF 등 상품을 담는다).
 * 계좌의 값 = 종목마다 (원화로 본 현재가 × 수량) 의 합 + 예수금 · 예금성 상품
 */
export interface StockPortfolio {
  account: StockAccount;
  /** 예수금 · 예금성 상품 (원): 종목이 아닌 돈 (DC 의 원리금보장 상품 따위) */
  cash: number;
  holdings: PortfolioHolding[];
}

/** 지분 (2026-11-26, 사용자가 정함: 지분을 등록해 다른 구성원과 나눈다). 모두 더하면 100 */
export interface AssetShare {
  userId: string;
  /** % (소수 둘째 자리까지) */
  percent: number;
}

/**
 * 자산. 가족 모두가 구성원별로 나눠 보고, 고치는 것은 등록한 사람(ownerId)만 한다
 * (2026-11-26, 사용자가 정함: 자산은 가족 구성원 계정별로 나눠 입력한다. 모두 보고, 제 것만 입력한다).
 * 지분을 나눈 자산은 지분을 가진 구성원마다 그 사람의 칸에 '값 × 지분'으로 나온다 (고치는 것은 등록한 사람만)
 */
export interface LedgerAsset {
  id: string;
  /** 등록한 사람 (이 사람만 고친다) */
  ownerId: string;
  kind: AssetKind;
  name: string;
  /**
   * 자산의 값 (원, 지분을 나누기 전의 전체). 예금은 적어 둔 잔고,
   * 부동산은 호가를 적었으면 호가, 아니면 최근 실거래가 (2026-11-26, 사용자가 정함: 최근 실거래가를 자동으로, 호가는 손으로), 둘 다 없으면 0.
   * 주식은 최근 종가 × 수량 (평가액. 같은 날 사용자가 정함: 주식명과 수량을 적으면 현재가를 조사해 평가액을 적는다), 값을 모르면 0
   */
  balance: number;
  /** 부동산이면 그 집과 호가, 최근 실거래 */
  realEstate:
    | (RealEstateTarget & {
        /** 손으로 적은 호가 (원). 없으면 null */
        askingPrice: number | null;
        /** 최근 10년의 가장 최근 실거래 (적어 둔 자료에서) */
        latestDeal: RealEstateDeal | null;
      })
    | null;
  /** 가상자산이면 종목과 수량, 최근 값 */
  stock: (StockTarget & { quantity: number; price: StockPrice | null }) | null;
  /** 주식이면 계좌 (여러 종목과 수량, 예수금) */
  portfolio: StockPortfolio | null;
  /** 지분들 (모두 더하면 100). 나누지 않았으면 등록한 사람 100 */
  shares: AssetShare[];
  updatedAt: string;
}

/** 그 구성원의 지분 (%). 지분이 없으면 0 */
export function assetShareOf(asset: Pick<LedgerAsset, "shares">, userId: string): number {
  return asset.shares.find((s) => s.userId === userId)?.percent ?? 0;
}

/** 그 구성원의 몫 (원): 값 × 지분 */
export function assetValueOf(asset: Pick<LedgerAsset, "shares" | "balance">, userId: string): number {
  return Math.round((asset.balance * assetShareOf(asset, userId)) / 100);
}

/** 자산 보기의 한 구성원: 그 사람이 지분을 가진 자산들. 내 것이 맨 앞이다 */
export interface LedgerAssetMember {
  userId: string;
  name: string;
  /** 보는 사람 자신인가 (이 구성원의 칸에만 추가가 있다) */
  mine: boolean;
  assets: LedgerAsset[];
  /**
   * 이 구성원의 대출의 남은 원금 합계 (원). 순자산 = 총자산(몫의 합) − 이것
   * (2026-11-26, 사용자가 정함: 대출의 원금을 고려해 총자산 · 순자산을 보인다. 구성원별로 모두 보인다: 합계만, 대출의 이름 · 조건은 주인만)
   */
  loanBalance: number;
}

export const realEstateTargetSchema = z.object({
  lawdCd: z.string().regex(/^\d{5}$/),
  umdNm: z.string().trim().min(1).max(40),
  aptNm: z.string().trim().min(1).max(80),
  jibun: z.string().trim().max(40),
  area: z.number().positive().max(1000),
});

const sharesSchema = z
  .array(
    z.object({
      userId: z.string().min(1).max(64),
      percent: z.number().min(0.01).max(100),
    }),
  )
  .min(1)
  .max(30)
  .refine((list) => new Set(list.map((s) => s.userId)).size === list.length, "같은 구성원이 두 번 있습니다")
  .refine((list) => Math.abs(list.reduce((a, s) => a + s.percent, 0) - 100) < 0.005, "지분을 더하면 100% 여야 합니다");

const quantitySchema = z
  .number()
  .positive()
  .max(STOCK_QUANTITY_MAX)
  .refine((n) => Math.abs(n * 1e8 - Math.round(n * 1e8)) < 1e-3, "소수 여덟째 자리까지");

/** 주식 계좌를 적을 때의 모양: 계좌 구분, 예수금, 종목들 (같은 종목은 한 번만) */
export const portfolioSchema = z.object({
  account: z.enum(STOCK_ACCOUNTS),
  cash: z.number().int().min(0).max(LOAN_AMOUNT_MAX).default(0),
  holdings: z
    .array(stockTargetSchema.omit({ account: true }).extend({ quantity: quantitySchema }))
    .max(PORTFOLIO_HOLDINGS_MAX)
    .refine((list) => new Set(list.map((h) => h.symbol)).size === list.length, "같은 종목이 두 번 있습니다"),
});

const assetFields = {
  name: z.string().trim().min(1).max(ASSET_NAME_MAX),
  /** 예금의 잔고 */
  balance: z.number().int().min(0).max(LOAN_AMOUNT_MAX),
  /** 부동산의 집 */
  realEstate: realEstateTargetSchema,
  /** 부동산의 호가 (지우면 null) */
  askingPrice: z.number().int().min(1).max(LOAN_AMOUNT_MAX).nullable(),
  /** 주식의 종목 */
  stock: stockTargetSchema,
  /** 가상자산의 수량 */
  quantity: quantitySchema,
  /** 주식 계좌 */
  portfolio: portfolioSchema,
  shares: sharesSchema,
};
export const createAssetSchema = z
  .object({
    kind: assetKindSchema,
    name: assetFields.name,
    balance: assetFields.balance.optional(),
    realEstate: assetFields.realEstate.optional(),
    askingPrice: assetFields.askingPrice.optional(),
    stock: assetFields.stock.optional(),
    quantity: assetFields.quantity.optional(),
    portfolio: assetFields.portfolio.optional(),
    shares: assetFields.shares.optional(),
  })
  .refine((v) =>
    v.kind === "real_estate"
      ? !!v.realEstate && !v.stock && !v.portfolio
      : v.kind === "stock"
        ? !!v.portfolio && !v.stock && !v.realEstate
        : v.kind === "crypto"
          ? !!v.stock && v.quantity !== undefined && !v.realEstate && !v.portfolio
          : v.balance !== undefined && !v.realEstate && !v.stock && !v.portfolio,
  );
export type CreateAsset = z.input<typeof createAssetSchema>;
export const patchAssetSchema = z
  .object(assetFields)
  .partial()
  .refine((v) => Object.values(v).some((x) => x !== undefined));
export type PatchAsset = z.input<typeof patchAssetSchema>;

/** 관리자의 공공데이터포털(data.go.kr) 설정: 인증키 하나로 실거래가(아파트 매매 · 상세)와 주식시세를 가져온다 */
export interface MolitSettingsView {
  apiKeySet: boolean;
}
export const molitSettingsPatchSchema = z.object({ apiKey: z.string().max(400) });
export type MolitSettingsPatch = z.infer<typeof molitSettingsPatchSchema>;
export interface MolitTestResult {
  ok: boolean;
  message: string;
}
