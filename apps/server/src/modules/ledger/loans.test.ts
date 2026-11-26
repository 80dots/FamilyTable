import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import {
  loanInstallmentFor,
  loanInstallmentMonth,
  loanSchedule,
  loanStatus,
  loanYears,
  type LedgerAsset,
  type LedgerAssetMember,
  type LedgerCategory,
  type LedgerLoan,
  type LedgerMonthView,
  type LedgerRow,
  type LedgerTable,
  type LoanTerms,
} from "@famtable/shared";
import { startTestApp, type TestApp } from "../../testing.js";

/**
 * 가계부의 대출과 자산: 회차표의 계산 (공용 함수), 저장과 권한 (주인만), 고정 분류 '원리금'
 */

let t: TestApp;
let dad = "";
let mom = "";

const call: TestApp["call"] = (...args) => t.call(...args);

before(async () => {
  t = await startTestApp();
  ({ dad, mom } = await t.signUpFamily());
});

after(() => t.close());

const terms = (over: Partial<LoanTerms> = {}): LoanTerms => ({
  principal: 100_000_000,
  rate: 4.8,
  months: 360,
  method: "equal_payment",
  prepayments: [],
  ...over,
});
const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);

test("회차표: 원리금균등은 달마다 내는 돈이 같고, 원금을 모두 갚는다", () => {
  const rows = loanSchedule(terms());
  assert.equal(rows.length, 360);
  // 1억, 연 4.8%, 30년: 월 524,665원 (은행의 계산기와 같은 값)
  assert.equal(rows[0]!.payment, 524_665);
  assert.equal(rows[0]!.interest, 400_000);
  assert.equal(rows[0]!.principal, 124_665);
  // 마지막 회차만 반올림으로 남은 몇 원이 다르다
  assert.ok(rows.slice(0, -1).every((r) => r.payment === 524_665));
  assert.ok(Math.abs(rows.at(-1)!.payment - 524_665) < 400, String(rows.at(-1)!.payment));
  assert.equal(sum(rows.map((r) => r.principal)), 100_000_000);
  assert.equal(rows.at(-1)!.balance, 0);
  // 남은 원금은 회차마다 줄어든다
  assert.ok(rows.every((r, i) => i === 0 || r.balance < rows[i - 1]!.balance));
});

test("회차표: 원금균등은 갚는 원금이 같고, 만기일시는 이자만 내다가 끝에 원금을 갚는다", () => {
  const equal = loanSchedule(terms({ principal: 12_000_000, rate: 6, months: 12, method: "equal_principal" }));
  assert.deepEqual(
    equal.map((r) => r.principal),
    Array(12).fill(1_000_000),
  );
  assert.equal(equal[0]!.interest, 60_000);
  assert.equal(equal[0]!.payment, 1_060_000);
  assert.equal(equal[11]!.interest, 5_000);
  assert.equal(equal[11]!.balance, 0);

  const bullet = loanSchedule(terms({ principal: 12_000_000, rate: 6, months: 12, method: "bullet" }));
  assert.ok(bullet.slice(0, 11).every((r) => r.principal === 0 && r.payment === 60_000));
  assert.equal(bullet[11]!.payment, 12_060_000);
  assert.equal(bullet[11]!.balance, 0);

  // 이율이 0 이면 원금만 나눠 갚는다. 나누어 떨어지지 않는 몇 원은 마지막 회차에
  const free = loanSchedule(terms({ principal: 1_000_000, rate: 0, months: 3 }));
  assert.deepEqual(
    free.map((r) => r.payment),
    [333_333, 333_333, 333_334],
  );
  // 어긋난 조건은 빈 표
  assert.deepEqual(loanSchedule(terms({ principal: 0 })), []);
  assert.deepEqual(loanSchedule(terms({ months: 0 })), []);
});

