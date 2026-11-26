import fs from "node:fs";
import type { FastifyInstance } from "fastify";
import {
  askStudySchema,
  createStudySessionSchema,
  STUDY_IMAGES_MAX,
  STUDY_PASSAGES_MAX,
  STUDY_QUESTION_MAX,
  studyProfileSchema,
  STUDY_UPLOAD_MAX_BYTES,
} from "@famtable/shared";
import { requireAuth } from "../../auth/guards.js";
import { rateLimiter } from "../../core/rate.js";
import { getStudyProfile, setStudyProfile } from "./learner.js";
import {
  askProblem,
  createSession,
  deleteSession,
  getSession,
  getSessionImage,
  getSessionPassage,
  listSessions,
  regradePage,
  regradeSession,
  StudyError,
} from "./service.js";

/** 사진들(base64)을 싣는 요청의 본문 크기: 사진을 합친 크기의 4/3 배에 여유를 둔다 */
const UPLOAD_BODY_LIMIT = Math.ceil((STUDY_UPLOAD_MAX_BYTES * 4) / 3) + 64 * 1024;

/** 구성원당: 채점은 1시간에 30번(여러 장을 함께 올려도 한 번, 사진 한 장만 다시 채점해도 한 번), 질문은 10분에 30번 (구독 한도·API 요금을 한 사람이 다 쓰지 않게) */
const gradeRate = rateLimiter(60 * 60_000, 30);
const askRate = rateLimiter(10 * 60_000, 30);

type IdParams = { Params: { id: string } };

/** 학습: 문제집 사진 채점과 문제별 설명·질문 */
export async function studyRoutes(app: FastifyInstance) {
  // 본문을 읽기 전에 로그인을 확인한다: 로그인하지 않은 쪽이 큰 본문(사진)을 서버가 읽게 하지 못한다
  app.addHook("onRequest", requireAuth);
  // 이 묶음의 처리기들이 던진 오류를 알맞은 상태 코드로 바꾼다 (모르는 오류는 위로 넘긴다)
  app.setErrorHandler((err, _request, reply) => {
    if (err instanceof StudyError) return reply.code(err.status).send({ error: err.message });
    throw err;
  });

  /** 내 학습 설정 (학습 연령). 학습의 모든 설명이 이 나이의 눈높이에 맞춰진다 */
  app.get("/api/study/profile", async (request) => getStudyProfile(request.user!));

  app.put("/api/study/profile", async (request, reply) => {
    const body = studyProfileSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "학습 연령을 확인하세요" });
    return setStudyProfile(request.user!, body.data);
  });

  app.get("/api/study/sessions", async (request) => listSessions(request.user!));

  /** 사진들을 올려 채점을 시작한다. 채점은 뒤에서 하고, 끝나면 study.changed 로 알린다 */
  app.post("/api/study/sessions", { bodyLimit: UPLOAD_BODY_LIMIT }, async (request, reply) => {
    const body = createStudySessionSchema.safeParse(request.body);
    if (!body.success)
      return reply
        .code(400)
        .send({ error: `사진을 확인하세요 (문제 사진 ${STUDY_IMAGES_MAX}장, 지문 사진 ${STUDY_PASSAGES_MAX}장까지)` });
    if (!gradeRate(request.user!.id))
      return reply.code(429).send({ error: "채점을 너무 많이 했습니다. 잠시 뒤에 다시 시도하세요" });
    return createSession(request.user!, body.data.images, body.data.passages);
  });

  app.get<IdParams>("/api/study/sessions/:id", async (request) => {
    return getSession(request.user!, request.params.id);
  });

  /** 올린 사진 (본인만). n 은 0부터의 번호 */
  app.get<{ Params: { id: string; n: string } }>("/api/study/sessions/:id/images/:n", async (request, reply) => {
    const index = /^[0-9]{1,2}$/.test(request.params.n) ? Number(request.params.n) : -1;
    const { file, type } = getSessionImage(request.user!, request.params.id, index);
    return await reply
      .type(type)
      .header("Cache-Control", "private, max-age=86400")
      .send(fs.createReadStream(file));
  });

  /** 지문 사진 (본인만). n 은 0부터의 번호 */
  app.get<{ Params: { id: string; n: string } }>("/api/study/sessions/:id/passages/:n", async (request, reply) => {
    const index = /^[0-9]$/.test(request.params.n) ? Number(request.params.n) : -1;
    const { file, type } = getSessionPassage(request.user!, request.params.id, index);
    return await reply
      .type(type)
      .header("Cache-Control", "private, max-age=86400")
      .send(fs.createReadStream(file));
  });

  app.post<IdParams>("/api/study/sessions/:id/regrade", async (request, reply) => {
    if (!gradeRate(request.user!.id))
      return reply.code(429).send({ error: "채점을 너무 많이 했습니다. 잠시 뒤에 다시 시도하세요" });
    return regradeSession(request.user!, request.params.id);
  });

  /** 사진 한 장만 다시 채점한다. n 은 1부터의 번호 */
  app.post<{ Params: { id: string; n: string } }>("/api/study/sessions/:id/pages/:n/regrade", async (request, reply) => {
    if (!gradeRate(request.user!.id))
      return reply.code(429).send({ error: "채점을 너무 많이 했습니다. 잠시 뒤에 다시 시도하세요" });
    const page = /^[0-9]{1,2}$/.test(request.params.n) ? Number(request.params.n) : -1;
    return regradePage(request.user!, request.params.id, page);
  });

  app.delete<IdParams>("/api/study/sessions/:id", async (request) => {
    deleteSession(request.user!, request.params.id);
    return { ok: true };
  });

  /** 문제에 대해 묻는다. 답은 뒤에서 만들고, 끝나면 study.changed 로 알린다 */
  app.post<IdParams>("/api/study/problems/:id/ask", async (request, reply) => {
    const body = askStudySchema.safeParse(request.body);
    if (!body.success)
      return reply.code(400).send({ error: `질문은 ${STUDY_QUESTION_MAX}자 안쪽으로 쓰세요` });
    if (!askRate(request.user!.id)) return reply.code(429).send({ error: "잠시 뒤에 다시 시도하세요" });
    return askProblem(request.user!, request.params.id, body.data.text);
  });
}
