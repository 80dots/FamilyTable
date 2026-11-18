import type {
  AiSettingsPatch,
  AiSettingsView,
  AiTestResult,
  AuthStatus,
  ChangePassword,
  CreateCategory,
  CreatedInvite,
  CreateInvite,
  CreateLedgerRow,
  CreateLedgerTable,
  Credentials,
  FamilyLedgerView,
  HealthResponse,
  Invite,
  InviteInfo,
  LedgerAssistInput,
  LedgerAssistResult,
  LedgerAutocomplete,
  LedgerCategory,
  LedgerMonthView,
  LedgerRow,
  LedgerRowPatch,
  LedgerTable,
  MemberPatch,
  PatchCategory,
  PatchLedgerTable,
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
    /** 표가 없는 달에 지난달 표를 가져온다 (고정비 줄만 내용까지) */
    importPrevious: (ym: string) =>
      req<LedgerMonthView>("POST", `/api/ledger/months/${enc(ym)}/import-previous`),
    createTable: (b: CreateLedgerTable) => req<LedgerTable>("POST", "/api/ledger/tables", b),
    updateTable: (id: string, b: PatchLedgerTable) =>
      req<LedgerTable>("PATCH", `/api/ledger/tables/${enc(id)}`, b),
    deleteTable: (id: string) => req<{ ok: true }>("DELETE", `/api/ledger/tables/${enc(id)}`),
    /** beforeRowId 를 주면 그 줄 위에 끼워 넣고, 없으면 맨 아래에 붙인다 */
    createRow: (tableId: string, b: CreateLedgerRow) =>
      req<LedgerRow>("POST", `/api/ledger/tables/${enc(tableId)}/rows`, b),
    /** 바꿀 칸만 보낸다 */
    updateRow: (id: string, b: LedgerRowPatch) =>
      req<LedgerRow>("PATCH", `/api/ledger/rows/${enc(id)}`, b),
    deleteRow: (id: string) => req<{ ok: true }>("DELETE", `/api/ledger/rows/${enc(id)}`),
    family: (ym: string) => req<FamilyLedgerView>("GET", `/api/ledger/family/${enc(ym)}`),
    /** 이름·내용 칸의 자동 완성에 쓸, 내가 전에 적은 값들 */
    autocomplete: () => req<LedgerAutocomplete>("GET", "/api/ledger/autocomplete"),
    /** 말로 적은 글을 줄의 제안으로 바꾼다 (AI). 표에는 아무것도 적지 않는다 */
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
