import { z } from "zod";

export * from "./loan";
export * from "./regions";
export * from "./netWorthStats";
export * from "./reading";
export * from "./timetable";

/**
 * 서버와 모든 클라이언트(웹, APK, 데스크톱)가 함께 쓰는 계약.
 * 요청 본문은 Zod 스키마로, 응답은 타입으로 적는다.
 */

// ---------------------------------------------------------------------------------------------
// 공통
// ---------------------------------------------------------------------------------------------

/** 구성원 역할. admin 은 구성원·시스템 관리를 할 수 있다 */
export const ROLES = ["admin", "member"] as const;
export const roleSchema = z.enum(ROLES);
export type Role = z.infer<typeof roleSchema>;

/**
 * 공개 범위. 가계부·메모·일정 등 개인이 만든 모든 데이터가 같은 값을 쓴다.
 *  private: 만든 사람만 본다
 *  family:  가족 모두가 본다 (통합 가계부, 월패드에 나타난다)
 */
export const VISIBILITIES = ["private", "family"] as const;
export const visibilitySchema = z.enum(VISIBILITIES);
export type Visibility = z.infer<typeof visibilitySchema>;

export const PASSWORD_MIN = 8;

export interface ApiErrorBody {
  error: string;
}

// ---------------------------------------------------------------------------------------------
// 구성원·인증
// ---------------------------------------------------------------------------------------------

export interface User {
  id: string;
  name: string;
  role: Role;
  status: "active" | "disabled";
  createdAt: string;
  lastSeenAt: string | null;
}

export const credentialsSchema = z.object({
  name: z.string().trim().min(1).max(40),
  password: z.string().min(PASSWORD_MIN).max(200),
});
export type Credentials = z.infer<typeof credentialsSchema>;

/** 로그인은 길이 규칙을 따지지 않는다 (규칙이 바뀌어도 예전 비밀번호로 들어올 수 있게) */
export const loginSchema = z.object({
  name: z.string().trim().min(1).max(40),
  password: z.string().min(1).max(200),
});

export const changePasswordSchema = z.object({
  current: z.string().min(1).max(200),
  next: z.string().min(PASSWORD_MIN).max(200),
});
export type ChangePassword = z.infer<typeof changePasswordSchema>;

export const setPasswordSchema = z.object({
  password: z.string().min(PASSWORD_MIN).max(200),
});

export interface AuthStatus {
  /** 구성원이 한 명도 없다 → 첫 관리자 계정을 만드는 화면으로 */
  setupRequired: boolean;
  user: User | null;
}

export const memberPatchSchema = z
  .object({
    role: roleSchema.optional(),
    status: z.enum(["active", "disabled"]).optional(),
  })
  .refine((v) => v.role !== undefined || v.status !== undefined);
export type MemberPatch = z.infer<typeof memberPatchSchema>;

// ---------------------------------------------------------------------------------------------
// 초대
// ---------------------------------------------------------------------------------------------

export const createInviteSchema = z.object({
  role: roleSchema.default("member"),
  /** 초대 링크가 살아 있는 시간 */
  expiresInHours: z.number().int().min(1).max(24 * 30).default(48),
});
export type CreateInvite = z.input<typeof createInviteSchema>;

export type InviteState = "active" | "used" | "expired" | "revoked";

export interface Invite {
  id: string;
  role: Role;
  state: InviteState;
  createdBy: string;
  createdAt: string;
  expiresAt: string;
  usedBy: string | null;
  usedAt: string | null;
}

/** 만든 직후에만 토큰을 돌려준다 (서버에는 해시만 남는다) */
export interface CreatedInvite extends Invite {
  token: string;
}

export interface InviteInfo {
  valid: boolean;
  reason: "notfound" | "used" | "expired" | "revoked" | null;
  role: Role | null;
  invitedBy: string | null;
  expiresAt: string | null;
}

// ---------------------------------------------------------------------------------------------
// 시스템
// ---------------------------------------------------------------------------------------------

export interface HealthResponse {
  status: "ok";
  version: string;
  uptimeSec: number;
  time: string;
}

export interface ClaudeCliStatus {
  /** cli.js 가 있는가 */
  present: boolean;
  path: string | null;
  /** `claude --version` 의 출력. 실행하지 못하면 null */
  version: string | null;
  error: string | null;
}

export interface SystemInfo {
  version: string;
  nodeVersion: string;
  sqliteVersion: string;
  platform: string;
  arch: string;
  hostname: string;
  cpuModel: string;
  cpuCount: number;
  totalMemMb: number;
  freeMemMb: number;
  /** 서버 프로세스가 쓰는 메모리 */
  rssMb: number;
  uptimeSec: number;
  paths: { dataDir: string; binDir: string; webDist: string };
  dataDirWritable: boolean;
  /** 요청이 어떤 경로로 들어왔는지 (역방향 프록시 확인용) */
  request: { protocol: string; host: string; ip: string };
  realtimeClients: number;
  claude: ClaudeCliStatus;
}

// ---------------------------------------------------------------------------------------------
// 가계부
// ---------------------------------------------------------------------------------------------
//
// 가계부는 엑셀처럼 표로 적는다.
//  - 구성원은 달마다 표를 여러 개 만든다. 표를 만들 때 어떤 열을 쓸지 고른다
//  - 공개 범위는 표 단위다. 가족 공개인 표만 통합 가계부에 들어간다
//  - 달이 바뀌면 지난달의 표가 그대로 복제되고, "고정비"로 표시한 줄만 내용까지 따라온다

/** 귀속 월 "2026-11". 가계부는 월 단위로 적고 정산한다 */
export const yearMonthSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);

export const LEDGER_KINDS = ["expense", "income"] as const;
export const ledgerKindSchema = z.enum(LEDGER_KINDS);
export type LedgerKind = z.infer<typeof ledgerKindSchema>;

export const LEDGER_AMOUNT_MAX = 999_999_999_999;
export const LEDGER_TEXT_MAX = 100;
export const LEDGER_CATEGORY_NAME_MAX = 20;
export const LEDGER_TABLE_NAME_MAX = 30;

/** 분류는 가족이 함께 쓴다 (구성원마다 다르면 통합 가계부에서 모아 볼 수 없다) */
export interface LedgerCategory {
  id: string;
  kind: LedgerKind;
  name: string;
  sort: number;
  /** 숨긴 분류: 새로 고를 수 없고, 이미 적은 줄에는 그대로 남는다 */
  archived: boolean;
  /** 분류의 색 ("#rrggbb"). 표의 분류 칸을 이 색으로 옅게 칠한다. 정하지 않았으면 null */
  color: string | null;
  /**
   * 고정 분류: 이름을 바꾸거나 숨길 수 없다 (색은 정할 수 있다). 보통의 분류는 null.
   *  loan: "원리금". 줄의 분류로 고르면 등록해 둔 대출에서 원리금을 가져온다
   */
  system: LedgerSystemCategory | null;
}

export const LEDGER_SYSTEM_CATEGORIES = ["loan"] as const;
export type LedgerSystemCategory = (typeof LEDGER_SYSTEM_CATEGORIES)[number];
/** 고정 분류 '원리금'의 이름 (지출) */
export const LEDGER_LOAN_CATEGORY_NAME = "원리금";