test("중도상환: 원금이 줄고, 만기는 그대로 둔 채 남은 회차의 원리금을 다시 계산한다", () => {
  const base = loanSchedule(terms());
  const pre = loanSchedule(terms({ prepayments: [{ after: 12, amount: 20_000_000 }] }));
  assert.equal(pre.length, 360);
  // 12회차까지는 같다
  assert.deepEqual(pre.slice(0, 12), base.slice(0, 12));
  // 13회차: 그 앞에 2천만 원을 갚았다 → 이자도 원리금도 줄어든다
  assert.equal(pre[12]!.prepaid, 20_000_000);
  assert.equal(pre[12]!.interest, Math.round((base[11]!.balance - 20_000_000) * 0.004));
  assert.ok(pre[12]!.payment < base[12]!.payment);
  assert.ok(pre.slice(12, -1).every((r) => r.payment === pre[12]!.payment));
  assert.equal(sum(pre.map((r) => r.principal + r.prepaid)), 100_000_000);
  assert.equal(pre.at(-1)!.balance, 0);

  // 남은 원금을 다 갚으면 거기서 끝난다 (갚을 돈보다 많이 적어도 남은 만큼만)
  const paidOff = loanSchedule(terms({ prepayments: [{ after: 12, amount: 999_000_000 }] }));
  assert.equal(paidOff.length, 12);

  // 카드에 보이는 값: 12회차까지 냈고 2천만 원을 갚았다
  const status = loanStatus({ ...terms({ prepayments: [{ after: 12, amount: 20_000_000 }] }), paid: 12 });
  assert.equal(status.balance, base[11]!.balance - 20_000_000);
  assert.equal(status.next!.n, 13);
  assert.equal(status.next!.payment, pre[12]!.payment);
  assert.equal(status.prepaid, 20_000_000);
  assert.equal(status.done, false);
  // 아직 내지 않은 회차 뒤의 중도상환은 남은 원금에 넣지 않는다
  assert.equal(loanStatus({ ...terms({ prepayments: [{ after: 12, amount: 20_000_000 }] }), paid: 5 }).balance, base[4]!.balance);
  // 다 냈다
  const done = loanStatus({ ...terms({ months: 12 }), paid: 12 });
  assert.deepEqual([done.done, done.balance, done.next], [true, 0, null]);
  // 처음: 남은 원금은 원금 그대로
  assert.equal(loanStatus({ ...terms(), paid: 0 }).balance, 100_000_000);
});

test("회차의 달: 다음에 낼 회차가 이번 달이다. 해마다 묶은 원금, 가계부의 달에 낼 회차", () => {
  assert.equal(loanInstallmentMonth(11, 10, "2026-11"), "2026-11");
  assert.equal(loanInstallmentMonth(10, 10, "2026-11"), "2026-10");
  assert.equal(loanInstallmentMonth(13, 10, "2026-11"), "2027-01");
  assert.equal(loanInstallmentMonth(1, 10, "2026-11"), "2026-01");

  const loan = { ...terms({ principal: 24_000_000, rate: 0, months: 24, method: "equal_principal" }), paid: 10 };
  const rows = loanSchedule(loan);
  // 1회차는 2026-01, 24회차는 2027-12
  const years = loanYears(rows, loan.paid, "2026-11");
  assert.deepEqual(years, [
    { year: 2026, principal: 12_000_000, interest: 0, balance: 12_000_000 },
    { year: 2027, principal: 12_000_000, interest: 0, balance: 0 },
  ]);

  assert.equal(loanInstallmentFor(loan, "2026-11", "2026-11")!.n, 11);
  assert.equal(loanInstallmentFor(loan, "2026-10", "2026-11")!.n, 10);
  assert.equal(loanInstallmentFor(loan, "2027-12", "2026-11")!.n, 24);
  // 회차표를 벗어난 달: 다음에 낼 회차
  assert.equal(loanInstallmentFor(loan, "2028-01", "2026-11")!.n, 11);
  assert.equal(loanInstallmentFor(loan, "2025-01", "2026-11")!.n, 11);
  assert.equal(loanInstallmentFor({ ...loan, paid: 24 }, "2026-11", "2026-11"), null);
});

