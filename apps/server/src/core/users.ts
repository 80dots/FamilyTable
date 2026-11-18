import type { Role, User } from "@famtable/shared";
import { one } from "../db/index.js";

export interface UserRow {
  id: string;
  name: string;
  role: Role;
  status: "active" | "disabled";
  created_at: string;
  last_seen_at: string | null;
}

export const USER_COLUMNS = "id, name, role, status, created_at, last_seen_at";

export function rowToUser(r: UserRow): User {
  return {
    id: r.id,
    name: r.name,
    role: r.role,
    status: r.status,
    createdAt: r.created_at,
    lastSeenAt: r.last_seen_at,
  };
}

export function userCount(): number {
  return Number(one<{ c: number }>("SELECT COUNT(*) AS c FROM users")?.c ?? 0);
}

export function getUser(id: string): User | null {
  const row = one<UserRow>(`SELECT ${USER_COLUMNS} FROM users WHERE id = ?`, id);
  return row ? rowToUser(row) : null;
}

/** 로그인할 수 있는 관리자 수. 마지막 관리자를 강등·비활성화하지 못하게 막는 데 쓴다 */
export function activeAdminCount(): number {
  return Number(
    one<{ c: number }>("SELECT COUNT(*) AS c FROM users WHERE role = 'admin' AND status = 'active'")
      ?.c ?? 0,
  );
}