/** 분류의 색: "#3b82f6" 같은 여섯 자리 색값 */
export const ledgerColorSchema = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/)
  .transform((v) => v.toLowerCase());

export const createCategorySchema = z.object({
  kind: ledgerKindSchema,
  name: z.string().trim().min(1).max(LEDGER_CATEGORY_NAME_MAX),
});
export type CreateCategory = z.input<typeof createCategorySchema>;

export const patchCategorySchema = z
  .object({
    name: z.string().trim().min(1).max(LEDGER_CATEGORY_NAME_MAX).optional(),
    archived: z.boolean().optional(),
    /** null 이면 색을 지운다 */
    color: ledgerColorSchema.nullable().optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined));
export type PatchCategory = z.infer<typeof patchCategorySchema>;

/**
 * 표에 둘 수 있는 열. 화면에는 이 순서로 놓인다.
 *  kind:  수입/지출 구분. 이 열이 없는 표는 표의 defaultKind 한 가지로만 적는다
 *  fixed: 고정비. 켠 줄은 다음 달 표로 내용까지 복사된다
 */
export const LEDGER_COLUMNS = [
  "date",
  "name",
  "memo",
  "kind",
  "category",
  "method",
  "amount",
  "fixed",
] as const;
export const ledgerColumnSchema = z.enum(LEDGER_COLUMNS);
export type LedgerColumn = z.infer<typeof ledgerColumnSchema>;

export const LEDGER_COLUMN_LABELS: Record<LedgerColumn, string> = {
  date: "날짜",
  name: "사용내역",
  memo: "설명",
  kind: "구분",
  category: "분류",
  method: "결제수단",
  amount: "금액",
  fixed: "고정비",
};

/** 처음 표를 만들 때 골라져 있는 열 */
export const LEDGER_DEFAULT_COLUMNS: LedgerColumn[] = ["date", "name", "category", "amount", "fixed"];

/** 고른 열을 화면 순서로 맞추고 겹친 것을 뺀다. 금액 열은 반드시 있어야 한다 (합계를 낼 수 없으면 가계부가 아니다) */
export const ledgerColumnsSchema = z
  .array(ledgerColumnSchema)
  .refine((cols) => cols.includes("amount"))
  .transform((cols) => LEDGER_COLUMNS.filter((c) => cols.includes(c)));

/** 열을 놓는 순서: 겹친 것을 빼고, 빠진 열은 뒤에 붙여 여덟 열이 모두 들어 있게 한다 */
export const ledgerColumnOrderSchema = z
  .array(ledgerColumnSchema)
  .max(LEDGER_COLUMNS.length * 2)
  .transform((list) => {
    const order = list.filter((c, i) => list.indexOf(c) === i);
    return [...order, ...LEDGER_COLUMNS.filter((c) => !order.includes(c))];
  });

/** 표의 한 줄. 표에 없는 열의 값은 비어 있다 (열을 뺐다가 다시 넣으면 값이 돌아온다) */
export interface LedgerRow {
  id: string;
  tableId: string;
  /** 표 안에서의 순서 (작은 것부터) */
  position: number;
  /** "2026-11-18". 그 표의 달 안이어야 한다 */
  date: string | null;
  name: string;
  memo: string;
  kind: LedgerKind | null;
  categoryId: string | null;
  method: string;
  /** 원 단위 정수. 아직 적지 않았으면 null (합계에 들어가지 않는다) */
  amount: number | null;
  fixed: boolean;
  updatedAt: string;
}

/** 줄에 적는 값들 */
export type LedgerRowCells = Pick<
  LedgerRow,
  "date" | "name" | "memo" | "kind" | "categoryId" | "method" | "amount" | "fixed"
>;

export const LEDGER_EMPTY_CELLS: LedgerRowCells = {
  date: null,
  name: "",
  memo: "",
  kind: null,
  categoryId: null,
  method: "",
  amount: null,
  fixed: false,
};

const ledgerText = z.string().trim().max(LEDGER_TEXT_MAX);

/** 줄 고치기: 바꿀 칸만 보낸다 */
export const ledgerRowPatchSchema = z
  .object({
    date: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .nullable(),
    name: ledgerText,
    memo: ledgerText,
    kind: ledgerKindSchema.nullable(),
    categoryId: z.string().min(1).max(64).nullable(),
    method: ledgerText,
    amount: z.number().int().min(0).max(LEDGER_AMOUNT_MAX).nullable(),
    fixed: z.boolean(),
  })
  .partial();
export type LedgerRowPatch = z.infer<typeof ledgerRowPatchSchema>;

/** 줄 만들기. beforeRowId 를 주면 그 줄 바로 위에 끼워 넣고, 없으면 맨 아래에 붙인다 */
export const createLedgerRowSchema = ledgerRowPatchSchema.extend({
  beforeRowId: z.string().min(1).max(64).nullable().optional(),
});
export type CreateLedgerRow = z.infer<typeof createLedgerRowSchema>;

export interface LedgerTable {
  id: string;
  ownerId: string;
  yearMonth: string;
  name: string;
  /** 표 단위의 공개 범위. family 면 통합 가계부에 들어간다 */
  visibility: Visibility;
  /** 이 표가 쓰는 열: 어느 화면에서든 하나라도 보이는 열 (wideColumns 와 mobileColumns 를 합친 것). 합계와 구분은 이것을 따른다 */
  columns: LedgerColumn[];
  /** 태블릿·PC 에서 보이는 열 (columns 의 일부) */
  wideColumns: LedgerColumn[];
  /** 휴대폰에서 보이는 열 (columns 의 일부). 좁은 화면에는 꼭 볼 열만 둘 수 있다 */
  mobileColumns: LedgerColumn[];
  /** 열을 놓는 순서 (여덟 열 모두. 보이는 열을 이 순서로 놓는다). 열 이름을 끌어 바꾼다 */
  columnOrder: LedgerColumn[];
  /** "구분" 열이 없는 표에서 모든 줄의 종류. 열이 있으면 종류를 고르지 않은 줄에 쓴다 */
  defaultKind: LedgerKind;
  /** 표의 아이콘: 이름에 어울리는 이모지 하나 (AI 가 고르거나, 이름에 든 말로 정한다). 없으면 null */
  icon: string | null;
  sort: number;
  rows: LedgerRow[];
}

export const createLedgerTableSchema = z.object({
  yearMonth: yearMonthSchema,
  name: z.string().trim().min(1).max(LEDGER_TABLE_NAME_MAX),
  columns: ledgerColumnsSchema,
  /** 태블릿·PC 와 휴대폰에서 보일 열. 주면 columns 는 둘을 합친 것이 된다. 주지 않으면 어디서나 columns 가 보인다 */
  wideColumns: ledgerColumnsSchema.optional(),
  mobileColumns: ledgerColumnsSchema.optional(),
  defaultKind: ledgerKindSchema.default("expense"),
  visibility: visibilitySchema.default("private"),
});
export type CreateLedgerTable = z.input<typeof createLedgerTableSchema>;

/**
 * 표 병합 (2026-11-26, 사용자가 정함): 한 표(source)의 줄을 다른 표(주소의 표)의 끝에 붙인다. 내 표끼리, 같은 달끼리만.
 * deleteSource 를 켜면 줄을 내준 표를 지운다. 끄면 그 표는 그대로 남는다 (줄이 두 표에 다 있게 된다)
 */
