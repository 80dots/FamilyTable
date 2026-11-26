import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import {
  REGIONS,
  assetValueOf,
  parseRoadAddress,
  regionFromAddress,
  type LedgerAsset,
  type LedgerAssetMember,
  type RealEstateDealsView,
  type RealEstateSearch,
  type StockSearchItem,
} from "@famtable/shared";
import { startTestApp, type TestApp } from "../../testing.js";

/**
 * 부동산 · 주식 자산: 국토교통부 실거래가(상세 · 기본)와 Yahoo Finance · 한국거래소 목록(흉내 낸 API)에서 찾고, 값을 정하고, 지분을 나눈다.
 * 밖의 API 는 바꿔 끼운 fetch 가 답한다 (밖에 묻지 않는다)
 */

let t: TestApp;
let dad = "";
let mom = "";
let momId = "";
let dadId = "";
const call: TestApp["call"] = (...args) => t.call(...args);
/** API 에 물은 주소들 */
const asked: URL[] = [];
/** ok: 상세 · 기본 모두 / noDetail: 상세는 활용신청하지 않았다 / badKey: 모두 거절 */
let mode: "ok" | "noDetail" | "badKey" = "ok";
let settle: () => Promise<void> = async () => {};

const REFUSED =
  "<OpenAPI_ServiceResponse><cmmMsgHeader><errMsg>SERVICE ERROR</errMsg><returnAuthMsg>SERVICE_KEY_IS_NOT_REGISTERED_ERROR</returnAuthMsg><returnReasonCode>30</returnReasonCode></cmmMsgHeader></OpenAPI_ServiceResponse>";

function item(f: Record<string, string>) {
  return `<item>${Object.entries(f)
    .map(([k, v]) => `<${k}>${v}</${k}>`)
    .join("")}</item>`;
}

const xml = (items: string[]) =>
  `<?xml version="1.0" encoding="UTF-8"?><response><header><resultCode>000</resultCode><resultMsg>OK</resultMsg></header><body><items>${items.join("")}</items><numOfRows>1000</numOfRows><pageNo>1</pageNo><totalCount>${items.length}</totalCount></body></response>`;

/**
 * 강남구(11680)의 달마다: 래미안 84.97㎡ 한 건(달마다 값이 오른다), 59.99㎡ 한 건, 다른 단지 한 건.
 * 화성시(41590, 옛 코드)에는 동탄의 단지 한 건 (새 코드 41597 은 비어 있다). 상세 자료에는 도로명이 붙는다
 */
function fakeXml(lawd: string, ym: string, detail: boolean): string {
  const year = ym.slice(0, 4);
  const month = String(Number(ym.slice(4)));
  const n = (Number(year) - 2016) * 12 + Number(month);
  const road = (nm: string, main: string): Record<string, string> =>
    detail ? { roadNm: nm, roadNmBonbun: main.padStart(5, "0"), roadNmBubun: "00000" } : {};
  if (lawd === "11680") {
    const base = { sggCd: "11680", umdNm: "대치동", aptNm: "래미안대치팰리스", jibun: "316", dealYear: year, dealMonth: month, buildYear: "2015", cdealType: " ", ...road("삼성로", "212") };
    return xml([
      item({ ...base, excluUseAr: "84.97", dealDay: "10", dealAmount: `${(200000 + n * 1000).toLocaleString("en-US")}`, floor: "12" }),
      item({ ...base, excluUseAr: "59.99", dealDay: "11", dealAmount: "200,000", floor: "3" }),
      item({ ...base, aptNm: "은마", jibun: "316", excluUseAr: "76.79", dealDay: "12", dealAmount: "250,000", floor: "5", ...road("삼성로", "212") }),
      item({ ...base, excluUseAr: "84.97", dealDay: "20", dealAmount: "1", floor: "1", cdealType: "O" }),
    ]);
  }
  if (lawd === "41590")
    return xml([
      item({ sggCd: "41590", umdNm: "오산동", aptNm: "동탄역가짜", jibun: "1", dealYear: year, dealMonth: month, dealDay: "5", excluUseAr: "84.5", dealAmount: "90,000", floor: "7", buildYear: "2018", ...road("동탄대로", "10") }),
    ]);
  return xml([]);
}

/** Yahoo 가 거절하게 한다 (429) */
let yahooDown = false;

