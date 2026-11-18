import { createHash, randomBytes } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { User } from "@famtable/shared";
import { config } from "../config.js";
import { one, run } from "../db/index.js";
import { rowToUser, type UserRow } from "../core/users.js";

export const SESSION_COOKIE = "famtable_sid";

/** 서버에는 토큰의 해시만 둔다 (DB 가 새어도 세션을 그대로 쓸 수 없게) */
export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function newToken(): string {
  return randomBytes(32).toString("base64url");
}

export function createSession(
  userId: string,
  userAgent: string | undefined,
): { token: string; expiresAt: Date } {
  const token = newToken();
  const expiresAt = new Date(Date.now() + config.sessionTtlDays * 24 * 3600 * 1000);
  run(
    "INSERT INTO sessions(token_hash, user_id, user_agent, expires_at) VALUES (?, ?, ?, ?)",
    hashToken(token),
    userId,
    userAgent?.slice(0, 200) ?? null,
    expiresAt.toISOString(),
  );
  return { token, expiresAt };
}

export function destroySession(token: string) {
  run("DELETE FROM sessions WHERE token_hash = ?", hashToken(token));
}

/** 한 구성원의 세션을 모두 끝낸다. except 는 남길 세션의 토큰 (비밀번호를 바꾼 그 기기) */
export function destroyUserSessions(userId: string, except?: string) {
  if (except)
    run("DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?", userId, hashToken(except));
  else run("DELETE FROM sessions WHERE user_id = ?", userId);
}

/** 쿠키의 토큰으로 구성원을 찾는다. 만료됐거나 비활성 계정이면 null */
export function resolveSession(token: string): User | null {
  const h = hashToken(token);
  const row = one<UserRow & { expires_at: string; seen_at: string }>(
    `SELECT u.id, u.name, u.role, u.status, u.created_at, u.last_seen_at,
            s.expires_at, s.last_seen_at AS seen_at
       FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`,
    h,
  );
  if (!row) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) {
    run("DELETE FROM sessions WHERE token_hash = ?", h);
    return null;
  }
  if (row.status !== "active") return null;
  // 접속 시각은 1분에 한 번만 적는다
  if (Date.now() - new Date(row.seen_at).getTime() > 60_000) {
    const now = new Date().toISOString();
    run("UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?", now, h);
    run("UPDATE users SET last_seen_at = ? WHERE id = ?", now, row.id);
  }
  return rowToUser(row);
}

export function sessionToken(request: FastifyRequest): string | undefined {
  return request.cookies[SESSION_COOKIE] || undefined;
}

export function setSessionCookie(
  request: FastifyRequest,
  reply: FastifyReply,
  token: string,
  expiresAt: Date,
) {
  reply.setCookie(SESSION_COOKIE, token, {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
    // 역방향 프록시(https) 뒤에서는 프록시가 알려 준 프로토콜을 본다. 내부망 http 접속에서는 secure 를 붙이지 않는다
    secure: request.protocol === "https",
    expires: expiresAt,
  });
}

export function clearSessionCookie(reply: FastifyReply) {
  reply.clearCookie(SESSION_COOKIE, { path: "/" });
}