export const ledgerMergeSchema = z.object({
  sourceId: z.string().min(1).max(64),
  deleteSource: z.boolean().default(false),
});

export const patchLedgerTableSchema = z
  .object({
    name: z.string().trim().min(1).max(LEDGER_TABLE_NAME_MAX).optional(),
    columns: ledgerColumnsSchema.optional(),
    wideColumns: ledgerColumnsSchema.optional(),
    mobileColumns: ledgerColumnsSchema.optional(),
    columnOrder: ledgerColumnOrderSchema.optional(),
    defaultKind: ledgerKindSchema.optional(),
    visibility: visibilitySchema.optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined));
export type PatchLedgerTable = z.input<typeof patchLedgerTableSchema>;

export interface LedgerTotals {
  income: number;
  expense: number;
  /** 수입 - 지출 */
  balance: number;
}

export interface LedgerCategoryTotal {
  /** 분류를 고르지 않은 줄은 null 로 모은다 */
  categoryId: string | null;
  kind: LedgerKind;
  total: number;
  count: number;
}

/** 줄이 수입인지 지출인지: "구분" 열이 있으면 줄에서 고른 것, 없거나 고르지 않았으면 표의 종류 */
export function ledgerRowKind(
  table: Pick<LedgerTable, "columns" | "defaultKind">,
  row: Pick<LedgerRowCells, "kind">,
): LedgerKind {
  return table.columns.includes("kind") ? (row.kind ?? table.defaultKind) : table.defaultKind;
}

/** 아무것도 적지 않은 줄인가 */
export function ledgerRowIsBlank(row: LedgerRowCells): boolean {
  return (
    row.date === null &&
    !row.name &&
    !row.memo &&
    row.kind === null &&
    row.categoryId === null &&
    !row.method &&
    row.amount === null &&
    !row.fixed
  );
}

/**
 * 표들의 합과 분류별 합. 금액을 적은 줄만 센다.
 * 서버(통합 가계부)와 화면(적는 즉시 바뀌는 합계)이 같은 계산을 쓴다.
 */
export function summarizeLedger(
  tables: (Pick<LedgerTable, "columns" | "defaultKind"> & { rows: LedgerRowCells[] })[],
): { totals: LedgerTotals; byCategory: LedgerCategoryTotal[] } {
  const totals: LedgerTotals = { income: 0, expense: 0, balance: 0 };
  const map = new Map<string, LedgerCategoryTotal>();
  for (const table of tables) {
    const hasCategory = table.columns.includes("category");
    for (const row of table.rows) {
      if (row.amount === null) continue;
      const kind = ledgerRowKind(table, row);
      totals[kind] += row.amount;
      const categoryId = hasCategory ? row.categoryId : null;
      const key = `${kind}:${categoryId ?? ""}`;
      const c = map.get(key) ?? { categoryId, kind, total: 0, count: 0 };
      c.total += row.amount;
      c.count++;
      map.set(key, c);
    }
  }
  totals.balance = totals.income - totals.expense;
  return { totals, byCategory: [...map.values()].sort((a, b) => b.total - a.total) };
}

/** 내 가계부의 한 달 */
export interface LedgerMonthView {
  yearMonth: string;
  /** 이 달의 정산 완료 알림을 가족에게 (마지막으로) 보낸 때. 보낸 적이 없으면 null. 알림을 보내도 달은 잠기지 않는다 */
  settledAt: string | null;
  tables: LedgerTable[];
  /** 이 달에 표가 없고 앞선 달에 표가 있다 → "지난달 표 가져오기"를 쓸 수 있다 */
  canImportPrevious: boolean;
}

export interface FamilyLedgerMember {
  userId: string;
  name: string;
  /** 이 구성원이 이 달의 정산 완료 알림을 보낸 때 (보낸 적이 없으면 null) */
  settledAt: string | null;
  /** 이 구성원이 공개한 표의 합 */
  income: number;
  expense: number;
}

/** 통합 가계부의 한 달: 구성원들이 "가족 공개"로 둔 표만 모은다 */
export interface FamilyLedgerView {
  yearMonth: string;
  tables: LedgerTable[];
  totals: LedgerTotals;
  byCategory: LedgerCategoryTotal[];
  members: FamilyLedgerMember[];
}

/**
 * 가계부 초기화 (2026-11-26, 사용자가 정함). 되돌릴 수 없으므로 실수로 누르지 않게, 이 말을 손으로 적어야 한다.
 *  - mine: 내 표와 줄을 모든 달에서 지운다. 다른 구성원의 가계부와, 가족이 함께 쓰는 분류 · 결제수단은 그대로다. 누구나 자기 것을 한다
 *  - all: 모든 구성원의 표와 줄을 지우고, 분류와 결제수단을 처음 설치했을 때의 목록으로 되돌린다. 관리자만 한다
 */
export const LEDGER_RESET_WORD = "초기화";
export const LEDGER_RESET_SCOPES = ["mine", "all"] as const;
export type LedgerResetScope = (typeof LEDGER_RESET_SCOPES)[number];
/**
 * 초기화할 항목 (2026-11-26, 사용자가 정함: 어떤 항목을 초기화할지 고른다).
 *  tables: 표와 줄, 달의 기록 · loans: 대출 (납입 · 중도상환 내역째) · assets: 자산
 *  settings: 분류와 결제수단을 처음 목록으로 (가족 전체에서만. 가족이 함께 쓰는 것이라)
 */
export const LEDGER_RESET_ITEMS = ["tables", "loans", "assets", "settings"] as const;
export type LedgerResetItem = (typeof LEDGER_RESET_ITEMS)[number];
export const ledgerResetSchema = z
  .object({
    scope: z.enum(LEDGER_RESET_SCOPES),
    /** 화면에서 손으로 적은 말. 서버도 다시 확인한다 */
    confirm: z.literal(LEDGER_RESET_WORD),
    /** 지울 항목. 하나 이상 */
    items: z.array(z.enum(LEDGER_RESET_ITEMS)).min(1),
  })
  .refine((v) => v.scope === "all" || !v.items.includes("settings"));
export interface LedgerResetResult {
  scope: LedgerResetScope;
  items: LedgerResetItem[];
  /** 지운 표의 수 */
  tables: number;
  /** 지운 대출의 수 */
  loans: number;
  /** 지운 자산의 수 */
  assets: number;
}

/** 통계에서 한 번에 볼 수 있는 가장 긴 기간 (달의 수) */
export const LEDGER_TREND_MONTHS_MAX = 60;
/** 통계의 처음 기간: 이번 달까지 열두 달 */
export const LEDGER_TREND_MONTHS_DEFAULT = 12;

/** 가계부 통계의 분류별 월별 추이: 고른 기간(시작 달 ~ 끝 달)에 가족이 공개한 표의 지출을 달마다 (오래된 달부터) */
export interface LedgerTrend {
  /** 기간의 달들 "2025-12" … "2026-11" */
  months: string[];
  /** 달마다의 지출 합 */
  total: number[];
  /** 분류마다 달마다의 지출. 그 기간에 지출이 있는 분류만. 분류를 고르지 않은 지출은 categoryId 가 null */
  categories: { categoryId: string | null; totals: number[] }[];
}

