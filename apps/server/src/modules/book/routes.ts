import fs from "node:fs";
import type { FastifyInstance } from "fastify";
import {
  BOOK_PAGES_MAX,
  createBookSchema,
  explainBookWordSchema,
  STUDY_UPLOAD_MAX_BYTES,
} from "@famtable/shared";
import { requireAuth } from "../../auth/guards.js";
import { rateLimiter } from "../../core/rate.js";
import {
  bookAiWarm,
  BookError,
  createBook,
  deleteBook,
  explainBookWord,
  getBook,
  getPageImage,
  getPageLayout,
  listBooks,
  retranslatePage,
} from "./service.js";

/** 사진들(base64)과 낱말들을 싣는 요청의 본문 크기: 사진을 합친 크기의 4/3 배에, 낱말(면마다 넉넉히 150KB)과 여유를 둔다 */
const UPLOAD_BODY_LIMIT = Math.ceil((STUDY_UPLOAD_MAX_BYTES * 4) / 3) + BOOK_PAGES_MAX * 150 * 1024 + 64 * 1024;

/** 구성원당: 번역은 1시간에 30번(여러 면을 함께 올려도 한 번, 한 면만 다시 번역해도 한 번), 낱말 설명은 10분에 60번 (구독 한도·API 요금을 한 사람이 다 쓰지 않게) */
const translateRate = rateLimiter(60 * 60_000, 30);
const explainRate = rateLimiter(10 * 60_000, 60);

type IdParams = { Params: { id: string } };
type PageParams = { Params: { id: string; n: string } };

/** 주소의 면 번호 (1부터). 숫자가 아니면 -1 (→ 없는 면) */
const pageNumber = (n: string) => (/^[0-9]{1,2}$/.test(n) ? Number(n) : -1);

/** 책 번역: 책 사진을 한국어로 옮기고 낱말을 설명한다 */
export async function bookRoutes(app: FastifyInstance) {
  // 본문을 읽기 전에 로그인을 확인한다: 로그인하지 않은 쪽이 큰 본문(사진)을 서버가 읽게 하지 못한다
  app.addHook("onRequest", requireAuth);
  // 이 묶음의 처리기들이 던진 오류를 알맞은 상태 코드로 바꾼다 (모르는 오류는 위로 넘긴다)
  app.setErrorHandler((err, _request, reply) => {
    if (err instanceof BookError) return reply.code(err.status).send({ error: err.message });
    throw err;
  });

  app.get("/api/books", async (request) => listBooks(request.user!));

  /** 면들을 올려 번역을 시작한다. 번역은 뒤에서 하고, 한 면이 끝날 때마다 book.changed 로 알린다 */
  app.post("/api/books", { bodyLimit: UPLOAD_BODY_LIMIT }, async (request, reply) => {
    const body = createBookSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: `사진을 확인하세요 (한 번에 ${BOOK_PAGES_MAX}장까지)` });
    if (!translateRate(request.user!.id))
      return reply.code(429).send({ error: "번역을 너무 많이 했습니다. 잠시 뒤에 다시 시도하세요" });
    return createBook(request.user!, body.data);
  });

  app.get<IdParams>("/api/books/:id", async (request) => {
    return getBook(request.user!, request.params.id);
  });

  app.delete<IdParams>("/api/books/:id", async (request) => {
    deleteBook(request.user!, request.params.id);
    return { ok: true };
  });

  /** 면의 사진 (본인만). n 은 1부터의 번호 */
  app.get<PageParams>("/api/books/:id/pages/:n/image", async (request, reply) => {
    const { file, type } = getPageImage(request.user!, request.params.id, pageNumber(request.params.n));
    return await reply.type(type).header("Cache-Control", "private, max-age=86400").send(fs.createReadStream(file));
  });

  /** 면의 사진에서 글이 놓인 모양: 기운 각, 글줄, 낱말과 그 자리 (올린 뒤로 바뀌지 않는다) */
  app.get<PageParams>("/api/books/:id/pages/:n/layout", async (request, reply) => {
    const layout = getPageLayout(request.user!, request.params.id, pageNumber(request.params.n));
    return await reply.header("Cache-Control", "private, max-age=86400").send(layout);
  });

  /** 한 면만 다시 번역한다 */
  app.post<PageParams>("/api/books/:id/pages/:n/translate", async (request, reply) => {
    if (!translateRate(request.user!.id))
      return reply.code(429).send({ error: "번역을 너무 많이 했습니다. 잠시 뒤에 다시 시도하세요" });
    return retranslatePage(request.user!, request.params.id, pageNumber(request.params.n));
  });

  /** 낱말 하나를 설명한다. AI 의 답을 기다렸다가 돌려준다 (적어 둔 것이 있으면 바로) */
  app.post<PageParams>("/api/books/:id/pages/:n/explain", async (request, reply) => {
    const body = explainBookWordSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "낱말을 확인하세요" });
    if (!explainRate(request.user!.id)) return reply.code(429).send({ error: "잠시 뒤에 다시 시도하세요" });
    return await explainBookWord(request.user!, request.params.id, pageNumber(request.params.n), body.data);
  });

  /** 곧 낱말을 누를 것 같다 (책을 열었다) → 미리 준비한다 */
  app.post("/api/books/ai/warm", async () => {
    bookAiWarm();
    return { ok: true };
  });
}