test("대출: 적어 두고 고치고 지운다. 주인만 본다", async () => {
  const made = await call<LedgerLoan>(dad, "POST", "/api/ledger/loans", {
    name: "  주택담보대출 ",
    principal: 100_000_000,
    rate: 4.8004,
    months: 360,
    method: "equal_payment",
  });
  assert.equal(made.status, 200, JSON.stringify(made.body));
  assert.equal(made.body.name, "주택담보대출");
  assert.equal(made.body.rate, 4.8);
  assert.deepEqual([made.body.paid, made.body.paidBefore, made.body.prepayments, made.body.payments], [0, 0, [], []]);

  // 기록 전 납입 회차와 중도상환을 적는다 (중도상환은 회차 순서로 놓인다)
  const patched = await call<LedgerLoan>(dad, "PATCH", `/api/ledger/loans/${made.body.id}`, {
    paidBefore: 12,
    prepayments: [
      { after: 12, amount: 5_000_000 },
      { after: 3, amount: 1_000_000 },
    ],
  });
  assert.equal(patched.status, 200, JSON.stringify(patched.body));
  assert.equal(patched.body.paid, 12);
  assert.deepEqual(patched.body.prepayments, [
    { after: 3, amount: 1_000_000, date: null },
    { after: 12, amount: 5_000_000, date: null },
  ]);
  assert.equal((await call<LedgerLoan[]>(dad, "GET", "/api/ledger/loans")).body.length, 1);

  // 엄마에게는 보이지 않고, 고치거나 지울 수도 없다
  assert.deepEqual((await call<LedgerLoan[]>(mom, "GET", "/api/ledger/loans")).body, []);
  assert.equal((await call(mom, "PATCH", `/api/ledger/loans/${made.body.id}`, { paidBefore: 1 })).status, 404);
  assert.equal((await call(mom, "DELETE", `/api/ledger/loans/${made.body.id}`)).status, 404);

  // 어긋난 값
  for (const bad of [
    { name: "", principal: 1, rate: 1, months: 12, method: "equal_payment" },
    { name: "a", principal: 0, rate: 1, months: 12, method: "equal_payment" },
    { name: "a", principal: 1, rate: 101, months: 12, method: "equal_payment" },
    { name: "a", principal: 1, rate: 1, months: 601, method: "equal_payment" },
    { name: "a", principal: 1, rate: 1, months: 12, method: "monthly" },
    { name: "a", principal: 1, rate: 1, months: 12, method: "equal_payment", paidBefore: 13 },
  ])
    assert.equal((await call(dad, "POST", "/api/ledger/loans", bad)).status, 400, JSON.stringify(bad));
  assert.equal((await call(dad, "PATCH", `/api/ledger/loans/${made.body.id}`, {})).status, 400);
  // 상환기간을 줄이면 기록 전 회차가 그보다 많을 수 없다
  assert.equal((await call(dad, "PATCH", `/api/ledger/loans/${made.body.id}`, { months: 6 })).status, 400);

  assert.equal((await call(dad, "DELETE", `/api/ledger/loans/${made.body.id}`)).status, 200);
  assert.deepEqual((await call<LedgerLoan[]>(dad, "GET", "/api/ledger/loans")).body, []);
  assert.equal((await call(dad, "DELETE", `/api/ledger/loans/${made.body.id}`)).status, 404);
});