/** 흉내 낸 Yahoo Finance (시세 · 찾기 · 환율)와 한국거래소 KIND 의 상장 목록 */
function fakeMarket(url: URL): Response {
  if (url.host === "kind.krx.co.kr") {
    const row = (name: string, market: string, code: string) =>
      `<tr><td>${name}</td><td>\n\t\t${market}\n</td><td style="mso-number-format:'@'">${code}</td><td>업종</td></tr>`;
    const html = `<table><tr><th>회사명</th><th>시장구분</th><th>종목코드</th></tr>${row("삼성전자", "유가", "005930")}${row("삼성전자우", "유가", "005935")}${row("에코프로", "코스닥", "086520")}</table>`;
    return new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } });
  }
  if (yahooDown) return new Response("Too Many Requests", { status: 429 });
  if (url.pathname.startsWith("/v8/finance/chart/")) {
    const symbol = decodeURIComponent(url.pathname.split("/").pop()!);
    const quotes: Record<string, { price: number; currency: string; chg: number; name: string }> = {
      "005930.KS": { price: 173_700, currency: "KRW", chg: 1.757, name: "Samsung Electronics Co., Ltd." },
      "086520.KQ": { price: 98_000, currency: "KRW", chg: -2.1, name: "EcoPro Co., Ltd." },
      "069500.KS": { price: 52_000, currency: "KRW", chg: 0.3, name: "KODEX 200" },
      AAPL: { price: 232.5, currency: "USD", chg: 0.5, name: "Apple Inc." },
      "USDKRW=X": { price: 1400, currency: "KRW", chg: 0, name: "USD/KRW" },
      "BTC-KRW": { price: 81_000_000, currency: "KRW", chg: 2.3, name: "Bitcoin KRW" },
      "BTC-USD": { price: 58_000, currency: "USD", chg: 2.2, name: "Bitcoin USD" },
    };
    const q = quotes[symbol];
    if (!q) return Response.json({ chart: { result: null, error: { code: "Not Found", description: "No data found, symbol may be delisted" } } });
    return Response.json({
      chart: {
        result: [
          {
            meta: {
              currency: q.currency,
              symbol,
              regularMarketPrice: q.price,
              regularMarketChangePercent: q.chg,
              regularMarketTime: 1_795_671_934,
              longName: q.name,
              fullExchangeName: "KSE",
            },
          },
        ],
        error: null,
      },
    });
  }
  if (url.pathname === "/v1/finance/search") {
    const q = url.searchParams.get("q") ?? "";
    if (/[가-힣]/.test(q)) return Response.json({ finance: { result: null, error: { code: "Bad Request", description: "Invalid Search Query" } } }, { status: 400 });
    if (q.toUpperCase() === "BTC" || q.toLowerCase().includes("bitcoin"))
      return Response.json({
        quotes: [
          { symbol: "BTC-USD", shortname: "Bitcoin USD", exchDisp: "CCC", quoteType: "CRYPTOCURRENCY" },
          { symbol: "BTC=F", shortname: "Bitcoin Futures", exchDisp: "CME", quoteType: "FUTURE" },
          { symbol: "GBTC", shortname: "Grayscale Bitcoin Trust", exchDisp: "NYSE", quoteType: "ETF" },
        ],
      });
    const quotes = q.toLowerCase().includes("apple")
      ? [
          { symbol: "AAPL", longname: "Apple Inc.", exchDisp: "NASDAQ", quoteType: "EQUITY" },
          { symbol: "AAPL250117C00100000", shortname: "옵션", exchDisp: "OPR", quoteType: "OPTION" },
        ]
      : q.toLowerCase().includes("samsung")
        ? [{ symbol: "005930.KS", longname: "Samsung Electronics Co., Ltd.", exchDisp: "Korea", quoteType: "EQUITY" }]
        : [];
    return Response.json({ quotes });
  }
  return new Response("not found", { status: 404 });
}

