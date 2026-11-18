import { z } from "zod";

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

/** 귀속 월 "2026-11". 가계부는 월 단위로 적고 정산(마감)한다 */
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
}

export const createCategorySchema = z.object({
  kind: ledgerKindSchema,
  name: z.string().trim().min(1).max(LEDGER_CATEGORY_NAME_MAX),
});
export type CreateCategory = z.input<typeof createCategorySchema>;

export const patchCategorySchema = z
  .object({
    name: z.string().trim().min(1).max(LEDGER_CATEGORY_NAME_MAX).optional(),
    archived: z.boolean().optional(),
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
  name: "이름",
  memo: "내용",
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
  columns: LedgerColumn[];
  /** "구분" 열이 없는 표에서 모든 줄의 종류. 열이 있으면 종류를 고르지 않은 줄에 쓴다 */
  defaultKind: LedgerKind;
  sort: number;
  rows: LedgerRow[];
}

export const createLedgerTableSchema = z.object({
  yearMonth: yearMonthSchema,
  name: z.string().trim().min(1).max(LEDGER_TABLE_NAME_MAX),
  columns: ledgerColumnsSchema,
  defaultKind: ledgerKindSchema.default("expense"),
  visibility: visibilitySchema.default("private"),
});
export type CreateLedgerTable = z.input<typeof createLedgerTableSchema>;

export const patchLedgerTableSchema = z
  .object({
    name: z.string().trim().min(1).max(LEDGER_TABLE_NAME_MAX).optional(),
    columns: ledgerColumnsSchema.optional(),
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

export type LedgerMonthStatus = "open" | "closed";

/** 내 가계부의 한 달 */
export interface LedgerMonthView {
  yearMonth: string;
  /** closed: 정산을 마친 달. 마감을 풀기 전에는 고칠 수 없다 */
  status: LedgerMonthStatus;
  closedAt: string | null;
  tables: LedgerTable[];
  /** 이 달에 표가 없고 앞선 달에 표가 있다 → "지난달 표 가져오기"를 쓸 수 있다 */
  canImportPrevious: boolean;
}

export interface FamilyLedgerMember {
  userId: string;
  name: string;
  status: LedgerMonthStatus;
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
 * 이름·내용 칸의 자동 완성에 쓸 값들: 내가 지금까지(다른 표, 지난 달들 포함) 적은 것.
 * 자주 적은 것, 최근에 적은 것이 앞에 온다. 남이 적은 값은 들어가지 않는다.
 */
export interface LedgerAutocomplete {
  name: string[];
  memo: string[];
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
// 실시간 이벤트 (WebSocket /api/ws, 서버 → 클라이언트)
// ---------------------------------------------------------------------------------------------

export type ServerEvent =
  | { type: "hello"; userId: string; version: string; time: string }
  /** 역방향 프록시가 조용한 연결을 끊지 않도록 주기적으로 보낸다 */
  | { type: "ping"; time: string }
  | { type: "members.changed" }
  /** 가계부가 바뀌었다. 비공개 항목의 변경은 본인에게만 간다 */
  | { type: "ledger.changed"; yearMonth: string };
