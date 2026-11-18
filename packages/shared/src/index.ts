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
// 실시간 이벤트 (WebSocket /api/ws, 서버 → 클라이언트)
// ---------------------------------------------------------------------------------------------

export type ServerEvent =
  | { type: "hello"; userId: string; version: string; time: string }
  /** 역방향 프록시가 조용한 연결을 끊지 않도록 주기적으로 보낸다 */
  | { type: "ping"; time: string }
  | { type: "members.changed" };
