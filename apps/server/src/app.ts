import fs from "node:fs";
import Fastify from "fastify";
import fastifyStatic from "@fastify/static";
import type { HealthResponse } from "@famtable/shared";
import { config } from "./config.js";
import { collectSystemInfo, uptimeSec } from "./system.js";
import { installSession } from "./auth/install.js";
import { userCount } from "./core/users.js";
import { authRoutes } from "./routes/auth.js";
import { memberRoutes } from "./routes/members.js";
import { realtimeClientCount, realtimeRoutes } from "./routes/realtime.js";
import { ledgerRoutes } from "./modules/ledger/routes.js";
import { aiRoutes } from "./routes/ai.js";
import { voiceRoutes } from "./routes/voice.js";
import { studyRoutes } from "./modules/study/routes.js";
import { chatRoutes } from "./modules/chat/routes.js";
import { bookRoutes } from "./modules/book/routes.js";
import { readingRoutes } from "./modules/reading/routes.js";
import { timetableRoutes } from "./modules/timetable/routes.js";

export async function buildApp() {
  const app = Fastify({
    logger: config.isProduction
      ? { level: config.logLevel }
      : {
          level: config.logLevel,
          transport: {
            target: "pino-pretty",
            options: { translateTime: "HH:MM:ss", ignore: "pid,hostname" },
          },
        },
    // NAS 자신의 역방향 프록시(DSM, 개발 중에는 Vite)가 알려 준 접속 주소·프로토콜만 믿는다.
    // 포트에 직접 붙은 쪽이 X-Forwarded-For 를 꾸며 로그인 시도 제한을 피하지 못하게 한다
    trustProxy: "loopback",
    bodyLimit: 1024 * 1024,
    disableRequestLogging: config.isProduction,
  });

  await installSession(app);

  app.addHook("onSend", async (request, reply) => {
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("Referrer-Policy", "same-origin");
    // 다른 사이트가 이 앱을 창 안에 넣지 못하게 한다. 같은 호스트(DSM 데스크톱 창)는 허용한다
    const host = request.hostname;
    const sameHost = /^[a-z0-9.-]+$/i.test(host) ? ` http://${host}:* https://${host}:*` : "";
    reply.header("Content-Security-Policy", `frame-ancestors 'self'${sameHost}`);
  });

  app.get(
    "/api/health",
    async (): Promise<HealthResponse> => ({
      status: "ok",
      version: config.version,
      uptimeSec: uptimeSec(),
      time: new Date().toISOString(),
    }),
  );

  // 시스템 정보: 초기 설정 전(구성원 0명)에는 공개(설치 직후 점검용), 이후에는 관리자만
  app.get<{ Querystring: { refresh?: string } }>("/api/admin/system", async (request, reply) => {
    if (userCount() > 0) {
      if (!request.user) return reply.code(401).send({ error: "로그인이 필요합니다" });
      if (request.user.role !== "admin")
        return reply.code(403).send({ error: "관리자만 사용할 수 있습니다" });
    }
    return collectSystemInfo(
      { protocol: request.protocol, host: request.host, ip: request.ip },
      realtimeClientCount(),
      request.query.refresh === "1",
    );
  });

  await app.register(authRoutes);
  await app.register(memberRoutes);
  await app.register(realtimeRoutes);
  await app.register(aiRoutes);
  await app.register(voiceRoutes);
  // 기능 모듈 (메모, 일정 … 도 여기에 한 줄씩 더한다)
  await app.register(ledgerRoutes);
  await app.register(studyRoutes);
  await app.register(bookRoutes);
  await app.register(readingRoutes);
  await app.register(timetableRoutes);
  await app.register(chatRoutes);

  // 빌드된 SPA 서빙 + 클라이언트 라우팅 폴백
  const hasWeb = fs.existsSync(config.webDist);
  if (hasWeb) {
    await app.register(fastifyStatic, {
      root: config.webDist,
      // true: 요청 시점에 파일을 찾는다. 없는 파일은 notFound 핸들러로
      wildcard: true,
      index: ["index.html"],
      cacheControl: false,
      setHeaders(res, filePath) {
        // 해시가 붙은 에셋은 장기 캐시, 그 외(index.html, sw.js, manifest)는 매번 확인
        if (/\/assets\//.test(filePath.replace(/\\/g, "/")))
          res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
        else res.setHeader("Cache-Control", "no-cache");
      },
    });
    app.setNotFoundHandler(async (request, reply) => {
      // API·빌드 에셋은 SPA 폴백 대상이 아니다 (옛 에셋 해시 요청에 HTML 을 주면 모듈 로딩이 깨진다)
      if (request.url.startsWith("/api/") || request.url.startsWith("/assets/")) {
        return reply.code(404).send({ error: "Not Found" });
      }
      return reply.type("text/html").header("Cache-Control", "no-cache").sendFile("index.html");
    });
  } else {
    app.log.warn(
      { webDist: config.webDist },
      "웹 빌드 결과가 없어 API만 제공합니다 (pnpm --filter @famtable/web build)",
    );
    app.get("/", async () => ({
      name: "FamilyTable API",
      version: config.version,
      hint: "web dist not found",
    }));
  }

  return app;
}
