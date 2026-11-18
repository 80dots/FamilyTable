import type {
  AuthStatus,
  ChangePassword,
  CreatedInvite,
  CreateInvite,
  Credentials,
  HealthResponse,
  Invite,
  InviteInfo,
  MemberPatch,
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
    system: (refresh = false) =>
      req<SystemInfo>("GET", `/api/admin/system${refresh ? "?refresh=1" : ""}`),
  },
};

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : "요청에 실패했습니다";
}
