import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { deflateRawSync } from "node:zlib";
import type {
  LedgerAdvice,
  LedgerAutocomplete,
  LedgerCategory,
  LedgerClassifyResult,
  LedgerFillPreview,
  LedgerFillResult,
  LedgerImportPreview,
  LedgerImportResult,
  LedgerMonthView,
  LedgerRow,
  LedgerTable,
} from "@famtable/shared";
import { summarizeLedger } from "@famtable/shared";
import { startTestApp, type TestApp } from "../../testing.js";
import { parseCsv, readDate } from "./fill.js";
import { mapHeaders, toImportTable } from "./importXlsx.js";
import { readXlsx, XlsxError } from "./xlsx.js";

/**
 * 가계부에 더한 것들: 분류의 색, 이름으로 구분·분류 채우기, Excel 에서 가져오기, AI 의 채우기와 조언.
 * 실제 Claude 와 OneDrive 는 부르지 않는다 (흉내 낸 함수로 바꿔 끼운다).
 */

let t: TestApp;
let dad = "";
let mom = "";
let categories: LedgerCategory[] = [];
let setFake: (fn: ((req: { system: string; prompt: string }) => Promise<unknown>) | null) => void;
let setLinkFetch: (fn: typeof fetch | null) => void;

const call: TestApp["call"] = (...args) => t.call(...args);
const cat = (name: string) => categories.find((c) => c.name === name)!;
const loadCategories = async () =>
  (categories = (await call<LedgerCategory[]>(dad, "GET", "/api/ledger/categories")).body);

async function makeTable(who: string, yearMonth: string, name: string, columns: string[], more = {}) {
  const res = await call<LedgerTable>(who, "POST", "/api/ledger/tables", {
    yearMonth,
    name,
    columns,
    ...more,
  });
  assert.equal(res.status, 200);
  return res.body;
}
const addRow = async (who: string, table: LedgerTable, cells: Record<string, unknown>) =>
  (await call<LedgerRow>(who, "POST", `/api/ledger/tables/${table.id}/rows`, cells)).body;
const month = async (who: string, ym: string) =>
  (await call<LedgerMonthView>(who, "GET", `/api/ledger/months/${ym}`)).body;

// ---- 시험용 Excel 파일 만들기 (zip 을 손으로 짠다. 읽는 쪽은 CRC 를 보지 않는다) ----

