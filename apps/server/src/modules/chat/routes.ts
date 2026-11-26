import fs from "node:fs";
import type { FastifyInstance } from "fastify";
import { CHAT_IMAGE_MAX_BYTES, CHAT_TEXT_MAX, markChatReadSchema, sendChatSchema } from "@famtable/shared";
import { requireAuth } from "../../auth/guards.js";
import { rateLimiter } from "../../core/rate.js";
import {
  chatAiWarm,
  ChatError,
  deleteMessage,
  getMessageImage,
  listMessages,
  listRooms,
  markRead,
  sendMessage,
} from "./service.js";

/** 사진(base64)을 싣는 요청의 본문 크기: 사진 크기의 4/3 배에 여유를 둔다 */
const SEND_BODY_LIMIT = Math.ceil((CHAT_IMAGE_MAX_BYTES * 4) / 3) + 64 * 1024;

/** 구성원당: 말은 1분에 60번, AI 비서에게 묻기는 10분에 20번 (구독 한도·API 요금을 한 사람이 다 쓰지 않게) */
const sendRate = rateLimiter(60_000, 60);
const askRate = rateLimiter(10 * 60_000, 20);

type IdParams = { Params: { id: string } };

/** 채팅: 대화방 목록, 말 주고받기, 읽음 */
export async function chatRoutes(app: FastifyInstance) {
  // 본문을 읽기 전에 로그인을 확인한다: 로그인하지 않은 쪽이 큰 본문(사진)을 서버가 읽게 하지 못한다
  app.addHook("onRequest", requireAuth);
  // 이 묶음의 처리기들이 던진 오류를 알맞은 상태 코드로 바꾼다 (모르는 오류는 위로 넘긴다)
  app.setErrorHandler((err, _request, reply) => {
    if (err instanceof ChatError) return reply.code(err.status).send({ error: err.message });
    throw err;
  });

  app.get("/api/chat/rooms", async (request) => listRooms(request.user!));

  /** 방의 말 한 묶음. before 를 주면 그 번호보다 앞의 것 */
  app.get<{ Params: { id: string }; Querystring: { before?: string } }>(
    "/api/chat/rooms/:id/messages",
    async (request, reply) => {
      const raw = request.query.before;
      if (raw !== undefined && !/^[0-9]{1,15}$/.test(raw))
        return reply.code(400).send({ error: "요청을 확인하세요" });
      return listMessages(request.user!, request.params.id, raw === undefined ? undefined : Number(raw));
    },
  );

  /** 말을 보낸다. 새 말은 chat.message 로 그 방의 구성원에게 알린다 */
  app.post<IdParams>("/api/chat/rooms/:id/messages", { bodyLimit: SEND_BODY_LIMIT }, async (request, reply) => {
    const body = sendChatSchema.safeParse(request.body);
    if (!body.success)
      return reply.code(400).send({ error: `보낼 메시지를 확인하세요 (${CHAT_TEXT_MAX}자까지)` });
    if (!sendRate(request.user!.id))
      return reply.code(429).send({ error: "메시지를 너무 빨리 보내고 있습니다. 잠시 뒤에 다시 시도하세요" });
    if (body.data.askAi && !askRate(request.user!.id))
      return reply.code(429).send({ error: "AI 비서에게 너무 많이 물었습니다. 잠시 뒤에 다시 시도하세요" });
    return sendMessage(request.user!, request.params.id, body.data);
  });

  /** 방을 어디까지 읽었는지 적는다 */
  app.post<IdParams>("/api/chat/rooms/:id/read", async (request, reply) => {
    const body = markChatReadSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "요청을 확인하세요" });
    markRead(request.user!, request.params.id, body.data.seq);
    return { ok: true };
  });

  app.delete<IdParams>("/api/chat/messages/:id", async (request) => {
    return deleteMessage(request.user!, request.params.id);
  });

  /** 말에 붙은 사진 (그 방에 든 사람만). 말의 사진은 바뀌지 않으므로 오래 기억해 두게 한다 */
  app.get<IdParams>("/api/chat/messages/:id/image", async (request, reply) => {
    const { file, type } = getMessageImage(request.user!, request.params.id);
    return await reply
      .type(type)
      .header("Cache-Control", "private, max-age=31536000, immutable")
      .send(fs.createReadStream(file));
  });

  /** 곧 AI 비서에게 물을 것 같다 (입력 칸의 "AI 비서에게 묻기"를 켰다) → 미리 준비한다 */
  app.post("/api/chat/ai/warm", async () => {
    chatAiWarm();
    return { ok: true };
  });
}