test("자산: 관리자만 쓴다. 예금의 현재 잔고를 적어 두고 고친다. 관리자들은 구성원별로 보고, 고치는 것은 주인만 한다", async () => {
  // 자산 메뉴는 관리자에게만 (2026-11-26, 사용자가 정함): 구성원(엄마)은 자산 · 순자산 통계 · 실거래가 · 종목 찾기를 쓰지 못한다
  for (const [method, url] of [
    ["GET", "/api/ledger/assets"],
    ["POST", "/api/ledger/assets"],
    ["PATCH", "/api/ledger/assets/x"],
    ["DELETE", "/api/ledger/assets/x"],
    ["GET", "/api/ledger/assets/x/deals"],
    ["GET", "/api/ledger/net-worth"],
    ["POST", "/api/ledger/net-worth/research"],
    ["GET", "/api/ledger/real-estate/status"],
    ["GET", "/api/ledger/real-estate/complexes?lawdCd=11110&q=a"],
    ["GET", "/api/ledger/stocks?q=a"],
  ] as const)
    assert.equal((await call(mom, method, url, method === "POST" || method === "PATCH" ? {} : undefined)).status, 403, `${method} ${url}`);
  // 아래는 엄마도 관리자일 때 (관리자가 둘)
  await t.setRole(dad, "엄마", "admin");

  const made = await call<LedgerAsset>(dad, "POST", "/api/ledger/assets", {
    kind: "deposit",
    name: " 생활비 통장 ",
    balance: 1_500_000,
  });
  assert.equal(made.status, 200, JSON.stringify(made.body));
  assert.deepEqual([made.body.kind, made.body.name, made.body.balance], ["deposit", "생활비 통장", 1_500_000]);

  const patched = await call<LedgerAsset>(dad, "PATCH", `/api/ledger/assets/${made.body.id}`, { balance: 0 });
  assert.equal(patched.body.balance, 0);
  assert.equal(patched.body.name, "생활비 통장");

  // 엄마도 아빠의 자산을 아빠의 칸에서 본다 (엄마의 칸이 맨 앞)
  const seen = (await call<LedgerAssetMember[]>(mom, "GET", "/api/ledger/assets")).body;
  assert.deepEqual(
    seen.map((m) => [m.name, m.mine, m.assets.map((a) => [a.name, a.balance, a.ownerId === m.userId])]),
    [
      ["엄마", true, []],
      ["아빠", false, [["생활비 통장", 0, true]]],
    ],
  );
  // 엄마가 더한 자산은 엄마의 칸에 들어간다
  const momAsset = await call<LedgerAsset>(mom, "POST", "/api/ledger/assets", { kind: "deposit", name: "엄마 통장", balance: 7 });
  const dadView = (await call<LedgerAssetMember[]>(dad, "GET", "/api/ledger/assets")).body;
  assert.deepEqual(
    dadView.map((m) => [m.name, m.mine, m.assets.map((a) => a.name)]),
    [
      ["아빠", true, ["생활비 통장"]],
      ["엄마", false, ["엄마 통장"]],
    ],
  );
  // 남의 자산은 고치거나 지울 수 없다
  assert.equal((await call(dad, "PATCH", `/api/ledger/assets/${momAsset.body.id}`, { balance: 1 })).status, 404);
  assert.equal((await call(mom, "DELETE", `/api/ledger/assets/${momAsset.body.id}`)).status, 200);
  assert.equal((await call(mom, "PATCH", `/api/ledger/assets/${made.body.id}`, { balance: 1 })).status, 404);
  assert.equal((await call(mom, "DELETE", `/api/ledger/assets/${made.body.id}`)).status, 404);

  assert.equal((await call(dad, "POST", "/api/ledger/assets", { kind: "stock", name: "a", balance: 1 })).status, 400);
  assert.equal((await call(dad, "POST", "/api/ledger/assets", { kind: "deposit", name: "a", balance: -1 })).status, 400);
  assert.equal((await call(dad, "POST", "/api/ledger/assets", { kind: "deposit", name: "", balance: 1 })).status, 400);

  assert.equal((await call(dad, "DELETE", `/api/ledger/assets/${made.body.id}`)).status, 200);
  assert.ok((await call<LedgerAssetMember[]>(dad, "GET", "/api/ledger/assets")).body.every((m) => m.assets.length === 0));
  await t.setRole(dad, "엄마", "member");
});

test("고정 분류 '원리금': 늘 있고, 이름을 바꾸거나 숨길 수 없다 (색은 정할 수 있다)", async () => {
  const list = (await call<LedgerCategory[]>(dad, "GET", "/api/ledger/categories")).body;
  const loan = list.filter((c) => c.system === "loan");
  assert.equal(loan.length, 1);
  assert.deepEqual([loan[0]!.kind, loan[0]!.name, loan[0]!.archived], ["expense", "원리금", false]);
  assert.ok(list.filter((c) => c.system === null).length > 0);

  const id = loan[0]!.id;
  assert.equal((await call(dad, "PATCH", `/api/ledger/categories/${id}`, { name: "대출 상환" })).status, 400);
  assert.equal((await call(dad, "PATCH", `/api/ledger/categories/${id}`, { archived: true })).status, 400);
  const colored = await call<LedgerCategory>(dad, "PATCH", `/api/ledger/categories/${id}`, { color: "#3B82F6" });
  assert.equal(colored.status, 200, JSON.stringify(colored.body));
  assert.equal(colored.body.color, "#3b82f6");
  // 같은 이름의 분류를 또 만들 수 없다
  assert.equal(
    (await call(dad, "POST", "/api/ledger/categories", { kind: "expense", name: "원리금" })).status,
    409,
  );
});