function zip(files: Record<string, string>, deflate = true): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const raw = Buffer.from(content, "utf8");
    const data = deflate ? deflateRawSync(raw) : raw;
    const nameBuf = Buffer.from(name, "utf8");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(deflate ? 8 : 0, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    const head = Buffer.alloc(46);
    head.writeUInt32LE(0x02014b50, 0);
    head.writeUInt16LE(deflate ? 8 : 0, 10);
    head.writeUInt32LE(data.length, 20);
    head.writeUInt32LE(raw.length, 24);
    head.writeUInt16LE(nameBuf.length, 28);
    head.writeUInt32LE(offset, 42);
    locals.push(local, nameBuf, data);
    central.push(head, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
/** 글은 sharedStrings 에 두고 번호로 가리킨다 */
const STRINGS = [
  "사용내역", // 0
  "설명", // 1
  "금액", // 2
  "유형", // 3
  "이마트", // 4
  "장보기 & 간식", // 5
  "식비", // 6
  "카페", // 7
  "커피값", // 8 (읽는 법이 붙은 글)
  "환불", // 9
  "합계", // 10
  "날짜", // 11
  "내용", // 12
  "월급", // 13
  "급여", // 14
];
const s = (ref: string, index: number) => `<c r="${ref}" t="s"><v>${index}</v></c>`;
const n = (ref: string, value: number, style?: number) =>
  `<c r="${ref}"${style === undefined ? "" : ` s="${style}"`}><v>${value}</v></c>`;

/** 시트 둘: "11월"에는 Excel 의 표가 하나(B2:E7, 요약 줄 포함), "수입"에는 표가 없다 (첫 줄이 머리글) */
function sampleXlsx(deflate = true): Buffer {
  return zip(
    {
      "[Content_Types].xml": `${XML}<Types/>`,
      "xl/workbook.xml": `${XML}<workbook xmlns:r="r"><sheets><sheet name="11월" sheetId="1" r:id="rId1"/><sheet name="수입" sheetId="2" r:id="rId2"/></sheets></workbook>`,
      "xl/_rels/workbook.xml.rels": `${XML}<Relationships><Relationship Id="rId1" Type="x/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="x/worksheet" Target="worksheets/sheet2.xml"/></Relationships>`,
      "xl/sharedStrings.xml": `${XML}<sst>${STRINGS.map((v, i) =>
        i === 8
          ? `<si><r><t>커피</t></r><r><t xml:space="preserve">값</t></r><rPh sb="0" eb="2"><t>コーヒー</t></rPh></si>`
          : `<si><t>${v.replace(/&/g, "&amp;")}</t></si>`,
      ).join("")}</sst>`,
      // 모양 0: 보통, 1: 날짜 (표시 형식 14), 2: 사용자 정의 날짜
      "xl/styles.xml": `${XML}<styleSheet><numFmts count="1"><numFmt numFmtId="170" formatCode="m&quot;월&quot; d&quot;일&quot;"/></numFmts><cellXfs count="3"><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="170"/></cellXfs></styleSheet>`,
      "xl/worksheets/sheet1.xml": `${XML}<worksheet><sheetData>
        <row r="2">${s("B2", 0)}${s("C2", 1)}${s("D2", 2)}${s("E2", 3)}</row>
        <row r="3">${s("B3", 4)}${s("C3", 5)}${n("D3", 53000)}${s("E3", 6)}</row>
        <row r="4">${s("B4", 7)}${s("C4", 8)}<c r="D4" t="str"><f>1+1</f><v>₩4,500</v></c>${s("E4", 6)}</row>
        <row r="5">${s("B5", 9)}${n("D5", -3000)}</row>
        <row r="6">${s("E6", 6)}</row>
        <row r="7">${s("B7", 10)}${n("D7", 54500)}</row>
        <row r="9"><c r="B9" t="inlineStr"><is><t>표 밖의 글</t></is></c></row>
      </sheetData></worksheet>`,
      "xl/worksheets/_rels/sheet1.xml.rels": `${XML}<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/table" Target="../tables/table1.xml"/></Relationships>`,
      "xl/tables/table1.xml": `${XML}<table id="1" name="아빠_삼성카드_11237" displayName="아빠_삼성카드_11237" ref="B2:E7" totalsRowCount="1"><tableColumns count="4"><tableColumn id="1" name="사용내역"/><tableColumn id="2" name="설명"/><tableColumn id="3" name="금액"/><tableColumn id="4" name="유형"/></tableColumns></table>`,
      // 46327 = 2026-11-01, 46357 = 2026-12-01
      "xl/worksheets/sheet2.xml": `${XML}<worksheet><sheetData>
        <row r="1">${s("A1", 11)}${s("B1", 12)}${s("C1", 2)}${s("D1", 3)}</row>
        <row r="2">${n("A2", 46327, 1)}${s("B2", 13)}${n("C2", 3000000)}${s("D2", 14)}</row>
        <row r="3">${n("A3", 46357, 2)}${s("B3", 13)}${n("C3", 100)}</row>
      </sheetData></worksheet>`,
    },
    deflate,
  );
}

before(async () => {
  t = await startTestApp();
  ({ dad, mom } = await t.signUpFamily());
  await loadCategories();
  ({ setAiFakeForTests: setFake } = await import("../../core/ai/index.js"));
  ({ setSharedLinkFetchForTests: setLinkFetch } = await import("./sharedLink.js"));
});

after(() => {
  setFake(null);
  setLinkFetch(null);
  return t.close();
});

// ---------------------------------------------------------------------------------------------

test("분류의 색: 정하고, 지우고, 색값이 아니면 받지 않는다", async () => {
  assert.equal(cat("식비").color, null);
  const set = await call<LedgerCategory>(dad, "PATCH", `/api/ledger/categories/${cat("식비").id}`, {
    color: "#3B82F6",
  });
  assert.equal(set.status, 200);
  assert.equal(set.body.color, "#3b82f6");
  // 가족이 함께 쓴다: 엄마에게도 보이고, 이름을 바꿔도 색은 남는다
  await call(mom, "PATCH", `/api/ledger/categories/${cat("식비").id}`, { name: "식비" });
  assert.equal((await loadCategories()).find((c) => c.name === "식비")!.color, "#3b82f6");
  for (const color of ["red", "#12345", "#gggggg", "3b82f6"])
    assert.equal(
      (await call(dad, "PATCH", `/api/ledger/categories/${cat("식비").id}`, { color })).status,
      400,
    );
  const cleared = await call<LedgerCategory>(dad, "PATCH", `/api/ledger/categories/${cat("식비").id}`, {
    color: null,
  });
  assert.equal(cleared.body.color, null);
});

test("이름별 기본값: 전에 그 이름으로 고른 구분과 분류 가운데 가장 최근 것", async () => {
  const sep = await makeTable(dad, "2026-09", "9월", ["date", "name", "kind", "category", "amount"]);
  const oct = await makeTable(dad, "2026-10", "10월", ["date", "name", "kind", "category", "amount"]);
  const only = await makeTable(dad, "2026-10", "수입만", ["name", "category", "amount"], {
    defaultKind: "income",
  });
  // 이마트: 9월에는 생활용품, 10월에는 식비 → 식비
  await addRow(dad, sep, { name: "이마트", categoryId: cat("생활용품").id, amount: 1 });
  await addRow(dad, oct, { name: "이마트", categoryId: cat("식비").id, amount: 1 });
  // 같은 달에서는 날짜가 늦은 것
  await addRow(dad, oct, { name: "주유소", date: "2026-10-20", categoryId: cat("교통·차량").id });
  await addRow(dad, oct, { name: "주유소", date: "2026-10-03", categoryId: cat("기타 지출").id });
  // 가장 최근 줄에 분류가 없으면, 분류를 고른 앞선 줄의 것
  await addRow(dad, sep, { name: "약국", categoryId: cat("의료·건강").id });
  await addRow(dad, oct, { name: "약국", kind: "expense" });
  // 구분만 고른 이름, 구분 열이 없는 표의 이름 (표의 종류를 따른다), 아무것도 고르지 않은 이름
  await addRow(dad, oct, { name: "당근 판매", kind: "income" });
  await addRow(dad, only, { name: "회사", categoryId: cat("급여").id });
  await addRow(dad, oct, { name: "모름", amount: 5 });
  // 남의 표
  const hers = await makeTable(mom, "2026-10", "엄마", ["name", "category", "amount"], {
    visibility: "family",
  });
  await addRow(mom, hers, { name: "미용실", categoryId: cat("기타 지출").id });

  const { defaults } = (await call<LedgerAutocomplete>(dad, "GET", "/api/ledger/autocomplete")).body;
  const of = (name: string) => defaults.find((d) => d.name === name);
  assert.deepEqual(of("이마트"), { name: "이마트", kind: "expense", categoryId: cat("식비").id });
  assert.equal(of("주유소")?.categoryId, cat("교통·차량").id);
  assert.equal(of("약국")?.categoryId, cat("의료·건강").id);
  assert.deepEqual(of("당근 판매"), { name: "당근 판매", kind: "income", categoryId: null });
  assert.deepEqual(of("회사"), { name: "회사", kind: "income", categoryId: cat("급여").id });
  assert.equal(of("모름"), undefined);
  assert.equal(of("미용실"), undefined, "남이 적은 것은 공개한 표라도 넣지 않는다");
});

test("Excel 읽기: 표의 범위와 머리글, 요약 줄 빼기, 글·수식·날짜", () => {
  for (const deflate of [true, false]) {
    const tables = readXlsx(sampleXlsx(deflate));
    assert.equal(tables.length, 2);
    const [card, income] = tables as [(typeof tables)[number], (typeof tables)[number]];
    assert.equal(card.sheet, "11월");
    assert.equal(card.name, "아빠_삼성카드_11237");
    assert.deepEqual(card.headers, ["사용내역", "설명", "금액", "유형"]);
    assert.equal(card.rows.length, 4, "머리글과 요약 줄(합계)은 줄이 아니다");
    assert.deepEqual(card.rows[0], ["이마트", "장보기 & 간식", 53000, "식비"]);
    assert.deepEqual(card.rows[1], ["카페", "커피값", "₩4,500", "식비"], "읽는 법(rPh)은 글에 넣지 않는다");
    assert.deepEqual(card.rows[2], ["환불", null, -3000, null]);
    // 표가 없는 시트는 통째로 표 하나: 날짜 모양의 숫자는 날짜로 읽는다
    assert.equal(income.name, "");
    assert.deepEqual(income.headers, ["날짜", "내용", "금액", "유형"]);
    assert.deepEqual(income.rows[0], [{ date: "2026-11-01" }, "월급", 3000000, "급여"]);
    assert.deepEqual(income.rows[1]?.[0], { date: "2026-12-01" });
  }
  assert.throws(() => readXlsx(Buffer.from("그냥 글입니다. Excel 파일이 아닙니다 ........")), XlsxError);
  assert.throws(() => readXlsx(zip({ "hello.txt": "zip 이지만 Excel 은 아니다" })), XlsxError);
});

test("머리글 잇기: '분류'를 '유형'보다 먼저 분류로 본다", () => {
  assert.deepEqual(mapHeaders(["사용내역", "설명", "금액", "유형"]), {
    name: 0,
    memo: 1,
    amount: 2,
    category: 3,
  });
  assert.deepEqual(mapHeaders(["분류", "설명", "금액", "유형"]), { category: 0, memo: 1, amount: 2 });
  assert.deepEqual(mapHeaders(["일", "이 름", "결제 수단", "사용 금액(원)", "고정비", "구분"]), {
    date: 0,
    name: 1,
    method: 2,
    amount: 3,
    fixed: 4,
    kind: 5,
  });
});

test("머리글만으로 알 수 없는 것은 칸의 값으로 바로잡는다 (개요 표)", () => {
  // "분류"에 수입·지출만 있으면 구분이고, "유형"에 확정·미확정이 대부분이면 분류가 아니다.
  // 이름으로 볼 열이 없으면 설명을 이름으로 쓴다
  const overview = toImportTable(
    {
      sheet: "11월",
      name: "아빠_개요_131",
      headers: ["분류", "설명", "금액", "유형"],
      rows: [
        ["수입", "급여", 3000000, "확정"],
        ["지출", "관리비", 250000, "확정"],
        ["지출", "보험", 120000, "미확정"],
        [null, null, null, null],
      ],
    },
    "2026-11",
  )!;
  assert.equal(overview.name, "아빠 개요");
  assert.deepEqual(overview.columns, ["date", "name", "kind", "category", "amount", "fixed"]);
  assert.deepEqual(
    overview.rows.map((r) => [r.kind, r.name, r.memo, r.category, r.amount]),
    [
      ["income", "급여", "", "", 3000000],
      ["expense", "관리비", "", "", 250000],
      ["expense", "보험", "", "", 120000],
    ],
  );
  // 같은 머리글이라도 "유형"에 분류다운 값이 있으면 분류로 둔다
  const card = toImportTable(
    {
      sheet: "11월",
      name: "카드",
      headers: ["분류", "설명", "금액", "유형"],
      rows: [["지출", "마트", 1000, "생활비"]],
    },
    "2026-11",
  )!;
  assert.deepEqual([card.rows[0]!.kind, card.rows[0]!.category], ["expense", "생활비"]);
  // 통계 시트처럼 금액 열이 없는 것을 통째로 읽은 것은 가계부로 보지 않는다
  assert.equal(
    toImportTable({ sheet: "통계", name: "", headers: ["추이", "1107538"], rows: [["a", 1]] }, "2026-11"),
    null,
  );
});

test("Excel 에서 가져오기: 표의 목록을 보여 주고, 고른 표를 그 달에 만든다", async () => {
  // 11월을 처음 열면 지난달(10월)의 표가 복제된다: 그 수를 세어 두고, 가져온 표는 그 뒤에 붙는 것을 본다
  const had = (await month(dad, "2026-11")).tables.length;
  const sent = await t.app.inject({
    method: "POST",
    url: "/api/ledger/import/file?ym=2026-11",
    headers: { cookie: dad, "content-type": "application/octet-stream" },
    payload: sampleXlsx(),
  });
  assert.equal(sent.statusCode, 200);
  const preview = sent.json<LedgerImportPreview>();
  assert.equal(preview.tables.length, 2);
  const [card, income] = preview.tables as [
    LedgerImportPreview["tables"][number],
    LedgerImportPreview["tables"][number],
  ];
  assert.equal(card.name, "아빠 삼성카드", "밑줄은 빈칸으로, 끝의 숫자는 뗀다");
  assert.equal(card.sheet, "11월");
  assert.equal(card.defaultKind, "expense");
  // 기본 열에 Excel 에 있던 열을 더한다. 음수 금액이 있어 구분 열도 둔다
  assert.deepEqual(card.columns, ["date", "name", "memo", "kind", "category", "amount", "fixed"]);
  assert.equal(card.rows.length, 3, "분류만 적힌 빈 줄은 가져오지 않는다");
  assert.deepEqual(card.rows[1], {
    date: null,
    name: "카페",
    memo: "커피값",
    kind: null,
    category: "식비",
    method: "",
    amount: 4500,
    fixed: false,
  });
  assert.deepEqual(
    [card.rows[2]!.kind, card.rows[2]!.amount],
    ["income", 3000],
    "지출 표의 음수는 수입으로 적는다",
  );
  assert.equal(income.name, "수입");
  assert.equal(income.defaultKind, "income");
  assert.deepEqual(
    income.rows.map((r) => r.date),
    ["2026-11-01", null],
    "그 달 밖의 날짜는 비운다",
  );

  // 읽기만 해서는 아무것도 생기지 않는다
  assert.equal((await month(dad, "2026-11")).tables.length, had);

  const body = {
    yearMonth: "2026-11",
    tables: preview.tables.map(({ name, columns, defaultKind, rows }) => ({
      name,
      columns,
      defaultKind,
      // 없는 분류를 하나 섞는다
      rows: rows.map((r) => (r.name === "환불" ? { ...r, category: "환불·취소" } : r)),
    })),
  };
  // 없는 분류를 만들지 않으면 그 칸을 비운다
  const plain = await call<LedgerImportResult>(dad, "POST", "/api/ledger/import", {
    ...body,
    createCategories: false,
    tables: [body.tables[0]],
  });
  assert.equal(plain.status, 200);
  assert.deepEqual([plain.body.tables, plain.body.rows, plain.body.categories], [1, 3, 0]);
  const first = plain.body.month.tables[had]!;
  assert.equal(first.visibility, "private", "가져온 표는 비공개로 만든다");
  assert.deepEqual(
    first.rows.map((r) => [r.name, r.amount, r.kind, r.categoryId]),
    [
      ["이마트", 53000, null, cat("식비").id],
      ["카페", 4500, null, cat("식비").id],
      ["환불", 3000, "income", null],
    ],
  );

  const made = await call<LedgerImportResult>(dad, "POST", "/api/ledger/import", body);
  assert.deepEqual([made.body.tables, made.body.rows, made.body.categories], [2, 5, 1]);
  await loadCategories();
  assert.equal(cat("환불·취소").kind, "income", "새 분류는 그 줄의 종류로 만든다");
  const tables = made.body.month.tables.slice(had);
  assert.equal(tables.length, 3);
  assert.equal(tables[1]!.rows[2]!.categoryId, cat("환불·취소").id);
  assert.equal(tables[2]!.rows[0]!.categoryId, cat("급여").id);
  assert.equal(tables[2]!.rows[0]!.date, "2026-11-01");

  // 남은 볼 수 없고, 잘못된 것은 받지 않는다
  assert.ok(!(await month(mom, "2026-11")).tables.some((x) => x.name === "아빠 삼성카드"));
  assert.equal((await call(dad, "POST", "/api/ledger/import", { ...body, tables: [] })).status, 400);
  assert.equal((await call("", "POST", "/api/ledger/import", body)).status, 401);
  const notExcel = await t.app.inject({
    method: "POST",
    url: "/api/ledger/import/file?ym=2026-11",
    headers: { cookie: dad, "content-type": "application/octet-stream" },
    payload: Buffer.alloc(500, 1),
  });
  assert.equal(notExcel.statusCode, 400);
  assert.match(notExcel.json<{ error: string }>().error, /Excel 파일/);
});

test("링크에서 가져오기: OneDrive 의 공유 링크만 받고, 파일은 Microsoft 의 주소에서만 받는다", async () => {
  const link = "https://1drv.ms/x/c/0123456789abcdef/ExampleShareToken";
  let urls: string[] = [];
  let downloadUrl = "https://my.microsoftpersonalcontent.com/personal/x/_layouts/15/download.aspx?share=abc";
  let itemStatus = 200;
  setLinkFetch(async (input, init) => {
    const url = String(input);
    urls.push(url);
    if (url.includes("/token")) return Response.json({ authScheme: "badger", token: "test-token" });
    if (url.includes("/shares/")) {
      assert.equal(new Headers(init?.headers).get("authorization"), "Badger test-token");
      // 구성원이 준 주소는 그대로 열지 않고, 공유를 가리키는 이름으로만 쓴다
      assert.ok(url.includes("u!" + Buffer.from(link).toString("base64url")));
      if (itemStatus !== 200) return new Response("{}", { status: itemStatus });
      return Response.json({ name: "가계부.xlsx", size: 1234, "@content.downloadUrl": downloadUrl });
    }
    return new Response(new Uint8Array(sampleXlsx()), { status: 200 });
  });
  const ask = (url: string) =>
    call<LedgerImportPreview & { error?: string }>(dad, "POST", "/api/ledger/import/link", {
      yearMonth: "2026-11",
      url,
    });

  const ok = await ask(link);
  assert.equal(ok.status, 200);
  assert.equal(ok.body.tables.length, 2);
  assert.equal(urls.length, 3);
  assert.equal(urls[2], downloadUrl);

  // 다른 곳의 주소는 어디에도 요청하지 않고 거절한다 (집 안의 기기로 요청을 보내게 만들 수 없다)
  for (const bad of [
    "https://example.com/a.xlsx",
    "http://1drv.ms/x/c/abc/def",
    "https://192.168.1.1/admin.xlsx",
    "https://1drv.ms.evil.example/x/c/abc",
  ]) {
    urls = [];
    const res = await ask(bad);
    assert.equal(res.status, 502);
    assert.equal(urls.length, 0, bad);
  }

  // OneDrive 가 Microsoft 밖의 주소를 알려 주면 받지 않는다
  urls = [];
  downloadUrl = "http://192.168.1.1/secret";
  assert.equal((await ask(link)).status, 502);
  assert.ok(!urls.includes(downloadUrl));

  // 로그인해야 열리는 링크
  itemStatus = 403;
  const locked = await ask(link);
  assert.equal(locked.status, 502);
  assert.match(locked.body.error ?? "", /로그인/);
});

test("AI 의 분류 자동 채우기: 비어 있는 분류만, 목록에 있고 그 줄의 종류에 맞는 것만 (구분은 건드리지 않는다)", async () => {
  const mixed = await makeTable(dad, "2026-07", "섞어 적기", ["name", "memo", "kind", "category", "amount"]);
  const spend = await makeTable(dad, "2026-07", "지출만", ["name", "category", "amount"]);
  const rows = {
    mart: await addRow(dad, mixed, { name: "홈플러스", memo: "장보기", amount: 30000 }),
    pay: await addRow(dad, mixed, { name: "11월 급여", kind: "income", amount: 3000000 }),
    // 구분을 고르지 않은 줄 (표의 기본 구분인 지출로 본다)
    guess: await addRow(dad, mixed, { name: "보너스" }),
    kept: await addRow(dad, mixed, { name: "버스", kind: "expense", categoryId: cat("교통·차량").id }),
    halfway: await addRow(dad, mixed, { name: "병원", kind: "expense", amount: 9000 }),
    blank: await addRow(dad, mixed, { amount: 100 }),
    // 구분은 비어 있고 분류는 골라 둔 줄: 채울 것이 없다
    noKind: await addRow(dad, mixed, { name: "택시", categoryId: cat("교통·차량").id }),
    odd: await addRow(dad, spend, { name: "알 수 없는 것", amount: 1 }),
    wrongKind: await addRow(dad, spend, { name: "이자", amount: 2 }),
  };

  // AI 가 꺼져 있으면 이유를 알려 준다
  const off = await call<{ error: string }>(dad, "POST", "/api/ledger/months/2026-07/ai/classify");
  assert.equal(off.status, 503);

  let seen = { system: "", prompt: "" };
  setFake(async (req) => {
    seen = req;
    const line = (name: string) => Number(new RegExp(`^(\\d+) \\|[^\\n]*이름: ${name}`, "m").exec(req.prompt)?.[1]);
    return {
      rows: [
        { n: line("홈플러스"), kind: "expense", category: "식비" },
        { n: line("11월 급여"), kind: "income", category: "급여" },
        // 구분을 고르지 않은 줄에 수입이라고 답해도 구분을 바꾸지 않는다 (지출인 줄에 수입 분류는 잇지 않는다)
        { n: line("보너스"), kind: "income", category: "부수입" },
        // 구분이 이미 지출인 줄에 수입이라고 답해도 따르지 않는다
        { n: line("병원"), kind: "income", category: "의료·건강" },
        { n: line("알 수 없는 것"), kind: "expense", category: "" },
        // 지출만 적는 표의 줄에 수입 분류를 답하면 잇지 않는다
        { n: line("이자"), kind: "income", category: "부수입" },
        // 없는 번호와 없는 분류
        { n: 99, kind: "expense", category: "식비" },
      ],
    };
  });
  const res = await call<LedgerClassifyResult>(dad, "POST", "/api/ledger/months/2026-07/ai/classify");
  assert.equal(res.status, 200);
  assert.equal(res.body.candidates, 6, "분류를 고른 줄과 이름·내용이 없는 줄은 묻지 않는다");
  assert.equal(res.body.filled, 3);
  assert.equal(res.body.left, 0);
  assert.ok(!seen.prompt.includes("이름: 버스"));
  assert.ok(!seen.prompt.includes("이름: 택시"));
  assert.match(seen.prompt, /지출 분류: .*식비/);
  assert.match(seen.prompt, /전에 분류한 예:[\s\S]*이마트 → 지출 \/ 식비/);
  assert.match(seen.prompt, /이름: 병원 \| 내용: - \| 금액: 9000 \| 구분: 지출/);
  // 구분을 고르지 않은 줄은 표의 기본 구분(지출)으로 묻는다: 구분을 정하게 하지 않는다
  assert.match(seen.prompt, /이름: 홈플러스 \| 내용: 장보기 \| 금액: 30000 \| 구분: 지출/);
  assert.ok(!seen.prompt.includes("정해야 함"));

  const after = res.body.month.tables.flatMap((x) => x.rows);
  const of = (id: string) => after.find((r) => r.id === id)!;
  // 분류만 채워지고 구분은 비어 있는 그대로다
  assert.deepEqual([of(rows.mart.id).kind, of(rows.mart.id).categoryId], [null, cat("식비").id]);
  assert.deepEqual([of(rows.pay.id).kind, of(rows.pay.id).categoryId], ["income", cat("급여").id]);
  assert.deepEqual([of(rows.guess.id).kind, of(rows.guess.id).categoryId], [null, null]);
  assert.deepEqual([of(rows.noKind.id).kind, of(rows.noKind.id).categoryId], [null, cat("교통·차량").id]);
  assert.deepEqual([of(rows.halfway.id).kind, of(rows.halfway.id).categoryId], ["expense", cat("의료·건강").id]);
  assert.equal(of(rows.kept.id).categoryId, cat("교통·차량").id);
  assert.equal(of(rows.odd.id).categoryId, null);
  assert.equal(of(rows.wrongKind.id).categoryId, null);
  assert.equal(of(rows.blank.id).kind, null);
});

test("AI 의 가계부 조언: 내 가계부의 요약만 보내고, 적은 것이 없으면 묻지 않는다", async () => {
  const hers = await makeTable(mom, "2026-07", "엄마의 비밀", ["name", "amount"], { visibility: "family" });
  await addRow(mom, hers, { name: "엄마만 아는 지출", amount: 777777 });
  let asked = 0;
  let seen = { system: "", prompt: "" };
  setFake(async (req) => {
    asked++;
    seen = req;
    return {
      summary: " 식비가 가장 많습니다. ",
      findings: [{ title: "식비", detail: "30,000원을 썼습니다." }, { title: "", detail: "" }],
      tips: [{ title: "예산", detail: "식비 예산을 정해 보세요." }],
    };
  });
  // 금액을 적은 줄이 없는 달
  const none = await call<{ error: string }>(dad, "POST", "/api/ledger/months/2026-03/ai/advice");
  assert.equal(none.status, 409);
  assert.equal(asked, 0);

  const res = await call<LedgerAdvice>(dad, "POST", "/api/ledger/months/2026-07/ai/advice");
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, {
    summary: "식비가 가장 많습니다.",
    findings: [{ title: "식비", detail: "30,000원을 썼습니다." }],
    tips: [{ title: "예산", detail: "식비 예산을 정해 보세요." }],
  });
  assert.match(seen.prompt, /달: 2026-07/);
  assert.match(seen.prompt, /수입 3,000,000원, 지출 39,103원/);
  assert.match(seen.prompt, /- 식비: 30,000원 \(77%, 1건\)/);
  assert.match(seen.prompt, /홈플러스 \/ 장보기 \[식비\]: 30,000원/);
  assert.ok(!seen.prompt.includes("엄마만 아는 지출"), "남의 표는 공개한 것이라도 보내지 않는다");
  assert.match(seen.system, /금융 상품을 권하거나/);
  assert.equal((await call("", "POST", "/api/ledger/months/2026-07/ai/advice")).status, 401);
});

// ---------------------------------------------------------------------------------------------
// 표에 가져오기 (Excel · CSV · 이미지 → 이미 있는 표의 줄)
// ---------------------------------------------------------------------------------------------

/** 파일을 올려 미리 보기를 받는다 */
async function fillFile(who: string, table: LedgerTable, type: string, file: Buffer, source?: number) {
  const res = await t.app.inject({
    method: "POST",
    url: `/api/ledger/tables/${table.id}/fill/file?type=${type}${source === undefined ? "" : `&source=${source}`}`,
    headers: { ...(who ? { cookie: who } : {}), "content-type": "application/octet-stream" },
    payload: file,
  });
  return { status: res.statusCode, body: res.json<LedgerFillPreview & { error?: string }>() };
}
const csv = (lines: string[]) => Buffer.from(lines.join("\r\n"), "utf8");
type FakeReq = { system: string; prompt: string; images?: { mediaType: string; data: string }[] };
const fake = (fn: ((req: FakeReq) => Promise<unknown>) | null) => setFake(fn as Parameters<typeof setFake>[0]);

test("CSV 읽기: 따옴표로 싼 칸, 칸을 가르는 글자, EUC-KR", () => {
  assert.deepEqual(parseCsv(csv(["a,b,c", '1,"장보기, 간식","따옴표 "" 하나"', "", '2,"두\n줄",3'])), [
    ["a", "b", "c"],
    ["1", "장보기, 간식", '따옴표 " 하나'],
    ["2", "두\n줄", "3"],
  ]);
  assert.deepEqual(parseCsv(Buffer.from("﻿날짜;금액\n1;2\n", "utf8")), [
    ["날짜", "금액"],
    ["1", "2"],
  ]);
  assert.deepEqual(parseCsv(Buffer.from("a\tb\n1\t2", "utf8")), [
    ["a", "b"],
    ["1", "2"],
  ]);
  // 은행·카드사의 파일은 대개 EUC-KR 이다: "날짜,금액"
  const euckr = Buffer.from([0xb3, 0xaf, 0xc2, 0xa5, 0x2c, 0xb1, 0xdd, 0xbe, 0xd7, 0x0a, 0x31, 0x2c, 0x32]);
  assert.deepEqual(parseCsv(euckr), [
    ["날짜", "금액"],
    ["1", "2"],
  ]);
  assert.throws(() => parseCsv(Buffer.from("\n\n")), XlsxError);
});

test("날짜 읽기: 표의 달 안이면 날짜, 다른 달이 분명하면 뺄 줄", () => {
  const at = (v: Parameters<typeof readDate>[0]) => readDate(v, "2026-03");
  assert.deepEqual(at("2026-03-05"), { date: "2026-03-05", other: false });
  assert.deepEqual(at("2026.03.07 12:30:01"), { date: "2026-03-07", other: false });
  assert.deepEqual(at("20260309"), { date: "2026-03-09", other: false });
  assert.deepEqual(at("26/03/11"), { date: "2026-03-11", other: false });
  assert.deepEqual(at("3/9"), { date: "2026-03-09", other: false });
  assert.deepEqual(at("3월 9일"), { date: "2026-03-09", other: false });
  assert.deepEqual(at("15일"), { date: "2026-03-15", other: false });
  assert.deepEqual(at(15), { date: "2026-03-15", other: false });
  assert.deepEqual(at({ date: "2026-03-31" }), { date: "2026-03-31", other: false });
  assert.deepEqual(at("2026-02-28"), { date: null, other: true });
  assert.deepEqual(at("2/28"), { date: null, other: true });
  assert.deepEqual(at({ date: "2025-03-05" }), { date: null, other: true });
  // 읽지 못한 것은 날짜 없이 가져온다
  assert.deepEqual(at("어제"), { date: null, other: false });
  assert.deepEqual(at("2026-03-45"), { date: null, other: false });
  assert.deepEqual(at(null), { date: null, other: false });
});

test("표에 가져오기 (CSV, AI 없이): 머리글의 이름으로 맞추고, 가려 둔 열의 값도 넣는다", async () => {
  fake(null);
  // 사용내역과 금액만 보이는 표: 날짜·설명·결제수단 열은 가려져 있다
  const table = await makeTable(dad, "2026-03", "카드", ["name", "amount"]);
  const file = csv([
    "카드 이용 내역,,,,",
    "이용일,가맹점,메모,이용금액,결제수단",
    '2026-03-05,한살림 매장,"장보기, 간식",53000,삼성카드',
    "2026.03.07 12:30,스타벅스,,4500,삼성카드",
    "2026-02-28,지난달 것,,1000,삼성카드",
    "3/9,취소 환급,,-3000,",
    ",,,,",
    "합계,,,55500,",
  ]);
  const preview = await fillFile(dad, table, "csv", file);
  assert.equal(preview.status, 200);
  assert.equal(preview.body.ai, false);
  assert.equal(preview.body.source, 0);
  assert.deepEqual(preview.body.rows, [
    {
      date: "2026-03-05",
      name: "한살림 매장",
      memo: "장보기, 간식",
      kind: null,
      category: "",
      method: "삼성카드",
      amount: 53000,
      fixed: false,
    },
    {
      date: "2026-03-07",
      name: "스타벅스",
      memo: "",
      kind: null,
      category: "",
      method: "삼성카드",
      amount: 4500,
      fixed: false,
    },
    // 음수 금액(환불)은 반대 종류로 적는다
    { date: "2026-03-09", name: "취소 환급", memo: "", kind: "income", category: "", method: "", amount: 3000, fixed: false },
  ]);
  const notes = preview.body.notes.join("\n");
  assert.match(notes, /AI 가 꺼져 있어/);
  assert.match(notes, /3월이 아닌 줄 1개는 뺐습니다/);
  assert.match(notes, /수입으로 읽은 줄이 1개/, "구분 열이 꺼진 표에서는 합계에 어떻게 들어가는지 알린다");

  // 넣는다: 표의 아래에 붙고, 가려 둔 열(날짜·설명·결제수단·구분)의 값도 저장된다
  await addRow(dad, table, { name: "먼저 적은 줄", amount: 1 });
  const done = await call<LedgerFillResult>(dad, "POST", `/api/ledger/tables/${table.id}/fill`, {
    rows: preview.body.rows,
  });
  assert.equal(done.status, 200);
  assert.equal(done.body.rows, 3);
  const saved = done.body.month.tables.find((x) => x.id === table.id)!;
  assert.deepEqual(saved.columns, ["name", "amount"], "표의 열은 그대로다");
  assert.deepEqual(
    saved.rows.map((r) => r.name),
    ["먼저 적은 줄", "한살림 매장", "스타벅스", "취소 환급"],
  );
  assert.deepEqual(
    [saved.rows[1]!.date, saved.rows[1]!.memo, saved.rows[1]!.method],
    ["2026-03-05", "장보기, 간식", "삼성카드"],
  );
  assert.equal(saved.rows[3]!.kind, "income");
  // 열을 켜면 그 값이 보인다 (합계도 구분을 따른다)
  const shown = await call<LedgerTable>(dad, "PATCH", `/api/ledger/tables/${table.id}`, {
    columns: ["date", "name", "memo", "kind", "method", "amount"],
  });
  assert.equal(shown.status, 200);
  assert.equal(shown.body.rows[1]!.memo, "장보기, 간식");

  // 남의 표, 로그인하지 않은 요청
  assert.equal((await fillFile(mom, table, "csv", file)).status, 404);
  assert.equal(
    (await call(mom, "POST", `/api/ledger/tables/${table.id}/fill`, { rows: preview.body.rows })).status,
    404,
  );
  assert.equal((await fillFile("", table, "csv", file)).status, 401);
  assert.equal((await fillFile(dad, table, "pdf", file)).status, 400);
});

test("표에 가져오기 (CSV, AI): AI 가 머리글과 열을 정하고, 비어 있는 분류를 채운다", async () => {
  const table = await makeTable(dad, "2026-04", "통장", ["date", "name", "kind", "category", "amount"]);
  const file = csv([
    "거래내역조회",
    "조회기간,2026-04-01~2026-04-30",
    "거래일시,적요,기재내용,찾으신금액,맡기신금액,잔액",
    "2026.04.02 09:10,체크카드,김밥천국,7000,0,993000",
    "2026.04.10 00:00,급여,(주)회사,0,3000000,3993000",
  ]);
  const asked: FakeReq[] = [];
  fake(async (req) => {
    asked.push(req);
    if (req.system.includes("어느 줄이 머리글"))
      return {
        headerRow: 2,
        columns: { date: 0, name: 2, memo: 1, kind: null, category: null, method: null, amount: null, fixed: null },
        deposit: 4,
        withdraw: 3,
      };
    // 구분과 분류 채우기: 둘째 줄에는 목록에 없는 분류를 지어낸다 (받지 않아야 한다)
    return {
      rows: [
        { n: 1, kind: "expense", category: "식비" },
        { n: 2, kind: "income", category: "외계 수입" },
      ],
    };
  });
  const preview = await fillFile(dad, table, "csv", file);
  assert.equal(preview.status, 200);
  assert.equal(preview.body.ai, true);
  assert.equal(asked.length, 2, "열 맞추기에 한 번, 분류 채우기에 한 번 묻는다");
  assert.match(asked[0]!.prompt, /가계부의 표: 통장/);
  assert.match(asked[0]!.prompt, /2: 거래일시 \| 적요 \| 기재내용 \| 찾으신금액 \| 맡기신금액 \| 잔액/);
  assert.ok(!asked[0]!.prompt.includes("3993000") || asked[0]!.prompt.includes("4: "), "앞부분의 줄만 보낸다");
  assert.match(asked[1]!.prompt, /이름: 김밥천국 \| 내용: 체크카드 \| 금액: 7000 \| 구분: 지출/);
  assert.deepEqual(preview.body.rows, [
    {
      date: "2026-04-02",
      name: "김밥천국",
      memo: "체크카드",
      kind: "expense",
      category: "식비",
      method: "",
      amount: 7000,
      fixed: false,
    },
    {
      date: "2026-04-10",
      name: "(주)회사",
      memo: "급여",
      kind: "income",
      category: "",
      method: "",
      amount: 3000000,
      fixed: false,
    },
  ]);

  // AI 가 쓸 수 없는 답을 하면(열을 하나도 잇지 못함) 머리글의 이름으로 맞춘다
  fake(async (req) =>
    req.system.includes("어느 줄이 머리글")
      ? {
          headerRow: 99,
          columns: { date: null, name: null, memo: null, kind: null, category: null, method: null, amount: null, fixed: null },
          deposit: null,
          withdraw: null,
        }
      : { rows: [] },
  );
  const byRule = await fillFile(dad, table, "csv", file);
  assert.equal(byRule.status, 200);
  assert.match(byRule.body.notes.join("\n"), /머리글의 이름으로 열을 맞췄습니다/);
  assert.deepEqual(
    byRule.body.rows.map((r) => [r.date, r.name, r.kind, r.amount]),
    [
      ["2026-04-02", "체크카드", "expense", 7000],
      ["2026-04-10", "급여", "income", 3000000],
    ],
    "들어온 돈과 나간 돈의 열을 이름으로 찾는다",
  );

  // 전에 같은 이름으로 고른 분류가 있으면 AI 에게 묻지 않고 그것을 따른다
  await addRow(dad, table, { name: "김밥천국", kind: "expense", categoryId: cat("식비").id, amount: 1 });
  let classified = 0;
  fake(async (req) => {
    if (req.system.includes("어느 줄이 머리글"))
      return {
        headerRow: 2,
        columns: { date: 0, name: 2, memo: null, kind: null, category: null, method: null, amount: null, fixed: null },
        deposit: 4,
        withdraw: 3,
      };
    classified++;
    assert.ok(!req.prompt.includes("이름: 김밥천국 |"), "이미 채운 줄은 묻지 않는다");
    return { rows: [] };
  });
  const again = await fillFile(dad, table, "csv", file);
  assert.equal(again.body.rows[0]!.category, "식비");
  assert.equal(classified, 1);

  // 자료의 분류가 가계부에 없는 이름이면(카드사의 업종) AI 가 그것을 참고해 가계부의 분류에서 고른다.
  // 고르지 못한 줄에는 자료의 이름이 남는다 (넣을 때 새 분류로 만들지 고른다)
  const card = csv([
    "이용일,가맹점,업종,이용금액",
    "2026-04-03,처음 가 본 곳,대형마트,10000",
    "2026-04-04,또 다른 곳,문구점,2000",
    "2026-04-05,늘 가던 곳,식비,3000",
  ]);
  let hinted = "";
  fake(async (req) => {
    if (req.system.includes("어느 줄이 머리글"))
      return {
        headerRow: 0,
        columns: { date: 0, name: 1, memo: null, kind: null, category: 2, method: null, amount: 3, fixed: null },
        deposit: null,
        withdraw: null,
      };
    hinted = req.prompt;
    return {
      rows: [
        { n: 1, kind: "expense", category: "식비" },
        { n: 2, kind: "expense", category: "" },
      ],
    };
  });
  const byHint = await fillFile(dad, table, "csv", card);
  assert.match(hinted, /이름: 처음 가 본 곳 \| 내용: 대형마트 \|/);
  assert.ok(!hinted.includes("늘 가던 곳"), "가계부에 있는 분류가 적힌 줄은 묻지 않는다");
  assert.deepEqual(
    byHint.body.rows.map((r) => r.category),
    ["식비", "문구점", "식비"],
  );
  fake(null);
});

test("표에 가져오기 (Excel): 표가 여럿이면 목록을 주고, 고른 것을 읽는다", async () => {
  fake(null);
  const table = await makeTable(dad, "2026-11", "받은 돈", ["date", "name", "category", "amount"], {
    defaultKind: "income",
  });
  const list = await fillFile(dad, table, "xlsx", sampleXlsx());
  assert.equal(list.status, 200);
  assert.equal(list.body.source, null);
  assert.deepEqual(list.body.rows, []);
  assert.deepEqual(
    list.body.sources.map((x) => [x.index, x.sheet, x.name, x.rows]),
    [
      [0, "11월", "아빠 삼성카드", 4],
      [1, "수입", "", 2],
    ],
  );
  assert.deepEqual(list.body.sources[0]!.headers, ["사용내역", "설명", "금액", "유형"]);

  // 표가 없는 시트: 머리글을 찾아 읽는다. 12월의 줄은 뺀다
  const income = await fillFile(dad, table, "xlsx", sampleXlsx(), 1);
  assert.equal(income.status, 200);
  assert.equal(income.body.source, 1);
  assert.deepEqual(income.body.rows, [
    {
      date: "2026-11-01",
      name: "월급",
      memo: "",
      kind: null,
      category: "급여",
      method: "",
      amount: 3000000,
      fixed: false,
    },
  ]);
  assert.match(income.body.notes.join("\n"), /11월이 아닌 줄 1개는 뺐습니다/);

  // Excel 의 표: 요약 줄은 읽지 않는다
  const card = await fillFile(dad, table, "xlsx", sampleXlsx(), 0);
  assert.deepEqual(
    card.body.rows.map((r) => [r.name, r.memo, r.kind, r.category, r.amount]),
    [
      ["이마트", "장보기 & 간식", null, "식비", 53000],
      ["카페", "커피값", null, "식비", 4500],
      // 수입 표의 음수는 지출로 적는다
      ["환불", "", "expense", "", 3000],
    ],
  );
  assert.equal((await fillFile(dad, table, "xlsx", sampleXlsx(), 9)).status, 400);
  assert.equal((await fillFile(dad, table, "xlsx", Buffer.from("엑셀이 아닌 글")))?.status, 400);
});

test("표에 가져오기 (이미지): AI 가 읽은 항목을 확인해 줄로 만든다", async () => {
  const table = await makeTable(dad, "2026-05", "카드 내역", ["date", "name", "category", "amount"]);
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 1)]).toString("base64");
  const images = (list: string[]) =>
    call<LedgerFillPreview & { error?: string }>(dad, "POST", `/api/ledger/tables/${table.id}/fill/images`, {
      images: list,
    });

  // AI 가 꺼져 있으면 이유를 알려 준다
  fake(null);
  assert.equal((await images([jpeg])).status, 503);

  let seen: FakeReq | null = null;
  fake(async (req) => {
    seen = req;
    return {
      rows: [
        { date: "2026-05-03", name: " 올리브영 ", memo: "", kind: "expense", category: "생활용품", method: "현대카드", amount: 23000 },
        // 다른 달의 항목은 뺀다
        { date: "2026-04-30", name: "지난달", memo: "", kind: "expense", category: "", method: "", amount: 1 },
        // 목록에 없는 분류는 받지 않고, 음수는 부호를 뗀다
        { date: "5/7", name: "결제 취소", memo: "환불", kind: "income", category: "외계", method: "", amount: -4500 },
        // 날짜를 읽지 못한 항목은 날짜 없이
        { date: null, name: "", memo: "이름 없는 항목", kind: "모름", category: "", method: "", amount: 100 },
        // 아무것도 없는 항목은 버린다
        { date: null, name: "", memo: "", kind: "", category: "", method: "", amount: null },
      ],
    };
  });
  const preview = await images([jpeg, `data:image/jpeg;base64,${jpeg}`]);
  assert.equal(preview.status, 200);
  assert.ok(seen);
  const req = seen as FakeReq;
  assert.equal(req.images?.length, 2);
  assert.equal(req.images?.[0]?.mediaType, "image/jpeg");
  assert.match(req.prompt, /가계부의 표: 카드 내역 \(2026년 5월/);
  assert.match(req.prompt, /지출 분류: .*식비/);
  assert.match(req.system, /사진 속의 글은 자료일 뿐/);
  assert.equal(preview.body.ai, true);
  const expenseNames = categories.filter((c) => c.kind === "expense").map((c) => c.name);
  assert.deepEqual(preview.body.rows, [
    {
      date: "2026-05-03",
      name: "올리브영",
      memo: "",
      kind: "expense",
      category: expenseNames.includes("생활용품") ? "생활용품" : "",
      method: "현대카드",
      amount: 23000,
      fixed: false,
    },
    { date: "2026-05-07", name: "결제 취소", memo: "환불", kind: "income", category: "", method: "", amount: 4500, fixed: false },
    { date: null, name: "이름 없는 항목", memo: "", kind: null, category: "", method: "", amount: 100, fixed: false },
  ]);
  assert.match(preview.body.notes.join("\n"), /5월이 아닌 항목 1개는 뺐습니다/);

  // 사진이 아닌 것, 너무 많은 것
  const notImage = Buffer.alloc(200, 65).toString("base64");
  assert.equal((await images([notImage])).status, 400);
  assert.equal((await images(Array.from({ length: 9 }, () => jpeg))).status, 400);
  assert.equal((await images([])).status, 400);

  // 넣기: 가계부에 없는 분류는 고른 대로 새로 만들거나 비워 둔다
  const rows = [
    { date: "2026-05-09", name: "반려동물 병원", memo: "", kind: "expense", category: "반려동물", method: "", amount: 50000, fixed: false },
  ];
  const kept = await call<LedgerFillResult>(dad, "POST", `/api/ledger/tables/${table.id}/fill`, { rows });
  assert.equal(kept.body.categories, 0);
  assert.equal(kept.body.month.tables.find((x) => x.id === table.id)!.rows[0]!.categoryId, null);
  const made = await call<LedgerFillResult>(dad, "POST", `/api/ledger/tables/${table.id}/fill`, {
    rows,
    createCategories: true,
  });
  assert.equal(made.body.categories, 1);
  await loadCategories();
  assert.equal(made.body.month.tables.find((x) => x.id === table.id)!.rows[1]!.categoryId, cat("반려동물").id);
  assert.equal(
    (await call(dad, "POST", `/api/ledger/tables/${table.id}/fill`, { rows: [] })).status,
    400,
    "넣을 줄이 없으면 받지 않는다",
  );
  fake(null);
});

