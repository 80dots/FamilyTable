import type { StockPrice, StockPriceSource, StockSearchItem, StockTarget } from "@famtable/shared";
import { publish } from "../../core/events.js";
import { all, one, run, transaction } from "../../db/index.js";

/**
 * 가계부의 주식 시세 (2026-11-26, 사용자가 정함: 주식명과 수량을 적으면 현재가를 조사해 평가액을 적는다.
 * 같은 날 바꿈: 키움증권 REST API 를 없애고 **yfinance**(https://github.com/ranaroussi/yfinance)로 등록할 때부터 현재가까지 받는다).
 *
 * yfinance 는 Python 라이브러리라, 서버(Node)가 **yfinance 가 안에서 부르는 Yahoo Finance 의 API 를 그대로** 부른다 (사용자가 고름):
 *  - 시세: GET https://query1.finance.yahoo.com/v8/finance/chart/{심볼}?range=1d&interval=1d → chart.result[0].meta
 *    (regularMarketPrice · currency · regularMarketChangePercent · regularMarketTime · chartPreviousClose · longName)
 *  - 찾기: GET https://query2.finance.yahoo.com/v1/finance/search?q=… → quotes[] (symbol · longname · shortname · exchDisp · quoteType)
 *  - 환율: 같은 시세 API 의 "USDKRW=X" 따위 (해외 주식은 원화로 바꿔 평가액을 적는다. 사용자가 고름)
 * 국내 심볼은 코스피 "005930.KS", 코스닥 "035720.KQ". 인증키가 없다. Yahoo 는 공식 API 가 아니어서 막히거나 바뀔 수 있다.
 * Yahoo 의 찾기는 한글을 받지 않는다 ("Invalid Search Query"): 한글 이름은 **한국거래소 KIND 의 상장법인 목록**(키 없이 받는다,
 * 하루에 한 번)에서 종목코드를 찾는다 (사용자가 고름). ETF 는 그 목록에 없어 종목코드나 영문으로 찾는다.
 * 종목마다 최근 값을 stock_prices 에 적어 두고(열쇠는 심볼), 자산 목록을 볼 때 10분이 지났으면 뒤에서 다시 받는다
 * (바뀌었으면 화면들에 알린다). 국내 시세는 Yahoo 에서 조금 늦게(약 20분) 올 수 있다
 */

export class StockError extends Error {}

const CHART = "https://query1.finance.yahoo.com/v8/finance/chart/";
const SEARCH = "https://query2.finance.yahoo.com/v1/finance/search";
const KIND = "https://kind.krx.co.kr/corpgeneral/corpList.do?method=download&searchType=13";
/** Yahoo 는 브라우저가 아닌 요청을 막기도 한다: 브라우저처럼 묻는다 */
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";
const TIMEOUT_MS = 15_000;
const STALE_MS = 10 * 60 * 1000;
const FX_STALE_MS = 30 * 60 * 1000;
/** KRX 목록을 다시 받는 때 */
const LIST_STALE_MS = 24 * 60 * 60 * 1000;
/** 종목 찾기에서 값을 함께 묻는 줄의 수 */
const SEARCH_QUOTES = 5;

let fetchImpl: typeof fetch = fetch;
/** 테스트에서 Yahoo · KIND 를 흉내 낸 것으로 바꿔 끼운다. null 이면 되돌린다 */
export function setStockFetchForTests(fn: typeof fetch | null) {
  fetchImpl = fn ?? fetch;
  fx.clear();
}

