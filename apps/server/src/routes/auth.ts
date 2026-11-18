import type { FastifyInstance } from "fastify";
import {
  changePasswordSchema,
  credentialsSchema,
  loginSchema,
  PASSWORD_MIN,
  type AuthStatus,
  type InviteInfo,
  type Role,
} from "@famtable/shared";
import { one, run, transaction } from "../db/index.js";
import { hashPassword, verifyPassword } from "../auth/password.js";
import {
  clearSessionCookie,
  createSession,
  destroySession,
  destroyUserSessions,
  hashToken,
  sessionToken,
  setSessionCookie,
} from "../auth/session.js";
import { checkLoginRate, requireAuth, resetLoginRate } from "../auth/guards.js";
import { newId } from "../core/id.js";
import { publish } from "../core/events.js";
import { getUser, userCount } from "../core/users.js";

const CREDENTIALS_HINT = `이름(1~40자)과 비밀번호(${PASSWORD_MIN}자 이상)를 입력하세요`;
const NOW_SQL = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";

interface InviteRow {
  id: string;
  role: Role;
  expires_at: string;
  used_at: string | null;
  revoked_at: string | null;
}

function inviteProblem(inv: InviteRow | undefined): InviteInfo["reason"] {
  if (!inv) return "notfound";
  if (inv.revoked_at) return "revoked";
  if (inv.used_at) return "used";
  if (new Date(inv.expires_at).getTime() < Date.now()) return "expired";
  return null;
}

export async function authRoutes(app: FastifyInstance) {
  app.get(
    "/api/auth/status",
    async (request): Promise<AuthStatus> => ({
      setupRequired: userCount() === 0,
      user: request.user,
    }),
  );

  /** 최초 1회: 첫 관리자 계정을 만든다 */
  app.post("/api/auth/setup", async (request, reply) => {
    if (userCount() > 0) return reply.code(409).send({ error: "이미 초기 설정이 끝났습니다" });
    const body = credentialsSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: CREDENTIALS_HINT });
    const hash = await hashPassword(body.data.password);
    const id = newId();
    // 해시를 만드는 사이 다른 요청이 먼저 만들었을 수 있다 → 넣는 순간 다시 확인한다
    const created = transaction(() => {
      if (userCount() > 0) return false;
      run(
        "INSERT INTO users(id, name, password_hash, role) VALUES (?, ?, ?, 'admin')",
        id,
        body.data.name,
        hash,
      );
      return true;
    });
    if (!created) return reply.code(409).send({ error: "이미 초기 설정이 끝났습니다" });
    const { token, expiresAt } = createSession(id, request.headers["user-agent"]);
    setSessionCookie(request, reply, token, expiresAt);
    return getUser(id);
  });

  app.post("/api/auth/login", async (request, reply) => {
    if (!checkLoginRate(request.ip))
      return reply.code(429).send({ error: "시도가 너무 많습니다. 15분 후 다시 시도하세요" });
    const body = loginSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "이름과 비밀번호를 입력하세요" });
    const row = one<{ id: string; password_hash: string; status: string }>(
      "SELECT id, password_hash, status FROM users WHERE name = ?",
      body.data.name,
    );
    const ok = row ? await verifyPassword(body.data.password, row.password_hash) : false;
    if (!row || !ok)
      return reply.code(401).send({ error: "이름 또는 비밀번호가 올바르지 않습니다" });
    if (row.status !== "active") return reply.code(403).send({ error: "비활성화된 계정입니다" });
    resetLoginRate(request.ip);
    const { token, expiresAt } = createSession(row.id, request.headers["user-agent"]);
    setSessionCookie(request, reply, token, expiresAt);
    return getUser(row.id);
  });

  app.post("/api/auth/logout", async (request, reply) => {
    const token = sessionToken(request);
    if (token) destroySession(token);
    clearSessionCookie(reply);
    return { ok: true };
  });

  /** 내 비밀번호 바꾸기. 이 기기를 뺀 나머지 기기는 로그아웃된다 */
  app.post("/api/auth/password", { preHandler: requireAuth }, async (request, reply) => {
    const body = changePasswordSchema.safeParse(request.body);
    if (!body.success)
      return reply.code(400).send({ error: `새 비밀번호는 ${PASSWORD_MIN}자 이상이어야 합니다` });
    const user = request.user!;
    const row = one<{ password_hash: string }>(
      "SELECT password_hash FROM users WHERE id = ?",
      user.id,
    );
    if (!row || !(await verifyPassword(body.data.current, row.password_hash)))
      return reply.code(403).send({ error: "현재 비밀번호가 올바르지 않습니다" });
    const hash = await hashPassword(body.data.next);
    run(`UPDATE users SET password_hash = ?, updated_at = ${NOW_SQL} WHERE id = ?`, hash, user.id);
    destroyUserSessions(user.id, sessionToken(request));
    return { ok: true };
  });

  /** 초대 링크 확인 (공개) */
  app.get<{ Params: { token: string } }>(
    "/api/invites/:token",
    async (request): Promise<InviteInfo> => {
      const inv = one<InviteRow & { by: string }>(
        `SELECT i.id, i.role, i.expires_at, i.used_at, i.revoked_at, u.name AS by
           FROM invites i JOIN users u ON u.id = i.created_by WHERE i.token_hash = ?`,
        hashToken(request.params.token),
      );
      const reason = inviteProblem(inv);
      if (!inv || reason)
        return { valid: false, reason, role: null, invitedBy: null, expiresAt: null };
      return {
        valid: true,
        reason: null,
        role: inv.role,
        invitedBy: inv.by,
        expiresAt: inv.expires_at,
      };
    },
  );

  /** 초대 수락 → 계정을 만들고 로그인한다 */
  app.post<{ Params: { token: string } }>("/api/invites/:token/accept", async (request, reply) => {
    if (!checkLoginRate(request.ip))
      return reply.code(429).send({ error: "시도가 너무 많습니다. 15분 후 다시 시도하세요" });
    const body = credentialsSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: CREDENTIALS_HINT });
    const tokenHash = hashToken(request.params.token);
    const find = () =>
      one<InviteRow>(
        "SELECT id, role, expires_at, used_at, revoked_at FROM invites WHERE token_hash = ?",
        tokenHash,
      );
    if (inviteProblem(find()))
      return reply.code(410).send({ error: "유효하지 않거나 만료된 초대입니다" });
    const hash = await hashPassword(body.data.password);
    const id = newId();
    // 해시를 만드는 사이 같은 초대가 쓰였을 수 있다 → 넣는 순간 다시 확인한다
    const result = transaction((): "ok" | "gone" | "taken" => {
      const inv = find();
      if (!inv || inviteProblem(inv)) return "gone";
      if (one("SELECT 1 FROM users WHERE name = ?", body.data.name)) return "taken";
      run(
        "INSERT INTO users(id, name, password_hash, role) VALUES (?, ?, ?, ?)",
        id,
        body.data.name,
        hash,
        inv.role,
      );
      run(`UPDATE invites SET used_by = ?, used_at = ${NOW_SQL} WHERE id = ?`, id, inv.id);
      return "ok";
    });
    if (result === "gone")
      return reply.code(410).send({ error: "유효하지 않거나 만료된 초대입니다" });
    if (result === "taken") return reply.code(409).send({ error: "이미 사용 중인 이름입니다" });
    resetLoginRate(request.ip);
    const { token, expiresAt } = createSession(id, request.headers["user-agent"]);
    setSessionCookie(request, reply, token, expiresAt);
    publish({ type: "members.changed" });
    return getUser(id);
  });
}