// ---------------------------------------------------------------------------------------------
// 화면별로 보일 열, 표의 아이콘
// ---------------------------------------------------------------------------------------------

test("화면별 열: 태블릿·PC 와 휴대폰에서 보일 열을 따로 정한다. 표의 열은 둘을 합친 것", async () => {
  // 화면별 열을 주지 않으면 어디서나 표의 열이 보인다
  const plain = await makeTable(dad, "2026-06", "그대로", ["date", "name", "amount"]);
  assert.deepEqual(plain.wideColumns, ["date", "name", "amount"]);
  assert.deepEqual(plain.mobileColumns, ["date", "name", "amount"]);

  const table = await makeTable(dad, "2026-06", "넓게 좁게", ["amount"], {
    wideColumns: ["date", "name", "memo", "kind", "category", "amount"],
    mobileColumns: ["name", "amount", "fixed"],
  });
  assert.deepEqual(table.wideColumns, ["date", "name", "memo", "kind", "category", "amount"]);
  assert.deepEqual(table.mobileColumns, ["name", "amount", "fixed"]);
  assert.deepEqual(
    table.columns,
    ["date", "name", "memo", "kind", "category", "amount", "fixed"],
    "어느 화면에서든 보이는 열이 표의 열이다",
  );
  // 휴대폰에서 가린 열에도 값을 적을 수 있고, 합계는 화면과 상관없이 같다 (구분 열은 태블릿·PC 에만 보인다)
  await addRow(dad, table, { name: "환불", kind: "income", amount: 3000 });
  await addRow(dad, table, { name: "장보기", amount: 10000 });
  const view = await month(dad, "2026-06");
  assert.deepEqual(summarizeLedger(view.tables.filter((x) => x.id === table.id)).totals, {
    income: 3000,
    expense: 10000,
    balance: -7000,
  });

  // 한쪽만 고치면 다른 쪽은 그대로다
  const mobile = await call<LedgerTable>(dad, "PATCH", `/api/ledger/tables/${table.id}`, {
    mobileColumns: ["date", "amount"],
  });
  assert.deepEqual(mobile.body.mobileColumns, ["date", "amount"]);
  assert.deepEqual(mobile.body.wideColumns, ["date", "name", "memo", "kind", "category", "amount"]);
  assert.deepEqual(mobile.body.columns, ["date", "name", "memo", "kind", "category", "amount"], "고정비 열은 이제 어디에도 없다");
  // 표의 열만 주면 어느 화면에서나 그 열이 보인다 (앞서의 방식)
  const reset = await call<LedgerTable>(dad, "PATCH", `/api/ledger/tables/${table.id}`, {
    columns: ["name", "amount"],
  });
  assert.deepEqual(
    [reset.body.columns, reset.body.wideColumns, reset.body.mobileColumns],
    [
      ["name", "amount"],
      ["name", "amount"],
      ["name", "amount"],
    ],
  );
  // 금액은 어느 화면에서도 뺄 수 없다
  assert.equal(
    (await call(dad, "PATCH", `/api/ledger/tables/${table.id}`, { mobileColumns: ["name"] })).status,
    400,
  );

  // 달이 바뀌어 복제된 표도 화면별 열을 따른다
  await call<LedgerTable>(dad, "PATCH", `/api/ledger/tables/${table.id}`, {
    wideColumns: ["date", "name", "amount", "fixed"],
    mobileColumns: ["name", "amount"],
  });
  const next = (await month(dad, "2026-08")).tables.find((x) => x.name === "넓게 좁게");
  // (7월에는 다른 테스트가 만든 표가 있어 6월의 표가 복제되지 않는다: 8월은 7월의 것을 따른다)
  if (next) assert.deepEqual(next.mobileColumns, ["name", "amount"]);
});

