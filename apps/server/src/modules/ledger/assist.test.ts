import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";
import type {
  AiSettingsView,
  LedgerAssistResult,
  LedgerCategory,
  LedgerMonthView,
  LedgerTable,
} from "@famtable/shared";
import { startTestApp, type TestApp } from "../../testing.js";

/**
 * AI 설정과 말로 적기. 실제 Claude 는 부르지 않는다: 답을 흉내 낸 함수로 바꿔 끼워,
 * 그 답을 서버가 어떻게 다루는지(믿지 않고 다시 확인하는지)를 본다.
 */

let t: TestApp;
let dad = "";
let mom = "";
let categories: LedgerCategory[] = [];
let setFake: (fn: ((req: { system: string; prompt: string }) => Promise<unknown>) | null) => void;

const call: TestApp["call"] = (...args) => t.call(...args);
const cat = (name: string) => categories.find((c) => c.name === name)!;
/** 아빠의 11월 표와 9월 표 (제안의 날짜는 표의 달을 따른다) */
let novTable = "";
let sepTable = "";
const ask = (text: string, over: Record<string, unknown> = {}) =>
  call<LedgerAssistResult & { error?: string }>(dad, "POST", "/api/ledger/assist", {
    text,
    tableId: novTable,
    today: "2026-11-18",
    ...over,
  });

before(async () => {
  t = await startTestApp();
  ({ dad, mom } = await t.signUpFamily());
  categories = (await call<LedgerCategory[]>(dad, "GET", "/api/ledger/categories")).body;
  ({ setAiFakeForTests: setFake } = await import("../../core/ai/index.js"));
  const make = async (yearMonth: string) =>
    (
      await call<LedgerTable>(dad, "POST", "/api/ledger/tables", {
        yearMonth,
        name: "생활비",
        columns: ["date", "name", "category", "amount"],
      })
    ).body.id;
  sepTable = await make("2026-09");
  novTable = await make("2026-11");
});

after(() => {
  setFake(null);
  return t.close();
});

test("AI 가 꺼져 있으면 말로 적기는 이유를 알려 주고, 가계부는 그대로 쓸 수 있다", async () => {
  assert.deepEqual((await call(mom, "GET", "/api/ai/status")).body, { enabled: false });
  const res = await ask("이마트 5만3천원");
  assert.equal(res.status, 503);
  assert.match(res.body.error ?? "", /AI 가 꺼져 있습니다/);
  assert.equal((await call(dad, "GET", "/api/ledger/months/2026-11")).status, 200);
});

test("AI 설정은 관리자만 보고 바꾼다", async () => {
  assert.equal((await call(mom, "GET", "/api/admin/ai")).status, 403);
  assert.equal((await call(mom, "PATCH", "/api/admin/ai", { provider: "api" })).status, 403);
  assert.equal((await call(mom, "POST", "/api/admin/ai/test")).status, 403);
  assert.equal((await call("", "GET", "/api/admin/ai")).status, 401);
});