async function get(url: string): Promise<Response> {
  try {
    return await fetchImpl(url, { headers: { "user-agent": UA, accept: "*/*" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new StockError("Yahoo Finance 에 연결하지 못했습니다. 잠시 뒤에 다시 시도하세요");
  }
}

async function getJson(url: string): Promise<unknown> {
  const res = await get(url);
  if (res.status === 429) throw new StockError("Yahoo Finance 가 잠시 요청을 막았습니다. 조금 뒤에 다시 시도하세요");
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new StockError(`Yahoo Finance 의 답을 읽지 못했습니다 (${res.status})`);
  }
}

interface ChartMeta {
  regularMarketPrice?: number;
  chartPreviousClose?: number;
  previousClose?: number;
  regularMarketChangePercent?: number;
  regularMarketTime?: number;
  currency?: string;
  longName?: string;
  shortName?: string;
  fullExchangeName?: string;
  exchangeName?: string;
}

/** 한 심볼의 시세 (yfinance 의 Ticker.history / fast_info 가 부르는 chart API) */
async function chart(symbol: string): Promise<{ meta: ChartMeta; price: number }> {
  const body = (await getJson(`${CHART}${encodeURIComponent(symbol)}?range=1d&interval=1d`)) as {
    chart?: { result?: { meta?: ChartMeta }[] | null; error?: { description?: string } | null };
  };
  const meta = body.chart?.result?.[0]?.meta;
  const price = Number(meta?.regularMarketPrice);
  if (!meta || !(price > 0))
    throw new StockError(
      body.chart?.error?.description ? `Yahoo Finance: ${body.chart.error.description}` : `${symbol} 의 시세를 받지 못했습니다`,
    );
  return { meta, price };
}

/** 통화 → 원화 환율 (30분 동안 다시 쓴다). 영국의 GBp(펜스)는 파운드의 1/100 */
const fx = new Map<string, { rate: number; at: number }>();
async function toKrw(currency: string): Promise<number> {
  const cur = currency.toUpperCase();
  if (cur === "KRW") return 1;
  const base = currency === "GBp" ? "GBP" : currency === "ZAc" ? "ZAR" : currency === "ILA" ? "ILS" : cur;
  const scale = currency === "GBp" || currency === "ZAc" || currency === "ILA" ? 0.01 : 1;
  const had = fx.get(base);
  if (had && Date.now() - had.at < FX_STALE_MS) return had.rate * scale;
  const { price } = await chart(`${base}KRW=X`);
  fx.set(base, { rate: price, at: Date.now() });
  return price * scale;
}

// ---------------------------------------------------------------------------------------------
// 적어 두기
// ---------------------------------------------------------------------------------------------

function savePrice(symbol: string, name: string, market: string, p: StockPrice) {
  run(
    `INSERT INTO stock_prices(srtn_cd, itms_nm, mrkt_ctg, clpr, flt_rt, bas_dt, fetched_at, source, currency, krw, market_time)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(srtn_cd) DO UPDATE SET itms_nm = excluded.itms_nm, mrkt_ctg = excluded.mrkt_ctg, clpr = excluded.clpr,
       flt_rt = excluded.flt_rt, bas_dt = excluded.bas_dt, fetched_at = excluded.fetched_at, source = excluded.source,
       currency = excluded.currency, krw = excluded.krw, market_time = excluded.market_time`,
    symbol,
    name,
    market,
    p.price,
    p.changeRate,
    p.marketTime.slice(0, 10),
    p.fetchedAt,
    p.source,
    p.currency,
    p.krw,
    p.marketTime,
  );
}

interface PriceRow {
  clpr: number;
  flt_rt: number | null;
  bas_dt: string;
  fetched_at: string;
  source: StockPriceSource;
  currency: string | null;
  krw: number | null;
  market_time: string | null;
}

/** 적어 둔 최근 값 (밖에 묻지 않는다). 열쇠는 Yahoo 심볼 (예전 판이 남긴 것은 6자리 코드일 수 있다) */
export function cachedPrice(symbol: string): StockPrice | null {
  const r =
    one<PriceRow>(
      "SELECT clpr, flt_rt, bas_dt, fetched_at, source, currency, krw, market_time FROM stock_prices WHERE srtn_cd = ?",
      symbol,
    ) ??
    // 예전 판(금융위원회 · 키움)은 6자리 코드로 적어 두었다
    (/^\d{6}\.K[SQ]$/.test(symbol)
      ? one<PriceRow>(
          "SELECT clpr, flt_rt, bas_dt, fetched_at, source, currency, krw, market_time FROM stock_prices WHERE srtn_cd = ?",
          symbol.slice(0, 6),
        )
      : undefined);
  if (!r) return null;
  const price = Number(r.clpr);
  return {
    price,
    currency: r.currency ?? "KRW",
    krw: r.krw === null ? price : Number(r.krw),
    marketTime: r.market_time ?? `${r.bas_dt}T15:30:00+09:00`,
    changeRate: r.flt_rt === null ? null : Number(r.flt_rt),
    source: r.source,
    fetchedAt: r.fetched_at,
  };
}

/** 한 심볼의 값을 받아 적는다 (해외면 원화로 바꾼 값도) */
async function fetchPrice(symbol: string, name?: string, market?: string): Promise<StockPrice> {
  const { meta, price } = await chart(symbol);
  const currency = meta.currency ?? "KRW";
  const prev = Number(meta.chartPreviousClose ?? meta.previousClose);
  const rate =
    typeof meta.regularMarketChangePercent === "number"
      ? meta.regularMarketChangePercent
      : prev > 0
        ? ((price - prev) / prev) * 100
        : null;
  const p: StockPrice = {
    price,
    currency,
    krw: price * (await toKrw(currency)),
    marketTime: meta.regularMarketTime ? new Date(meta.regularMarketTime * 1000).toISOString() : new Date().toISOString(),
    changeRate: rate === null ? null : Math.round(rate * 100) / 100,
    source: "yahoo",
    fetchedAt: new Date().toISOString(),
  };
  const listed = krxBySymbol(symbol);
  savePrice(
    symbol,
    name ?? listed?.itms_nm ?? meta.longName ?? meta.shortName ?? symbol,
    market ?? listed?.mrkt_ctg ?? meta.fullExchangeName ?? meta.exchangeName ?? "",
    p,
  );
  return p;
}

// ---------------------------------------------------------------------------------------------
// 한국거래소 상장 목록 (한글 이름 → 종목코드)
// ---------------------------------------------------------------------------------------------

/** KIND 의 시장 구분 → 시장 이름 */
const KRX_MARKETS: Record<string, string> = { 유가: "KOSPI", 코스닥: "KOSDAQ", 코넥스: "KONEX" };

/** 국내 종목의 Yahoo 심볼: 코스닥은 .KQ, 나머지는 .KS */
export function krxSymbol(code: string, market: string): string {
  return `${code}${market === "KOSDAQ" ? ".KQ" : ".KS"}`;
}

function stripTags(html: string): string {
  return html
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

/** KIND 의 상장법인 목록(엑셀이라 하지만 EUC-KR 의 HTML 표)을 읽는다 */
export function parseKrxList(html: string): { code: string; name: string; market: string }[] {
  const out: { code: string; name: string; market: string }[] = [];
  for (const m of html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)) {
    const cells = [...m[1]!.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((c) => stripTags(c[1]!));
    if (cells.length < 3) continue;
    const [name, market, code] = cells as [string, string, string];
    if (!/^[0-9A-Z]{6}$/.test(code) || !name) continue;
    out.push({ code, name, market: KRX_MARKETS[market] ?? market });
  }
  return out;
}

async function ensureKrxList(): Promise<void> {
  const row = one<{ c: number; at: string | null }>("SELECT COUNT(*) AS c, MAX(updated_at) AS at FROM stock_list");
  if (row && Number(row.c) > 0 && row.at && Date.now() - Date.parse(row.at) < LIST_STALE_MS) return;
  let list: { code: string; name: string; market: string }[];
  try {
    const res = await get(KIND);
    // KIND 는 EUC-KR 로 준다 (머리에 적힌 charset 을 따른다)
    const charset = /charset=([\w-]+)/i.exec(res.headers.get("content-type") ?? "")?.[1] ?? "euc-kr";
    const html = new TextDecoder(charset).decode(await res.arrayBuffer());
    list = parseKrxList(html);
  } catch {
    if (row && Number(row.c) > 0) return; // 받아 둔 목록이 있으면 그것을 쓴다
    throw new StockError("한국거래소의 상장 목록을 받지 못했습니다. 종목코드(6자리)나 영문 이름으로 찾아 보세요");
  }
  if (list.length === 0) return;
  const now = new Date().toISOString();
  transaction(() => {
    run("DELETE FROM stock_list");
    for (const s of list)
      run("INSERT OR REPLACE INTO stock_list(srtn_cd, itms_nm, mrkt_ctg, updated_at) VALUES (?, ?, ?, ?)", s.code, s.name, s.market, now);
  });
}

function krxBySymbol(symbol: string): { itms_nm: string; mrkt_ctg: string } | undefined {
  const m = symbol.match(/^(\d{6})\.K[SQ]$/);
  return m ? one<{ itms_nm: string; mrkt_ctg: string }>("SELECT itms_nm, mrkt_ctg FROM stock_list WHERE srtn_cd = ?", m[1]!) : undefined;
}

// ---------------------------------------------------------------------------------------------
// 찾기 · 다시 받기
// ---------------------------------------------------------------------------------------------

/** 앞의 몇 줄은 값을 함께 묻는다 (받지 못해도 고를 수는 있다) */
async function withPrices(targets: StockTarget[]): Promise<StockSearchItem[]> {
  // 앞의 줄들은 함께 묻는다 (차례로 물으면 기다림이 그 수만큼 길어진다)
  return Promise.all(
    targets.map(async (t, i) => {
      let price = cachedPrice(t.symbol);
      if (i < SEARCH_QUOTES) {
        try {
          price = await fetchPrice(t.symbol, t.itmsNm, t.mrktCtg);
        } catch {
          // 적을 때 다시 받는다
        }
      }
      return { ...t, price };
    }),
  );
}

/**
 * 가상자산의 한글 이름 → Yahoo 의 기호 (Yahoo 의 찾기는 한글을 받지 않는다). 그 밖은 영문 이름이나 기호(BTC)로 찾는다
 */
const CRYPTO_KO: Record<string, string> = {
  비트코인: "BTC",
  이더리움: "ETH",
  리플: "XRP",
  솔라나: "SOL",
  도지코인: "DOGE",
  에이다: "ADA",
  트론: "TRX",
  체인링크: "LINK",
  폴카닷: "DOT",
  아발란체: "AVAX",
  테더: "USDT",
  "USD코인": "USDC",
  비트코인캐시: "BCH",
  라이트코인: "LTC",
  이더리움클래식: "ETC",
  스텔라루멘: "XLM",
  시바이누: "SHIB",
};

/**
 * 가상자산 찾기 (2026-11-26, 사용자가 정함: 추가할만한 자산을 모두 등록한다): Yahoo 의 찾기에서 가상자산(CRYPTOCURRENCY)만.
 * 원화 짝(BTC-KRW)이 있으면 그것을 먼저 둔다 (환율을 거치지 않는다). 한글 이름은 CRYPTO_KO 로 바꿔 찾는다
 */
export async function searchCrypto(q: string): Promise<StockSearchItem[]> {
  const text = q.trim();
  if (!text) return [];
  const query = CRYPTO_KO[text.replace(/\s+/g, "")] ?? text;
  if (/[가-힣]/.test(query)) return [];
  const body = (await getJson(
    `${SEARCH}?${new URLSearchParams({ q: query, quotesCount: "20", newsCount: "0", listsCount: "0" }).toString()}`,
  )) as { quotes?: { symbol?: string; longname?: string; shortname?: string; quoteType?: string }[] };
  const found = (body.quotes ?? []).filter((x) => x.symbol && x.quoteType === "CRYPTOCURRENCY");
  // 기호가 같으면(BTC-USD 가 나왔으면) 원화 짝 BTC-KRW 도 넣어 본다
  const bases = [...new Set(found.map((x) => x.symbol!.split("-")[0]!))];
  const symbols = [...new Set([...bases.map((b) => `${b}-KRW`), ...found.map((x) => x.symbol!)])].slice(0, 12);
  const names = new Map(found.map((x) => [x.symbol!.split("-")[0]!, x.shortname ?? x.longname ?? x.symbol!]));
  const out: StockSearchItem[] = [];
  for (const [i, symbol] of symbols.entries()) {
    const base = symbol.split("-")[0]!;
    let price: StockPrice | null = cachedPrice(symbol);
    if (i < SEARCH_QUOTES) {
      try {
        price = await fetchPrice(symbol, names.get(base) ?? base, "가상자산");
      } catch {
        // 그 짝이 없으면 (예: 원화 짝이 없는 코인) 뺀다
        if (symbol.endsWith("-KRW")) continue;
      }
    }
    out.push({ symbol, srtnCd: symbol, itmsNm: (names.get(base) ?? base).replace(/ [A-Z]{3}$/, ""), mrktCtg: "가상자산", price });
  }
  return out;
}

/**
 * 종목 찾기 (주식을 등록할 때):
 *  - 한글이 들었으면 한국거래소 목록에서 이름으로 (꼭 맞는 것, 짧은 이름 순서)
 *  - 6자리 숫자면 그 종목코드 (목록에 없으면 ETF 따위: .KS → .KQ 로 Yahoo 에 물어본다)
 *  - 그 밖(영문 이름 · 티커)은 Yahoo 의 찾기 (yfinance 의 Search 가 부르는 API). 주식 · ETF 만
 */
export async function searchStocks(q: string): Promise<StockSearchItem[]> {
  const text = q.trim();
  if (!text) return [];
  if (/[가-힣]/.test(text) || /^\d{6}$/.test(text)) {
    await ensureKrxList();
    const isCode = /^\d{6}$/.test(text);
    const needle = text.replace(/\s+/g, "").toLowerCase();
    const rows = all<{ srtn_cd: string; itms_nm: string; mrkt_ctg: string }>(
      "SELECT srtn_cd, itms_nm, mrkt_ctg FROM stock_list",
    )
      .filter((r) => (isCode ? r.srtn_cd === text : r.itms_nm.replace(/\s+/g, "").toLowerCase().includes(needle)))
      .sort(
        (a, b) =>
          Number(b.itms_nm === text) - Number(a.itms_nm === text) ||
          a.itms_nm.length - b.itms_nm.length ||
          a.itms_nm.localeCompare(b.itms_nm, "ko"),
      )
      .slice(0, 30);
    if (rows.length === 0 && isCode) {
      // 목록에 없는 6자리(ETF · ETN 따위): 코스피 → 코스닥 순서로 Yahoo 에 물어본다
      for (const symbol of [`${text}.KS`, `${text}.KQ`]) {
        try {
          const { meta } = await chart(symbol);
          const name = meta.longName ?? meta.shortName ?? text;
          return withPrices([{ symbol, srtnCd: text, itmsNm: name, mrktCtg: symbol.endsWith(".KQ") ? "KOSDAQ" : "KOSPI" }]);
        } catch {
          // 다음 시장
        }
      }
      return [];
    }
    return withPrices(
      rows.map((r) => ({ symbol: krxSymbol(r.srtn_cd, r.mrkt_ctg), srtnCd: r.srtn_cd, itmsNm: r.itms_nm, mrktCtg: r.mrkt_ctg })),
    );
  }
  const body = (await getJson(
    `${SEARCH}?${new URLSearchParams({ q: text, quotesCount: "15", newsCount: "0", listsCount: "0" }).toString()}`,
  )) as { quotes?: { symbol?: string; longname?: string; shortname?: string; exchDisp?: string; quoteType?: string }[] };
  await ensureKrxList().catch(() => {});
  const targets: StockTarget[] = (body.quotes ?? [])
    .filter((x) => x.symbol && (x.quoteType === "EQUITY" || x.quoteType === "ETF"))
    .slice(0, 20)
    .map((x) => {
      const symbol = x.symbol!;
      const kr = krxBySymbol(symbol);
      return {
        symbol,
        srtnCd: kr ? symbol.slice(0, 6) : symbol,
        itmsNm: kr?.itms_nm ?? x.longname ?? x.shortname ?? symbol,
        mrktCtg: kr?.mrkt_ctg ?? x.exchDisp ?? "",
      };
    });
  return withPrices(targets);
}

/** 한 종목의 값을 받아 적는다. 바뀌었으면 true */
export async function refreshPrice(symbol: string): Promise<boolean> {
  const before = cachedPrice(symbol);
  const p = await fetchPrice(symbol);
  return before?.price !== p.price || before?.marketTime !== p.marketTime || before?.source !== p.source;
}

let refreshing: Promise<void> | null = null;

/**
 * 오래된(10분이 지난) 값, 또는 예전 판(금융위원회 · 키움)의 값을 뒤에서 다시 받는다 (기다리지 않는다).
 * 하나라도 바뀌었으면 화면들에 알린다
 */
export function refreshStalePricesInBackground(symbols: string[]) {
  if (refreshing || symbols.length === 0) return;
  const stale = [...new Set(symbols)].filter((s) => {
    const p = cachedPrice(s);
    return !p || p.source !== "yahoo" || Date.now() - Date.parse(p.fetchedAt) >= STALE_MS;
  });
  if (stale.length === 0) return;
  refreshing = (async () => {
    let changed = false;
    for (const symbol of stale) {
      try {
        changed = (await refreshPrice(symbol)) || changed;
      } catch {
        // 다음에 볼 때 다시 받는다
      }
    }
    if (changed) publish({ type: "ledger.changed", yearMonth: "" });
  })().finally(() => {
    refreshing = null;
  });
}

/** 테스트: 뒤에서 받는 것이 끝나기를 기다린다 */
export async function settleStocksForTests() {
  while (refreshing) await refreshing;
}