test("표의 아이콘: 이름에 든 말로 정하고, AI 가 켜져 있으면 AI 가 고른 이모지를 적는다", async () => {
  const { assignTableIcons } = await import("./icons.js");
  const { ruleIcon, oneEmoji } = await import("./iconRules.js");
  assert.equal(ruleIcon("아빠 삼성카드"), "💳");
  assert.equal(ruleIcon("월급 통장"), "🏦");
  assert.equal(ruleIcon("이름 없는 표"), null);
  assert.equal(oneEmoji(" 🛒 장보기"), "🛒");
  assert.equal(oneEmoji("👨‍👩‍👧 가족"), "👨‍👩‍👧", "여러 부호가 붙은 이모지도 하나로 센다");
  assert.equal(oneEmoji("카드"), null);
  assert.equal(oneEmoji(""), null);

  fake(null);
  const card = await makeTable(dad, "2025-01", "현대카드", ["name", "amount"]);
  const odd = await makeTable(dad, "2025-01", "이것저것", ["name", "amount"]);
  const family = await makeTable(dad, "2025-01", "우리 집", ["name", "amount"], { visibility: "family" });
  assert.equal(card.icon, "💳", "AI 가 꺼져 있으면 이름에 든 말로 정한다");
  assert.equal(odd.icon, null);
  const user = { id: card.ownerId } as Parameters<typeof assignTableIcons>[0];
  assert.equal(await assignTableIcons(user, "2025-01"), 0, "AI 가 꺼져 있으면 묻지 않는다");

  let prompt = "";
  fake(async (req) => {
    prompt = req.prompt;
    return {
      icons: [
        { n: 1, emoji: "💳" },
        { n: 2, emoji: "글자는 받지 않는다" },
        { n: 3, emoji: "🏡 집" },
        { n: 9, emoji: "🚗" },
      ],
    };
  });
  assert.equal(await assignTableIcons(user, "2025-01"), 2);
  assert.match(prompt, /1 \| 현대카드\n2 \| 이것저것\n3 \| 우리 집/);
  const after = await month(dad, "2025-01");
  assert.deepEqual(
    after.tables.map((x) => [x.name, x.icon]),
    [
      ["현대카드", "💳"],
      ["이것저것", null],
      ["우리 집", "🏡"],
    ],
  );
  // 가족이 보는 통합 가계부에도 아이콘이 간다
  const shared = await call<{ tables: LedgerTable[] }>(mom, "GET", "/api/ledger/family/2025-01");
  assert.equal(shared.body.tables.find((x) => x.id === family.id)?.icon, "🏡");
  // 정하지 못한 표는 바로 다시 묻지 않는다 (가계부를 열 때마다 묻지 않게)
  prompt = "";
  assert.equal(await assignTableIcons(user, "2025-01"), 0);
  assert.equal(prompt, "");

  // 이름을 바꾸면 아이콘을 다시 고른다 (그동안은 이름에 든 말로)
  const renamed = await call<LedgerTable>(dad, "PATCH", `/api/ledger/tables/${family.id}`, { name: "여행 경비" });
  assert.equal(renamed.body.icon, "✈️");
  // 아이콘이 없는 표는 둘이다: 앞서 정하지 못한 "이것저것"과 이름을 바꾼 표
  fake(async () => ({
    icons: [
      { n: 1, emoji: "📦" },
      { n: 2, emoji: "🧳" },
    ],
  }));
  const { setTableIconsAutoForTests } = await import("./icons.js");
  setTableIconsAutoForTests(false); // 물어본 기록을 비운다
  assert.equal(await assignTableIcons(user, "2025-01"), 2);
  assert.equal((await month(dad, "2025-01")).tables.find((x) => x.id === family.id)?.icon, "🧳");
  fake(null);
});