test("토큰과 키는 모양을 확인하고, 암호화해 두고, 화면에는 내주지 않는다", async () => {
  assert.equal(
    (await call(dad, "PATCH", "/api/admin/ai", { claudeOAuthToken: "토큰이 아닌 글" })).status,
    400,
  );
  assert.equal((await call(dad, "PATCH", "/api/admin/ai", { anthropicApiKey: "abc" })).status, 400);

  // `claude setup-token` 의 출력을 통째로 붙여 넣어도 토큰만 골라낸다
  const token = "sk-ant-oat01-" + "t".repeat(40);
  const key = "sk-ant-api03-" + "k".repeat(40);
  const saved = await call<AiSettingsView>(dad, "PATCH", "/api/admin/ai", {
    provider: "api",
    model: "haiku",
    claudeOAuthToken: `Your OAuth token:\n\n  ${token}\n\nStore this securely.`,
    anthropicApiKey: key,
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.provider, "api");
  assert.equal(saved.body.model, "haiku");
  assert.equal(saved.body.tokenSet, true);
  assert.equal(saved.body.apiKeySet, true);
  assert.equal(saved.body.enabled, true, "API 방식은 키가 있으면 쓸 수 있다");
  const shown = JSON.stringify(saved.body);
  assert.ok(!shown.includes(token) && !shown.includes(key), "응답에 비밀 값이 없어야 한다");

  // DB 에는 암호문만 있다
  const { all } = await import("../../db/index.js");
  const { getSettings } = await import("../../core/settings.js");
  const stored = JSON.stringify(all("SELECT key, value FROM settings"));
  assert.ok(!stored.includes(token) && !stored.includes(key), "DB 에 비밀 값이 그대로 있으면 안 된다");
  assert.match(stored, /enc:v1:/);
  assert.equal(getSettings().claudeOAuthToken, token, "서버는 풀어서 쓸 수 있다");
  assert.ok(fs.existsSync(path.join(t.dataDir, "secret.key")));

  // NAS 방식은 패키지에 Claude Code 가 있어야 한다 (테스트 환경에는 없다)
  const nas = await call<AiSettingsView>(dad, "PATCH", "/api/admin/ai", { provider: "nas" });
  assert.equal(nas.body.nas.present, false);
  assert.equal(nas.body.enabled, false);

  // 빈 글자는 지우기
  const cleared = await call<AiSettingsView>(dad, "PATCH", "/api/admin/ai", {
    provider: "off",
    claudeOAuthToken: "",
    anthropicApiKey: "",
  });
  assert.equal(cleared.body.tokenSet, false);
  assert.equal(cleared.body.apiKeySet, false);
  assert.equal(cleared.body.enabled, false);
});

test("말로 적은 글을 제안으로 바꾸되, AI 의 답은 다시 확인한다", async () => {
  let seen = { system: "", prompt: "" };
  setFake(async (req) => {
    seen = req;
    return {
      entries: [
        { kind: "expense", amount: 53000, category: "식비", date: "2026-11-17", memo: "이마트 장보기" },
        { kind: "income", amount: 3000000, category: "급여", date: null, memo: "" },
        // 목록에 없는 분류 → 비워 두고 구성원이 고르게 한다
        { kind: "expense", amount: 12000.4, category: "없는 분류", date: null, memo: "택시" },
        // 지출인데 수입 분류 이름 → 잇지 않는다
        { kind: "expense", amount: 5000, category: "급여", date: null, memo: "" },
        // 못 쓰는 금액과 날짜
        { kind: "expense", amount: 0, category: "식비", date: null, memo: "0원" },
        { kind: "expense", amount: -5, category: "식비", date: null, memo: "음수" },
        { kind: "expense", amount: 7000, category: "식비", date: "2026-02-30", memo: "없는 날" },
        { kind: "expense", amount: 8000, category: "식비", date: "1999-01-01", memo: "먼 옛날" },
      ],
    };
  });
  assert.deepEqual((await call(mom, "GET", "/api/ai/status")).body, { enabled: true });

  const res = await ask("어제 이마트 5만3천원, 월급 300만원 들어옴");
  assert.equal(res.status, 200);
  const s = res.body.suggestions;
  assert.equal(s.length, 6, "0원과 음수는 버린다");

  assert.deepEqual(s[0], {
    date: "2026-11-17",
    kind: "expense",
    amount: 53000,
    categoryId: cat("식비").id,
    memo: "이마트 장보기",
  });
  // 날짜를 말하지 않았고 이번 달의 표다 → 오늘
  assert.equal(s[1]?.date, "2026-11-18");
  assert.equal(s[1]?.categoryId, cat("급여").id);
  // 모르는 분류: 비워 둔다. 금액은 정수로
  assert.deepEqual([s[2]?.categoryId, s[2]?.amount], [null, 12000]);
  assert.equal(s[3]?.categoryId, null, "종류가 다른 분류는 잇지 않는다");
  // 없는 날짜와 터무니없는 날짜는 버리고 오늘로
  assert.equal(s[4]?.date, "2026-11-18");
  assert.equal(s[5]?.date, "2026-11-18");

  // 모델에게는 오늘 날짜와 분류 이름, 그리고 구성원의 글이 간다
  assert.match(seen.prompt, /오늘: 2026-11-18 \(수요일\)/);
  assert.match(seen.prompt, /지출 분류: 식비, /);
  assert.match(seen.prompt, /어제 이마트 5만3천원/);

  // 제안은 제안일 뿐이다: 표에는 아무것도 들어가지 않았다
  const month = (await call<LedgerMonthView>(dad, "GET", "/api/ledger/months/2026-11")).body;
  assert.deepEqual(month.tables.map((x) => x.rows.length), [0]);
});

test("다른 달의 표에는 그 달 안의 날짜만 넣고, 나머지는 날짜 없이 둔다", async () => {
  setFake(async () => ({
    entries: [
      { kind: "expense", amount: 800000, category: "주거·통신", date: null, memo: "관리비" },
      { kind: "expense", amount: 9000, category: "식비", date: "2026-09-03", memo: "점심" },
      // 표의 달(9월) 밖의 날짜는 그 표에 적을 수 없다
      { kind: "expense", amount: 7000, category: "식비", date: "2026-10-03", memo: "다른 달" },
    ],
  }));
  const res = await ask("관리비 80만원", { tableId: sepTable });
  assert.deepEqual(
    res.body.suggestions.map((x) => x.date),
    [null, "2026-09-03", null],
  );
});

test("없는 표나 남의 표에는 말로 적을 수 없다", async () => {
  setFake(async () => ({ entries: [] }));
  assert.equal((await ask("점심", { tableId: "nope" })).status, 404);
  const res = await call(mom, "POST", "/api/ledger/assist", {
    text: "점심",
    tableId: novTable,
    today: "2026-11-18",
  });
  assert.equal(res.status, 404);
});

test("AI 의 답이 약속한 모양이 아니면 실패로 알린다", async () => {
  setFake(async () => ({ entries: "항목 아님" }));
  const res = await ask("이마트 5만3천원");
  assert.equal(res.status, 503);
  assert.match(res.body.error ?? "", /답을 읽지 못했습니다/);
  // 실패 이유는 관리자 화면에 남는다
  const view = (await call<AiSettingsView>(dad, "GET", "/api/admin/ai")).body;
  assert.match(view.lastError ?? "", /ledger\.assist/);
});

test("빈 글과 너무 긴 글은 받지 않는다", async () => {
  setFake(async () => ({ entries: [] }));
  assert.equal((await ask("   ")).status, 400);
  assert.equal((await ask("가".repeat(501))).status, 400);
  assert.equal((await ask("점심", { today: "오늘" })).status, 400);
  assert.equal((await call("", "POST", "/api/ledger/assist", { text: "점심" })).status, 401);
});

test("글 속의 JSON 을 찾아 읽는다 (NAS 방식의 답)", async () => {
  const { extractJson, AiError } = await import("../../core/ai/index.js");
  assert.deepEqual(extractJson('```json\n{"entries": []}\n```'), { entries: [] });
  assert.deepEqual(extractJson('알겠습니다. {"ok": true} 입니다.'), { ok: true });
  assert.throws(() => extractJson("JSON 이 없는 답"), AiError);
  assert.throws(() => extractJson("{ 깨진 JSON }"), AiError);
});
