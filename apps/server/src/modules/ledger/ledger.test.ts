import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import type { FastifyInstance } from "fastify";
import type {
  FamilyLedgerView,
  LedgerCategory,
  LedgerEntry,
  LedgerMonthView,
} from "@famtable/shared";

/**
 * 가계부의 규칙을 실제 HTTP 요청으로 확인한다 (임시 DB, 서버는 띄우지 않고 app.inject 로 부른다).
 * 가장 중요한 것: 남의 비공개 항목이 어떤 경로로도 나가지 않는다.
 */

// 설정은 모듈을 읽을 때 정해지므로, 읽기 전에 환경 변수를 둔다
process.env.LOG_LEVEL = "silent";
process.env.NODE_ENV = "production";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "famtable-test-"));
let app: FastifyInstance;
let dad = "";
let mom = "";
let categories: LedgerCategory[] = [];
const YM = "2026-11";

interface Res<T> {
  status: number;
  body: T;
}

async function call<T = unknown>(
  cookie: string,
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  url: string,
  payload?: unknown,
): Promise<Res<T>> {
  const res = await app.inject({
    method,
    url,
    headers: cookie ? { cookie } : {},
    ...(payload !== undefined ? { payload: payload as object } : {}),
  });
  return { status: res.statusCode, body: res.json() as T };
}

function sessionCookie(setCookie: string | string[] | undefined): string {
  const first = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  assert.ok(first, "로그인 쿠키가 내려와야 한다");
  return first.split(";")[0]!;
}

function cat(name: string): LedgerCategory {
  const c = categories.find((x) => x.name === name);
  assert.ok(c, `기본 분류 "${name}" 이 있어야 한다`);
  return c;
}

function entry(over: Partial<Record<string, unknown>> = {}) {
  return {
    yearMonth: YM,
    occurredOn: "2026-11-18",
    kind: "expense",
    amount: 53000,
    categoryId: cat("식비").id,
    memo: "장보기",
    visibility: "family",
    ...over,
  };
}

before(async () => {
  const { openDb } = await import("../../db/index.js");
  const { ensureDefaultCategories } = await import("./service.js");
  const { buildApp } = await import("../../app.js");
  openDb(path.join(tmp, "test.db"));
  ensureDefaultCategories();
  app = await buildApp();

  const setup = await app.inject({
    method: "POST",
    url: "/api/auth/setup",
    payload: { name: "아빠", password: "test-password-1" },
  });
  dad = sessionCookie(setup.headers["set-cookie"]);
  const invite = await call<{ token: string }>(dad, "POST", "/api/admin/invites", {});
  const accept = await app.inject({
    method: "POST",
    url: `/api/invites/${invite.body.token}/accept`,
    payload: { name: "엄마", password: "test-password-2" },
  });
  mom = sessionCookie(accept.headers["set-cookie"]);
  categories = (await call<LedgerCategory[]>(dad, "GET", "/api/ledger/categories")).body;
});

