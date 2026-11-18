import type { FastifyInstance } from "fastify";
import {
  createInviteSchema,
  memberPatchSchema,
  PASSWORD_MIN,
  setPasswordSchema,
  type CreatedInvite,
  type Invite,
  type InviteState,
  type Role,
  type User,
} from "@famtable/shared";
import { all, one, run } from "../db/index.js";
import { requireAdmin, requireAuth } from "../auth/guards.js";
import { hashPassword } from "../auth/password.js";
import { destroyUserSessions, hashToken, newToken } from "../auth/session.js";
import { newId } from "../core/id.js";
import { publish } from "../core/events.js";
import {
  activeAdminCount,
  getUser,
  rowToUser,
  USER_COLUMNS,
  type UserRow,
} from "../core/users.js";

const NOW_SQL = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";

interface InviteListRow {
  id: string;
  role: Role;
  created_by_name: string;
  created_at: string;
  expires_at: string;
  used_by_name: string | null;
  used_at: string | null;
  revoked_at: string | null;
}

const INVITE_SELECT = `
  SELECT i.id, i.role, c.name AS created_by_name, i.created_at, i.expires_at,
         u.name AS used_by_name, i.used_at, i.revoked_at
    FROM invites i
    JOIN users c ON c.id = i.created_by
    LEFT JOIN users u ON u.id = i.used_by`;

function rowToInvite(r: InviteListRow): Invite {
  let state: InviteState = "active";
  if (r.revoked_at) state = "revoked";
  else if (r.used_at) state = "used";
  else if (new Date(r.expires_at).getTime() < Date.now()) state = "expired";
  return {
    id: r.id,
    role: r.role,
    state,
    createdBy: r.created_by_name,
    createdAt: r.created_at,
    expiresAt: r.expires_at,
    usedBy: r.used_by_name,
    usedAt: r.used_at,
  };
}

export async function memberRoutes(app: FastifyInstance) {
  /** 가족 구성원 목록. 로그인한 누구나 본다 (채팅·통합 가계부 등에서 이름을 보여 주는 데 쓴다) */
  app.get("/api/members", { preHandler: requireAuth }, async (): Promise<User[]> =>
    all<UserRow>(`SELECT ${USER_COLUMNS} FROM users ORDER BY created_at`).map(rowToUser),
  );

  /** 역할·상태 바꾸기 */
  app.patch<{ Params: { id: string } }>(
    "/api/admin/members/:id",
    { preHandler: requireAdmin },
    async (request, reply) => {
      const body = memberPatchSchema.safeParse(request.body);
      if (!body.success) return reply.code(400).send({ error: "바꿀 값을 확인하세요" });
      const target = getUser(request.params.id);
      if (!target) return reply.code(404).send({ error: "구성원을 찾을 수 없습니다" });
      const role = body.data.role ?? target.role;
      const status = body.data.status ?? target.status;
      if (target.id === request.user!.id && status !== "active")
        return reply.code(400).send({ error: "자신의 계정은 비활성화할 수 없습니다" });
      // 로그인할 수 있는 관리자가 한 명은 남아야 한다
      const wasActiveAdmin = target.role === "admin" && target.status === "active";
      const staysActiveAdmin = role === "admin" && status === "active";
      if (wasActiveAdmin && !staysActiveAdmin && activeAdminCount() <= 1)
        return reply.code(400).send({ error: "관리자가 한 명은 있어야 합니다" });
      run(
        `UPDATE users SET role = ?, status = ?, updated_at = ${NOW_SQL} WHERE id = ?`,
        role,
        status,
        target.id,
      );
      if (status !== "active") destroyUserSessions(target.id);
      publish({ type: "members.changed" });
      return getUser(target.id);
    },
  );

  /** 비밀번호를 잊은 구성원에게 새 비밀번호를 정해 준다. 그 구성원의 모든 기기가 로그아웃된다 */
  app.post<{ Params: { id: string } }>(
    "/api/admin/members/:id/password",
    { preHandler: requireAdmin },
    async (request, reply) => {
      const body = setPasswordSchema.safeParse(request.body);
      if (!body.success)
        return reply.code(400).send({ error: `비밀번호는 ${PASSWORD_MIN}자 이상이어야 합니다` });
      const target = getUser(request.params.id);
      if (!target) return reply.code(404).send({ error: "구성원을 찾을 수 없습니다" });
      if (target.id === request.user!.id)
        return reply.code(400).send({ error: "자신의 비밀번호는 설정 화면에서 바꾸세요" });
      const hash = await hashPassword(body.data.password);
      run(
        `UPDATE users SET password_hash = ?, updated_at = ${NOW_SQL} WHERE id = ?`,
        hash,
        target.id,
      );
      destroyUserSessions(target.id);
      return { ok: true };
    },
  );

  app.get("/api/admin/invites", { preHandler: requireAdmin }, async (): Promise<Invite[]> =>
    all<InviteListRow>(`${INVITE_SELECT} ORDER BY i.created_at DESC LIMIT 50`).map(rowToInvite),
  );

  app.post(
    "/api/admin/invites",
    { preHandler: requireAdmin },
    async (request, reply): Promise<CreatedInvite | void> => {
      const body = createInviteSchema.safeParse(request.body ?? {});
      if (!body.success) return reply.code(400).send({ error: "초대 설정을 확인하세요" });
      const id = newId();
      const token = newToken();
      const expiresAt = new Date(Date.now() + body.data.expiresInHours * 3600_000).toISOString();
      run(
        "INSERT INTO invites(id, token_hash, role, created_by, expires_at) VALUES (?, ?, ?, ?, ?)",
        id,
        hashToken(token),
        body.data.role,
        request.user!.id,
        expiresAt,
      );
      const row = one<InviteListRow>(`${INVITE_SELECT} WHERE i.id = ?`, id)!;
      return { ...rowToInvite(row), token };
    },
  );

  /** 아직 쓰이지 않은 초대를 취소한다 */
  app.delete<{ Params: { id: string } }>(
    "/api/admin/invites/:id",
    { preHandler: requireAdmin },
    async (request, reply) => {
      const r = run(
        `UPDATE invites SET revoked_at = ${NOW_SQL} WHERE id = ? AND used_at IS NULL AND revoked_at IS NULL`,
        request.params.id,
      );
      if (Number(r.changes) === 0)
        return reply.code(404).send({ error: "취소할 수 있는 초대가 아닙니다" });
      return { ok: true };
    },
  );
}