before(async () => {
  t = await startTestApp();
  ({ dad, mom } = await t.signUpFamily());
  const estate = await import("./realEstate.js");
  const stocks = await import("./stocks.js");
  const fake = async (input: string | URL | Request) => {
    const url = new URL(String(input));
    asked.push(url);
    if (url.host !== "apis.data.go.kr") return fakeMarket(url);
    if (mode === "badKey") return new Response(REFUSED, { status: 200 });
    const detail = url.pathname.includes("TradeDev");
    if (detail && mode === "noDetail") return new Response(REFUSED, { status: 200 });
    return new Response(fakeXml(url.searchParams.get("LAWD_CD")!, url.searchParams.get("DEAL_YMD")!, detail), { status: 200 });
  };
  estate.setMolitFetchForTests(fake);
  stocks.setStockFetchForTests(fake);
  settle = async () => {
    await estate.settleBackgroundForTests();
    await stocks.settleStocksForTests();
  };
  const members = (await call<LedgerAssetMember[]>(dad, "GET", "/api/ledger/assets")).body;
  dadId = members.find((m) => m.mine)!.userId;
  momId = members.find((m) => !m.mine)!.userId;
});

after(() => t.close());

test("시군구 코드 목록: 현존하는 시군구 256곳. 주소에서 시군구와 도로명을 알아듣는다", () => {
  assert.equal(REGIONS.length, 256);
  assert.equal(new Set(REGIONS.map((r) => r.code)).size, 256);
  assert.deepEqual(REGIONS.find((r) => r.code === "11680"), { code: "11680", sido: "서울특별시", name: "강남구" });
  assert.ok(!REGIONS.some((r) => r.code === "41130"), "구가 있는 성남시 자체는 없다");

  const at = (text: string) => {
    const r = regionFromAddress(text);
    return r ? [r.region.code, r.rest] : null;
  };
  assert.deepEqual(at("경기도 성남시 분당구 정자일로 95"), ["41135", "정자일로 95"]);
  assert.deepEqual(at("서울 강남구 삼성로 212"), ["11680", "삼성로 212"]);
  assert.deepEqual(at("분당구 정자일로 95"), ["41135", "정자일로 95"]);
  assert.deepEqual(at("세종특별자치시 한누리대로 2130"), ["36110", "한누리대로 2130"]);
  assert.equal(at("중구 세종대로 110"), null, "중구는 여러 곳이라 모른다");
  assert.equal(at("래미안"), null);
  assert.deepEqual(parseRoadAddress("삼성로85길 10-3 (대치동)"), { road: "삼성로85길", main: 10, sub: 3 });
  assert.deepEqual(parseRoadAddress("정자일로 95"), { road: "정자일로", main: 95, sub: null });
  assert.equal(parseRoadAddress("래미안"), null);
});

test("공공데이터포털 인증키: 관리자만 넣고, 없으면 찾을 수 없다. 연결 확인은 셋을 따로 알려 준다", async () => {
  const none = await call<{ error: string }>(dad, "GET", "/api/ledger/real-estate/complexes?lawdCd=11680&q=래미안");
  assert.equal(none.status, 502);
  assert.match(none.body.error, /인증키/);
  assert.equal((await call(mom, "PATCH", "/api/admin/molit", { apiKey: "abcdefghijklmnop1234" })).status, 403);
  assert.equal((await call(dad, "PATCH", "/api/admin/molit", { apiKey: "한글 키" })).status, 400);
  // 포털이 주는 Encoding 키(%2B 등)를 넣어도 풀어서 쓴다
  const set = await call<{ apiKeySet: boolean }>(dad, "PATCH", "/api/admin/molit", { apiKey: "abcd%2Befgh%2Fijklmnop%3D%3D" });
  assert.deepEqual(set.body, { apiKeySet: true });
  assert.deepEqual((await call(dad, "GET", "/api/ledger/real-estate/status")).body, { enabled: true });

  mode = "badKey";
  const bad = await call<{ ok: boolean; message: string }>(dad, "POST", "/api/admin/molit/test");
  assert.equal(bad.body.ok, false);
  assert.match(bad.body.message, /활용신청이 필요합니다/);
  mode = "noDetail";
  const half = await call<{ ok: boolean; message: string }>(dad, "POST", "/api/admin/molit/test");
  assert.equal(half.body.ok, true);
  assert.match(half.body.message, /실거래가: 됩니다.*상세 자료\(도로명\): 활용신청이 필요합니다/);
  mode = "ok";
  assert.equal(asked.at(-1)!.searchParams.get("serviceKey"), "abcd+efgh/ijklmnop==");
});