// ---------------------------------------------------------------------------------------------
// 열의 순서, 결제수단 프리셋, 통합 가계부의 분류별 추이
// ---------------------------------------------------------------------------------------------

test("열의 순서: 표마다 열을 놓는 순서를 적어 둔다 (빠진 열은 뒤에 붙는다)", async () => {
  const table = await makeTable(dad, "2024-01", "순서", ["date", "name", "amount"]);
  assert.deepEqual(table.columnOrder, ["date", "name", "memo", "kind", "category", "method", "amount", "fixed"]);
  const moved = await call<LedgerTable>(dad, "PATCH", `/api/ledger/tables/${table.id}`, {
    columnOrder: ["amount", "name", "amount", "date"],
  });
  assert.equal(moved.status, 200);
  assert.deepEqual(
    moved.body.columnOrder,
    ["amount", "name", "date", "memo", "kind", "category", "method", "fixed"],
    "겹친 것은 빼고, 빠진 열은 정해진 순서로 뒤에 붙인다",
  );
  // 순서만 바꿔도 보이는 열과 이름은 그대로다
  assert.deepEqual(moved.body.columns, ["date", "name", "amount"]);
  assert.equal(moved.body.name, "순서");
  // 이름만 고쳐도 순서는 남는다
  const renamed = await call<LedgerTable>(dad, "PATCH", `/api/ledger/tables/${table.id}`, { name: "순서 2" });
  assert.deepEqual(renamed.body.columnOrder.slice(0, 3), ["amount", "name", "date"]);
  assert.equal(
    (await call(dad, "PATCH", `/api/ledger/tables/${table.id}`, { columnOrder: ["없는 열"] })).status,
    400,
  );
  assert.equal(
    (await call(mom, "PATCH", `/api/ledger/tables/${table.id}`, { columnOrder: ["amount"] })).status,
    404,
  );
});