test("납입 내역: 날짜와 낸 원리금을 줄마다 적고, 줄 수만큼 납입 완료 회차가 는다. 중도상환은 날짜로 회차가 정해진다", async () => {
  const loan = (
    await call<LedgerLoan>(dad, "POST", "/api/ledger/loans", {
      name: "신용대출",
      principal: 12_000_000,
      rate: 6,
      months: 12,
      method: "equal_principal",
      paidBefore: 2,
    })
  ).body;
  const add = (body: unknown) => call<LedgerLoan>(dad, "POST", `/api/ledger/loans/${loan.id}/payments`, body);

  // 날짜 순서가 아니게 적어도 날짜 순서로 놓인다. 낸 돈이 계산과 달라도 그대로 적는다 (계산은 원래 조건으로)
  assert.equal((await add({ date: "2026-10-25", amount: 1_050_000 })).status, 200);
  const two = await add({ date: "2026-09-25", amount: 1_055_000 });
  assert.deepEqual(
    two.body.payments.map((p) => [p.date, p.amount]),
    [
      ["2026-09-25", 1_055_000],
      ["2026-10-25", 1_050_000],
    ],
  );
  assert.deepEqual([two.body.paidBefore, two.body.paid], [2, 4]);
  assert.equal(loanStatus(two.body).next!.n, 5);
  assert.equal(loanStatus(two.body).next!.principal, 1_000_000);

  // 중도상환에 날짜를 적으면 그날까지 낸 회차 뒤로 본다: 9월 30일이면 3회차 뒤
  const pre = await call<LedgerLoan>(dad, "PATCH", `/api/ledger/loans/${loan.id}`, {
    prepayments: [{ date: "2026-09-30", amount: 1_000_000 }],
  });
  assert.equal(pre.status, 200, JSON.stringify(pre.body));
  assert.deepEqual(pre.body.prepayments, [{ after: 3, amount: 1_000_000, date: "2026-09-30" }]);
  // 그 앞 날짜의 내역을 더하면 회차가 따라 바뀐다
  const moved = await add({ date: "2026-08-25", amount: 1_060_000 });
  assert.deepEqual([moved.body.paid, moved.body.prepayments[0]!.after], [5, 4]);

  // 내역을 지운다
  const first = moved.body.payments[0]!;
  const removed = await call<LedgerLoan>(dad, "DELETE", `/api/ledger/loans/${loan.id}/payments/${first.id}`);
  assert.equal(removed.body.paid, 4);
  assert.equal((await call(dad, "DELETE", `/api/ledger/loans/${loan.id}/payments/${first.id}`)).status, 404);

  // 어긋난 값, 남의 대출
  assert.equal((await add({ date: "2026-13-01", amount: 1 })).status, 400);
  assert.equal((await add({ date: "2026-09-25", amount: 0 })).status, 400);
  assert.equal((await call(mom, "POST", `/api/ledger/loans/${loan.id}/payments`, { date: "2026-09-25", amount: 1 })).status, 404);
  assert.equal(
    (await call(dad, "PATCH", `/api/ledger/loans/${loan.id}`, { prepayments: [{ amount: 1 }] })).status,
    400,
    "날짜도 회차도 없는 중도상환",
  );
  await call(dad, "DELETE", `/api/ledger/loans/${loan.id}`);
});

test("납입 내역은 가계부와 잇지 않는다: 원리금 줄을 적어도 대출의 내역은 그대로다", async () => {
  const categories = (await call<LedgerCategory[]>(dad, "GET", "/api/ledger/categories")).body;
  const loanCategory = categories.find((c) => c.system === "loan")!;
  const loan = (
    await call<LedgerLoan>(dad, "POST", "/api/ledger/loans", {
      name: "대출 가",
      principal: 10_000_000,
      rate: 3,
      months: 24,
      method: "equal_payment",
    })
  ).body;
  const table = (
    await call<LedgerTable>(dad, "POST", "/api/ledger/tables", {
      yearMonth: "2026-10",
      name: "대출 상환",
      visibility: "private",
      columns: ["date", "name", "category", "amount"],
    })
  ).body;
  const row = (
    await call<LedgerRow>(dad, "POST", `/api/ledger/tables/${table.id}/rows`, {
      date: "2026-10-25",
      name: "대출 가 1회차",
      categoryId: loanCategory.id,
      amount: 430_000,
    })
  ).body;
  // 가계부 줄을 잇던 요청은 이제 받지 않는다
  assert.equal(
    (await call(dad, "POST", `/api/ledger/loans/${loan.id}/payments`, { rowId: row.id })).status,
    400,
  );
  const now = (await call<LedgerLoan[]>(dad, "GET", "/api/ledger/loans")).body.find((l) => l.id === loan.id)!;
  assert.deepEqual([now.paid, now.payments], [0, []]);
  const month = (await call<LedgerMonthView>(dad, "GET", "/api/ledger/months/2026-10")).body;
  assert.ok(month.tables.some((t) => t.rows.some((r) => r.id === row.id)));
});
