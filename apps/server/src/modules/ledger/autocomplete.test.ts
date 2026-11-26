import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { LedgerAutocomplete, LedgerRow, LedgerTable } from "@famtable/shared";
import { startTestApp, type TestApp } from "../../testing.js";

/** 이름·내용 칸의 자동 완성: 내가 적은 값만, 다른 표와 지난 달까지 */

/** 처음부터 들어 있는 결제수단 프리셋 (자동 완성의 결제수단 앞쪽에 나온다) */
const PRESETS = ["현금", "신용카드", "체크카드", "계좌이체"];

let t: TestApp;
let dad = "";
let mom = "";

const call: TestApp["call"] = (...args) => t.call(...args);

async function makeTable(who: string, yearMonth: string, name: string, visibility = "private") {
  const res = await call<LedgerTable>(who, "POST", "/api/ledger/tables", {
    yearMonth,
    name,
    visibility,
    columns: ["name", "memo", "amount"],
  });
  assert.equal(res.status, 200);
  return res.body;
}

const addRow = async (who: string, table: LedgerTable, cells: Record<string, unknown>) =>
  (await call<LedgerRow>(who, "POST", `/api/ledger/tables/${table.id}/rows`, cells)).body;
const autocomplete = async (who: string) =>
  (await call<LedgerAutocomplete>(who, "GET", "/api/ledger/autocomplete")).body;

before(async () => {
  t = await startTestApp();
  ({ dad, mom } = await t.signUpFamily());
});

after(() => t.close());

test("처음에는 비어 있고, 로그인해야 받는다", async () => {
  assert.deepEqual(await autocomplete(dad), { name: [], memo: [], method: PRESETS, defaults: [] });
  assert.equal((await call("", "GET", "/api/ledger/autocomplete")).status, 401);
});

test("다른 표와 지난 달에 적은 값이 모이고, 자주 적은 것이 앞에 온다", async () => {
  const sep = await makeTable(dad, "2026-09", "9월 생활비");
  const novA = await makeTable(dad, "2026-11", "생활비");
  const novB = await makeTable(dad, "2026-11", "용돈");
  await addRow(dad, sep, { name: "이마트", memo: "장보기", amount: 1 });
  await addRow(dad, sep, { name: "주유소", amount: 1 });
  await addRow(dad, novA, { name: "이마트", memo: "장보기", amount: 1 });
  await addRow(dad, novA, { name: "약국", memo: "감기약", amount: 1 });
  await addRow(dad, novB, { name: "이마트", amount: 1 });
  await addRow(dad, novB, { name: "주유소", amount: 1 });
  // 빈 칸은 값이 아니다
  await addRow(dad, novB, { amount: 5 });

  const a = await autocomplete(dad);
  assert.deepEqual(a.name, ["이마트", "주유소", "약국"]);
  assert.deepEqual(a.memo, ["장보기", "감기약"]);
});

test("지운 줄과 지운 표의 값은 나오지 않는다", async () => {
  const table = await makeTable(dad, "2026-10", "지울 표");
  await addRow(dad, table, { name: "지운 표의 값", amount: 1 });
  const keep = await makeTable(dad, "2026-10", "남길 표");
  const row = await addRow(dad, keep, { name: "지운 줄의 값", amount: 1 });
  assert.ok((await autocomplete(dad)).name.includes("지운 줄의 값"));

  await call(dad, "DELETE", `/api/ledger/rows/${row.id}`);
  await call(dad, "DELETE", `/api/ledger/tables/${table.id}`);
  const a = await autocomplete(dad);
  assert.ok(!a.name.includes("지운 줄의 값"));
  assert.ok(!a.name.includes("지운 표의 값"));
});

test("남이 적은 값은 나오지 않는다 (가족에게 공개한 표라도)", async () => {
  const momTable = await makeTable(mom, "2026-11", "엄마 표", "family");
  await addRow(mom, momTable, { name: "엄마의 단골집", memo: "엄마의 메모", amount: 1 });

  const dadSees = await autocomplete(dad);
  assert.ok(!dadSees.name.includes("엄마의 단골집"));
  assert.ok(!dadSees.memo.includes("엄마의 메모"));
  assert.deepEqual(await autocomplete(mom), {
    name: ["엄마의 단골집"],
    memo: ["엄마의 메모"],
    method: PRESETS, defaults: [],
  });
});