test("단지 찾기: 최근 1년은 바로, 10년까지는 뒤에서 받는다. 단지명과 도로명 주소로 찾는다", async () => {
  const before = asked.length;
  const res = await call<RealEstateSearch>(dad, "GET", "/api/ledger/real-estate/complexes?lawdCd=11680&q=래미안 아파트");
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.partial, true, "10년 가운데 앞의 달은 아직이다");
  assert.deepEqual(
    res.body.complexes.map((c) => [c.umdNm, c.aptNm, c.jibun, c.road, c.areas, c.buildYear]),
    [["대치동", "래미안대치팰리스", "316", "삼성로 212", [59.99, 84.97], 2015]],
  );
  await settle();
  const months = new Set(asked.slice(before).map((u) => u.searchParams.get("DEAL_YMD")));
  assert.equal(months.size, 120, "10년 = 120달");

  // 뒤에서 다 받은 뒤: 다시 찾으면 밖에 묻지 않고, 거래 수가 10년치다
  const again = asked.length;
  const full = await call<RealEstateSearch>(dad, "GET", "/api/ledger/real-estate/complexes?lawdCd=11680&q=래미안");
  assert.equal(asked.length, again);
  assert.equal(full.body.partial, false);
  assert.equal(full.body.complexes[0]!.deals, 240);

  // 도로명 주소: 지역을 고르지 않아도 주소의 시군구로 찾는다. 같은 건물번호의 단지들
  const byRoad = await call<RealEstateSearch>(dad, "GET", "/api/ledger/real-estate/complexes?q=서울특별시 강남구 삼성로 212");
  assert.equal(byRoad.status, 200, JSON.stringify(byRoad.body));
  assert.equal(byRoad.body.lawdCd, "11680");
  assert.equal(byRoad.body.byRoad, true);
  assert.deepEqual(byRoad.body.complexes.map((c) => c.aptNm), ["래미안대치팰리스", "은마"]);
  assert.equal(byRoad.body.notice, null);
  assert.deepEqual(
    (await call<RealEstateSearch>(dad, "GET", "/api/ledger/real-estate/complexes?lawdCd=11680&q=삼성로 999")).body.complexes,
    [],
  );
  assert.equal((await call(dad, "GET", "/api/ledger/real-estate/complexes?q=래미안")).status, 502, "지역을 모른다");
});

test("옛 시군구 코드: 새 코드의 달이 비어 있으면 옛 코드로도 받는다. 상세 자료가 없으면 기본 자료로 받고 도로명은 알려 준다", async () => {
  mode = "noDetail";
  const res = await call<RealEstateSearch>(dad, "GET", "/api/ledger/real-estate/complexes?q=경기도 화성시 동탄구 동탄대로 10");
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.lawdCd, "41597");
  assert.deepEqual(res.body.complexes, [], "기본 자료에는 도로명이 없다");
  assert.match(res.body.notice!, /상세 자료/);
  const byName = await call<RealEstateSearch>(dad, "GET", "/api/ledger/real-estate/complexes?lawdCd=41597&q=동탄역");
  assert.deepEqual(byName.body.complexes.map((c) => [c.aptNm, c.road]), [["동탄역가짜", null]]);
  assert.ok(asked.some((u) => u.searchParams.get("LAWD_CD") === "41590"), "옛 코드(화성시)로도 물었다");
  await settle();
  mode = "ok";
});