/** 결제수단 프리셋: 가계부 설정에 등록해 두고, 표의 결제수단 칸에서 고른다 (가족이 함께 쓴다) */
export interface LedgerMethod {
  id: string;
  name: string;
}
export const LEDGER_METHOD_NAME_MAX = 20;
export const LEDGER_METHODS_MAX = 40;
export const createLedgerMethodSchema = z.object({
  name: z.string().trim().min(1).max(LEDGER_METHOD_NAME_MAX),
});

/**
 * 이름·내용 칸의 자동 완성에 쓸 값들: 내가 지금까지(다른 표, 지난 달들 포함) 적은 것.
 * 자주 적은 것, 최근에 적은 것이 앞에 온다. 남이 적은 값은 들어가지 않는다.
 */
export interface LedgerAutocomplete {
  name: string[];
  memo: string[];
  /** 결제수단: 가계부 설정에 등록한 것(프리셋)이 앞에, 그 뒤에 내가 적었던 것 */
  method: string[];
  /**
   * 이름마다, 전에 그 이름으로 적었을 때의 구분과 분류 (가장 최근 것).
   * 이름을 적으면 구분·분류를 이것으로 채운다. 구분도 분류도 고른 적이 없는 이름은 들어 있지 않다
   */
  defaults: LedgerNameDefault[];
}

export interface LedgerNameDefault {
  name: string;
  kind: LedgerKind;
  /** 그 이름으로 분류를 고른 적이 없으면 null */
  categoryId: string | null;
}

// ---- Excel 에서 가져오기 ----

/** 가져올 Excel 파일의 최대 크기 */
export const LEDGER_IMPORT_FILE_MAX_BYTES = 10 * 1024 * 1024;
/** 한 번에 만드는 표의 수와, 표 하나의 줄 수 */
export const LEDGER_IMPORT_TABLES_MAX = 40;
export const LEDGER_IMPORT_ROWS_MAX = 1000;

/** Excel 의 표에서 읽은 줄. 분류는 아직 이름(글)이다: 가져올 때 가계부의 분류와 잇는다 */
export const ledgerImportRowSchema = z.object({
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable(),
  name: ledgerText,
  memo: ledgerText,
  kind: ledgerKindSchema.nullable(),
  category: z.string().trim().max(LEDGER_CATEGORY_NAME_MAX),
  method: ledgerText,
  amount: z.number().int().min(0).max(LEDGER_AMOUNT_MAX).nullable(),
  fixed: z.boolean(),
});
export type LedgerImportRow = z.infer<typeof ledgerImportRowSchema>;

/** Excel 의 표 하나를 가계부의 표로 옮긴 것 (아직 만들지 않았다) */
export interface LedgerImportTable {
  /** 표가 있던 시트 */
  sheet: string;
  name: string;
  /** Excel 의 머리글 (무엇이 들어 있었는지 보여 주는 데 쓴다) */
  headers: string[];
  /** 가계부의 표에 둘 열 */
  columns: LedgerColumn[];
  defaultKind: LedgerKind;
  rows: LedgerImportRow[];
}

/** Excel 파일을 읽은 결과: 가져올 수 있는 표들 */
export interface LedgerImportPreview {
  tables: LedgerImportTable[];
}

export const ledgerImportLinkSchema = z.object({
  yearMonth: yearMonthSchema,
  url: z.string().trim().min(10).max(1000),
});

export const ledgerImportSchema = z.object({
  yearMonth: yearMonthSchema,
  /** 표에 적힌 분류 가운데 가계부에 없는 것을 새로 만든다 (끄면 그 칸은 비워 둔다) */
  createCategories: z.boolean().default(true),
  tables: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(LEDGER_TABLE_NAME_MAX),
        columns: ledgerColumnsSchema,
        defaultKind: ledgerKindSchema,
        rows: z.array(ledgerImportRowSchema).max(LEDGER_IMPORT_ROWS_MAX),
      }),
    )
    .min(1)
    .max(LEDGER_IMPORT_TABLES_MAX),
});
export type LedgerImportInput = z.input<typeof ledgerImportSchema>;

export interface LedgerImportResult {
  month: LedgerMonthView;
  tables: number;
  rows: number;
  /** 새로 만든 분류의 수 */
  categories: number;
}

// ---- 표에 가져오기 (Excel · CSV · 이미지의 내용을 이미 있는 표의 줄로) ----

/** 한 번에 읽는 이미지의 수와, 한 장의 최대 크기 */
export const LEDGER_FILL_IMAGES_MAX = 8;
export const LEDGER_FILL_IMAGE_MAX_BYTES = 3 * 1024 * 1024;

export const LEDGER_FILL_FILE_TYPES = ["xlsx", "csv"] as const;
export type LedgerFillFileType = (typeof LEDGER_FILL_FILE_TYPES)[number];

/** 파일 안의 표 하나 (Excel 에 표나 시트가 여럿일 때 고른다) */
export interface LedgerFillSource {
  index: number;
  sheet: string;
  name: string;
  headers: string[];
  /** 줄의 수 (머리글을 뺀 대략의 수) */
  rows: number;
}

/**
 * 파일이나 이미지를 읽은 결과: 표에 넣을 줄들 (아직 넣지 않았다. 구성원이 보고 넣는다).
 * 줄에는 가계부의 모든 칸이 있다: 표에서 가려 둔 열에 해당하는 값도 버리지 않고 함께 넣는다.
 */
export interface LedgerFillPreview {
  /** 파일 안의 표들. 둘이 넘으면 하나를 골라 다시 읽는다 */
  sources: LedgerFillSource[];
  /** 읽은 표 (sources 의 index). 아직 고르지 않았으면 null (rows 는 비어 있다) */
  source: number | null;
  rows: LedgerImportRow[];
  /** AI 가 도왔는가 (꺼져 있거나 답을 받지 못하면 머리글의 이름으로만 맞춘다) */
  ai: boolean;
  /** 덧붙여 알릴 말 (다른 달의 줄을 뺐다, AI 없이 맞췄다 …) */
  notes: string[];
}

export const ledgerFillImagesSchema = z.object({
  images: z
    .array(z.string().min(100).max(Math.ceil((LEDGER_FILL_IMAGE_MAX_BYTES * 4) / 3) + 64))
    .min(1)
    .max(LEDGER_FILL_IMAGES_MAX),
});

export const ledgerFillRowsSchema = z.object({
  rows: z.array(ledgerImportRowSchema).min(1).max(LEDGER_IMPORT_ROWS_MAX),
  /** 줄에 적힌 분류 가운데 가계부에 없는 것을 새로 만든다 (끄면 그 칸은 비워 둔다) */
  createCategories: z.boolean().default(false),
});
export type LedgerFillRowsInput = z.input<typeof ledgerFillRowsSchema>;

export interface LedgerFillResult {
  month: LedgerMonthView;
  rows: number;
  /** 새로 만든 분류의 수 */
  categories: number;
}

// ---- AI: 분류 자동 채우기, 가계부 조언 ----

