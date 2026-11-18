import type { FastifyInstance, FastifyReply } from "fastify";
import {
  createCategorySchema,
  createLedgerRowSchema,
  createLedgerTableSchema,
  ledgerAssistSchema,
  ledgerRowPatchSchema,
  patchCategorySchema,
  patchLedgerTableSchema,
  yearMonthSchema,
  type LedgerAssistResult,
} from "@famtable/shared";
import { requireAuth } from "../../auth/guards.js";
import { AiError } from "../../core/ai/index.js";
import { assistWarm, suggestRows } from "./assist.js";
import {
  createCategory,
  createRow,
  createTable,
  deleteRow,
  deleteTable,
  getAutocomplete,
  getFamilyView,
  getMonthView,
  importPreviousMonth,
  LedgerError,
  listCategories,
  setMonthStatus,
  updateCategory,
  updateRow,
  updateTable,
} from "./service.js";

/** 주소의 "2026-11" 을 확인한다. 잘못됐으면 400 을 보내고 null */
function parseMonth(value: string, reply: FastifyReply): string | null {
  const ym = yearMonthSchema.safeParse(value);
  if (ym.success) return ym.data;
  void reply.code(400).send({ error: "달은 2026-11 처럼 적어야 합니다" });
  return null;
}

const TABLE_HINT = "표 이름(1~30자)과 열을 확인하세요. 금액 열은 꼭 있어야 합니다";
const ROW_HINT = "금액, 날짜, 글의 길이를 확인하세요";

/** 말로 적기는 구성원당 10분에 30번까지 (구독 한도·API 요금을 한 사람이 다 쓰지 않게) */
const ASSIST_WINDOW_MS = 10 * 60_000;
const ASSIST_MAX = 30;
const assistCalls = new Map<string, number[]>();
function assistRate(userId: string): boolean {
  const now = Date.now();
  const recent = (assistCalls.get(userId) ?? []).filter((t) => now - t < ASSIST_WINDOW_MS);
  if (recent.length >= ASSIST_MAX) return false;
  recent.push(now);
  assistCalls.set(userId, recent);
  return true;
}

type IdParams = { Params: { id: string } };
type MonthParams = { Params: { ym: string } };

export async function ledgerRoutes(app: FastifyInstance) {
  // 가계부는 로그인한 구성원만 쓴다
  app.addHook("preHandler", requireAuth);
  // 규칙에 어긋난 요청(service.ts 의 LedgerError)은 그 메시지로 답한다
  app.setErrorHandler((err, _request, reply) => {
    if (err instanceof LedgerError) return reply.code(err.status).send({ error: err.message });
    // AI 를 쓸 수 없거나 답을 받지 못했다 (가계부 자체는 그대로 쓸 수 있다)
    if (err instanceof AiError) return reply.code(503).send({ error: err.message });
    throw err;
  });

  // ---- 분류 ----
  app.get("/api/ledger/categories", async () => listCategories());

  app.post("/api/ledger/categories", async (request, reply) => {
    const body = createCategorySchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "분류 이름(1~20자)을 확인하세요" });
    return createCategory(body.data);
  });

  app.patch<IdParams>("/api/ledger/categories/:id", async (request, reply) => {
    const body = patchCategorySchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "분류 이름(1~20자)을 확인하세요" });
    return updateCategory(request.params.id, body.data);
  });

  // ---- 내 가계부의 한 달 ----
  app.get<MonthParams>("/api/ledger/months/:ym", async (request, reply) => {
    const ym = parseMonth(request.params.ym, reply);
    if (!ym) return;
    return getMonthView(request.user!, ym);
  });

  app.post<MonthParams>("/api/ledger/months/:ym/close", async (request, reply) => {
    const ym = parseMonth(request.params.ym, reply);
    if (!ym) return;
    setMonthStatus(request.user!, ym, "closed");
    return getMonthView(request.user!, ym);
  });

  app.post<MonthParams>("/api/ledger/months/:ym/reopen", async (request, reply) => {
    const ym = parseMonth(request.params.ym, reply);
    if (!ym) return;
    setMonthStatus(request.user!, ym, "open");
    return getMonthView(request.user!, ym);
  });

  /** 표가 없는 달에 지난달 표를 가져온다 (고정비 줄만 내용까지) */
  app.post<MonthParams>("/api/ledger/months/:ym/import-previous", async (request, reply) => {
    const ym = parseMonth(request.params.ym, reply);
    if (!ym) return;
    return importPreviousMonth(request.user!, ym);
  });

  // ---- 표 ----
  app.post("/api/ledger/tables", async (request, reply) => {
    const body = createLedgerTableSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: TABLE_HINT });
    return createTable(request.user!, body.data);
  });

  app.patch<IdParams>("/api/ledger/tables/:id", async (request, reply) => {
    const body = patchLedgerTableSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: TABLE_HINT });
    return updateTable(request.user!, request.params.id, body.data);
  });

  app.delete<IdParams>("/api/ledger/tables/:id", async (request) => {
    deleteTable(request.user!, request.params.id);
    return { ok: true };
  });

  // ---- 줄 ----
  app.post<IdParams>("/api/ledger/tables/:id/rows", async (request, reply) => {
    const body = createLedgerRowSchema.safeParse(request.body ?? {});
    if (!body.success) return reply.code(400).send({ error: ROW_HINT });
    return createRow(request.user!, request.params.id, body.data);
  });

  app.patch<IdParams>("/api/ledger/rows/:id", async (request, reply) => {
    const body = ledgerRowPatchSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: ROW_HINT });
    return updateRow(request.user!, request.params.id, body.data);
  });

  app.delete<IdParams>("/api/ledger/rows/:id", async (request) => {
    deleteRow(request.user!, request.params.id);
    return { ok: true };
  });

  // ---- 자동 완성 ----
  /** 이름·내용 칸에서 고를 수 있게, 내가 지금까지 적은 값들을 준다 */
  app.get("/api/ledger/autocomplete", async (request) => getAutocomplete(request.user!));

  // ---- 말로 적기 (AI) ----
  // 제안만 돌려준다. 표에 들어가는 것은 구성원이 확인해 위의 줄 만들기로 넣을 때다
  app.post("/api/ledger/assist", async (request, reply): Promise<LedgerAssistResult | void> => {
    const body = ledgerAssistSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "적을 내용을 500자 안쪽으로 쓰세요" });
    if (!assistRate(request.user!.id))
      return reply.code(429).send({ error: "잠시 뒤에 다시 시도하세요" });
    return { suggestions: await suggestRows(request.user!, body.data) };
  });

  /** 입력 칸을 눌렀을 때 부른다: NAS 방식이면 Claude Code 를 미리 띄워 둔다 */
  app.post("/api/ledger/assist/warm", async () => {
    assistWarm();
    return { ok: true };
  });

  // ---- 통합 가계부 ----
  app.get<MonthParams>("/api/ledger/family/:ym", async (request, reply) => {
    const ym = parseMonth(request.params.ym, reply);
    if (!ym) return;
    return getFamilyView(ym);
  });
}