test("부동산 자산: 최근 실거래가가 값이고, 호가를 적으면 호가. 지분을 나누면 구성원마다 그 몫으로 나온다", async () => {
  const house = { lawdCd: "11680", umdNm: "대치동", aptNm: "래미안대치팰리스", jibun: "316", area: 84.97 };
  // 자산은 관리자만 쓴다 (2026-11-26, 사용자가 정함): 지분을 받은 엄마가 보려면 엄마도 관리자여야 한다
  await t.setRole(dad, "엄마", "admin");
  for (const shares of [
    [{ userId: dadId, percent: 60 }],
    [{ userId: dadId, percent: 60 }, { userId: "nobody", percent: 40 }],
  ])
    assert.equal(
      (await call(dad, "POST", "/api/ledger/assets", { kind: "real_estate", name: "우리 집", realEstate: house, shares })).status,
      400,
    );
  assert.equal((await call(dad, "POST", "/api/ledger/assets", { kind: "real_estate", name: "집" })).status, 400, "집을 고르지 않았다");

  const made = await call<LedgerAsset>(dad, "POST", "/api/ledger/assets", {
    kind: "real_estate",
    name: "우리 집",
    realEstate: house,
    shares: [
      { userId: dadId, percent: 66.67 },
      { userId: momId, percent: 33.33 },
    ],
  });
  assert.equal(made.status, 200, JSON.stringify(made.body));
  const latest = made.body.realEstate!.latestDeal!;
  assert.equal(latest.area, 84.97);
  assert.equal(made.body.balance, latest.amount);

  const view = (await call<LedgerAssetMember[]>(mom, "GET", "/api/ledger/assets")).body;
  const momHouse = view.find((m) => m.mine)!.assets.find((a) => a.id === made.body.id)!;
  const dadHouse = view.find((m) => !m.mine)!.assets.find((a) => a.id === made.body.id)!;
  assert.equal(assetValueOf(momHouse, momId), Math.round((latest.amount * 33.33) / 100));
  assert.equal(assetValueOf(dadHouse, dadId), Math.round((latest.amount * 66.67) / 100));

  const asking = await call<LedgerAsset>(dad, "PATCH", `/api/ledger/assets/${made.body.id}`, { askingPrice: 3_500_000_000 });
  assert.equal(asking.body.balance, 3_500_000_000);
  const cleared = await call<LedgerAsset>(dad, "PATCH", `/api/ledger/assets/${made.body.id}`, { askingPrice: null });
  assert.equal(cleared.body.balance, latest.amount);
  assert.equal((await call(dad, "PATCH", `/api/ledger/assets/${made.body.id}`, { balance: 1 })).status, 400);
  assert.equal((await call(dad, "PATCH", `/api/ledger/assets/${made.body.id}`, { quantity: 1 })).status, 400);
  assert.equal((await call(mom, "PATCH", `/api/ledger/assets/${made.body.id}`, { askingPrice: 1 })).status, 404);
  await call(dad, "PATCH", `/api/ledger/assets/${made.body.id}`, { shares: [{ userId: dadId, percent: 100 }] });
  const after = (await call<LedgerAssetMember[]>(mom, "GET", "/api/ledger/assets")).body;
  assert.ok(!after.find((m) => m.mine)!.assets.some((a) => a.id === made.body.id));

  // 실거래가 보기: 같은 전용면적의 10년치 거래, 날짜 순서로
  const deals = await call<RealEstateDealsView>(mom, "GET", `/api/ledger/assets/${made.body.id}/deals`);
  assert.equal(deals.status, 200);
  assert.deepEqual([deals.body.error, deals.body.partial, deals.body.deals.length], [null, false, 120]);
  assert.ok(deals.body.deals.every((d) => d.area === 84.97 && d.floor === 12));
  assert.deepEqual(deals.body.deals.map((d) => d.date), [...deals.body.deals.map((d) => d.date)].sort());
  assert.equal(deals.body.deals.at(-1)!.amount, latest.amount);
  await t.setRole(dad, "엄마", "member");
  assert.equal((await call(mom, "GET", `/api/ledger/assets/${made.body.id}/deals`)).status, 403);
});

test("실거래가를 받지 못하면 적어 둔 거래와 까닭을 보인다", async () => {
  const assets = (await call<LedgerAssetMember[]>(dad, "GET", "/api/ledger/assets")).body.find((m) => m.mine)!.assets;
  const house = assets.find((a) => a.kind === "real_estate")!;
  const { run } = await import("../../db/index.js");
  run("UPDATE real_estate_months SET fetched_at = '2000-01-01T00:00:00.000Z'");
  mode = "badKey";
  const res = await call<RealEstateDealsView>(dad, "GET", `/api/ledger/assets/${house.id}/deals`);
  await settle();
  mode = "ok";
  assert.equal(res.status, 200);
  assert.match(res.body.error!, /인증키/);
  assert.equal(res.body.deals.length, 120, "적어 둔 거래는 그대로 보인다");
});