/** AI 가 분류를 채운 결과 */
export interface LedgerClassifyResult {
  month: LedgerMonthView;
  /** 채울 것이 있던 줄의 수 (분류가 비어 있고 이름이나 내용이 적힌 줄) */
  candidates: number;
  /** 그 가운데 무언가를 채운 줄의 수 */
  filled: number;
  /** 한 번에 다 보지 못해 남은 줄의 수 (다시 누르면 이어서 채운다) */
  left: number;
}

export interface LedgerAdviceItem {
  title: string;
  detail: string;
}

/** AI 의 가계부 조언 */
export interface LedgerAdvice {
  /** 이 달의 씀씀이를 두세 문장으로 */
  summary: string;
  /** 눈에 띄는 점 (어디에 많이 썼는지) */
  findings: LedgerAdviceItem[];
  /** 해 볼 만한 것 */
  tips: LedgerAdviceItem[];
}

/** 말로 적은 내용을 AI 가 줄로 바꾼 제안. 구성원이 확인해야 표에 들어간다 */
export interface LedgerSuggestion {
  date: string | null;
  kind: LedgerKind;
  amount: number;
  /** 맞는 분류를 찾지 못했으면 null */
  categoryId: string | null;
  memo: string;
}

export const LEDGER_ASSIST_TEXT_MAX = 500;

export const ledgerAssistSchema = z.object({
  text: z.string().trim().min(1).max(LEDGER_ASSIST_TEXT_MAX),
  /** 줄을 넣을 표. 표의 달 밖의 날짜는 제안에서 뺀다 */
  tableId: z.string().min(1).max(64),
  /** 이 기기의 오늘 날짜 ("어제", "지난주 금요일" 을 풀 때 기준) */
  today: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});
export type LedgerAssistInput = z.infer<typeof ledgerAssistSchema>;

export interface LedgerAssistResult {
  suggestions: LedgerSuggestion[];
}

// ---------------------------------------------------------------------------------------------
// AI
// ---------------------------------------------------------------------------------------------

/**
 * AI 를 어떻게 부를지.
 *  off: 쓰지 않는다
 *  nas: 패키지에 든 Claude Code 를 NAS 가 직접 실행한다 (Claude 구독 토큰)
 *  api: Claude API 로 요청한다 (API 키, 쓴 만큼 요금)
 */
export const AI_PROVIDERS = ["off", "nas", "api"] as const;
export const aiProviderSchema = z.enum(AI_PROVIDERS);
export type AiProvider = z.infer<typeof aiProviderSchema>;

export const AI_MODELS = ["opus", "sonnet", "haiku"] as const;
export const aiModelSchema = z.enum(AI_MODELS);
export type AiModel = z.infer<typeof aiModelSchema>;

/** 관리자 화면에 보여 주는 AI 설정. 토큰과 키는 내주지 않고 있는지만 알린다 */
export interface AiSettingsView {
  provider: AiProvider;
  model: AiModel;
  tokenSet: boolean;
  apiKeySet: boolean;
  /** 패키지에 든 Claude Code */
  nas: ClaudeCliStatus;
  /** 지금 설정으로 AI 기능을 쓸 수 있는가 */
  enabled: boolean;
  /** 마지막 실패 이유 (성공하면 지워진다) */
  lastError: string | null;
}

export const aiSettingsPatchSchema = z
  .object({
    provider: aiProviderSchema.optional(),
    model: aiModelSchema.optional(),
    /** `claude setup-token` 이 만든 값. 빈 글자는 지우기 */
    claudeOAuthToken: z.string().max(4000).optional(),
    /** 빈 글자는 지우기 */
    anthropicApiKey: z.string().max(400).optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined));
export type AiSettingsPatch = z.infer<typeof aiSettingsPatchSchema>;

export interface AiTestResult {
  ok: boolean;
  message: string;
}

// ---------------------------------------------------------------------------------------------
// 음성 (Fish Audio): 글 읽어 주기(TTS)와 말 받아 적기(STT)
// ---------------------------------------------------------------------------------------------

/**
 * 글을 읽어 주는 Fish Audio 모델 (요청의 model 머리글).
 * s2.1-pro-free 는 무료 개발자 등급에서 쓰는 것이다
 */
export const FISH_TTS_MODELS = ["s2.1-pro", "s2.1-pro-free", "s2-pro", "s1"] as const;
export const fishTtsModelSchema = z.enum(FISH_TTS_MODELS);
export type FishTtsModel = z.infer<typeof fishTtsModelSchema>;

/** 관리자 화면에 보여 주는 Fish Audio 설정. API 키는 내주지 않고 있는지만 알린다 */
export interface FishSettingsView {
  apiKeySet: boolean;
  ttsModel: FishTtsModel;
  /** 읽어 줄 목소리의 id (Fish Audio 의 음성 모델 id). 비어 있으면 모델의 기본 목소리 */
  voiceId: string;
  /** 키가 있어 음성 기능을 쓸 수 있는가 */
  enabled: boolean;
}

/** Fish Audio 에 남은 충전금 (API credit). 관리자 화면에 보여 준다 */
export interface FishBalance {
  /** 남은 금액. Fish Audio 가 준 값 그대로의 수 (미국 달러로 충전하고 달러로 깎인다) */
  credit: number;
  /** 확인한 시각 */
  checkedAt: string;
}

export const fishSettingsPatchSchema = z
  .object({
    /** 빈 글자는 지우기 */
    apiKey: z.string().max(400).optional(),
    ttsModel: fishTtsModelSchema.optional(),
    /** 빈 글자는 기본 목소리 */
    voiceId: z.string().max(100).optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined));
export type FishSettingsPatch = z.infer<typeof fishSettingsPatchSchema>;

export interface FishTestResult {
  ok: boolean;
  message: string;
}

/** 한 번에 읽어 주는 글의 최대 길이 */
export const TTS_TEXT_MAX = 2000;
/** 읽을 글의 언어. auto 는 Fish Audio 가 알아서 고른다 (책 번역의 원문 낱말처럼 한국어가 아닌 글) */
export const TTS_LANGS = ["ko", "en", "auto"] as const;
export type TtsLang = (typeof TTS_LANGS)[number];
/** lang 을 주지 않으면 한국어로 읽는다 */
export const ttsRequestSchema = z.object({
  text: z.string().trim().min(1).max(TTS_TEXT_MAX),
  lang: z.enum(TTS_LANGS).optional(),
});

/** 받아 적은 말 */
export interface SttResult {
  text: string;
}

// ---------------------------------------------------------------------------------------------
// 학습: 문제집 사진을 찍으면 AI 가 채점하고 문제마다 설명한다
// ---------------------------------------------------------------------------------------------

/** 고를 수 있는 학습 연령 (만 나이). STUDY_AGE_ADULT 는 "성인"을 뜻한다 */
export const STUDY_AGE_MIN = 5;
export const STUDY_AGE_ADULT = 19;

/**
 * 구성원마다의 학습 설정.
 * 학습 연령을 정하면 학습의 모든 설명(문제집 채점의 풀이·조언·질문의 답, 책 번역의 번역문·낱말 설명)을 그 나이의 눈높이에 맞춘다
 */
export interface StudyProfile {
  /** 학습 연령 (만 나이, STUDY_AGE_MIN ~ STUDY_AGE_ADULT). 정하지 않았으면 null */
  age: number | null;
}

export const studyProfileSchema = z.object({
  age: z.number().int().min(STUDY_AGE_MIN).max(STUDY_AGE_ADULT).nullable(),
});