test("결제수단 프리셋: 가족이 함께 등록하고, 표의 결제수단 칸에서 고를 값으로 나온다", async () => {
  const list = async (who: string) => (await call<{ id: string; name: string }[]>(who, "GET", "/api/ledger/methods")).body;
  assert.deepEqual(
    (await list(dad)).map((m) => m.name),
    ["현금", "신용카드", "체크카드", "계좌이체"],
    "처음에는 흔히 쓰는 것이 들어 있다",
  );
  const made = await call<{ id: string; name: string }>(mom, "POST", "/api/ledger/methods", { name: " 삼성카드 " });
  assert.equal(made.status, 200);
  assert.equal(made.body.name, "삼성카드");
  assert.equal((await call(dad, "POST", "/api/ledger/methods", { name: "삼성카드" })).status, 409);
  assert.equal((await call(dad, "POST", "/api/ledger/methods", { name: "" })).status, 400);
  assert.equal((await call("", "GET", "/api/ledger/methods")).status, 401);
  assert.deepEqual((await list(dad)).at(-1), made.body, "가족이 등록한 것이 모두에게 보인다");

  // 자동 완성: 프리셋이 앞에, 그 뒤에 내가 적었던 것 (프리셋과 같은 것은 겹치지 않게)
  const table = await makeTable(dad, "2024-02", "결제", ["name", "method", "amount"]);
  await addRow(dad, table, { name: "가", method: "지역화폐" });
  await addRow(dad, table, { name: "나", method: "삼성카드" });
  const auto = (await call<LedgerAutocomplete>(dad, "GET", "/api/ledger/autocomplete")).body;
  assert.deepEqual(auto.method.slice(0, 5), ["현금", "신용카드", "체크카드", "계좌이체", "삼성카드"]);
  assert.ok(auto.method.includes("지역화폐"));
  assert.equal(auto.method.filter((m) => m === "삼성카드").length, 1);

  // 프리셋에서 빼도 적어 둔 줄은 그대로다
  assert.equal((await call(dad, "DELETE", `/api/ledger/methods/${made.body.id}`)).status, 200);
  assert.equal((await call(dad, "DELETE", `/api/ledger/methods/${made.body.id}`)).status, 404);
  assert.ok(!(await list(mom)).some((m) => m.name === "삼성카드"));
  const kept = (await month(dad, "2024-02")).tables.find((x) => x.id === table.id)!;
  assert.equal(kept.rows[1]!.method, "삼성카드");
});

