import type {
  AiSettingsPatch,
  AiSettingsView,
  AiTestResult,
  AuthStatus,
  ChangePassword,
  CreateCategory,
  CreatedInvite,
  CreateInvite,
  Credentials,
  FamilyLedgerView,
  HealthResponse,
  Invite,
  InviteInfo,
  LedgerAssistInput,
  LedgerAssistResult,
  LedgerCategory,
  LedgerEntry,
  LedgerEntryInput,
  LedgerMonthView,
  MemberPatch,
  PatchCategory,
  SystemInfo,
  User,
} from "@famtable/shared";

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

async function req<T>(method: string, url: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      credentials: "same-origin",
      headers:
        body !== undefined
          ? { "Content-Type": "application/json", Accept: "application/json" }
          : { Accept: "application/json" },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(0, "서버에 연결할 수 없습니다");
  }
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    /* JSON 이 아닌 응답 (프록시 오류 페이지 등) */
  }
  if (!res.ok) {
    const message =
      data && typeof data === "object" && "error" in data && typeof data.error === "string"
        ? data.error
        : `요청에 실패했습니다 (${res.status})`;
    throw new ApiError(res.status, message);
  }
  return data as T;
}

const enc = encodeURIComponent;

export const api = {
  health: () => req<HealthResponse>("GET", "/api/health"),
  auth: {
    status: () => req<AuthStatus>("GET", "/api/auth/status"),
    setup: (c: Credentials) => req<User>("POST", "/api/auth/setup", c),
    login: (c: Credentials) => req<User>("POST", "/api/auth/login", c),
    logout: () => req<{ ok: true }>("POST", "/api/auth/logout"),
    changePassword: (b: ChangePassword) => req<{ ok: true }>("POST", "/api/auth/password", b),
  },
  invites: {
    info: (token: string) => req<InviteInfo>("GET", `/api/invites/${enc(token)}`),
    accept: (token: string, c: Credentials) =>
      req<User>("POST", `/api/invites/${enc(token)}/accept`, c),
  },
  members: {
    list: () => req<User[]>("GET", "/api/members"),
  },
  ledger: {
    categories: () => req<LedgerCategory[]>("GET", "/api/ledger/categories"),
    createCategory: (b: CreateCategory) => req<LedgerCategory>("POST", "/api/ledger/categories", b),
    updateCategory: (id: string, b: PatchCategory) =>
      req<LedgerCategory>("PATCH", `/api/ledger/categories/${enc(id)}`, b),
    month: (ym: string) => req<LedgerMonthView>("GET", `/api/ledger/months/${enc(ym)}`),
    closeMonth: (ym: string) => req<LedgerMonthView>("POST", `/api/ledger/months/${enc(ym)}/close`),
    reopenMonth: (ym: string) =>
      req<LedgerMonthView>("POST", `/api/ledger/months/${enc(ym)}/reopen`),
    createEntry: (b: LedgerEntryInput) => req<LedgerEntry>("POST", "/api/ledger/entries", b),
    updateEntry: (id: string, b: LedgerEntryInput) =>
      req<LedgerEntry>("PUT", `/api/ledger/entries/${enc(id)}`, b),
    deleteEntry: (id: string) => req<{ ok: true }>("DELETE", `/api/ledger/entries/${enc(id)}`),
    family: (ym: string) => req<FamilyLedgerView>("GET", `/api/ledger/family/${enc(ym)}`),
    /** 말로 적은 글을 항목의 제안으로 바꾼다 (AI). 가계부에는 아무것도 적지 않는다 */
    assist: (b: LedgerAssistInput) => req<LedgerAssistResult>("POST", "/api/ledger/assist", b),
    assistWarm: () => req<{ ok: true }>("POST", "/api/ledger/assist/warm"),
  },
  ai: {
    status: () => req<{ enabled: boolean }>("GET", "/api/ai/status"),
  },
  admin: {
    updateMember: (id: string, patch: MemberPatch) =>
      req<User>("PATCH", `/api/admin/members/${enc(id)}`, patch),
    setMemberPassword: (id: string, password: string) =>
      req<{ ok: true }>("POST", `/api/admin/members/${enc(id)}/password`, { password }),
    invites: {
      list: () => req<Invite[]>("GET", "/api/admin/invites"),
      create: (b: CreateInvite) => req<CreatedInvite>("POST", "/api/admin/invites", b),
      revoke: (id: string) => req<{ ok: true }>("DELETE", `/api/admin/invites/${enc(id)}`),
    },
    ai: {
      get: () => req<AiSettingsView>("GET", "/api/admin/ai"),
      update: (b: AiSettingsPatch) => req<AiSettingsView>("PATCH", "/api/admin/ai", b),
      test: () => req<AiTestResult>("POST", "/api/admin/ai/test"),
    },
    system: (refresh = false) =>
      req<SystemInfo>("GET", `/api/admin/system${refresh ? "?refresh=1" : ""}`),
  },
};

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : "요청에 실패했습니다";
}