test("주식 (yfinance 의 Yahoo Finance): 한글은 KRX 목록, 영문 · 티커는 Yahoo 로 찾고, 현재가 × 수량이 평가액이다. 해외는 원화로", async () => {
  // 한글 이름: 한국거래소 목록에서 찾고 (코스피 .KS), 앞의 줄은 Yahoo 의 현재가를 함께
  const ko = await call<StockSearchItem[]>(dad, "GET", "/api/ledger/stocks?q=삼성전자");
  assert.equal(ko.status, 200, JSON.stringify(ko.body));
  assert.deepEqual(
    ko.body.map((s) => [s.symbol, s.srtnCd, s.itmsNm, s.mrktCtg, s.price?.price ?? null, s.price?.currency ?? null]),
    [
      ["005930.KS", "005930", "삼성전자", "KOSPI", 173_700, "KRW"],
      ["005935.KS", "005935", "삼성전자우", "KOSPI", null, null],
    ],
  );
  assert.equal(ko.body[0]!.price!.changeRate, 1.76);
  // 종목코드: 코스닥은 .KQ. 목록에 없는 6자리(ETF)는 Yahoo 에 .KS → .KQ 로 물어본다
  assert.deepEqual((await call<StockSearchItem[]>(dad, "GET", "/api/ledger/stocks?q=086520")).body.map((s) => s.symbol), ["086520.KQ"]);
  assert.deepEqual(
    (await call<StockSearchItem[]>(dad, "GET", "/api/ledger/stocks?q=069500")).body.map((s) => [s.symbol, s.itmsNm]),
    [["069500.KS", "KODEX 200"]],
  );
  // 영문: Yahoo 의 찾기 (주식 · ETF 만). 국내 종목은 한글 이름으로 바꿔 보인다. 해외는 원화로 바꾼 값도
  const en = await call<StockSearchItem[]>(dad, "GET", "/api/ledger/stocks?q=apple");
  assert.deepEqual(
    en.body.map((s) => [s.symbol, s.itmsNm, s.mrktCtg, s.price?.price, s.price?.currency, s.price?.krw]),
    [["AAPL", "Apple Inc.", "NASDAQ", 232.5, "USD", 325_500]],
  );
  assert.deepEqual((await call<StockSearchItem[]>(dad, "GET", "/api/ledger/stocks?q=samsung")).body.map((s) => s.itmsNm), ["삼성전자"]);

  // 주식 계좌: 여러 종목과 수량 (같은 날 바꿈: 계좌 단위). 평가액 = 종목마다 원화로 본 현재가 × 수량 + 예수금. 해외는 달러 × 환율
  const samsung = { symbol: "005930.KS", srtnCd: "005930", itmsNm: "삼성전자", mrktCtg: "KOSPI" };
  const apple = { symbol: "AAPL", srtnCd: "AAPL", itmsNm: "Apple Inc.", mrktCtg: "NASDAQ" };
  const post = (body: unknown) => call<LedgerAsset>(dad, "POST", "/api/ledger/assets", body);
  assert.equal((await post({ kind: "stock", name: "계좌", stock: samsung, quantity: 1 })).status, 400, "주식은 계좌로 적는다");
  assert.equal(
    (await post({ kind: "stock", name: "계좌", portfolio: { account: "general", holdings: [{ ...samsung, quantity: 1 }, { ...samsung, quantity: 2 }] } })).status,
    400,
    "같은 종목이 두 번",
  );
  assert.equal(
    (await post({ kind: "stock", name: "계좌", portfolio: { account: "general", holdings: [{ ...samsung, quantity: 1.000000001 }] } })).status,
    400,
  );
  const made = await post({
    kind: "stock",
    name: "증권 일반계좌",
    portfolio: { account: "general", cash: 50_000, holdings: [{ ...samsung, quantity: 10 }, { ...apple, quantity: 2 }] },
  });
  assert.equal(made.status, 200, JSON.stringify(made.body));
  const p = made.body.portfolio!;
  assert.deepEqual(
    p.holdings.map((h) => [h.symbol, h.quantity, h.value, h.price?.source]),
    [
      ["005930.KS", 10, 1_737_000, "yahoo"],
      ["AAPL", 2, 651_000, "yahoo"],
    ],
  );
  assert.deepEqual([p.account, p.cash, made.body.balance], ["general", 50_000, 1_737_000 + 651_000 + 50_000]);
  // 수량을 고치고 종목을 빼고 넣는다 (계좌를 통째로 보낸다)
  const edited = await call<LedgerAsset>(dad, "PATCH", `/api/ledger/assets/${made.body.id}`, {
    portfolio: { account: "general", cash: 0, holdings: [{ ...samsung, quantity: 12.5 }] },
  });
  assert.equal(edited.body.balance, Math.round(173_700 * 12.5));
  assert.equal((await call(dad, "PATCH", `/api/ledger/assets/${made.body.id}`, { balance: 1 })).status, 400);
  // 빈 계좌도 된다 (예수금만)
  assert.equal((await post({ kind: "stock", name: "빈 계좌", portfolio: { account: "isa", cash: 1_000, holdings: [] } })).body.balance, 1_000);

  // 예전 판이 종목 하나 · 6자리 코드만 적어 둔 주식도 그 종목 하나를 담은 계좌로 읽고, 목록을 볼 때 Yahoo 의 값으로 바꾼다
  const { run } = await import("../../db/index.js");
  run(
    "UPDATE ledger_assets SET detail = ? WHERE id = ?",
    JSON.stringify({ srtnCd: "005930", itmsNm: "삼성전자", mrktCtg: "KOSPI", account: "dc", quantity: 1 }),
    made.body.id,
  );
  run("UPDATE stock_prices SET source = 'fsc', clpr = 1, krw = 1 WHERE srtn_cd = '005930.KS'");
  const stale = (await call<LedgerAssetMember[]>(dad, "GET", "/api/ledger/assets")).body.find((m) => m.mine)!;
  const old = stale.assets.find((a) => a.id === made.body.id)!.portfolio!;
  assert.deepEqual([old.account, old.holdings.map((h) => h.symbol)], ["dc", ["005930.KS"]]);
  await settle();
  const fresh = (await call<LedgerAssetMember[]>(dad, "GET", "/api/ledger/assets")).body.find((m) => m.mine)!;
  assert.equal(fresh.assets.find((a) => a.id === made.body.id)!.balance, 173_700);

  // Yahoo 가 막으면 까닭을 알린다
  yahooDown = true;
  const refused = await call<{ error: string }>(dad, "GET", "/api/ledger/stocks?q=apple");
  yahooDown = false;
  assert.equal(refused.status, 502);
  assert.match(refused.body.error, /Yahoo Finance 가 잠시 요청을 막았습니다/);
});

