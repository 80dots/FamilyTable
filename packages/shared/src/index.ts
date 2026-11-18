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

/** 귀속 월 "2026-11". 가계부는 월 단위로 적고 정산(마감)한다 */
export const yearMonthSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);

export const LEDGER_KINDS = ["expense", "income"] as const;
export const ledgerKindSchema = z.enum(LEDGER_KINDS);
export type LedgerKind = z.infer<typeof ledgerKindSchema>;

export const LEDGER_AMOUNT_MAX = 999_999_999_999;
export const LEDGER_MEMO_MAX = 100;
export const LEDGER_CATEGORY_NAME_MAX = 20;

/** 분류는 가족이 함께 쓴다 (구성원마다 다르면 통합 가계부에서 모아 볼 수 없다) */
export interface LedgerCategory {
  id: string;
  kind: LedgerKind;
  name: string;
  /** 이 분류로 새 항목을 적을 때 처음 골라져 있는 공개 범위 */
  defaultVisibility: Visibility;
  sort: number;
  /** 숨긴 분류: 새 항목에는 쓸 수 없고, 이미 적은 항목에는 그대로 남는다 */
  archived: boolean;
}

export const createCategorySchema = z.object({
  kind: ledgerKindSchema,
  name: z.string().trim().min(1).max(LEDGER_CATEGORY_NAME_MAX),
  defaultVisibility: visibilitySchema.default("private"),
});
export type CreateCategory = z.input<typeof createCategorySchema>;

export const patchCategorySchema = z
  .object({
    name: z.string().trim().min(1).max(LEDGER_CATEGORY_NAME_MAX).optional(),
    defaultVisibility: visibilitySchema.optional(),
    archived: z.boolean().optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined));
export type PatchCategory = z.infer<typeof patchCategorySchema>;

export interface LedgerEntry {
  id: string;
  ownerId: string;
  yearMonth: string;
  /** "2026-11-18". 날짜 없이 그 달의 항목으로만 적을 수도 있다 (예: 이번 달 식비 합계) */
  occurredOn: string | null;
  kind: LedgerKind;
  /** 원 단위 정수 */
  amount: number;
  categoryId: string;
  memo: string;
  visibility: Visibility;
  createdAt: string;
  updatedAt: string;
}

/** 날짜가 실제로 있는 날이고 그 달 안인가 */
function dateInMonth(date: string, yearMonth: string): boolean {
  if (!date.startsWith(`${yearMonth}-`)) return false;
  const d = new Date(`${date}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === date;
}

/** 항목 쓰기 (새로 만들 때와 고칠 때 같은 모양) */
export const ledgerEntryInputSchema = z
  .object({
    yearMonth: yearMonthSchema,
    occurredOn: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .nullable()
      .default(null),
    kind: ledgerKindSchema,
    amount: z.number().int().min(1).max(LEDGER_AMOUNT_MAX),
    categoryId: z.string().min(1).max(64),
    memo: z.string().trim().max(LEDGER_MEMO_MAX).default(""),
    visibility: visibilitySchema,
  })
  .refine((v) => v.occurredOn === null || dateInMonth(v.occurredOn, v.yearMonth), {
    message: "날짜는 그 달 안이어야 합니다",
    path: ["occurredOn"],
  });
export type LedgerEntryInput = z.input<typeof ledgerEntryInputSchema>;

export interface LedgerTotals {
  income: number;
  expense: number;
  /** 수입 - 지출 */
  balance: number;
}

export interface LedgerCategoryTotal {
  categoryId: string;
  kind: LedgerKind;
  total: number;
  count: number;
}

export type LedgerMonthStatus = "open" | "closed";

/** 내 가계부의 한 달 */
export interface LedgerMonthView {
  yearMonth: string;
  /** closed: 정산을 마친 달. 마감을 풀기 전에는 항목을 고칠 수 없다 */
  status: LedgerMonthStatus;
  closedAt: string | null;
  entries: LedgerEntry[];
  totals: LedgerTotals;
  byCategory: LedgerCategoryTotal[];
}

export interface FamilyLedgerMember {
  userId: string;
  name: string;
  status: LedgerMonthStatus;
  /** 이 구성원이 공개한 항목의 합 */
  income: number;
  expense: number;
}

/** 통합 가계부의 한 달: 구성원들이 '가족 공개'로 적은 항목만 모은다 */
export interface FamilyLedgerView {
  yearMonth: string;
  entries: LedgerEntry[];
  totals: LedgerTotals;
  byCategory: LedgerCategoryTotal[];
  members: FamilyLedgerMember[];
}

/** 말로 적은 내용을 AI 가 항목으로 바꾼 제안. 구성원이 확인해야 가계부에 들어간다 */
export interface LedgerSuggestion {
  yearMonth: string;
  occurredOn: string | null;
  kind: LedgerKind;
  amount: number;
  /** 맞는 분류를 찾지 못했으면 null (구성원이 고른다) */
  categoryId: string | null;
  memo: string;
  visibility: Visibility;
}

export const LEDGER_ASSIST_TEXT_MAX = 500;

export const ledgerAssistSchema = z.object({
  text: z.string().trim().min(1).max(LEDGER_ASSIST_TEXT_MAX),
  /** 보고 있는 달. 날짜를 말하지 않은 항목은 이 달에 넣는다 */
  yearMonth: yearMonthSchema,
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
