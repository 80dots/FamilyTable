import type { FastifyInstance, FastifyReply } from "fastify";
import {
  addLoanPaymentSchema,
  createAssetSchema,
  createCategorySchema,
  createLedgerMethodSchema,
  createLoanSchema,
  patchAssetSchema,
  patchLoanSchema,
  createLedgerRowSchema,
  createLedgerTableSchema,
  LEDGER_FILL_FILE_TYPES,
  LEDGER_FILL_IMAGE_MAX_BYTES,
  LEDGER_FILL_IMAGES_MAX,
  LEDGER_IMPORT_FILE_MAX_BYTES,
  ledgerAssistSchema,
  ledgerFillImagesSchema,
  ledgerFillRowsSchema,
  ledgerImportLinkSchema,
  ledgerImportSchema,
  ledgerMergeSchema,
  ledgerResetSchema,
  ledgerRowPatchSchema,
  patchCategorySchema,
  patchLedgerTableSchema,
  yearMonthSchema,
  type LedgerAdvice,
  type LedgerAsset,
  type LedgerAssetMember,
  type MolitSettingsView,
  type MolitTestResult,
  type RealEstateSearch,
  type StockSearchItem,
  type RealEstateDealsView,
  molitSettingsPatchSchema,
  netWorthPrefsSchema,
  type NetWorthStatsView,
  type LedgerAssistResult,
  type LedgerClassifyResult,
  type LedgerFillFileType,
  type LedgerFillPreview,
  type LedgerFillResult,
  type LedgerImportPreview,
  type LedgerImportResult,
  type LedgerLoan,
  type LedgerMethod,
  type LedgerResetResult,
  type LedgerTrend,
} from "@famtable/shared";
import { requireAdmin, requireAuth } from "../../auth/guards.js";
import { netWorthView, resetNetWorthStats, setHeadAge, startResearch } from "./netWorth.js";
import { getSettings, updateSettings } from "../../core/settings.js";
import { rateLimiter } from "../../core/rate.js";
import { assetDeals, createAsset, deleteAsset, listAssets, updateAsset } from "./assets.js";
import { MolitError, molitCheck, molitEnabled, normalizeMolitKey, searchComplexes } from "./realEstate.js";
import { searchCrypto, searchStocks, StockError } from "./stocks.js";
import { AiError, aiEnabled } from "../../core/ai/index.js";
import { assistWarm, suggestRows } from "./assist.js";
import { fillFromFile, fillFromImages } from "./fill.js";
import { ensureTableIcons } from "./icons.js";
import { previewXlsx } from "./importXlsx.js";
import { adviseMonth, classifyMonth } from "./insight.js";
import {
  addLoanPayment,
  createLoan,
  deleteLoan,
  deleteLoanPayment,
  listLoans,
  updateLoan,
} from "./loans.js";
import { downloadSharedXlsx, SharedLinkError } from "./sharedLink.js";
import { XlsxError } from "./xlsx.js";
import {
  appendRows,
  createCategory,
  createMethod,
  createRow,
  createTable,
  deleteMethod,
  deleteRow,
  deleteTable,
  getAutocomplete,
  getFamilyTrend,
  getFamilyView,
  getMonthView,
  importPreviousMonth,
  importTables,
  LedgerError,
  listCategories,
  listMethods,
  mergeTables,
  resetLedger,
  settleMonth,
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
const assistRate = rateLimiter(10 * 60_000, 30);

/** 가져올 표들을 보내는 요청의 최대 크기 (표 40개 × 1000줄까지) */
const IMPORT_BODY_LIMIT = 8 * 1024 * 1024;
/** Excel 파일을 읽는 것은 구성원당 10분에 20번까지 */
const importRate = rateLimiter(10 * 60_000, 20);

/** 이미지들을 싣는 요청의 최대 크기 (base64 는 1/3 만큼 커진다) */
const FILL_IMAGES_BODY_LIMIT = Math.ceil((LEDGER_FILL_IMAGE_MAX_BYTES * LEDGER_FILL_IMAGES_MAX * 4) / 3) + 64 * 1024;
/** 표에 넣을 줄들을 싣는 요청의 최대 크기 (1000줄까지) */
const FILL_ROWS_BODY_LIMIT = 2 * 1024 * 1024;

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
    // Excel 파일을 읽지 못했거나, 링크에서 받지 못했다
    if (err instanceof XlsxError) return reply.code(400).send({ error: err.message });
    if (err instanceof SharedLinkError) return reply.code(502).send({ error: err.message });
    // 실거래가 API 에서 받지 못했다
    if (err instanceof MolitError) return reply.code(502).send({ error: err.message });
    // 주식 시세(Yahoo Finance · 한국거래소 목록)를 받지 못했다
    if (err instanceof StockError) return reply.code(502).send({ error: err.message });
    throw err;
  });
  // Excel 파일은 본문에 그대로 싣는다. 이 묶음의 경로에서만 받는다
  app.addContentTypeParser(
    "application/octet-stream",
    { parseAs: "buffer", bodyLimit: LEDGER_IMPORT_FILE_MAX_BYTES },
    (_req, body, done) => done(null, body),
  );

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

  // ---- 결제수단 프리셋 (가족이 함께 쓴다) ----
  app.get("/api/ledger/methods", async (): Promise<LedgerMethod[]> => listMethods());

  app.post("/api/ledger/methods", async (request, reply): Promise<LedgerMethod | void> => {
    const body = createLedgerMethodSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "결제수단 이름(1~20자)을 확인하세요" });
    return createMethod(body.data.name);
  });

  app.delete<IdParams>("/api/ledger/methods/:id", async (request) => {
    deleteMethod(request.params.id);
    return { ok: true };
  });

  // ---- 대출 (주인만 보고 고친다. 월 원리금과 회차표는 화면이 공용 함수로 계산한다) ----
  const LOAN_HINT = "대출의 이름(1~30자), 원금, 이율(0~100%), 상환기간(1~600개월), 기록 전 납입 회차를 확인하세요";
  app.get("/api/ledger/loans", async (request): Promise<LedgerLoan[]> => listLoans(request.user!));

  app.post("/api/ledger/loans", async (request, reply): Promise<LedgerLoan | void> => {
    const body = createLoanSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: LOAN_HINT });
    return createLoan(request.user!, body.data);
  });

  app.patch<IdParams>("/api/ledger/loans/:id", async (request, reply): Promise<LedgerLoan | void> => {
    const body = patchLoanSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: LOAN_HINT });
    return updateLoan(request.user!, request.params.id, body.data);
  });

  app.delete<IdParams>("/api/ledger/loans/:id", async (request) => {
    deleteLoan(request.user!, request.params.id);
    return { ok: true };
  });

  // 납입 내역: 날짜와 낸 원리금을 적거나, 가계부의 줄(분류 '원리금')을 잇는다
  app.post<IdParams>("/api/ledger/loans/:id/payments", async (request, reply): Promise<LedgerLoan | void> => {
    const body = addLoanPaymentSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "납입한 날짜와 금액을 확인하세요" });
    return addLoanPayment(request.user!, request.params.id, body.data);
  });

  app.delete<{ Params: { id: string; paymentId: string } }>(
    "/api/ledger/loans/:id/payments/:paymentId",
    async (request): Promise<LedgerLoan> =>
      deleteLoanPayment(request.user!, request.params.id, request.params.paymentId),
  );

  // ---- 자산 (가족 모두가 구성원별로 보고, 고치는 것은 등록한 사람만) ----
  // 2026-11-26, 사용자가 정함: 자산 메뉴는 관리자에게만 보인다. 그래서 자산 · 순자산 통계 · 실거래가 · 종목 찾기의 API 도 관리자만 쓴다
  const admin = { preHandler: requireAdmin };
  const ASSET_HINT = "자산의 이름(1~30자)과 잔고, 지분(더하면 100%)을 확인하세요";
  app.get("/api/ledger/assets", admin, async (request): Promise<LedgerAssetMember[]> => listAssets(request.user!));

  app.post("/api/ledger/assets", admin, async (request, reply): Promise<LedgerAsset | void> => {
    const body = createAssetSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: ASSET_HINT });
    return createAsset(request.user!, body.data);
  });

  app.patch<IdParams>("/api/ledger/assets/:id", admin, async (request, reply): Promise<LedgerAsset | void> => {
    const body = patchAssetSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: ASSET_HINT });
    return updateAsset(request.user!, request.params.id, body.data);
  });

  app.delete<IdParams>("/api/ledger/assets/:id", admin, async (request) => {
    deleteAsset(request.user!, request.params.id);
    return { ok: true };
  });

  // ---- 순자산 통계와 'AI 분석' (2026-11-26, 사용자가 정함) ----
  app.get("/api/ledger/net-worth", admin, async (): Promise<NetWorthStatsView> => netWorthView());
  app.patch("/api/ledger/net-worth", admin, async (request, reply): Promise<NetWorthStatsView | void> => {
    const body = netWorthPrefsSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "가구주의 연령대를 확인하세요" });
    return setHeadAge(body.data.headAge);
  });
  /** AI 가 통계를 찾아 숫자를 바꾼다 (뒤에서 돈다: 화면은 GET 으로 상태를 본다) */
  app.post("/api/ledger/net-worth/research", admin, async (): Promise<NetWorthStatsView> => {
    if (!aiEnabled()) throw new AiError("AI 가 꺼져 있습니다. 관리자가 설정 → AI 에서 켤 수 있습니다");
    return startResearch();
  });
  /** AI 분석으로 바꾼 값을 버리고 기본값으로 (관리자) */
  app.post("/api/ledger/net-worth/reset", admin, async (): Promise<NetWorthStatsView> => resetNetWorthStats());

  // ---- 부동산 실거래가 (국토교통부, 공공데이터포털) ----
  app.get("/api/ledger/real-estate/status", admin, async () => ({ enabled: molitEnabled() }));

  /**
   * 단지 찾기: 시군구 코드와 단지명 또는 도로명 주소 (최근 10년 동안 거래가 있었던 단지).
   * 주소가 시/군/구부터 적혀 있으면 지역을 고르지 않아도 된다
   */
  app.get<{ Querystring: { lawdCd?: string; q?: string } }>(
    "/api/ledger/real-estate/complexes",
    admin,
    async (request): Promise<RealEstateSearch> =>
      searchComplexes(String(request.query.lawdCd ?? "").slice(0, 5), String(request.query.q ?? "").slice(0, 80)),
  );

  /** 주식 종목 찾기: 종목명 또는 종목코드 6자리 (최근 종가와 함께) */
  app.get<{ Querystring: { q?: string; type?: string } }>(
    "/api/ledger/stocks",
    admin,
    async (request): Promise<StockSearchItem[]> =>
      request.query.type === "crypto"
        ? searchCrypto(String(request.query.q ?? "").slice(0, 40))
        : searchStocks(String(request.query.q ?? "").slice(0, 40)),
  );

  /** 부동산 자산의 최근 1년 실거래 (같은 단지 · 같은 전용면적) */
  app.get<IdParams>(
    "/api/ledger/assets/:id/deals",
    admin,
    async (request): Promise<RealEstateDealsView> => assetDeals(request.params.id),
  );

  // 관리자의 실거래가 설정: 공공데이터포털의 인증키
  const molitView = (): MolitSettingsView => ({ apiKeySet: getSettings().molitApiKey.length > 0 });
  app.get("/api/admin/molit", { preHandler: requireAdmin }, async () => molitView());
  app.patch("/api/admin/molit", { preHandler: requireAdmin }, async (request, reply) => {
    const body = molitSettingsPatchSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "바꿀 값을 확인하세요" });
    const key = normalizeMolitKey(body.data.apiKey);
    if (key && !/^[A-Za-z0-9+/=_-]{16,300}$/.test(key))
      return reply.code(400).send({ error: "인증키의 모양이 올바르지 않습니다" });
    updateSettings({ molitApiKey: key });
    return molitView();
  });
  app.post(
    "/api/admin/molit/test",
    { preHandler: requireAdmin },
    async (): Promise<MolitTestResult> => {
      const key = normalizeMolitKey(getSettings().molitApiKey);
      if (!key) return { ok: false, message: "인증키를 넣지 않았습니다" };
      const estate = await molitCheck(key);
      return {
        ok: estate.ok,
        message: `아파트 매매 실거래가: ${estate.basic} · 상세 자료(도로명): ${estate.detail}`,
      };
    },
  );

  // ---- 초기화 (되돌릴 수 없다. '초기화'라고 적어 보내야 한다. 가족 전체는 관리자만) ----
  app.post("/api/ledger/reset", async (request, reply): Promise<LedgerResetResult | void> => {
    const body = ledgerResetSchema.safeParse(request.body);
    if (!body.success)
      return reply
        .code(400)
        .send({ error: "초기화하려면 지울 항목을 하나 이상 고르고 '초기화'라고 적어야 합니다" });
    return resetLedger(request.user!, body.data.scope, body.data.items);
  });

  // ---- 내 가계부의 한 달 ----
  app.get<MonthParams>("/api/ledger/months/:ym", async (request, reply) => {
    const ym = parseMonth(request.params.ym, reply);
    if (!ym) return;
    const view = getMonthView(request.user!, ym);
    // 아이콘이 없는 표가 있으면 AI 가 뒤에서 고른다 (답을 기다리지 않는다)
    ensureTableIcons(request.user!, ym);
    return view;
  });

  /** 이 달의 정산 완료 알림을 가족에게 보낸다 (가족 대화방의 글과 열어 둔 화면의 알림. 달은 잠기지 않는다) */
  app.post<MonthParams>("/api/ledger/months/:ym/settle", async (request, reply) => {
    const ym = parseMonth(request.params.ym, reply);
    if (!ym) return;
    return settleMonth(request.user!, ym);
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
    const table = createTable(request.user!, body.data);
    ensureTableIcons(request.user!, table.yearMonth);
    return table;
  });

  app.patch<IdParams>("/api/ledger/tables/:id", async (request, reply) => {
    const body = patchLedgerTableSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: TABLE_HINT });
    const table = updateTable(request.user!, request.params.id, body.data);
    // 이름을 바꿨으면 아이콘을 다시 고른다
    if (body.data.name !== undefined) ensureTableIcons(request.user!, table.yearMonth);
    return table;
  });

  app.delete<IdParams>("/api/ledger/tables/:id", async (request) => {
    deleteTable(request.user!, request.params.id);
    return { ok: true };
  });

  /** 표 병합: 다른 표(sourceId)의 줄을 이 표의 끝에 붙인다. 그 달의 내 가계부를 돌려준다 */
  app.post<IdParams>("/api/ledger/tables/:id/merge", async (request, reply) => {
    const body = ledgerMergeSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "병합할 표를 고르세요" });
    return mergeTables(request.user!, request.params.id, body.data.sourceId, body.data.deleteSource);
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

  // ---- AI: 분류 자동 채우기, 가계부 조언 ----
  /** 이 달의 내 표에서 비어 있는 분류를 채운다. AI 의 답을 기다린다 (수십 초) */
  app.post<MonthParams>(
    "/api/ledger/months/:ym/ai/classify",
    async (request, reply): Promise<LedgerClassifyResult | void> => {
      const ym = parseMonth(request.params.ym, reply);
      if (!ym) return;
      if (!assistRate(request.user!.id))
        return reply.code(429).send({ error: "잠시 뒤에 다시 시도하세요" });
      return classifyMonth(request.user!, ym);
    },
  );

  /** 이 달의 내 가계부를 보고 조언한다. AI 의 답을 기다린다 (수십 초) */
  app.post<MonthParams>(
    "/api/ledger/months/:ym/ai/advice",
    async (request, reply): Promise<LedgerAdvice | void> => {
      const ym = parseMonth(request.params.ym, reply);
      if (!ym) return;
      if (!assistRate(request.user!.id))
        return reply.code(429).send({ error: "잠시 뒤에 다시 시도하세요" });
      return adviseMonth(request.user!, ym);
    },
  );

  // ---- Excel 에서 가져오기 ----
  // 먼저 파일(또는 링크)을 읽어 표의 목록을 돌려주고, 구성원이 고른 표만 아래의 "가져오기"로 만든다
  app.post<{ Querystring: { ym?: string } }>(
    "/api/ledger/import/file",
    async (request, reply): Promise<LedgerImportPreview | void> => {
      const ym = parseMonth(request.query.ym ?? "", reply);
      if (!ym) return;
      if (!Buffer.isBuffer(request.body) || request.body.length < 100)
        return reply.code(400).send({ error: "Excel 파일(.xlsx)을 골라 주세요" });
      if (!importRate(request.user!.id))
        return reply.code(429).send({ error: "잠시 뒤에 다시 시도하세요" });
      return previewXlsx(request.body, ym);
    },
  );

  app.post("/api/ledger/import/link", async (request, reply): Promise<LedgerImportPreview | void> => {
    const body = ledgerImportLinkSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "Excel 파일의 공유 링크를 넣어 주세요" });
    if (!importRate(request.user!.id))
      return reply.code(429).send({ error: "잠시 뒤에 다시 시도하세요" });
    const file = await downloadSharedXlsx(body.data.url);
    return previewXlsx(file.data, body.data.yearMonth);
  });

  app.post(
    "/api/ledger/import",
    { bodyLimit: IMPORT_BODY_LIMIT },
    async (request, reply): Promise<LedgerImportResult | void> => {
      const body = ledgerImportSchema.safeParse(request.body);
      if (!body.success)
        return reply.code(400).send({ error: "가져올 표를 확인하세요 (한 번에 40개, 표마다 1000줄까지)" });
      return importTables(request.user!, body.data);
    },
  );

  // ---- 표에 가져오기 (Excel · CSV · 이미지 → 이미 있는 표의 줄) ----
  // 먼저 파일이나 이미지를 읽어 넣을 줄들을 돌려주고(미리 보기), 구성원이 보고 고른 줄만 아래의 "넣기"로 넣는다
  app.post<{ Params: { id: string }; Querystring: { type?: string; source?: string } }>(
    "/api/ledger/tables/:id/fill/file",
    async (request, reply): Promise<LedgerFillPreview | void> => {
      const type = request.query.type as LedgerFillFileType;
      if (!LEDGER_FILL_FILE_TYPES.includes(type))
        return reply.code(400).send({ error: "Excel(.xlsx) 이나 CSV 파일을 골라 주세요" });
      if (!Buffer.isBuffer(request.body) || request.body.length < 3)
        return reply.code(400).send({ error: "파일을 골라 주세요" });
      const source = request.query.source === undefined ? null : Number(request.query.source);
      if (source !== null && (!Number.isInteger(source) || source < 0))
        return reply.code(400).send({ error: "파일에서 그 표를 찾을 수 없습니다" });
      if (!importRate(request.user!.id))
        return reply.code(429).send({ error: "잠시 뒤에 다시 시도하세요" });
      return fillFromFile(request.user!, request.params.id, request.body, type, source);
    },
  );

  /** 이미지들을 AI 가 읽는다. 답을 기다린다 (수십 초에서 몇 분) */
  app.post<IdParams>(
    "/api/ledger/tables/:id/fill/images",
    { bodyLimit: FILL_IMAGES_BODY_LIMIT },
    async (request, reply): Promise<LedgerFillPreview | void> => {
      const body = ledgerFillImagesSchema.safeParse(request.body);
      if (!body.success)
        return reply
          .code(400)
          .send({ error: `이미지를 ${LEDGER_FILL_IMAGES_MAX}장까지 골라 주세요` });
      if (!assistRate(request.user!.id))
        return reply.code(429).send({ error: "잠시 뒤에 다시 시도하세요" });
      return fillFromImages(request.user!, request.params.id, body.data.images);
    },
  );

  app.post<IdParams>(
    "/api/ledger/tables/:id/fill",
    { bodyLimit: FILL_ROWS_BODY_LIMIT },
    async (request, reply): Promise<LedgerFillResult | void> => {
      const body = ledgerFillRowsSchema.safeParse(request.body);
      if (!body.success)
        return reply.code(400).send({ error: "넣을 줄을 확인하세요 (한 번에 1000줄까지)" });
      return appendRows(request.user!, request.params.id, body.data);
    },
  );

  // ---- 통합 가계부와 통계 ----
  /**
   * 가계부 통계의 분류별 월별 추이: ?from=2025-12&to=2026-11 (두 달 모두 넣는다. 60달까지).
   * 주소가 통합 가계부의 한 달(/family/:ym)과 겹치지 않게, 정해진 이름(trend)의 길을 따로 둔다
   */
  app.get<{ Querystring: { from?: string; to?: string } }>(
    "/api/ledger/family/trend",
    async (request, reply): Promise<LedgerTrend | void> => {
      const from = yearMonthSchema.safeParse(request.query.from);
      const to = yearMonthSchema.safeParse(request.query.to);
      if (!from.success || !to.success)
        return reply.code(400).send({ error: "기간은 from=2025-12&to=2026-11 처럼 적어야 합니다" });
      return getFamilyTrend(from.data, to.data);
    },
  );

  app.get<MonthParams>("/api/ledger/family/:ym", async (request, reply) => {
    const ym = parseMonth(request.params.ym, reply);
    if (!ym) return;
    return getFamilyView(ym);
  });
}
