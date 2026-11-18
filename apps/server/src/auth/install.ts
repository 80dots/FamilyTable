import type { FastifyInstance } from "fastify";
import fastifyCookie from "@fastify/cookie";
import { resolveSession, sessionToken } from "./session.js";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * 세션 쿠키 → request.user, 그리고 다른 사이트에서 보낸 요청 막기.
 * (register 가 아니라 직접 호출: decorateRequest 가 그 인스턴스 전체에 적용되어야 한다)
 */
export async function installSession(app: FastifyInstance) {
  await app.register(fastifyCookie);
  app.decorateRequest("user", null);
  app.addHook("onRequest", async (request, reply) => {
    // 상태를 바꾸는 요청과 WebSocket 연결은 같은 호스트의 페이지에서 온 것만 받는다.
    // 포트는 보지 않는다: 역방향 프록시가 Host 의 포트를 바꿔 보낼 수 있고, 쿠키도 포트를 구분하지 않는다
    const path = request.url.split("?")[0] ?? "";
    if (path.startsWith("/api/") && (!SAFE_METHODS.has(request.method) || path === "/api/ws")) {
      const origin = request.headers.origin;
      if (origin && !sameHost(origin, request.hostname)) {
        return reply.code(403).send({ error: "다른 사이트에서 보낸 요청입니다" });
      }
    }
    const token = sessionToken(request);
    request.user = token ? resolveSession(token) : null;
  });
}

function sameHost(origin: string, hostname: string): boolean {
  try {
    return new URL(origin).hostname.toLowerCase() === hostname.toLowerCase();
  } catch {
    return false;
  }
}