test("순자산: 구성원마다 대출의 남은 원금 합계가 자산 보기에 나온다 (대출의 이름 · 조건은 주인만)", async () => {
  const loan = await call<{ id: string }>(dad, "POST", "/api/ledger/loans", {
    name: "아빠의 비밀 대출",
    principal: 12_000_000,
    rate: 0,
    months: 12,
    method: "equal_principal",
    paidBefore: 3,
  });
  assert.equal(loan.status, 200, JSON.stringify(loan.body));
  // 자산 보기는 관리자만 (같은 날 바꿈): 엄마도 관리자일 때 아빠의 남은 원금 합계를 본다
  await t.setRole(dad, "엄마", "admin");
  const view = (await call<LedgerAssetMember[]>(mom, "GET", "/api/ledger/assets")).body;
  // 원금균등 · 이율 0 · 12회 가운데 3회를 냈으면 9개월 치가 남는다
  assert.equal(view.find((m) => m.userId === dadId)!.loanBalance, 9_000_000);
  assert.equal(view.find((m) => m.userId === momId)!.loanBalance, 0);
  assert.ok(!JSON.stringify(view).includes("비밀"), "대출의 이름은 내주지 않는다");
  assert.deepEqual((await call<unknown[]>(mom, "GET", "/api/ledger/loans")).body, []);
  await call(dad, "DELETE", `/api/ledger/loans/${loan.body.id}`);
  const after = (await call<LedgerAssetMember[]>(mom, "GET", "/api/ledger/assets")).body;
  assert.equal(after.find((m) => m.userId === dadId)!.loanBalance, 0);
  await t.setRole(dad, "엄마", "member");
});