/** 학습 연령을 말로: "만 9세 (초등학교 3학년쯤)", "성인". 화면의 고르는 칸과 AI 에 알리는 글이 함께 쓴다 */
export function studyAgeLabel(age: number): string {
  if (age >= STUDY_AGE_ADULT) return "성인";
  const school =
    age <= 6
      ? "유치원"
      : age <= 12
        ? `초등학교 ${age - 6}학년쯤`
        : age <= 15
          ? `중학교 ${age - 12}학년쯤`
          : `고등학교 ${age - 15}학년쯤`;
  return `만 ${age}세 (${school})`;
}

/**
 * 채점한 사진 한 장의 상태.
 *  grading: AI 가 채점하는 중 (NAS 에서는 1~2분 걸릴 수 있다. 끝나면 study.changed 로 알린다)
 *  done:    채점 끝
 *  failed:  채점하지 못했다 (error 에 이유)
 */
export const STUDY_STATUSES = ["grading", "done", "failed"] as const;
export type StudyStatus = (typeof STUDY_STATUSES)[number];

/**
 * 사진 한 장의 채점 상태. 사진은 올린 순서대로 한 장씩 채점한다.
 *  pending: 차례를 기다린다 / grading: 채점하는 중 / done: 끝 / failed: 채점하지 못했다 (error 에 이유)
 * 기록의 상태(StudyStatus)는 여기서 나온다: 끝나지 않은 사진이 있으면 grading,
 * 모두 끝났고 한 장이라도 채점했으면 done, 한 장도 채점하지 못했으면 failed.
 */
export const STUDY_PAGE_STATUSES = ["pending", "grading", "done", "failed"] as const;
export type StudyPageStatus = (typeof STUDY_PAGE_STATUSES)[number];
export interface StudyPage {
  status: StudyPageStatus;
  error: string;
}

/**
 * 문제 하나의 채점 결과.
 *  correct: 맞았다 / wrong: 틀렸다 / blank: 풀지 않았다 / unsure: 글씨나 문제를 읽지 못해 판단하지 못했다
 */
export const STUDY_VERDICTS = ["correct", "wrong", "blank", "unsure"] as const;
export const studyVerdictSchema = z.enum(STUDY_VERDICTS);
export type StudyVerdict = z.infer<typeof studyVerdictSchema>;

/** 문제에 대해 묻고 답한 말 */
export interface StudyMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  /** pending: AI 가 답하는 중 / failed: 답하지 못했다 (text 에 이유) */
  status: "pending" | "done" | "failed";
  createdAt: string;
}

export interface StudyProblem {
  id: string;
  /** 몇 번째 사진의 문제인가 (1부터) */
  page: number;
  /** 문제집에 적힌 번호 ("3", "2-(1)") */
  label: string;
  /** 문제를 짧게 옮긴 것 */
  question: string;
  /** 학생이 적은 답 (읽은 대로) */
  studentAnswer: string;
  correctAnswer: string;
  verdict: StudyVerdict;
  /** 풀이 설명. 읽어 줄 수 있게 말로 풀어 쓴 글 */
  explanation: string;
  /** 사진에서 이 문제가 있는 자리. AI 가 알려 주지 않았으면(앞서 채점한 기록 포함) null */
  box: StudyBox | null;
  messages: StudyMessage[];
}

/**
 * 사진 속의 네모: [왼쪽, 위, 오른쪽, 아래]. 사진의 폭과 높이를 각각 1000 으로 본 값이다 (왼쪽 위가 0, 0).
 * AI 가 어림해 준 자리라 조금 어긋날 수 있다. 보여 줄 때는 둘레에 여유를 둔다
 */
export type StudyBox = [left: number, top: number, right: number, bottom: number];
export const STUDY_BOX_MAX = 1000;

export type StudyCounts = Record<StudyVerdict, number>;

/** 목록에 보여 주는 한 줄 */
export interface StudySessionSummary {
  id: string;
  /** AI 가 붙인 제목 (예: "분수의 덧셈") */
  title: string;
  /** 과목 (예: "수학") */
  subject: string;
  status: StudyStatus;
  error: string;
  /** 올린 사진의 수. 사진은 /api/study/sessions/<id>/images/<0부터의 번호> 로 받는다 */
  imageCount: number;
  /** 채점이 끝난(채점했거나 하지 못한) 사진의 수 */
  pagesDone: number;
  counts: StudyCounts;
  createdAt: string;
  updatedAt: string;
}

export interface StudySession extends StudySessionSummary {
  /** 전체에 대한 한두 마디 (모든 사진의 채점이 끝나면 붙는다) */
  comment: string;
  /** 사진마다의 채점 상태 (올린 순서대로) */
  pages: StudyPage[];
  /** 지문 사진의 수. 사진은 /api/study/sessions/<id>/passages/<0부터의 번호> 로 받는다 */
  passageCount: number;
  /**
   * 이 기록이 다루는 내용들 (면마다 AI 가 붙인 단원·내용의 이름을 겹치지 않게 모은 것).
   * 관련 강의를 찾는 검색어로 쓴다
   */
  topics: string[];
  /** 지금까지 채점한 문제들 (사진 순서대로). 채점하는 중에도 끝난 사진의 것부터 들어 있다 */
  problems: StudyProblem[];
}

/** 받는 사진의 종류와 크기 (화면이 줄여서 보낸다) */
export const STUDY_IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
export type StudyImageType = (typeof STUDY_IMAGE_TYPES)[number];
export const STUDY_IMAGE_MAX_BYTES = 4 * 1024 * 1024;
/** 한 번에 올리는 사진의 수 (이어지는 면들을 함께 올리고, 서버가 한 장씩 차례로 채점한다) */
export const STUDY_IMAGES_MAX = 20;
/** 한 번에 올리는 사진을 모두 합친 크기 */
export const STUDY_UPLOAD_MAX_BYTES = 24 * 1024 * 1024;

/**
 * 지문 사진의 수. 지문 사진은 문제가 가리키는 글이나 자료(읽기 지문, 표, 그림)를 따로 찍은 것이다.
 * 채점하지 않고, 문제 사진을 채점할 때마다 참고하라고 함께 보낸다 (그래서 많이 받지 않는다)
 */
export const STUDY_PASSAGES_MAX = 5;

export const createStudySessionSchema = z.object({
  /** 문제 사진들 (base64), 채점할 순서대로. 화면이 긴 변 2000px 안쪽의 JPEG 으로 줄여 보낸다 */
  images: z
    .array(z.string().min(100).max(Math.ceil((STUDY_IMAGE_MAX_BYTES * 4) / 3) + 16))
    .min(1)
    .max(STUDY_IMAGES_MAX),
  /** 지문 사진들 (base64). 없어도 된다 */
  passages: z
    .array(z.string().min(100).max(Math.ceil((STUDY_IMAGE_MAX_BYTES * 4) / 3) + 16))
    .max(STUDY_PASSAGES_MAX)
    .default([]),
});

export const STUDY_QUESTION_MAX = 500;
export const askStudySchema = z.object({ text: z.string().trim().min(1).max(STUDY_QUESTION_MAX) });
export type AskStudy = z.infer<typeof askStudySchema>;

