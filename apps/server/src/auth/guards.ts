import type { FastifyReply, FastifyRequest } from "fastify";
import type { User } from "@famtable/shared";

declare module "fastify" {
  interface FastifyRequest {
    user: User | null;
  }
}

export async function requireAuth(request: FastifyRequest, reply: FastifyReply) {
  if (!request.user) {
    return reply.code(401).send({ error: "로그인이 필요합니다" });
  }
}

export async function requireAdmin(request: FastifyRequest, reply: FastifyReply) {
  if (!request.user) {
    return reply.code(401).send({ error: "로그인이 필요합니다" });
  }
  if (request.user.role !== "admin") {
    return reply.code(403).send({ error: "관리자만 사용할 수 있습니다" });
  }
}

/**
 * 로그인·초대 수락 시도 제한: 접속 주소당 15분에 10회.
 * request.ip 는 역방향 프록시를 거쳐도 실제 접속한 쪽의 주소다 (app.ts 의 trustProxy 가 NAS 자신의 프록시만 믿는다)
 */
const WINDOW_MS = 15 * 60_000;
const MAX_ATTEMPTS = 10;
const attempts = new Map<string, { count: number; resetAt: number }>();

export function checkLoginRate(ip: string): boolean {
  const now = Date.now();
  const a = attempts.get(ip);
  if (!a || a.resetAt < now) {
    // 지난 기록을 가끔 치운다 (주소마다 한 줄씩 늘기만 하지 않게)
    if (attempts.size > 1000) for (const [k, v] of attempts) if (v.resetAt < now) attempts.delete(k);
    attempts.set(ip, { count: 1, resetAt: now + WINDOW_MS });
    return true;
  }
  a.count++;
  return a.count <= MAX_ATTEMPTS;
}

export function resetLoginRate(ip: string) {
  attempts.delete(ip);
}