test("자산의 종류: 주식 계좌(퇴직연금(DC) 에 ETF 등), 퇴직연금(DB) 는 예상 액수를 직접, 가상자산은 현재가 × 수량, 그 밖은 직접 적는다", async () => {
  const samsung = { symbol: "005930.KS", srtnCd: "005930", itmsNm: "삼성전자", mrktCtg: "KOSPI" };
  // 퇴직연금(DC) 계좌: ETF 따위 여러 상품과 예금성 상품(예수금 칸)
  const kodex = { symbol: "069500.KS", srtnCd: "069500", itmsNm: "KODEX 200", mrktCtg: "KOSPI" };
  const dc = await call<LedgerAsset>(dad, "POST", "/api/ledger/assets", {
    kind: "stock",
    name: "회사 DC",
    portfolio: { account: "dc", cash: 1_000_000, holdings: [{ ...kodex, quantity: 10 }, { ...samsung, quantity: 3 }] },
  });
  assert.equal(dc.status, 200, JSON.stringify(dc.body));
  assert.deepEqual([dc.body.portfolio!.account, dc.body.balance], ["dc", 520_000 + 521_100 + 1_000_000]);
  assert.equal(
    (await call(dad, "POST", "/api/ledger/assets", { kind: "stock", name: "x", portfolio: { account: "db", holdings: [] } })).status,
    400,
    "DB 는 주식 계좌가 아니다",
  );
  // 계좌 구분을 바꾼다 (개인연금)
  const moved = await call<LedgerAsset>(dad, "PATCH", `/api/ledger/assets/${dc.body.id}`, {
    portfolio: { ...dc.body.portfolio!, account: "personal_pension", holdings: dc.body.portfolio!.holdings.map(({ price: _p, value: _v, ...h }) => h) },
  });
  assert.deepEqual([moved.body.portfolio!.account, moved.body.portfolio!.holdings.length], ["personal_pension", 2]);

  // 퇴직연금(DB): 예상 액수를 직접 적는다 (종목이 없다)
  const db = await call<LedgerAsset>(dad, "POST", "/api/ledger/assets", { kind: "pension_db", name: "회사 퇴직연금", balance: 45_000_000 });
  assert.deepEqual([db.status, db.body.balance, db.body.stock], [200, 45_000_000, null]);
  assert.equal((await call(dad, "POST", "/api/ledger/assets", { kind: "pension_db", name: "x" })).status, 400, "금액이 없다");
  assert.equal((await call(dad, "POST", "/api/ledger/assets", { kind: "pension_db", name: "x", balance: 1, portfolio: { account: "dc", holdings: [] } })).status, 400);

  // 가상자산: 한글 이름은 기호로 바꿔 찾고, 원화 짝(BTC-KRW)을 먼저. 수량은 소수 여덟째 자리까지
  const coins = await call<StockSearchItem[]>(dad, "GET", "/api/ledger/stocks?type=crypto&q=비트코인");
  assert.equal(coins.status, 200, JSON.stringify(coins.body));
  assert.deepEqual(coins.body.map((c) => [c.symbol, c.itmsNm, c.price?.krw]), [
    ["BTC-KRW", "Bitcoin", 81_000_000],
    ["BTC-USD", "Bitcoin", 58_000 * 1400],
  ]);
  const btc = await call<LedgerAsset>(dad, "POST", "/api/ledger/assets", {
    kind: "crypto",
    name: "비트코인",
    stock: { symbol: "BTC-KRW", srtnCd: "BTC-KRW", itmsNm: "Bitcoin", mrktCtg: "가상자산" },
    quantity: 0.01234567,
  });
  assert.equal(btc.status, 200, JSON.stringify(btc.body));
  assert.deepEqual([btc.body.balance, btc.body.stock!.quantity, btc.body.portfolio], [Math.round(81_000_000 * 0.01234567), 0.01234567, null]);
  assert.equal((await call(dad, "POST", "/api/ledger/assets", { kind: "crypto", name: "x", stock: { symbol: "BTC-KRW", srtnCd: "BTC-KRW", itmsNm: "B", mrktCtg: "" }, quantity: 0.123456789 })).status, 400);

  // 그 밖의 종류는 금액을 직접 (자동차, 전세 보증금, 빌려준 돈 …)
  for (const kind of ["savings", "car", "lease_deposit", "receivable", "gold", "insurance", "other"]) {
    const made = await call<LedgerAsset>(dad, "POST", "/api/ledger/assets", { kind, name: kind, balance: 1_000 });
    assert.deepEqual([made.status, made.body.kind, made.body.balance], [200, kind, 1_000], kind);
  }
  assert.equal((await call(dad, "POST", "/api/ledger/assets", { kind: "yacht", name: "x", balance: 1 })).status, 400);
});
