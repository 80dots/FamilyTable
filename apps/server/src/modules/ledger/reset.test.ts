import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type {
  FamilyLedgerView,
  LedgerAutocomplete,
  LedgerCategory,
  LedgerMethod,
  LedgerMonthView,
  LedgerResetResult,
  LedgerTable,
} from "@famtable/shared";
import { startTestApp, type TestApp } from "../../testing.js";

/**
 * 가계부 초기화: 내 가계부만 / 가족 전체 (관리자만). '초기화'라고 적어 보내야 한다.
 * 지우는 일이라 제 서버를 따로 띄운다 (다른 시험의 자료를 건드리지 않게)
 */

let t: TestApp;
let dad = "";
let mom = "";
const YM = "2026-11";

const call: TestApp["call"] = (...args) => t.call(...args);

async function makeTable(who: string, name: string, visibility: "private" | "family", yearMonth = YM) {
  const res = await call<LedgerTable>(who, "POST", "/api/ledger/tables", {
    yearMonth,
    name,
    visibility,
    columns: ["name", "category", "method", "amount"],
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body;
}
const addRow = (who: string, table: LedgerTable, cells: Record<string, unknown>) =>
  call(who, "POST", `/api/ledger/tables/${table.id}/rows`, cells);
const month = async (who: string, ym = YM) =>
  (await call<LedgerMonthView>(who, "GET", `/api/ledger/months/${ym}`)).body;
const family = async (who: string) =>
  (await call<FamilyLedgerView>(who, "GET", `/api/ledger/family/${YM}`)).body;
const categories = async () => (await call<LedgerCategory[]>(dad, "GET", "/api/ledger/categories")).body;
const methods = async () => (await call<LedgerMethod[]>(dad, "GET", "/api/ledger/methods")).body;
const reset = (who: string, body: unknown) => call<LedgerResetResult>(who, "POST", "/api/ledger/reset", body);

before(async () => {
  t = await startTestApp();
  ({ dad, mom } = await t.signUpFamily());
});

after(() => t.close());

test("가계부 초기화: 내 것만 지우거나, 관리자가 가족 전체를 처음으로 되돌린다", async () => {
  const defaults = (await categories()).map((c) => `${c.kind}:${c.name}`);
  const food = (await categories()).find((c) => c.name === "식비")!;

  // 아빠와 엄마가 저마다 적어 둔다 (여러 달, 공개와 비공개). 분류와 결제수단도 하나씩 더한다
  const dadOpen = await makeTable(dad, "아빠 공개", "family");
  await addRow(dad, dadOpen, { name: "아빠 장보기", categoryId: food.id, method: "아빠카드", amount: 1000 });
  await makeTable(dad, "아빠 지난달", "private", "2026-10");
  const momOpen = await makeTable(mom, "엄마 공개", "family");
  await addRow(mom, momOpen, { name: "엄마 장보기", categoryId: food.id, amount: 2000 });
  const momOld = await makeTable(mom, "엄마 지난달", "private", "2026-10");
  await addRow(mom, momOld, { name: "엄마 비밀", amount: 3000 });
  await call(mom, "POST", `/api/ledger/months/${YM}/settle`);
  assert.equal((await call(mom, "POST", "/api/ledger/categories", { kind: "expense", name: "반려동물" })).status, 200);
  assert.equal((await call(mom, "POST", "/api/ledger/methods", { name: "삼성카드" })).status, 200);

  // '초기화'라고 적지 않으면 받지 않는다. 로그인해야 한다. 가족 전체는 관리자만 한다
  const T = ["tables"];
  for (const body of [
    { scope: "mine", items: T },
    { scope: "mine", confirm: "초기화 ", items: T },
    { scope: "mine", confirm: "reset", items: T },
    { confirm: "초기화", items: T },
    { scope: "everything", confirm: "초기화", items: T },
    // 항목을 고르지 않았거나, 모르는 항목이거나, 내 것만 지우면서 분류 · 결제수단을 고른 것
    { scope: "mine", confirm: "초기화" },
    { scope: "mine", confirm: "초기화", items: [] },
    { scope: "mine", confirm: "초기화", items: ["chat"] },
    { scope: "mine", confirm: "초기화", items: ["tables", "settings"] },
  ])
    assert.equal((await reset(mom, body)).status, 400, JSON.stringify(body));
  assert.equal((await reset("", { scope: "mine", confirm: "초기화", items: T })).status, 401);
  assert.equal((await reset(mom, { scope: "all", confirm: "초기화", items: T })).status, 403);
  assert.equal((await month(mom)).tables.length, 1, "받지 않은 요청은 아무것도 지우지 않는다");

  // 엄마가 자기 가계부를 초기화한다: 엄마의 표는 모든 달에서 사라지고, 아빠의 것과 분류 · 결제수단은 그대로다
  const mine = await reset(mom, { scope: "mine", confirm: "초기화", items: T });
  assert.equal(mine.status, 200);
  assert.deepEqual(mine.body, { scope: "mine", items: ["tables"], tables: 2, loans: 0, assets: 0 });
  assert.deepEqual((await month(mom)).tables, []);
  assert.equal((await month(mom)).settledAt, null);
  assert.deepEqual((await month(mom, "2026-10")).tables, []);
  assert.deepEqual((await call<LedgerAutocomplete>(mom, "GET", "/api/ledger/autocomplete")).body.name, []);
  assert.deepEqual((await month(dad)).tables.map((x) => x.name), ["아빠 공개"]);
  assert.equal((await month(dad)).tables[0]!.rows.length, 1);
  assert.deepEqual((await family(mom)).tables.map((x) => x.name), ["아빠 공개"]);
  assert.ok((await categories()).some((c) => c.name === "반려동물"));
  assert.ok((await methods()).some((m) => m.name === "삼성카드"));
  // 비운 뒤에 다시 적을 수 있다
  await makeTable(mom, "엄마 새 표", "family");
  assert.equal((await month(mom)).tables.length, 1);

  // 아빠(관리자)가 가족 전체를 초기화한다: 모두의 표가 사라지고, 분류와 결제수단이 처음 목록으로 돌아온다
  const all = await reset(dad, { scope: "all", confirm: "초기화", items: ["tables", "settings"] });
  assert.equal(all.status, 200);
  assert.deepEqual(all.body, { scope: "all", items: ["tables", "settings"], tables: 3, loans: 0, assets: 0 });
  for (const who of [dad, mom]) {
    assert.deepEqual((await month(who)).tables, []);
    assert.deepEqual((await month(who, "2026-10")).tables, []);
  }
  assert.deepEqual((await family(dad)).tables, []);
  assert.deepEqual(
    (await categories()).map((c) => `${c.kind}:${c.name}`).sort(),
    [...defaults].sort(),
  );
  assert.deepEqual((await methods()).map((m) => m.name), ["현금", "신용카드", "체크카드", "계좌이체"]);
  // 처음으로 돌아간 분류로 다시 적을 수 있다
  const again = await makeTable(dad, "다시", "private");
  const newFood = (await categories()).find((c) => c.name === "식비")!;
  assert.equal((await addRow(dad, again, { name: "새 장보기", categoryId: newFood.id, amount: 1 })).status, 200);
});

test("초기화할 항목을 고른다: 표와 줄 · 대출 · 자산 · 분류와 결제수단", async () => {
  const loanBody = { name: "대출", principal: 1_000_000, rate: 3, months: 12, method: "equal_payment" };
  const assetBody = { kind: "deposit", name: "통장", balance: 100 };
  // 자산은 관리자(아빠)만 (2026-11-26, 사용자가 정함: 자산 메뉴는 관리자에게만)
  for (const who of [dad, mom]) await call(who, "POST", "/api/ledger/loans", loanBody);
  assert.equal((await call(dad, "POST", "/api/ledger/assets", assetBody)).status, 200);
  assert.equal((await call(mom, "POST", "/api/ledger/assets", assetBody)).status, 403);
  const momTable = await makeTable(mom, "엄마 표", "private");
  const loans = async (who: string) => (await call<unknown[]>(who, "GET", "/api/ledger/loans")).body.length;
  const assets = async () =>
    (await call<{ mine: boolean; assets: unknown[] }[]>(dad, "GET", "/api/ledger/assets")).body.find((m) => m.mine)!.assets.length;

  // 엄마가 대출만 지운다: 표와 아빠의 대출은 그대로다
  const onlyLoans = await reset(mom, { scope: "mine", confirm: "초기화", items: ["loans"] });
  assert.deepEqual(onlyLoans.body, { scope: "mine", items: ["loans"], tables: 0, loans: 1, assets: 0 });
  assert.deepEqual([await loans(mom), (await month(mom)).tables.length], [0, 1]);
  assert.equal(await loans(dad), 1);

  // 구성원은 자산을 초기화할 수 없다. 표는 지운다
  assert.equal((await reset(mom, { scope: "mine", confirm: "초기화", items: ["assets", "tables"] })).status, 403);
  const two = await reset(mom, { scope: "mine", confirm: "초기화", items: ["tables"] });
  assert.deepEqual([two.body.tables, two.body.assets], [1, 0]);
  assert.deepEqual([(await month(mom)).tables.length, await assets()], [0, 1]);

  // 관리자가 분류와 결제수단만 되돌린다: 표의 줄은 남고, 줄에 고른 분류는 비워진다. 대출과 자산은 그대로다
  const dadTable = await makeTable(dad, "아빠 표", "private");
  const food = (await categories()).find((c) => c.name === "식비")!;
  await addRow(dad, dadTable, { name: "장보기", categoryId: food.id, amount: 500 });
  const settings = await reset(dad, { scope: "all", confirm: "초기화", items: ["settings"] });
  assert.equal(settings.status, 200, JSON.stringify(settings.body));
  // 앞 시험의 줄('새 장보기')도 같은 달에 있다: 모든 줄의 분류가 비워진다
  const rows = (await month(dad)).tables.flatMap((t) => t.rows);
  assert.ok(rows.some((r) => r.name === "장보기"));
  assert.ok(rows.every((r) => r.categoryId === null));
  assert.ok((await categories()).some((c) => c.system === "loan"), "고정 분류 '원리금'은 다시 만든다");
  assert.deepEqual([await loans(dad), await assets()], [1, 1]);

  // 관리자가 모든 구성원의 대출과 자산을 지운다
  await call(mom, "POST", "/api/ledger/loans", loanBody);
  const everything = await reset(dad, { scope: "all", confirm: "초기화", items: ["loans", "assets"] });
  assert.deepEqual([everything.body.loans, everything.body.assets], [2, 1]);
  assert.deepEqual([await loans(dad), await loans(mom), await assets()], [0, 0, 0]);
  assert.ok((await month(dad)).tables.some((t) => t.name === "아빠 표"), "표는 고르지 않았으니 남는다");
  void momTable;
});
