import type { FastifyInstance, FastifyReply } from "fastify";
import {
  createCategorySchema,
  ledgerEntryInputSchema,
  patchCategorySchema,
  yearMonthSchema,
} from "@famtable/shared";
import { requireAuth } from "../../auth/guards.js";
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

export async function ledgerRoutes(app: FastifyInstance) {
  // 가계부는 로그인한 구성원만 쓴다
  app.addHook("preHandler", requireAuth);
  // 규칙에 어긋난 요청(service.ts 의 LedgerError)은 그 메시지로 답한다
  app.setErrorHandler((err, _request, reply) => {
    if (err instanceof LedgerError) return reply.code(err.status).send({ error: err.message });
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

  // ---- 통합 가계부 ----
  app.get<{ Params: { ym: string } }>("/api/ledger/family/:ym", async (request, reply) => {
    const ym = parseMonth(request.params.ym, reply);
    if (!ym) return;
    return getFamilyView(ym);
  });
}