/** 문제들의 채점 결과를 센다 */
export function countStudyVerdicts(problems: { verdict: StudyVerdict }[]): StudyCounts {
  const counts: StudyCounts = { correct: 0, wrong: 0, blank: 0, unsure: 0 };
  for (const p of problems) counts[p.verdict]++;
  return counts;
}

// ---------------------------------------------------------------------------------------------
// 책 번역: 책의 면들을 찍으면 AI 가 한국어로 옮기고, 소리로 읽어 주고, 낱말을 설명한다
// ---------------------------------------------------------------------------------------------

/**
 * 책 한 권(한 번에 올린 면들)의 상태. 면은 올린 순서대로 한 장씩 번역한다.
 *  translating: 번역하지 않은 면이 남아 있다 / done: 모두 끝났고 한 면이라도 번역했다 / failed: 한 면도 번역하지 못했다
 */
export const BOOK_STATUSES = ["translating", "done", "failed"] as const;
export type BookStatus = (typeof BOOK_STATUSES)[number];

/** 면 하나의 상태. pending: 차례를 기다린다 / translating: 번역하는 중 / done: 끝 / failed: 번역하지 못했다 (error 에 이유) */
export const BOOK_PAGE_STATUSES = ["pending", "translating", "done", "failed"] as const;
export type BookPageStatus = (typeof BOOK_PAGE_STATUSES)[number];

/** 사진 위의 자리는 사진의 가로와 세로를 각각 이 값으로 본 정수로 적는다 (사진을 어떤 크기로 보여 주든 맞는다) */
export const BOOK_COORD_MAX = 10000;
/**
 * 자리는 **바로 세운 틀**에서 적는다: 책이 기울게 찍혔으면, 사진을 그 가운데를 축으로 글줄이 가로가 되게 돌린 것이다
 * (BookLayout.angle 만큼 되돌리면 사진에서의 자리다). 돌리면 사진의 귀퉁이가 틀 밖으로 나가므로 0~BOOK_COORD_MAX 를 벗어날 수 있다
 */
export const BOOK_COORD_LOW = -5000;
export const BOOK_COORD_HIGH = 15000;
/** 책이 기운 각의 한도 (라디안, 40도쯤). 이보다 크게 기운 것은 재지 못한 것으로 보고 0 으로 둔다 */
export const BOOK_ANGLE_MAX = 0.7;
/** 한 번에 올리는 면의 수 */
export const BOOK_PAGES_MAX = 20;
/** 한 면에서 받는 낱말의 수와 낱말 하나의 길이 */
export const BOOK_WORDS_MAX = 1500;
export const BOOK_WORD_TEXT_MAX = 40;

/**
 * 사진에서 찾은 낱말 하나: [글자, 왼쪽, 위, 오른쪽, 아래, 줄]. 자리는 바로 세운 틀에서의 것이다.
 * 화면이 기기에서 글자 인식(OCR)으로 찾아 사진과 함께 올린다. 글자는 틀리게 읽혔을 수 있다 (자리를 아는 데 쓴다).
 * 줄은 같은 줄의 낱말끼리 같은 번호다 (BookLayout.lines 의 순번. 읽는 문장을 줄마다 띠로 표시하는 데 쓴다).
 */
export type BookWord = [text: string, x0: number, y0: number, x1: number, y1: number, line: number];

/**
 * 글줄 하나: [기준선의 왼쪽 끝 x, y, 오른쪽 끝 x, y, 기준선 위로의 높이, 아래로의 깊이]. 바로 세운 틀에서의 것이다.
 * 기준선은 글자들이 앉은 선이다. 바로 세운 뒤에도 줄마다 조금씩 남는 기울기(책이 휘었거나 비스듬히 찍혔을 때)를 따라
 * 형광펜을 긋는 데 쓴다. 높이와 깊이는 세로(BOOK_COORD_MAX)를 기준으로 한 값이다.
 */
export type BookLine = [x0: number, y0: number, x1: number, y1: number, up: number, down: number];

/** 한 면의 사진에서 글이 놓인 모양 (올린 뒤로 바뀌지 않는다) */
export interface BookLayout {
  /** 책이 사진에서 기운 각 (라디안, 시계 방향이 +). 바로 세운 틀을 사진의 가운데를 축으로 이만큼 돌리면 사진과 겹친다 */
  angle: number;
  /** 글줄들. 없으면(앞서 올린 책) 낱말의 네모로 대신한다 */
  lines: BookLine[];
  words: BookWord[];
}

/** 번역한 문장 하나 */
export interface BookSentence {
  /** 이 문장의 첫 낱말과 마지막 낱말 (그 면의 낱말 순번). 사진에서 자리를 찾지 못했으면 둘 다 -1 */
  from: number;
  to: number;
  /** 책에 적힌 그대로의 문장 */
  original: string;
  /** 한국어 번역 (소리로 읽어 준다) */
  ko: string;
}

export interface BookPage {
  status: BookPageStatus;
  error: string;
  /** 올린 사진의 크기 (px). 사진은 /api/books/<id>/pages/<1부터의 번호>/image */
  width: number;
  height: number;
  /** 사진에서 찾은 낱말의 수. 낱말들과 글줄은 /api/books/<id>/pages/<번호>/layout 으로 따로 받는다 (바뀌지 않는다) */
  wordCount: number;
  /** 번역한 문장들 (읽는 순서대로). 번역이 끝나야 들어 있다 */
  sentences: BookSentence[];
}

/** 목록에 보여 줄 책 한 권 */
export interface BookSummary {
  id: string;
  /** AI 가 붙인 제목 (첫 면을 번역해야 생긴다) */
  title: string;
  /** 원문의 언어 ("영어") */
  language: string;
  status: BookStatus;
  error: string;
  pageCount: number;
  /** 끝난 면의 수 (번역했거나 번역하지 못했거나) */
  pagesDone: number;
  createdAt: string;
  updatedAt: string;
}

export interface Book extends BookSummary {
  pages: BookPage[];
}

/** 낱말 하나의 설명 */
export interface BookWordNote {
  /** 설명하는 낱말이나 표현 (문장에 쓰인 모양. 숙어의 일부를 눌렀으면 숙어 전체) */
  word: string;
  /** 사전에 실리는 기본형 */
  base: string;
  /** 품사 ("동사") */
  pos: string;
  /** 이 문장에서의 뜻 (짧게) */
  meaning: string;
  /** 두세 문장의 설명 */
  explanation: string;
}

const bookCoordSchema = z.number().int().min(BOOK_COORD_LOW).max(BOOK_COORD_HIGH);
const bookSizeSchema = z.number().int().min(0).max(BOOK_COORD_MAX);

