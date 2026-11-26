import fs from "node:fs";
import type { FastifyInstance } from "fastify";
import {
  addTimetableEntriesSchema,
  createTimetableRefSchema,
  createTimetableSchema,
  NEIS_OFFICES,
  neisSettingsPatchSchema,
  patchTimetableRefSchema,
  patchTimetableSchema,
  timetableAssistSchema,
  timetableEntryInputSchema,
  TIMETABLE_REF_PAGES_MAX,
  type NeisAcademy,
  type NeisSchool,
  type NeisSettingsView,
  type NeisTestResult,
  type NeisTimetable,
  type TimetableAssistResult,
} from "@famtable/shared";
import { requireAdmin, requireAuth } from "../../auth/guards.js";
import { aiEnabled, describeAiError } from "../../core/ai/index.js";
import { rateLimiter } from "../../core/rate.js";
import { getSettings, updateSettings } from "../../core/settings.js";
import { assistEntries } from "./extract.js";
import {
  neisAcademies,
  NeisError,
  neisEnabled,
  neisSchools,
  neisTest,
  neisTimetable,
} from "./neis.js";
import {
  addEntries,
  createRef,
  createTimetable,
  deleteEntry,
  deleteRef,
  deleteTimetable,
  getRef,
  getRefImage,
  getTimetable,
  listRefs,
  listTimetables,
  patchRef,
  renameTimetable,
  retryRef,
  TimetableError,
  updateEntry,
} from "./service.js";

/** 사진들(base64)을 싣는 요청의 본문 크기 */
const UPLOAD_BODY_LIMIT = 32 * 1024 * 1024;

/** 구성원당: 사진 읽기는 1시간에 20번, 말로 넣기는 10분에 20번, NEIS 는 10분에 60번 */
const refRate = rateLimiter(60 * 60_000, 20);
const assistRate = rateLimiter(10 * 60_000, 20);
const neisRate = rateLimiter(10 * 60_000, 60);

type IdParams = { Params: { id: string } };
type EntryParams = { Params: { id: string; entryId: string } };

const BAD_ENTRY = "요일과 시각, 이름을 확인하세요 (끝나는 시각이 시작보다 늦어야 합니다)";

