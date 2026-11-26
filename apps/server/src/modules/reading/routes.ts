import fs from "node:fs";
import type { FastifyInstance } from "fastify";
import {
  createReadingSchema,
  READING_PAGES_MAX,
  readingResultSchema,
  type ReadingHeard,
} from "@famtable/shared";
import { requireAuth } from "../../auth/guards.js";
import { FishError } from "../../core/fish.js";
import { rateLimiter } from "../../core/rate.js";
import {
  createReading,
  deleteReading,
  getReading,
  getReadingAudio,
  getReadingImage,
  hearReading,
  listReadings,
  ReadingError,
  retryReading,
  saveReadingResult,
} from "./service.js";

/** 사진들(base64)을 싣는 요청의 본문 크기 */
const UPLOAD_BODY_LIMIT = 64 * 1024 * 1024;
/** 받아 적을 녹음의 최대 크기 (문장 하나나, 쉬지 않고 읽은 한 도막) */
const HEAR_MAX_BYTES = 3 * 1024 * 1024;

/** 구성원당: 준비는 1시간에 20번, 받아 적기는 1시간에 1500번 (책 한 권을 읽으면 문장마다 한 번씩 받아 적는다) */
const prepareRate = rateLimiter(60 * 60_000, 20);
const hearRate = rateLimiter(60 * 60_000, 1500);

type IdParams = { Params: { id: string } };
type NthParams = { Params: { id: string; n: string } };

const nth = (n: string) => (/^[0-9]{1,4}$/.test(n) ? Number(n) : -1);

/** 책읽기: 책의 면들을 올려 준비하고, 소리 내어 읽은 것을 받아 적는다 */
export async function readingRoutes(app: FastifyInstance) {
  app.addHook("onRequest", requireAuth);
  // 이 묶음의 처리기들이 던진 오류를 알맞은 상태 코드로 바꾼다 (모르는 오류는 위로 넘긴다)
  app.setErrorHandler((err, _request, reply) => {
    if (err instanceof ReadingError) return reply.code(err.status).send({ error: err.message });
    if (err instanceof FishError) return reply.code(502).send({ error: err.message });
    throw err;
  });
  // 녹음은 본문에 그대로 싣는다 (audio/wav). 이 묶음의 경로에서만 받는다
  app.addContentTypeParser(
    /^audio\//,
    { parseAs: "buffer", bodyLimit: HEAR_MAX_BYTES },
    (_req, body, done) => done(null, body),
  );

  app.get("/api/readings", async (request) => listReadings(request.user!));

  /** 책의 면들을 올려 준비를 시작한다. 준비는 뒤에서 하고, 진행은 reading.changed 로 알린다 */
  app.post("/api/readings", { bodyLimit: UPLOAD_BODY_LIMIT }, async (request, reply) => {
    const body = createReadingSchema.safeParse(request.body);
    if (!body.success)
      return reply
        .code(400)
        .send({ error: `사진을 확인하세요 (한 번에 ${READING_PAGES_MAX}장까지)` });
    if (!prepareRate(request.user!.id))
      return reply
        .code(429)
        .send({ error: "책을 너무 많이 준비했습니다. 잠시 뒤에 다시 시도하세요" });
    return createReading(request.user!, body.data.images);
  });

  app.get<IdParams>("/api/readings/:id", async (request) => {
    return getReading(request.user!, request.params.id);
  });

  /** 다시 준비한다 (읽지 못한 면, 만들지 못한 소리만) */
  app.post<IdParams>("/api/readings/:id/prepare", async (request, reply) => {
    if (!prepareRate(request.user!.id))
      return reply
        .code(429)
        .send({ error: "책을 너무 많이 준비했습니다. 잠시 뒤에 다시 시도하세요" });
    return retryReading(request.user!, request.params.id);
  });

  /** 그 모드(free / follow / translate)로 끝까지 읽은 결과를 적는다 */
  app.put<{ Params: { id: string; mode: string } }>(
    "/api/readings/:id/results/:mode",
    async (request, reply) => {
      const body = readingResultSchema.safeParse(request.body);
      if (!body.success) return reply.code(400).send({ error: "점수를 확인하세요" });
      return saveReadingResult(
        request.user!,
        request.params.id,
        request.params.mode,
        body.data.score,
      );
    },
  );

  app.delete<IdParams>("/api/readings/:id", async (request) => {
    deleteReading(request.user!, request.params.id);
    return { ok: true };
  });

  /** 올린 사진 (본인만). n 은 0부터의 번호 */
  app.get<NthParams>("/api/readings/:id/images/:n", async (request, reply) => {
    const { file, type } = getReadingImage(
      request.user!,
      request.params.id,
      nth(request.params.n),
    );
    return await reply
      .type(type)
      .header("Cache-Control", "private, max-age=86400")
      .send(fs.createReadStream(file));
  });

  /** n 번째(0부터) 문장을 읽어 주는 소리 (MP3). ?ko=1 이면 번역을 읽어 주는 소리 */
  app.get<NthParams & { Querystring: { ko?: string } }>(
    "/api/readings/:id/audio/:n",
    async (request, reply) => {
      const file = getReadingAudio(
        request.user!,
        request.params.id,
        nth(request.params.n),
        request.query.ko === "1",
      );
      return await reply
        .type("audio/mpeg")
        .header("Cache-Control", "private, max-age=86400")
        .send(fs.createReadStream(file));
    },
  );

  /** 소리 내어 읽은 녹음을 받아 적는다 (그 책의 언어로) */
  app.post<IdParams>(
    "/api/readings/:id/hear",
    async (request, reply): Promise<ReadingHeard | void> => {
      const audio = request.body;
      if (!Buffer.isBuffer(audio) || audio.length < 200)
        return reply.code(400).send({ error: "녹음이 없거나 너무 짧습니다" });
      if (!hearRate(request.user!.id))
        return reply.code(429).send({ error: "잠시 뒤에 다시 시도하세요" });
      return {
        text: await hearReading(
          request.user!,
          request.params.id,
          audio,
          request.headers["content-type"] ?? "",
        ),
      };
    },
  );
}