after(async () => {
  await app.close();
  const { getDb } = await import("../../db/index.js");
  getDb().close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("로그인하지 않으면 가계부를 볼 수 없다", async () => {
  for (const url of [
    "/api/ledger/categories",
    `/api/ledger/months/${YM}`,
    `/api/ledger/family/${YM}`,
  ]) {
    assert.equal((await call("", "GET", url)).status, 401, url);
  }
  assert.equal((await call("", "POST", "/api/ledger/entries", entry())).status, 401);
});

test("기본 분류가 수입과 지출로 들어 있다", () => {
  assert.ok(categories.some((c) => c.kind === "income"));
  assert.ok(categories.some((c) => c.kind === "expense"));
  assert.equal(cat("식비").defaultVisibility, "family");
  assert.equal(cat("용돈").defaultVisibility, "private");
});

test("비공개 항목은 본인에게만 보이고, 통합 가계부에는 공개한 항목만 모인다", async () => {
  const dadPublic = await call<LedgerEntry>(dad, "POST", "/api/ledger/entries", entry());
  const dadPrivate = await call<LedgerEntry>(
    dad,
    "POST",
    "/api/ledger/entries",
    entry({ amount: 120000, memo: "비밀 선물", visibility: "private", categoryId: cat("경조사·선물").id }),
  );
  const momIncome = await call<LedgerEntry>(
    mom,
    "POST",
    "/api/ledger/entries",
    entry({ kind: "income", amount: 3000000, memo: "", categoryId: cat("급여").id, occurredOn: null }),
  );
  assert.equal(dadPublic.status, 200);
  assert.equal(dadPrivate.status, 200);
  assert.equal(momIncome.status, 200);

  // 아빠의 가계부: 자기 것 둘 다
  const dadMonth = (await call<LedgerMonthView>(dad, "GET", `/api/ledger/months/${YM}`)).body;
  assert.equal(dadMonth.entries.length, 2);
  assert.deepEqual(dadMonth.totals, { income: 0, expense: 173000, balance: -173000 });

  // 엄마의 가계부: 아빠 것은 하나도 없다
  const momMonth = (await call<LedgerMonthView>(mom, "GET", `/api/ledger/months/${YM}`)).body;
  assert.deepEqual(
    momMonth.entries.map((e) => e.id),
    [momIncome.body.id],
  );

  // 통합 가계부: 누가 보든 공개한 항목만
  for (const who of [dad, mom]) {
    const family = (await call<FamilyLedgerView>(who, "GET", `/api/ledger/family/${YM}`)).body;
    const ids = family.entries.map((e) => e.id).sort();
    assert.deepEqual(ids, [dadPublic.body.id, momIncome.body.id].sort());
    assert.ok(!JSON.stringify(family).includes("비밀 선물"), "비공개 항목의 내용이 새면 안 된다");
    assert.deepEqual(family.totals, { income: 3000000, expense: 53000, balance: 2947000 });
    const byName = Object.fromEntries(family.members.map((m) => [m.name, m]));
    assert.equal(byName["아빠"]?.expense, 53000, "아빠의 합에는 공개한 것만 들어간다");
    assert.equal(byName["엄마"]?.income, 3000000);
  }
});

test("남의 항목은 고치거나 지울 수 없고, 있다는 것도 알 수 없다", async () => {
  const dadMonth = (await call<LedgerMonthView>(dad, "GET", `/api/ledger/months/${YM}`)).body;
  for (const e of dadMonth.entries) {
    const put = await call(mom, "PUT", `/api/ledger/entries/${e.id}`, entry({ amount: 1 }));
    const del = await call(mom, "DELETE", `/api/ledger/entries/${e.id}`);
    assert.equal(put.status, 404, `${e.visibility} 항목 고치기`);
    assert.equal(del.status, 404, `${e.visibility} 항목 지우기`);
  }
  const after = (await call<LedgerMonthView>(dad, "GET", `/api/ledger/months/${YM}`)).body;
  assert.deepEqual(after.totals, dadMonth.totals);
});

test("공개를 비공개로 바꾸면 통합 가계부에서 바로 빠진다", async () => {
  const created = await call<LedgerEntry>(
    dad,
    "POST",
    "/api/ledger/entries",
    entry({ amount: 7000, memo: "잠깐 공개" }),
  );
  const has = async () =>
    (await call<FamilyLedgerView>(mom, "GET", `/api/ledger/family/${YM}`)).body.entries.some(
      (e) => e.id === created.body.id,
    );
  assert.equal(await has(), true);
  const put = await call(
    dad,
    "PUT",
    `/api/ledger/entries/${created.body.id}`,
    entry({ amount: 7000, memo: "잠깐 공개", visibility: "private" }),
  );
  assert.equal(put.status, 200);
  assert.equal(await has(), false);
  assert.equal((await call(dad, "DELETE", `/api/ledger/entries/${created.body.id}`)).status, 200);
});

test("잘못된 값은 받지 않는다", async () => {
  const bad: [string, Record<string, unknown>][] = [
    ["0원", { amount: 0 }],
    ["음수", { amount: -100 }],
    ["소수", { amount: 10.5 }],
    ["다른 달의 날짜", { occurredOn: "2026-12-01" }],
    ["없는 날짜", { occurredOn: "2026-11-31" }],
    ["달 모양이 아님", { yearMonth: "2026-13" }],
    ["없는 분류", { categoryId: "nope" }],
    ["수입에 지출 분류", { kind: "income" }],
    ["모르는 공개 범위", { visibility: "public" }],
  ];
  for (const [label, over] of bad) {
    const res = await call(dad, "POST", "/api/ledger/entries", entry(over));
    assert.equal(res.status, 400, label);
  }
  assert.equal((await call(dad, "GET", "/api/ledger/months/2026-1")).status, 400);
});

test("마감한 달은 마감을 풀기 전에는 고칠 수 없다", async () => {
  const ym = "2026-10";
  const e = entry({ yearMonth: ym, occurredOn: "2026-10-05" });
  const created = await call<LedgerEntry>(dad, "POST", "/api/ledger/entries", e);
  assert.equal(created.status, 200);

  const closed = await call<LedgerMonthView>(dad, "POST", `/api/ledger/months/${ym}/close`);
  assert.equal(closed.body.status, "closed");
  assert.ok(closed.body.closedAt);

  assert.equal((await call(dad, "POST", "/api/ledger/entries", e)).status, 409, "새로 적기");
  assert.equal(
    (await call(dad, "PUT", `/api/ledger/entries/${created.body.id}`, { ...e, amount: 1 })).status,
    409,
    "고치기",
  );
  assert.equal(
    (await call(dad, "DELETE", `/api/ledger/entries/${created.body.id}`)).status,
    409,
    "지우기",
  );
  // 열린 달의 항목을 마감한 달로 옮길 수도 없다
  const open = await call<LedgerEntry>(dad, "POST", "/api/ledger/entries", entry({ amount: 900 }));
  assert.equal(
    (await call(dad, "PUT", `/api/ledger/entries/${open.body.id}`, e)).status,
    409,
    "마감한 달로 옮기기",
  );
  assert.equal((await call(dad, "DELETE", `/api/ledger/entries/${open.body.id}`)).status, 200);

  // 마감은 구성원마다 따로다: 엄마는 같은 달에 적을 수 있다
  const momEntry = await call<LedgerEntry>(mom, "POST", "/api/ledger/entries", e);
  assert.equal(momEntry.status, 200);

  // 통합 가계부에 구성원별 마감 여부가 보인다
  const family = (await call<FamilyLedgerView>(mom, "GET", `/api/ledger/family/${ym}`)).body;
  const status = Object.fromEntries(family.members.map((m) => [m.name, m.status]));
  assert.deepEqual(status, { 아빠: "closed", 엄마: "open" });

  const reopened = await call<LedgerMonthView>(dad, "POST", `/api/ledger/months/${ym}/reopen`);
  assert.equal(reopened.body.status, "open");
  assert.equal(
    (await call(dad, "PUT", `/api/ledger/entries/${created.body.id}`, { ...e, amount: 1 })).status,
    200,
  );
});

test("분류: 만들기, 이름 겹침, 숨기기", async () => {
  const made = await call<LedgerCategory>(dad, "POST", "/api/ledger/categories", {
    kind: "expense",
    name: "반려동물",
  });
  assert.equal(made.status, 200);
  assert.equal(made.body.defaultVisibility, "private", "따로 정하지 않으면 비공개가 처음 값이다");
  assert.equal(
    (await call(mom, "POST", "/api/ledger/categories", { kind: "expense", name: "반려동물" }))
      .status,
    409,
  );
  assert.equal(
    (await call(mom, "PATCH", `/api/ledger/categories/${made.body.id}`, { name: "식비" })).status,
    409,
  );

  const used = await call<LedgerEntry>(
    dad,
    "POST",
    "/api/ledger/entries",
    entry({ categoryId: made.body.id, amount: 30000, memo: "사료" }),
  );
  assert.equal(used.status, 200);

  // 숨긴 분류: 새 항목에는 못 쓰지만, 이미 그 분류로 적은 항목은 고칠 수 있다
  const hidden = await call<LedgerCategory>(mom, "PATCH", `/api/ledger/categories/${made.body.id}`, {
    archived: true,
  });
  assert.equal(hidden.body.archived, true);
  assert.equal(
    (await call(dad, "POST", "/api/ledger/entries", entry({ categoryId: made.body.id }))).status,
    400,
  );
  assert.equal(
    (
      await call(
        dad,
        "PUT",
        `/api/ledger/entries/${used.body.id}`,
        entry({ categoryId: made.body.id, amount: 31000, memo: "사료" }),
      )
    ).status,
    200,
  );
});