/** 시간표: 시간표와 칸, 레퍼런스(안내문 사진과 프로그램 목록), 말로 넣기, 학교 시간표(NEIS) */
export async function timetableRoutes(app: FastifyInstance) {
  // 이 묶음의 처리기들이 던진 오류를 알맞은 상태 코드로 바꾼다 (모르는 오류는 위로 넘긴다)
  app.setErrorHandler((err, _request, reply) => {
    if (err instanceof TimetableError) return reply.code(err.status).send({ error: err.message });
    if (err instanceof NeisError) return reply.code(502).send({ error: err.message });
    throw err;
  });
  // ---- 관리자의 NEIS 설정 ----
  const neisView = (): NeisSettingsView => ({ apiKeySet: getSettings().neisApiKey.length > 0 });

  app.get("/api/admin/neis", { preHandler: requireAdmin }, async () => neisView());

  app.patch("/api/admin/neis", { preHandler: requireAdmin }, async (request, reply) => {
    const body = neisSettingsPatchSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "바꿀 값을 확인하세요" });
    const key = body.data.apiKey.trim();
    if (key && !/^[A-Za-z0-9]{16,64}$/.test(key))
      return reply.code(400).send({ error: "인증키의 모양이 올바르지 않습니다" });
    updateSettings({ neisApiKey: key });
    return neisView();
  });

  /** 인증키가 맞는지 확인한다 */
  app.post(
    "/api/admin/neis/test",
    { preHandler: requireAdmin },
    async (): Promise<NeisTestResult> => neisTest(),
  );

  // ---- 여기부터는 로그인한 구성원 누구나 ----
  await app.register(async (member) => {
    member.addHook("onRequest", requireAuth);

    member.get("/api/timetables", async () => listTimetables());

    member.post("/api/timetables", async (request, reply) => {
      const body = createTimetableSchema.safeParse(request.body);
      if (!body.success) return reply.code(400).send({ error: "시간표의 이름을 확인하세요" });
      return createTimetable(request.user!, body.data.title, body.data.copyFrom);
    });

    member.get<IdParams>("/api/timetables/:id", async (request) => {
      return getTimetable(request.params.id);
    });

    member.patch<IdParams>("/api/timetables/:id", async (request, reply) => {
      const body = patchTimetableSchema.safeParse(request.body);
      if (!body.success) return reply.code(400).send({ error: "시간표의 이름을 확인하세요" });
      return renameTimetable(request.params.id, body.data.title);
    });

    member.delete<IdParams>("/api/timetables/:id", async (request) => {
      deleteTimetable(request.params.id);
      return { ok: true };
    });

    /** 칸들을 넣는다 (손으로, 레퍼런스의 프로그램, 학교 시간표, 말로, 시안) */
    member.post<IdParams>("/api/timetables/:id/entries", async (request, reply) => {
      const body = addTimetableEntriesSchema.safeParse(request.body);
      if (!body.success) return reply.code(400).send({ error: BAD_ENTRY });
      return addEntries(request.params.id, body.data);
    });

    member.put<EntryParams>("/api/timetables/:id/entries/:entryId", async (request, reply) => {
      const body = timetableEntryInputSchema.safeParse(request.body);
      if (!body.success) return reply.code(400).send({ error: BAD_ENTRY });
      return updateEntry(request.params.id, request.params.entryId, body.data);
    });

    /** 칸을 지운다. ?group=1 이면 함께 넣은 칸들을 모두 지운다 */
    member.delete<EntryParams & { Querystring: { group?: string } }>(
      "/api/timetables/:id/entries/:entryId",
      async (request) => {
        return deleteEntry(
          request.params.id,
          request.params.entryId,
          request.query.group === "1",
        );
      },
    );

    /** 말(글)에서 시간표에 넣을 칸들을 찾는다. 넣지는 않는다 (화면에서 고른 것만 넣는다) */
    member.post(
      "/api/timetables/assist",
      async (request, reply): Promise<TimetableAssistResult | void> => {
        const body = timetableAssistSchema.safeParse(request.body);
        if (!body.success)
          return reply.code(400).send({ error: "넣을 것을 말이나 글로 알려 주세요" });
        if (!aiEnabled())
          return reply
            .code(400)
            .send({ error: "AI 가 꺼져 있습니다. 관리자가 설정 → AI 에서 켤 수 있습니다" });
        if (!assistRate(request.user!.id))
          return reply.code(429).send({ error: "잠시 뒤에 다시 시도하세요" });
        try {
          return { entries: await assistEntries(body.data.text) };
        } catch (err) {
          return reply.code(502).send({ error: describeAiError(err) });
        }
      },
    );

    // ---- 레퍼런스 ----
    member.get("/api/timetable-refs", async () => listRefs());

    /** 안내문의 사진들을 올려 읽기를 시작한다. 읽기는 뒤에서 하고, 끝나면 timetable.changed 로 알린다 */
    member.post("/api/timetable-refs", { bodyLimit: UPLOAD_BODY_LIMIT }, async (request, reply) => {
      const body = createTimetableRefSchema.safeParse(request.body);
      if (!body.success)
        return reply
          .code(400)
          .send({ error: `사진을 확인하세요 (한 번에 ${TIMETABLE_REF_PAGES_MAX}장까지)` });
      if (!refRate(request.user!.id))
        return reply
          .code(429)
          .send({ error: "사진을 너무 많이 올렸습니다. 잠시 뒤에 다시 시도하세요" });
      return createRef(request.user!, body.data.images);
    });

    member.get<IdParams>("/api/timetable-refs/:id", async (request) => {
      return getRef(request.params.id);
    });

    member.patch<IdParams>("/api/timetable-refs/:id", async (request, reply) => {
      const body = patchTimetableRefSchema.safeParse(request.body);
      if (!body.success)
        return reply.code(400).send({ error: "이름과 프로그램의 시간을 확인하세요" });
      return patchRef(request.params.id, body.data);
    });

    /** 사진을 다시 읽는다 */
    member.post<IdParams>("/api/timetable-refs/:id/read", async (request, reply) => {
      if (!refRate(request.user!.id))
        return reply.code(429).send({ error: "잠시 뒤에 다시 시도하세요" });
      return retryRef(request.params.id);
    });

    member.delete<IdParams>("/api/timetable-refs/:id", async (request) => {
      deleteRef(request.params.id);
      return { ok: true };
    });

    member.get<{ Params: { id: string; n: string } }>(
      "/api/timetable-refs/:id/images/:n",
      async (request, reply) => {
        const n = /^[0-9]{1,2}$/.test(request.params.n) ? Number(request.params.n) : -1;
        const { file, type } = getRefImage(request.params.id, n);
        return await reply
          .type(type)
          .header("Cache-Control", "private, max-age=86400")
          .send(fs.createReadStream(file));
      },
    );

    // ---- 학교 시간표 (NEIS) ----
    /** 학교 시간표를 가져올 수 있는지 (화면이 단추를 보여 줄지, 설정으로 안내할지 정한다) */
    member.get("/api/neis/status", async () => ({ enabled: neisEnabled() }));

    member.get<{ Querystring: { q?: string } }>(
      "/api/neis/schools",
      async (request, reply): Promise<NeisSchool[] | void> => {
        const q = (request.query.q ?? "").trim();
        if (q.length < 2 || q.length > 30)
          return reply.code(400).send({ error: "학교 이름을 두 글자 넘게 적어 주세요" });
        if (!neisRate(request.user!.id))
          return reply.code(429).send({ error: "잠시 뒤에 다시 시도하세요" });
        return await neisSchools(q);
      },
    );

    /** 학원 찾기: 그 교육청(과 구·군)에 등록된 학원과 교습소를 이름으로 찾는다 */
    member.get<{ Querystring: { office?: string; zone?: string; q?: string } }>(
      "/api/neis/academies",
      async (request, reply): Promise<NeisAcademy[] | void> => {
        const office = request.query.office ?? "";
        const zone = (request.query.zone ?? "").trim();
        const q = (request.query.q ?? "").trim();
        if (!NEIS_OFFICES.some((o) => o.code === office))
          return reply.code(400).send({ error: "교육청을 골라 주세요" });
        if (q.length < 2 || q.length > 30)
          return reply.code(400).send({ error: "학원 이름을 두 글자 넘게 적어 주세요" });
        if (zone.length > 20 || !/^[가-힣0-9 ]*$/.test(zone))
          return reply.code(400).send({ error: "구·군의 이름을 확인하세요" });
        if (!neisRate(request.user!.id))
          return reply.code(429).send({ error: "잠시 뒤에 다시 시도하세요" });
        return await neisAcademies({ office, zone, name: q });
      },
    );

    member.get<{ Querystring: Record<string, string | undefined> }>(
      "/api/neis/timetable",
      async (request, reply): Promise<NeisTimetable | void> => {
        const {
          office = "",
          code = "",
          kind = "",
          grade = "",
          classNm = "",
          date = "",
        } = request.query;
        if (
          !/^[A-Z0-9]{2,5}$/.test(office) ||
          !/^[0-9]{5,10}$/.test(code) ||
          !/^[0-9]{1,2}$/.test(grade) ||
          !/^[0-9A-Za-z가-힣-]{1,20}$/.test(classNm) ||
          !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
          kind.length > 20
        )
          return reply.code(400).send({ error: "학교와 학년, 반, 날짜를 확인하세요" });
        if (!neisRate(request.user!.id))
          return reply.code(429).send({ error: "잠시 뒤에 다시 시도하세요" });
        return await neisTimetable({ office, code, kind, grade, classNm, date });
      },
    );
  });
}