export const createBookSchema = z.object({
  /** 면들, 읽을 순서대로 */
  pages: z
    .array(
      z.object({
        /** 사진 (base64). 화면이 긴 변 1600px 안쪽의 JPEG 으로 줄여 보낸다 */
        image: z.string().min(100).max(Math.ceil((STUDY_IMAGE_MAX_BYTES * 4) / 3) + 16),
        width: z.number().int().min(1).max(10000),
        height: z.number().int().min(1).max(10000),
        /** 책이 사진에서 기운 각 (BookLayout.angle) */
        angle: z.number().min(-BOOK_ANGLE_MAX).max(BOOK_ANGLE_MAX).default(0),
        /** 글줄들 (BookLayout.lines) */
        lines: z
          .array(
            z.tuple([bookCoordSchema, bookCoordSchema, bookCoordSchema, bookCoordSchema, bookSizeSchema, bookSizeSchema]),
          )
          .max(BOOK_WORDS_MAX)
          .default([]),
        /** 기기에서 찾은 낱말들 (읽는 순서대로). 찾지 못했으면 빈 배열: 번역은 되고, 사진 위의 표시만 없다 */
        words: z
          .array(
            z.tuple([
              z.string().min(1).max(BOOK_WORD_TEXT_MAX),
              bookCoordSchema,
              bookCoordSchema,
              bookCoordSchema,
              bookCoordSchema,
              z.number().int().min(0).max(BOOK_WORDS_MAX),
            ]),
          )
          .max(BOOK_WORDS_MAX),
      }),
    )
    .min(1)
    .max(BOOK_PAGES_MAX),
});
export type CreateBook = z.input<typeof createBookSchema>;

/**
 * 낱말의 설명을 청한다. 둘 가운데 하나로 가리킨다:
 *  index: 사진에서 누른 낱말 (그 면의 낱말 순번)
 *  sentence + word: 문장의 글에서 누른 낱말 (문장의 순번과 그 낱말의 글자)
 */
export const explainBookWordSchema = z
  .object({
    index: z.number().int().min(0).max(BOOK_WORDS_MAX).optional(),
    sentence: z.number().int().min(0).max(1000).optional(),
    word: z.string().trim().min(1).max(BOOK_WORD_TEXT_MAX).optional(),
  })
  .refine((v) => v.index !== undefined || (v.sentence !== undefined && v.word !== undefined));
export type ExplainBookWord = z.infer<typeof explainBookWordSchema>;

// ---------------------------------------------------------------------------------------------
// 채팅: 가족 대화방 하나와, 구성원 둘 사이의 대화방
// ---------------------------------------------------------------------------------------------

/**
 * 대화방의 종류.
 *  family: 가족 대화방. 하나뿐이고 구성원 모두가 들어 있다
 *  direct: 두 구성원 사이의 대화방. 둘만 본다
 */
export const CHAT_ROOM_KINDS = ["family", "direct"] as const;
export type ChatRoomKind = (typeof CHAT_ROOM_KINDS)[number];

export const CHAT_TEXT_MAX = 2000;
/** 말 하나에 붙이는 사진의 크기 (화면이 줄여서 보낸다) */
export const CHAT_IMAGE_MAX_BYTES = 3 * 1024 * 1024;
/** 한 번에 받는 말의 수 */
export const CHAT_PAGE_SIZE = 50;

export interface ChatMessage {
  id: string;
  /** 보낸 순서대로 커지는 번호. 앞의 말을 더 받을 때와 어디까지 읽었는지 적을 때 쓴다 */
  seq: number;
  roomId: string;
  /** 보낸 구성원. AI 비서의 말은 null */
  senderId: string | null;
  text: string;
  /** 사진이 붙어 있으면 그 크기 (자리를 미리 잡는다). 사진은 /api/chat/messages/<id>/image 로 받는다 */
  image: { width: number; height: number } | null;
  /** AI 비서에게 물은 말인가 */
  askedAi: boolean;
  /** AI 비서의 말에만 뜻이 있다. pending: 답하는 중 / failed: 답하지 못했다 (text 에 이유). 그 밖의 말은 done */
  status: "pending" | "done" | "failed";
  /** 지운 말 (글과 사진은 비어 있다) */
  deleted: boolean;
  createdAt: string;
}

export interface ChatRoom {
  id: string;
  kind: ChatRoomKind;
  /** direct: 상대 구성원. active 가 false 면 지금은 쓰지 않는 계정이다 */
  peer: { id: string; name: string; active: boolean } | null;
  lastMessage: ChatMessage | null;
  /** 내가 아직 읽지 않은 말의 수 (내가 보낸 것은 세지 않는다) */
  unread: number;
}

/** 말 한 묶음 (오래된 것부터). hasMore 면 맨 앞의 seq 를 before 로 주어 그 앞의 것을 더 받는다 */
export interface ChatMessagePage {
  messages: ChatMessage[];
  hasMore: boolean;
}

export const sendChatSchema = z
  .object({
    text: z.string().trim().max(CHAT_TEXT_MAX).default(""),
    /** 붙이는 사진 (base64) 과 그 크기. 화면이 긴 변 1600px 안쪽의 JPEG 으로 줄여 보낸다 */
    image: z
      .object({
        data: z.string().min(100).max(Math.ceil((CHAT_IMAGE_MAX_BYTES * 4) / 3) + 16),
        width: z.number().int().min(1).max(20000),
        height: z.number().int().min(1).max(20000),
      })
      .optional(),
    /** AI 비서에게 묻는다: 이 말 뒤에 AI 비서의 답이 달린다 */
    askAi: z.boolean().default(false),
    /** 이 기기의 지금 시각 "2026-11-22T14:05" (AI 비서가 "오늘", "내일"을 풀 때 쓴다) */
    now: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/)
      .optional(),
  })
  .refine((v) => v.text.length > 0 || v.image !== undefined);
export type SendChat = z.input<typeof sendChatSchema>;

export const markChatReadSchema = z.object({ seq: z.number().int().min(0) });

// ---------------------------------------------------------------------------------------------
// 실시간 이벤트 (WebSocket /api/ws, 서버 → 클라이언트)
// ---------------------------------------------------------------------------------------------

export type ServerEvent =
  | { type: "hello"; userId: string; version: string; time: string }
  /** 역방향 프록시가 조용한 연결을 끊지 않도록 주기적으로 보낸다 */
  | { type: "ping"; time: string }
  | { type: "members.changed" }
  /** 가계부가 바뀌었다. 비공개 항목의 변경은 본인에게만 간다 */
  | { type: "ledger.changed"; yearMonth: string }
  /** 구성원이 그 달의 정산 완료 알림을 보냈다. 모두에게 간다 (열어 둔 화면에 알림을 띄운다) */
  | { type: "ledger.settled"; userId: string; name: string; yearMonth: string }
  /** 학습 기록이 바뀌었다 (채점이 끝났다, 질문의 답이 왔다). 본인에게만 간다 */
  | { type: "study.changed"; sessionId: string }
  /** 책 번역이 바뀌었다 (한 면의 번역이 끝났다, 지웠다). 본인에게만 간다 */
  | { type: "book.changed"; bookId: string }
  /** 책읽기의 준비가 나아갔다 (한 면의 글을 읽었다, 소리를 만들었다, 지웠다). 본인에게만 간다 */
  | { type: "reading.changed"; readingId: string }
  /** 시간표나 그 레퍼런스가 바뀌었다 (가족이 함께 본다: 모두에게 간다) */
  | { type: "timetable.changed" }
  /** 대화방에 새 말이 왔거나 말이 바뀌었다 (지웠다, AI 비서가 답을 마쳤다). 그 방의 구성원에게만 간다 */
  | { type: "chat.message"; message: ChatMessage }
  /** 내가 (다른 기기에서) 대화방을 읽었다. 본인에게만 간다 */
  | { type: "chat.read"; roomId: string };