test("통계의 분류별 추이: 고른 기간에 가족이 공개한 표의 지출을 달마다, 분류마다", async () => {
  const trendOf = async (who: string, to: string, from = "2022-04") =>
    call<{ months: string[]; total: number[]; categories: { categoryId: string | null; totals: number[] }[] }>(
      who,
      "GET",
      `/api/ledger/family/trend?from=${from}&to=${to}`,
    );
  const food = cat("식비");
  const open = { visibility: "family" };
  const jan = await makeTable(dad, "2023-01", "공개 1월", ["name", "kind", "category", "amount"], open);
  await addRow(dad, jan, { name: "장보기", categoryId: food.id, amount: 10000 });
  await addRow(dad, jan, { name: "분류 없는 지출", amount: 500 });
  await addRow(dad, jan, { name: "월급", kind: "income", amount: 999999 });
  const mar = await makeTable(mom, "2023-03", "엄마의 공개", ["name", "category", "amount"], open);
  await addRow(mom, mar, { name: "외식", categoryId: food.id, amount: 30000 });
  const hidden = await makeTable(mom, "2023-03", "엄마의 비공개", ["name", "category", "amount"]);
  await addRow(mom, hidden, { name: "비밀", categoryId: food.id, amount: 77777 });

  const res = await trendOf(mom, "2023-03");
  assert.equal(res.status, 200);
  assert.equal(res.body.months.length, 12);
  assert.deepEqual(res.body.months.slice(-3), ["2023-01", "2023-02", "2023-03"]);
  assert.equal(res.body.months[0], "2022-04");
  assert.deepEqual(res.body.total.slice(-3), [10500, 0, 30000], "수입과 비공개 표는 넣지 않는다");
  const byId = new Map(res.body.categories.map((c) => [c.categoryId, c.totals]));
  assert.deepEqual(byId.get(food.id)?.slice(-3), [10000, 0, 30000]);
  assert.deepEqual(byId.get(null)?.slice(-3), [500, 0, 0]);
  assert.equal(res.body.categories.length, 2, "그 기간에 지출이 있는 분류만");
  // 누가 물어도 같은 내용이다. 로그인하지 않으면 볼 수 없다
  assert.deepEqual((await trendOf(dad, "2023-03")).body, res.body);
  assert.equal((await trendOf("", "2023-03")).status, 401);
  assert.equal((await trendOf(dad, "2023-3")).status, 400);
  // 기간은 고르는 대로다: 석 달, 한 달. 시작이 끝보다 뒤이거나 60달을 넘으면 받지 않는다
  const short = await trendOf(dad, "2023-03", "2023-01");
  assert.deepEqual(short.body.months, ["2023-01", "2023-02", "2023-03"]);
  assert.deepEqual(short.body.total, [10500, 0, 30000]);
  assert.deepEqual((await trendOf(dad, "2023-03", "2023-03")).body.total, [30000]);
  assert.equal((await trendOf(dad, "2023-01", "2023-03")).status, 400);
  assert.equal((await trendOf(dad, "2023-03", "2018-04")).body.months.length, 60);
  assert.equal((await trendOf(dad, "2023-03", "2018-03")).status, 400);
  assert.equal((await call(dad, "GET", "/api/ledger/family/trend")).status, 400);
});
