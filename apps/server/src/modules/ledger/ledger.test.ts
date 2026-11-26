import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import {
  summarizeLedger,
  type ChatRoom,
  type FamilyLedgerView,
  type LedgerCategory,
  type LedgerMonthView,
  type LedgerRow,
  type LedgerTable,
} from "@famtable/shared";
import type { Published } from "../../core/events.js";
import { startTestApp, type TestApp } from "../../testing.js";

/**
 * 가계부(표 방식)의 규칙을 실제 HTTP 요청으로 확인한다.
 * 가장 중요한 것: 남의 비공개 표가 어떤 경로로도 나가지 않는다.
 */

let t: TestApp;
let dad = "";
let mom = "";
let categories: LedgerCategory[] = [];
const YM = "2026-11";

const call: TestApp["call"] = (...args) => t.call(...args);

before(async () => {
  t = await startTestApp();
  ({ dad, mom } = await t.signUpFamily());
  categories = (await call<LedgerCategory[]>(dad, "GET", "/api/ledger/categories")).body;
});

after(() => t.close());

function cat(name: string): LedgerCategory {
  const c = categories.find((x) => x.name === name);
  assert.ok(c, `기본 분류 "${name}" 이 있어야 한다`);
  return c;
}

async function makeTable(who: string, over: Record<string, unknown> = {}): Promise<LedgerTable> {
  const res = await call<LedgerTable>(who, "POST", "/api/ledger/tables", {
    yearMonth: YM,
    name: "생활비",
    columns: ["date", "name", "category", "amount", "fixed"],
    ...over,
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body;
}

async function addRow(who: string, tableId: string, cells: Record<string, unknown>): Promise<LedgerRow> {
  const res = await call<LedgerRow>(who, "POST", `/api/ledger/tables/${tableId}/rows`, cells);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body;
}

const month = async (who: string, ym = YM) =>
  (await call<LedgerMonthView>(who, "GET", `/api/ledger/months/${ym}`)).body;
const family = async (who: string, ym = YM) =>
  (await call<FamilyLedgerView>(who, "GET", `/api/ledger/family/${ym}`)).body;

test("로그인하지 않으면 가계부를 볼 수 없다", async () => {
  for (const url of [
    "/api/ledger/categories",
    `/api/ledger/months/${YM}`,
    `/api/ledger/family/${YM}`,
  ]) {
    assert.equal((await call("", "GET", url)).status, 401, url);
  }
  assert.equal((await call("", "POST", "/api/ledger/tables", { yearMonth: YM, name: "x" })).status, 401);
});

test("표 만들기: 고른 열을 화면 순서로 맞추고, 금액 열은 꼭 있어야 한다", async () => {
  const table = await makeTable(dad, {
    name: "  11월 생활비  ",
    // 순서가 뒤섞이고 겹친 열
    columns: ["amount", "fixed", "name", "date", "name"],
  });
  assert.equal(table.name, "11월 생활비");
  assert.deepEqual(table.columns, ["date", "name", "amount", "fixed"]);
  assert.equal(table.visibility, "private", "따로 정하지 않으면 비공개다");
  assert.equal(table.defaultKind, "expense");
  assert.deepEqual(table.rows, []);

  const bad: [string, Record<string, unknown>][] = [
    ["금액 열 없음", { columns: ["date", "name"] }],
    ["모르는 열", { columns: ["amount", "색깔"] }],
    ["이름 없음", { name: "   " }],
    ["달 모양이 아님", { yearMonth: "2026-13" }],
    ["모르는 공개 범위", { visibility: "public" }],
  ];
  for (const [label, over] of bad) {
    const res = await call(dad, "POST", "/api/ledger/tables", {
      yearMonth: YM,
      name: "표",
      columns: ["amount"],
      ...over,
    });
    assert.equal(res.status, 400, label);
  }
  assert.equal((await call(dad, "DELETE", `/api/ledger/tables/${table.id}`)).status, 200);
});

test("줄: 맨 아래에 붙이고, 사이에 끼워 넣고, 칸을 고치고, 지운다", async () => {
  const table = await makeTable(dad, { name: "줄 시험" });
  const a = await addRow(dad, table.id, { name: "가", amount: 1000 });
  const c = await addRow(dad, table.id, { name: "다", amount: 3000 });
  // "다" 위에 끼워 넣기
  const b = await addRow(dad, table.id, { name: "나", amount: 2000, beforeRowId: c.id });
  // 맨 위에 끼워 넣기
  const top = await addRow(dad, table.id, { name: "처음", beforeRowId: a.id });
  // 빈 줄도 만들 수 있다 (가운데에 줄을 먼저 넣고 나중에 채운다)
  const blank = await addRow(dad, table.id, {});
  assert.deepEqual(
    [blank.name, blank.amount, blank.date, blank.fixed],
    ["", null, null, false],
  );

  const names = async () =>
    (await month(dad)).tables.find((x) => x.id === table.id)!.rows.map((r) => r.name);
  assert.deepEqual(await names(), ["처음", "가", "나", "다", ""]);

  // 바꿀 칸만 보낸다: 다른 칸은 그대로다
  const patched = await call<LedgerRow>(dad, "PATCH", `/api/ledger/rows/${b.id}`, {
    amount: 2500,
    date: "2026-11-18",
    categoryId: cat("식비").id,
    fixed: true,
  });
  assert.equal(patched.status, 200);
  assert.deepEqual(
    [patched.body.name, patched.body.amount, patched.body.date, patched.body.fixed],
    ["나", 2500, "2026-11-18", true],
  );
  // 칸을 비울 수 있다
  const cleared = await call<LedgerRow>(dad, "PATCH", `/api/ledger/rows/${b.id}`, {
    amount: null,
    date: null,
    categoryId: null,
  });
  assert.deepEqual([cleared.body.amount, cleared.body.date, cleared.body.categoryId], [null, null, null]);

  assert.equal((await call(dad, "DELETE", `/api/ledger/rows/${top.id}`)).status, 200);
  assert.deepEqual(await names(), ["가", "나", "다", ""]);

  const bad: [string, Record<string, unknown>][] = [
    ["음수", { amount: -100 }],
    ["소수", { amount: 10.5 }],
    ["다른 달의 날짜", { date: "2026-12-01" }],
    ["없는 날짜", { date: "2026-11-31" }],
    ["없는 분류", { categoryId: "nope" }],
    ["모르는 구분", { kind: "transfer" }],
    ["너무 긴 글", { name: "가".repeat(101) }],
  ];
  for (const [label, cells] of bad) {
    assert.equal((await call(dad, "POST", `/api/ledger/tables/${table.id}/rows`, cells)).status, 400, label);
    assert.equal((await call(dad, "PATCH", `/api/ledger/rows/${a.id}`, cells)).status, 400, `${label} (고치기)`);
  }
  assert.equal(
    (await call(dad, "POST", `/api/ledger/tables/${table.id}/rows`, { beforeRowId: "nope" })).status,
    404,
    "없는 줄 위에는 끼워 넣을 수 없다",
  );
  assert.equal((await call(dad, "DELETE", `/api/ledger/tables/${table.id}`)).status, 200);
});

test("합계: 금액을 적은 줄만 세고, '구분' 열이 없으면 표의 종류로 센다", async () => {
  const spend = await makeTable(dad, { name: "지출 표" });
  await addRow(dad, spend.id, { name: "장보기", amount: 53000, categoryId: cat("식비").id });
  await addRow(dad, spend.id, { name: "점심", amount: 9000, categoryId: cat("식비").id });
  await addRow(dad, spend.id, { name: "금액 아직", categoryId: cat("식비").id });
  await addRow(dad, spend.id, { name: "분류 없음", amount: 1000 });
  // '구분' 열이 없는 표: 줄에 수입이라고 적혀 있어도 표의 종류(지출)를 따른다
  await addRow(dad, spend.id, { name: "잘못 든 수입", amount: 500, kind: "income" });

  const income = await makeTable(dad, { name: "수입 표", columns: ["name", "amount"], defaultKind: "income" });
  await addRow(dad, income.id, { name: "급여", amount: 3000000 });

  const mixed = await makeTable(dad, { name: "섞어 쓰는 표", columns: ["name", "kind", "amount"] });
  await addRow(dad, mixed.id, { name: "환급", amount: 20000, kind: "income" });
  await addRow(dad, mixed.id, { name: "수수료", amount: 700, kind: "expense" });
  await addRow(dad, mixed.id, { name: "구분 안 고름", amount: 300 });

  const view = await month(dad);
  const mine = view.tables.filter((x) => [spend.id, income.id, mixed.id].includes(x.id));
  const { totals, byCategory } = summarizeLedger(mine);
  assert.deepEqual(totals, {
    income: 3000000 + 20000,
    expense: 53000 + 9000 + 1000 + 500 + 700 + 300,
    balance: 3020000 - 64500,
  });
  const food = byCategory.find((c) => c.categoryId === cat("식비").id);
  assert.deepEqual([food?.total, food?.count], [62000, 2], "금액 없는 줄은 세지 않는다");

  for (const x of mine) await call(dad, "DELETE", `/api/ledger/tables/${x.id}`);
});

test("비공개 표는 본인에게만 보이고, 통합 가계부에는 공개한 표만 모인다", async () => {
  const pub = await makeTable(dad, { name: "우리집 생활비", visibility: "family" });
  await addRow(dad, pub.id, { name: "장보기", amount: 53000, categoryId: cat("식비").id });
  const priv = await makeTable(dad, { name: "아빠 비상금", visibility: "private" });
  await addRow(dad, priv.id, { name: "비밀 선물", amount: 120000 });
  const momPub = await makeTable(mom, { name: "엄마 수입", visibility: "family", columns: ["name", "amount"], defaultKind: "income" });
  await addRow(mom, momPub.id, { name: "급여", amount: 3000000 });

  // 아빠의 가계부: 자기 표 둘 다. 엄마 표는 없다
  assert.deepEqual(
    (await month(dad)).tables.map((x) => x.name).sort(),
    ["아빠 비상금", "우리집 생활비"],
  );
  assert.deepEqual((await month(mom)).tables.map((x) => x.name), ["엄마 수입"]);

  // 통합 가계부: 누가 보든 공개한 표만
  for (const who of [dad, mom]) {
    const f = await family(who);
    assert.deepEqual(f.tables.map((x) => x.name).sort(), ["엄마 수입", "우리집 생활비"]);
    const text = JSON.stringify(f);
    assert.ok(!text.includes("비밀 선물") && !text.includes("아빠 비상금"), "비공개 표의 내용이 새면 안 된다");
    assert.deepEqual(f.totals, { income: 3000000, expense: 53000, balance: 2947000 });
    const byName = Object.fromEntries(f.members.map((m) => [m.name, m]));
    assert.equal(byName["아빠"]?.expense, 53000, "아빠의 합에는 공개한 표만 들어간다");
    assert.equal(byName["엄마"]?.income, 3000000);
  }

  // 공개를 비공개로 돌리면 통합 가계부에서 바로 빠진다
  const hidden = await call<LedgerTable>(dad, "PATCH", `/api/ledger/tables/${pub.id}`, { visibility: "private" });
  assert.equal(hidden.body.visibility, "private");
  assert.deepEqual((await family(mom)).tables.map((x) => x.name), ["엄마 수입"]);
  assert.equal((await family(mom)).totals.expense, 0);
});

test("남의 표와 줄은 고치거나 지울 수 없고, 있다는 것도 알 수 없다", async () => {
  const mine = (await month(dad)).tables;
  assert.ok(mine.length >= 2);
  for (const table of mine) {
    const label = `${table.name} (${table.visibility})`;
    assert.equal((await call(mom, "PATCH", `/api/ledger/tables/${table.id}`, { name: "빼앗기" })).status, 404, label);
    assert.equal((await call(mom, "DELETE", `/api/ledger/tables/${table.id}`)).status, 404, label);
    assert.equal((await call(mom, "POST", `/api/ledger/tables/${table.id}/rows`, { amount: 1 })).status, 404, label);
    for (const row of table.rows) {
      assert.equal((await call(mom, "PATCH", `/api/ledger/rows/${row.id}`, { amount: 1 })).status, 404, label);
      assert.equal((await call(mom, "DELETE", `/api/ledger/rows/${row.id}`)).status, 404, label);
    }
    assert.equal(
      (await call(mom, "POST", "/api/ledger/assist", { text: "점심 8천원", tableId: table.id, today: "2026-11-18" })).status,
      // AI 가 꺼져 있어도 남의 표라는 것부터 걸러진다
      404,
      label,
    );
  }
  assert.deepEqual(
    (await month(dad)).tables.map((x) => [x.name, x.rows.map((r) => r.amount)]),
    mine.map((x) => [x.name, x.rows.map((r) => r.amount)]),
  );
});

test("표 고치기: 열을 빼도 칸의 값은 남아, 다시 넣으면 돌아온다", async () => {
  const table = await makeTable(dad, { name: "열 시험", columns: ["name", "memo", "amount"] });
  await addRow(dad, table.id, { name: "가", memo: "메모", amount: 100 });
  const less = await call<LedgerTable>(dad, "PATCH", `/api/ledger/tables/${table.id}`, { columns: ["name", "amount"] });
  assert.deepEqual(less.body.columns, ["name", "amount"]);
  const back = await call<LedgerTable>(dad, "PATCH", `/api/ledger/tables/${table.id}`, { columns: ["amount", "memo", "name"] });
  assert.deepEqual(back.body.columns, ["name", "memo", "amount"]);
  assert.equal(back.body.rows[0]?.memo, "메모");
  assert.equal((await call(dad, "PATCH", `/api/ledger/tables/${table.id}`, { columns: ["name"] })).status, 400);
  assert.equal((await call(dad, "PATCH", `/api/ledger/tables/${table.id}`, {})).status, 400);
  await call(dad, "DELETE", `/api/ledger/tables/${table.id}`);
});

test("정산 완료 알림: 가족 대화방에 글이 가고, 모두에게 알리고, 달은 잠기지 않는다", async () => {
  const ym = "2026-06";
  // 표가 없는 달에는 보낼 것이 없다
  assert.equal((await call(dad, "POST", `/api/ledger/months/${ym}/settle`)).status, 409);

  const table = await makeTable(dad, { yearMonth: ym, name: "6월", visibility: "family" });
  const row = await addRow(dad, table.id, { name: "가", amount: 1234500 });
  // 비공개 표의 금액은 알림에 나가지 않는다
  const secret = await makeTable(dad, { yearMonth: ym, name: "비밀", visibility: "private" });
  await addRow(dad, secret.id, { name: "선물", amount: 777000 });
  assert.equal((await month(dad, ym)).settledAt, null);

  const published: Published[] = [];
  const { subscribe } = await import("../../core/events.js");
  const off = subscribe((p) => published.push(p));
  const sent = await call<LedgerMonthView>(dad, "POST", `/api/ledger/months/${ym}/settle`);
  off();
  assert.equal(sent.status, 200);
  assert.ok(sent.body.settledAt);

  // 가족 대화방에 아빠의 말로 적힌다 (엄마에게는 읽지 않은 말이다)
  const rooms = (await call<ChatRoom[]>(mom, "GET", "/api/chat/rooms")).body;
  const room = rooms.find((r) => r.kind === "family")!;
  assert.equal(room.unread, 1);
  assert.equal(
    room.lastMessage?.text,
    "2026년 6월 가계부 정산을 마쳤습니다.\n가족 공개 표: 수입 0원 · 지출 1,234,500원 · 남은 돈 -1,234,500원",
  );

  // 열어 둔 화면에 띄울 알림은 모두에게 간다
  const settled = published.find((p) => p.event.type === "ledger.settled");
  assert.ok(settled);
  assert.equal(settled.audience, "all");
  assert.equal(settled.event.type === "ledger.settled" && settled.event.userId, room.lastMessage?.senderId);
  assert.deepEqual(
    settled.event.type === "ledger.settled" && [settled.event.name, settled.event.yearMonth],
    ["아빠", ym],
  );

  // 통합 가계부에 누가 정산을 마쳤는지 보인다
  const done = Object.fromEntries((await family(mom, ym)).members.map((m) => [m.name, m.settledAt !== null]));
  assert.deepEqual(done, { 아빠: true, 엄마: false });

  // 달은 잠기지 않는다: 알림을 보낸 뒤에도 고치고, 다시 보낼 수 있다
  assert.equal((await call(dad, "PATCH", `/api/ledger/rows/${row.id}`, { amount: 1 })).status, 200);
  assert.equal((await call(dad, "POST", `/api/ledger/months/${ym}/settle`)).status, 200);

  // 공개한 표가 없으면 금액을 적지 않는다
  await makeTable(mom, { yearMonth: ym, name: "엄마 비밀", visibility: "private" });
  assert.equal((await call(mom, "POST", `/api/ledger/months/${ym}/settle`)).status, 200);
  const after = (await call<ChatRoom[]>(dad, "GET", "/api/chat/rooms")).body.find((r) => r.kind === "family")!;
  assert.equal(after.lastMessage?.text, "2026년 6월 가계부 정산을 마쳤습니다.");

  // 마감은 없어졌다
  assert.equal((await call(dad, "POST", `/api/ledger/months/${ym}/close`)).status, 404);
  assert.equal((await call("", "POST", `/api/ledger/months/${ym}/settle`)).status, 401);
  assert.equal((await call(dad, "POST", "/api/ledger/months/2026-6/settle")).status, 400);
});

test("달이 바뀌면 지난달 표가 복제되고, 고정비 줄만 내용까지 따라온다", async () => {
  const jan = "2026-01";
  const feb = "2026-02";
  const fixedTable = await makeTable(mom, {
    yearMonth: jan,
    name: "고정 지출",
    visibility: "family",
    columns: ["date", "name", "category", "amount", "fixed"],
  });
  await addRow(mom, fixedTable.id, { name: "월세", amount: 800000, date: "2026-01-31", fixed: true, categoryId: cat("주거·통신").id });
  await addRow(mom, fixedTable.id, { name: "장보기", amount: 53000, date: "2026-01-10" });
  await addRow(mom, fixedTable.id, { name: "통신비", amount: 60000, fixed: true });
  // '고정비' 열이 없는 표: 줄에 옛 고정비 표시가 남아 있어도 뜻이 없다 → 따라오지 않는다
  const plain = await makeTable(mom, { yearMonth: jan, name: "용돈", columns: ["name", "amount"], defaultKind: "income" });
  await addRow(mom, plain.id, { name: "1월 용돈", amount: 100000, fixed: true });
  // 고정비 줄이 없는 표는 그 달에만 있다
  const once = await makeTable(mom, { yearMonth: jan, name: "1월 여행", columns: ["name", "amount", "fixed"] });
  await addRow(mom, once.id, { name: "숙소", amount: 300000 });

  // 2월을 처음 열면 1월의 표 가운데 고정비 줄이 있는 표만 따라온다
  const first = await month(mom, feb);
  assert.deepEqual(first.tables.map((x) => x.name), ["고정 지출"]);
  const copied = first.tables[0]!;
  assert.notEqual(copied.id, fixedTable.id, "새 표다 (1월 표를 함께 쓰지 않는다)");
  assert.deepEqual(
    [copied.yearMonth, copied.visibility, copied.columns],
    [feb, "family", ["date", "name", "category", "amount", "fixed"]],
  );
  assert.deepEqual(
    copied.rows.map((r) => [r.name, r.amount, r.date, r.fixed, r.categoryId]),
    [
      // 1월 31일 → 2월에는 31일이 없어 말일로
      ["월세", 800000, "2026-02-28", true, cat("주거·통신").id],
      ["통신비", 60000, null, true, null],
    ],
  );

  // 1월의 표는 그대로다
  assert.deepEqual((await month(mom, jan)).tables[0]?.rows.map((r) => r.name), ["월세", "장보기", "통신비"]);
  assert.equal((await month(mom, jan)).tables.length, 3);

  // 다시 열어도 또 복제하지 않는다
  assert.equal((await month(mom, feb)).tables.length, 1);

  // 2월의 표를 다 지우면: 스스로 다시 복제하지 않고, 원하면 가져올 수 있다
  for (const x of first.tables) await call(mom, "DELETE", `/api/ledger/tables/${x.id}`);
  const emptied = await month(mom, feb);
  assert.deepEqual([emptied.tables.length, emptied.canImportPrevious], [0, true]);
  const imported = await call<LedgerMonthView>(mom, "POST", `/api/ledger/months/${feb}/import-previous`);
  assert.equal(imported.status, 200);
  // 스스로 가져올 때는 가리지 않는다: 고정비 줄이 없는 표도 온다
  assert.deepEqual(imported.body.tables.map((x) => x.name), ["고정 지출", "용돈", "1월 여행"]);
  assert.deepEqual([imported.body.tables[1]?.defaultKind, imported.body.tables[1]?.rows.length], ["income", 0]);
  assert.equal((await call(mom, "POST", `/api/ledger/months/${feb}/import-previous`)).status, 409, "표가 있는 달");

  // 고정비 줄이 있는 표가 하나도 없는 달 뒤의 달: 스스로 생기지 않고, 원하면 가져올 수 있다
  const lone = await makeTable(dad, { yearMonth: "2025-05", name: "한 달짜리", columns: ["name", "amount", "fixed"] });
  await addRow(dad, lone.id, { name: "여행", amount: 1 });
  const next = await month(dad, "2025-06");
  assert.deepEqual([next.tables.length, next.canImportPrevious], [0, true]);
  // 그 뒤에 지난달 표에 고정비 줄을 적으면, 다음 달을 열 때 따라온다
  await addRow(dad, lone.id, { name: "적금", amount: 2, fixed: true });
  assert.deepEqual((await month(dad, "2025-06")).tables.map((x) => x.name), ["한 달짜리"]);

  // 앞선 달에 표가 없으면 아무것도 생기지 않는다
  const before = await month(mom, "2025-12");
  assert.deepEqual([before.tables.length, before.canImportPrevious], [0, false]);
  assert.equal((await call(mom, "POST", "/api/ledger/months/2025-12/import-previous")).status, 404);
});

test("아직 오지 않은 달은 스스로 복제하지 않는다 (넘겨 보기만 해도 표가 생기지 않게)", async () => {
  const table = await makeTable(dad, { yearMonth: "2099-01", name: "먼 훗날" });
  await addRow(dad, table.id, { name: "월세", amount: 1, fixed: true });
  const next = await month(dad, "2099-02");
  assert.deepEqual([next.tables.length, next.canImportPrevious], [0, true]);
  const imported = await call<LedgerMonthView>(dad, "POST", "/api/ledger/months/2099-02/import-previous");
  assert.deepEqual(imported.body.tables.map((x) => [x.name, x.rows.map((r) => r.name)]), [["먼 훗날", ["월세"]]]);
});

test("분류: 만들기, 이름 겹침, 숨기기", async () => {
  const made = await call<LedgerCategory>(dad, "POST", "/api/ledger/categories", {
    kind: "expense",
    name: "반려동물",
  });
  assert.equal(made.status, 200);
  assert.equal(
    (await call(mom, "POST", "/api/ledger/categories", { kind: "expense", name: "반려동물" })).status,
    409,
  );
  assert.equal(
    (await call(mom, "PATCH", `/api/ledger/categories/${made.body.id}`, { name: "식비" })).status,
    409,
  );
  // 분류는 가족이 함께 쓴다: 누구나 숨길 수 있다
  const hidden = await call<LedgerCategory>(mom, "PATCH", `/api/ledger/categories/${made.body.id}`, {
    archived: true,
  });
  assert.equal(hidden.body.archived, true);
  // 숨긴 이름은 다시 쓸 수 있다
  assert.equal(
    (await call(mom, "POST", "/api/ledger/categories", { kind: "expense", name: "반려동물" })).status,
    200,
  );
});

test("표 병합: 한 표의 줄을 다른 표의 끝에 붙인다 (종류는 그대로, 내준 표는 고른 대로 지우거나 둔다)", async () => {
  const ym = "2027-03";
  const merge = (who: string, targetId: string, body: unknown) =>
    call<LedgerMonthView>(who, "POST", `/api/ledger/tables/${targetId}/merge`, body);
  const food = cat("식비").id;

  // 지출 표(구분 열 없음)와 수입 표(구분 열 없음)
  const spend = await makeTable(dad, { yearMonth: ym, name: "지출", columns: ["name", "category", "amount"] });
  await addRow(dad, spend.id, { name: "장보기", categoryId: food, amount: 1000 });
  const earn = await makeTable(dad, {
    yearMonth: ym,
    name: "수입",
    columns: ["name", "amount", "fixed"],
    defaultKind: "income",
  });
  await addRow(dad, earn.id, { name: "월급", amount: 5000, fixed: true, memo: "가려진 설명" });
  await addRow(dad, earn.id, { name: "이자", amount: 10 });

  // 수입 표를 지출 표로 병합한다 (내준 표는 둔다): 종류가 섞이므로 받는 표에 '구분' 열이 켜지고, 줄마다 종류가 적힌다
  const kept = await merge(dad, spend.id, { sourceId: earn.id });
  assert.equal(kept.status, 200);
  assert.deepEqual(kept.body.tables.map((x) => x.name), ["지출", "수입"], "내준 표는 그대로 남는다");
  const merged = kept.body.tables[0]!;
  assert.deepEqual(merged.columns, ["name", "kind", "category", "amount"]);
  assert.deepEqual(
    merged.rows.map((r) => [r.name, r.kind, r.amount, r.fixed, r.memo]),
    [
      ["장보기", null, 1000, false, ""],
      ["월급", "income", 5000, true, "가려진 설명"],
      ["이자", "income", 10, false, ""],
    ],
    "받는 표의 줄 뒤에 붙고, 가려진 열의 값도 옮겨진다",
  );
  assert.deepEqual(summarizeLedger([merged]).totals, { income: 5010, expense: 1000, balance: 4010 });
  assert.equal(kept.body.tables[1]!.rows.length, 2);

  // 같은 종류끼리, 내준 표를 지우며 병합한다: 구분을 고르지 않은 줄은 그대로 비어 있다
  const more = await makeTable(dad, { yearMonth: ym, name: "지출 2", columns: ["name", "amount"] });
  await addRow(dad, more.id, { name: "간식", amount: 300 });
  const gone = await merge(dad, spend.id, { sourceId: more.id, deleteSource: true });
  assert.deepEqual(gone.body.tables.map((x) => x.name), ["지출", "수입"], "내준 표를 지웠다");
  assert.deepEqual(gone.body.tables[0]!.rows.map((r) => [r.name, r.kind]).at(-1), ["간식", null]);

  // 남의 표, 다른 달의 표, 같은 표, 없는 표는 받지 않는다
  const other = await makeTable(mom, { yearMonth: ym, name: "엄마 표", columns: ["name", "amount"] });
  const later = await makeTable(dad, { yearMonth: "2027-04", name: "다음 달", columns: ["name", "amount"] });
  assert.equal((await merge(dad, spend.id, { sourceId: other.id })).status, 404);
  assert.equal((await merge(mom, spend.id, { sourceId: other.id })).status, 404);
  assert.equal((await merge(dad, spend.id, { sourceId: later.id })).status, 400);
  assert.equal((await merge(dad, spend.id, { sourceId: spend.id })).status, 400);
  assert.equal((await merge(dad, spend.id, { sourceId: "nope" })).status, 404);
  assert.equal((await merge(dad, spend.id, {})).status, 400);
  assert.equal((await merge("", spend.id, { sourceId: earn.id })).status, 401);
});
