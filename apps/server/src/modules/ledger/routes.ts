import type { FastifyInstance, FastifyReply } from "fastify";
import {
  createCategorySchema,
  ledgerAssistSchema,
  ledgerEntryInputSchema,
  patchCategorySchema,
  yearMonthSchema,
  type LedgerAssistResult,
} from "@famtable/shared";
import { requireAuth } from "../../auth/guards.js";
import { AiError } from "../../core/ai/index.js";
import { assistWarm, suggestEntries } from "./assist.js";
import {
  createCategory,
  createEntry,
  deleteEntry,
  getFamilyView,
  getMonthView,
  LedgerError,
  listCategories,
  setMonthStatus,
  updateCategory,
  updateEntry,
} from "./service.js";

/** 주소의 "2026-11" 을 확인한다. 잘못됐으면 400 을 보내고 null */
function parseMonth(value: string, reply: FastifyReply): string | null {
  const ym = yearMonthSchema.safeParse(value);
  if (ym.success) return ym.data;
  void reply.code(400).send({ error: "달은 2026-11 처럼 적어야 합니다" });
  return null;
}

const ENTRY_HINT = "금액, 분류, 날짜를 확인하세요";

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

  app.patch<{ Params: { id: string } }>("/api/ledger/categories/:id", async (request, reply) => {
    const body = patchCategorySchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "분류 이름(1~20자)을 확인하세요" });
    return updateCategory(request.params.id, body.data);
  });

  // ---- 내 가계부 ----
  app.get<{ Params: { ym: string } }>("/api/ledger/months/:ym", async (request, reply) => {
    const ym = parseMonth(request.params.ym, reply);
    if (!ym) return;
    return getMonthView(request.user!, ym);
  });

  app.post<{ Params: { ym: string } }>("/api/ledger/months/:ym/close", async (request, reply) => {
    const ym = parseMonth(request.params.ym, reply);
    if (!ym) return;
    setMonthStatus(request.user!, ym, "closed");
    return getMonthView(request.user!, ym);
  });

  app.post<{ Params: { ym: string } }>("/api/ledger/months/:ym/reopen", async (request, reply) => {
    const ym = parseMonth(request.params.ym, reply);
    if (!ym) return;
    setMonthStatus(request.user!, ym, "open");
    return getMonthView(request.user!, ym);
  });

  app.post("/api/ledger/entries", async (request, reply) => {
    const body = ledgerEntryInputSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: ENTRY_HINT });
    return createEntry(request.user!, body.data);
  });

  app.put<{ Params: { id: string } }>("/api/ledger/entries/:id", async (request, reply) => {
    const body = ledgerEntryInputSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: ENTRY_HINT });
    return updateEntry(request.user!, request.params.id, body.data);
  });

  app.delete<{ Params: { id: string } }>("/api/ledger/entries/:id", async (request) => {
    deleteEntry(request.user!, request.params.id);
    return { ok: true };
  });

  // ---- 말로 적기 (AI) ----
  // 제안만 돌려준다. 가계부에 들어가는 것은 구성원이 확인해 위의 항목 쓰기로 적을 때다
  app.post("/api/ledger/assist", async (request, reply): Promise<LedgerAssistResult | void> => {
    const body = ledgerAssistSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "적을 내용을 500자 안쪽으로 쓰세요" });
    if (!assistRate(request.user!.id))
      return reply.code(429).send({ error: "잠시 뒤에 다시 시도하세요" });
    return { suggestions: await suggestEntries(body.data) };
  });

  /** 입력 칸을 눌렀을 때 부른다: NAS 방식이면 Claude Code 를 미리 띄워 둔다 */
  app.post("/api/ledger/assist/warm", async () => {
    assistWarm();
    return { ok: true };
  });

  // ---- 통합 가계부 ----
  app.get<{ Params: { ym: string } }>("/api/ledger/family/:ym", async (request, reply) => {
    const ym = parseMonth(request.params.ym, reply);
    if (!ym) return;
    return getFamilyView(ym);
  });
}
