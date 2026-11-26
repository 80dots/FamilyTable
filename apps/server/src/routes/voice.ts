import type { FastifyInstance } from "fastify";
import {
  fishSettingsPatchSchema,
  ttsRequestSchema,
  TTS_TEXT_MAX,
  type FishBalance,
  type FishSettingsView,
  type FishTestResult,
  type SttResult,
} from "@famtable/shared";
import { requireAdmin, requireAuth } from "../auth/guards.js";
import { FishError, fishBalance, fishEnabled, fishSettingsView, fishStt, fishTest, fishTts } from "../core/fish.js";
import { rateLimiter } from "../core/rate.js";
import { updateSettings, type Settings } from "../core/settings.js";

const DISABLED = "음성 기능이 꺼져 있습니다. 관리자가 설정 → Fish Audio 에서 켤 수 있습니다";
/** 받아 적을 녹음의 최대 크기 (질문 하나: 길어야 1분) */
const STT_MAX_BYTES = 3 * 1024 * 1024;

/** 구성원당 10분에: 읽어 주기 120번, 받아 적기 40번 (요금을 한 사람이 다 쓰지 않게) */
// 읽어 주기는 한 문장에 한 번씩 요청한다 (풀이 하나가 서너 번)
const ttsRate = rateLimiter(10 * 60_000, 400);
const sttRate = rateLimiter(10 * 60_000, 40);

/** 음성: 글 읽어 주기, 말 받아 적기, 관리자의 Fish Audio 설정 */
export async function voiceRoutes(app: FastifyInstance) {
  // 녹음은 본문에 그대로 싣는다 (audio/webm, audio/mp4 …). 이 묶음의 경로에서만 받는다
  app.addContentTypeParser(/^audio\//, { parseAs: "buffer", bodyLimit: STT_MAX_BYTES }, (_req, body, done) =>
    done(null, body),
  );

  /** 음성 기능을 쓸 수 있는지 (화면이 듣기·말하기 단추를 보여 줄지 정한다) */
  app.get("/api/voice/status", { preHandler: requireAuth }, async () => ({ enabled: fishEnabled() }));

  /** 글을 읽은 소리(MP3) */
  app.post("/api/voice/tts", { preHandler: requireAuth }, async (request, reply) => {
    const body = ttsRequestSchema.safeParse(request.body);
    if (!body.success)
      return reply.code(400).send({ error: `읽을 글은 ${TTS_TEXT_MAX}자 안쪽이어야 합니다` });
    if (!fishEnabled()) return reply.code(400).send({ error: DISABLED });
    if (!ttsRate(request.user!.id)) return reply.code(429).send({ error: "잠시 뒤에 다시 시도하세요" });
    try {
      // 언어를 주지 않으면 한국어, auto 면 Fish Audio 가 고르게 둔다
      const lang = body.data.lang ?? "ko";
      const audio = await fishTts(body.data.text, lang === "auto" ? null : lang);
      return await reply.type("audio/mpeg").header("Cache-Control", "private, max-age=86400").send(audio);
    } catch (err) {
      if (err instanceof FishError) return reply.code(502).send({ error: err.message });
      throw err;
    }
  });

  /** 녹음을 글로 받아 적는다 */
  app.post("/api/voice/stt", { preHandler: requireAuth }, async (request, reply): Promise<SttResult | void> => {
    const audio = request.body;
    if (!Buffer.isBuffer(audio) || audio.length < 200)
      return reply.code(400).send({ error: "녹음이 없거나 너무 짧습니다" });
    if (!fishEnabled()) return reply.code(400).send({ error: DISABLED });
    if (!sttRate(request.user!.id)) return reply.code(429).send({ error: "잠시 뒤에 다시 시도하세요" });
    try {
      return { text: await fishStt(audio, request.headers["content-type"] ?? "") };
    } catch (err) {
      if (err instanceof FishError) return reply.code(502).send({ error: err.message });
      throw err;
    }
  });

  // ---- 관리자의 Fish Audio 설정 ----
  app.get("/api/admin/fish", { preHandler: requireAdmin }, async (): Promise<FishSettingsView> =>
    fishSettingsView(),
  );

  app.patch("/api/admin/fish", { preHandler: requireAdmin }, async (request, reply) => {
    const body = fishSettingsPatchSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "바꿀 값을 확인하세요" });
    const patch: Partial<Settings> = {};
    if (body.data.apiKey !== undefined) {
      const key = body.data.apiKey.trim();
      if (key && !/^[\x21-\x7e]{16,}$/.test(key))
        return reply.code(400).send({ error: "API 키의 모양이 올바르지 않습니다" });
      patch.fishApiKey = key;
    }
    if (body.data.ttsModel) patch.fishTtsModel = body.data.ttsModel;
    if (body.data.voiceId !== undefined) {
      // 목소리 주소(https://fish.audio/m/<id>/)를 통째로 붙여 넣어도 id 만 골라낸다
      const pasted = body.data.voiceId.trim();
      const id = /([0-9a-f]{32})/i.exec(pasted)?.[1] ?? pasted;
      if (id && !/^[A-Za-z0-9_-]{8,64}$/.test(id))
        return reply.code(400).send({ error: "목소리 id 의 모양이 올바르지 않습니다" });
      patch.fishVoiceId = id;
    }
    updateSettings(patch);
    return fishSettingsView();
  });

  /** Fish Audio 에 남은 충전금 (요금이 들지 않는다). 볼 때마다 Fish Audio 에 묻는다 */
  app.get("/api/admin/fish/balance", { preHandler: requireAdmin }, async (_request, reply): Promise<FishBalance | void> => {
    if (!fishEnabled()) return reply.code(400).send({ error: DISABLED });
    try {
      return await fishBalance();
    } catch (err) {
      if (err instanceof FishError) return reply.code(502).send({ error: err.message });
      throw err;
    }
  });

  /** 키와 목소리 id 가 맞는지 확인한다 (요금이 들지 않는다) */
  app.post("/api/admin/fish/test", { preHandler: requireAdmin }, async (): Promise<FishTestResult> =>
    fishTest(),
  );
}
