import {
  LEGACY_REGION_CODES,
  REAL_ESTATE_AREA_TOLERANCE,
  REAL_ESTATE_MONTHS,
  parseRoadAddress,
  regionByCode,
  regionFromAddress,
  type RealEstateComplex,
  type RealEstateDeal,
  type RealEstateSearch,
  type RealEstateTarget,
} from "@famtable/shared";
import { getSettings } from "../../core/settings.js";
import { all, one, run } from "../../db/index.js";
import { currentYearMonth } from "./service.js";

/**
 * 국토교통부 아파트 매매 실거래가 (공공데이터포털). 시군구 코드(법정동코드 앞 5자리)와 계약년월로 그 달의 거래를 XML 로 준다.
 * 두 가지를 쓴다 (같은 인증키, 활용신청은 따로):
 *  - **상세 자료** (RTMSDataSvcAptTradeDev, https://www.data.go.kr/data/15126468/openapi.do): 도로명 · 건물번호가 있다 → 도로명 주소로 찾는다.
 *  - **기본 자료** (RTMSDataSvcAptTrade, https://www.data.go.kr/data/15126469/openapi.do): 상세를 활용신청하지 않았으면 이것으로 받는다.
 * 인증키는 관리자가 설정 → 공공데이터포털 에 넣는다.
 *
 * 가계부의 부동산 자산이 쓴다 (2026-11-26, 사용자가 정함: 실거래가를 가져와 차트와 함께 보인다. 처음에는 최근 1년이었다가
 * 같은 날 **10년**으로 늘렸고, **도로명 주소로도 찾게** 했다).
 * 받은 달은 real_estate_months 에 적어 둔다. 다시 받는 때: 최근 석 달은 12시간, 1년 안은 7일, 그 앞은 90일 (늦은 신고 · 해제가 드물어진다).
 * 기본 자료로 받아 둔 달은 상세 자료를 쓸 수 있게 되면 다시 받는다 (도로명이 없으니).
 * 찾을 때는 최근 1년만 바로 받고 나머지 달은 뒤에서 받는다 (10년이면 120번을 물어야 해서, 기다리게 하지 않는다)
 */

export class MolitError extends Error {}

const DETAIL_URL = "https://apis.data.go.kr/1613000/RTMSDataSvcAptTradeDev/getRTMSDataSvcAptTradeDev";
const BASIC_URL = "https://apis.data.go.kr/1613000/RTMSDataSvcAptTrade/getRTMSDataSvcAptTrade";
const TIMEOUT_MS = 15_000;
const PAGE_ROWS = 1000;
/** 바로 받는 달 (최근 1년) */
const NOW_MONTHS = 12;
const HOUR = 60 * 60 * 1000;
const NO_KEY =
  "실거래가를 가져오려면 공공데이터포털의 인증키가 있어야 합니다. 관리자가 설정 → 공공데이터포털 에 넣을 수 있습니다";
const AUTH_MESSAGE = "인증키가 맞지 않거나, 아파트 매매 실거래가 자료를 활용신청하지 않았습니다";
export const DETAIL_NEEDED =
  "도로명 주소로 찾으려면 공공데이터포털에서 '국토교통부_아파트 매매 실거래가 상세 자료'도 활용신청해야 합니다 (같은 인증키). 지금은 단지명으로만 찾습니다";

let fetchImpl: typeof fetch = fetch;
/** 테스트에서 실거래가 API 를 흉내 낸 것으로 바꿔 끼운다. null 이면 되돌린다 */
export function setMolitFetchForTests(fn: typeof fetch | null) {
  fetchImpl = fn ?? fetch;
  detailDeniedUntil = 0;
  detailOk = false;
}

export function molitEnabled(): boolean {
  return getSettings().molitApiKey.length > 0;
}

/** 포털은 인증키를 두 가지(Encoding / Decoding)로 준다. 어느 것을 넣어도 풀린 모양으로 쓴다 */
export function normalizeMolitKey(key: string): string {
  const trimmed = key.trim();
  if (!trimmed.includes("%")) return trimmed;
  try {
    return decodeURIComponent(trimmed);
  } catch {
    return trimmed;
  }
}

/** 상세 자료를 쓸 수 있는가: 거절당하면 한 시간 동안은 기본 자료만 쓴다 */
let detailDeniedUntil = 0;
let detailOk = false;
const detailAllowed = () => Date.now() >= detailDeniedUntil;

/** 적어 두는 한 건 */
export interface StoredDeal {
  umdNm: string;
  aptNm: string;
  jibun: string;
  area: number;
  date: string;
  amount: number;
  floor: number | null;
  buildYear: number | null;
  /** 도로명 (상세 자료에서만) */
  roadNm?: string;
  roadMain?: number | null;
  roadSub?: number | null;
}

class AuthError extends MolitError {}

export function decodeXml(text: string): string {
  return text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCharCode(Number(n)))
    .replace(/&amp;/g, "&")
    .trim();
}

export function xmlTag(xml: string, name: string): string | null {
  const m = xml.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`));
  return m ? decodeXml(m[1]!) : null;
}

/** 공공데이터포털의 관문이 막았는가 (<returnAuthMsg>SERVICE_KEY_IS_NOT_REGISTERED_ERROR</returnAuthMsg> 따위) */
export function portalRefusal(text: string): { auth: boolean; message: string } | null {
  const msg = xmlTag(text, "returnAuthMsg");
  if (!msg) return null;
  if (/SERVICE_KEY|REGISTERED|UNAUTHORIZED|SERVICE_ACCESS_DENIED/i.test(msg)) return { auth: true, message: msg };
  if (/LIMITED_NUMBER|EXCEED/i.test(msg))
    return { auth: false, message: "오늘 쓸 수 있는 공공데이터포털 API 의 횟수를 넘었습니다. 내일 다시 시도하세요" };
  return { auth: false, message: msg.slice(0, 200) };
}

const num = (v: string | null) => {
  const n = Number((v ?? "").trim());
  return (v ?? "").trim() !== "" && Number.isFinite(n) ? n : null;
};

/** 한 건의 XML 을 읽는다. 해제된 거래(cdealType 이 있는 것)와 읽을 수 없는 것은 버린다 */
export function parseDealItem(item: string): StoredDeal | null {
  if ((xmlTag(item, "cdealType") ?? "").trim()) return null;
  const year = Number(xmlTag(item, "dealYear"));
  const month = Number(xmlTag(item, "dealMonth"));
  const day = Number(xmlTag(item, "dealDay"));
  const amount = Number((xmlTag(item, "dealAmount") ?? "").replace(/[^\d]/g, ""));
  const area = Number(xmlTag(item, "excluUseAr"));
  const aptNm = (xmlTag(item, "aptNm") ?? "").trim();
  if (!year || !month || !day || !amount || !area || !aptNm) return null;
  const buildYear = Number(xmlTag(item, "buildYear"));
  const deal: StoredDeal = {
    umdNm: (xmlTag(item, "umdNm") ?? "").trim(),
    aptNm,
    jibun: (xmlTag(item, "jibun") ?? "").trim(),
    area: Math.round(area * 100) / 100,
    date: `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
    // 거래금액은 만원 단위다
    amount: amount * 10_000,
    floor: num(xmlTag(item, "floor")),
    buildYear: buildYear > 0 ? buildYear : null,
  };
  const roadNm = (xmlTag(item, "roadNm") ?? "").replace(/\s+/g, "");
  if (roadNm) {
    deal.roadNm = roadNm;
    deal.roadMain = num(xmlTag(item, "roadNmBonbun"));
    const sub = num(xmlTag(item, "roadNmBubun"));
    deal.roadSub = sub ? sub : null;
  }
  return deal;
}

/** 그 달의 한 쪽을 묻는다 */
async function askPage(
  url: string,
  key: string,
  lawdCd: string,
  dealYm: string,
  pageNo: number,
): Promise<{ items: StoredDeal[]; total: number }> {
  const query = new URLSearchParams({
    serviceKey: key,
    LAWD_CD: lawdCd,
    DEAL_YMD: dealYm,
    pageNo: String(pageNo),
    numOfRows: String(PAGE_ROWS),
  });
  let text: string;
  let status: number;
  try {
    const res = await fetchImpl(`${url}?${query.toString()}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    status = res.status;
    text = await res.text();
  } catch {
    throw new MolitError("실거래가 API 에 연결하지 못했습니다. 잠시 뒤에 다시 시도하세요");
  }
  const refusal = portalRefusal(text);
  if (refusal) throw refusal.auth ? new AuthError(AUTH_MESSAGE) : new MolitError(refusal.message);
  if (status === 401 || status === 403) throw new AuthError(AUTH_MESSAGE);
  if (status >= 400) throw new MolitError(`실거래가 API 가 답하지 않습니다 (${status})`);
  const code = xmlTag(text, "resultCode");
  if (code === null) throw new MolitError("실거래가 API 의 답을 읽지 못했습니다");
  if (!/^0+$/.test(code)) throw new MolitError(`실거래가 API: ${(xmlTag(text, "resultMsg") ?? code).slice(0, 200)}`);
  const items: StoredDeal[] = [];
  for (const m of text.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const deal = parseDealItem(m[1]!);
    if (deal) items.push(deal);
  }
  return { items, total: Number(xmlTag(text, "totalCount") ?? 0) };
}

/** 한 시군구 코드의 한 달을 다 받는다 (한 쪽에 1000건, 넘으면 다음 쪽) */
async function fetchCode(url: string, key: string, lawdCd: string, dealYm: string): Promise<StoredDeal[]> {
  const out: StoredDeal[] = [];
  for (let page = 1; page <= 20; page++) {
    const { items, total } = await askPage(url, key, lawdCd, dealYm, page);
    out.push(...items);
    if (page * PAGE_ROWS >= total) break;
  }
  return out;
}

type Source = "detail" | "basic";

/** 한 시군구의 한 달: 상세 자료로 받고, 쓸 수 없으면 기본 자료로. 새 코드가 비어 있으면 옛 코드로도 */
async function fetchMonth(key: string, lawdCd: string, ym: string): Promise<{ items: StoredDeal[]; source: Source }> {
  const dealYm = ym.replace("-", "");
  const codes = [lawdCd, ...(LEGACY_REGION_CODES[lawdCd] ?? [])];
  const run = async (url: string) => {
    let items = await fetchCode(url, key, codes[0]!, dealYm);
    if (items.length === 0) for (const old of codes.slice(1)) items = items.concat(await fetchCode(url, key, old, dealYm));
    return items;
  };
  if (detailAllowed()) {
    try {
      const items = await run(DETAIL_URL);
      detailOk = true;
      return { items, source: "detail" };
    } catch (err) {
      if (!(err instanceof AuthError)) throw err;
      // 상세 자료를 활용신청하지 않았다: 한동안 기본 자료로
      detailDeniedUntil = Date.now() + HOUR;
      detailOk = false;
    }
  }
  return { items: await run(BASIC_URL), source: "basic" };
}

/** "2026-11" 에서 n 달 앞 */
function addMonths(ym: string, delta: number): string {
  const [y, m] = ym.split("-").map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** 보는 기간의 달들, 최근 달부터 ("2026-11", "2026-10", … 120달) */
export function recentMonths(now = new Date()): string[] {
  const thisMonth = currentYearMonth(now);
  return Array.from({ length: REAL_ESTATE_MONTHS }, (_, i) => addMonths(thisMonth, -i));
}

interface MonthRow {
  deal_ym: string;
  fetched_at: string;
  source: Source;
}

/**
 * 받아 둔 달들의 상태 (언제 · 어느 자료로). 거래 목록(items)은 읽지 않는다: 시군구의 10년치라 크다.
 * 거래가 필요하면 cachedDeals 가 그 기간만 읽는다
 */
function readMonths(lawdCd: string): Map<string, MonthRow> {
  return new Map(
    all<MonthRow>("SELECT deal_ym, fetched_at, source FROM real_estate_months WHERE lawd_cd = ?", lawdCd).map((r) => [
      r.deal_ym,
      r,
    ]),
  );
}

function parseStored(text: string): StoredDeal[] {
  try {
    const v: unknown = JSON.parse(text);
    return Array.isArray(v) ? (v as StoredDeal[]) : [];
  } catch {
    return [];
  }
}

/** 적어 둔 최근 10년의 거래 (밖에 묻지 않는다) */
export function cachedDeals(lawdCd: string, now = new Date()): StoredDeal[] {
  const months = recentMonths(now);
  return all<{ items: string }>(
    "SELECT items FROM real_estate_months WHERE lawd_cd = ? AND deal_ym BETWEEN ? AND ?",
    lawdCd,
    months[months.length - 1]!,
    months[0]!,
  ).flatMap((r) => parseStored(r.items));
}

/** 그 달을 다시 받을 때가 되었는가 (k: 이번 달에서 몇 달 앞인가) */
function isStale(row: MonthRow | undefined, k: number, now: Date): boolean {
  if (!row) return true;
  // 기본 자료로 받아 둔 달은 상세 자료를 쓸 수 있으면 다시 받는다 (도로명이 없다)
  if (row.source === "basic" && detailOk && detailAllowed()) return true;
  const age = now.getTime() - Date.parse(row.fetched_at);
  return age > (k < 3 ? 12 * HOUR : k < 12 ? 7 * 24 * HOUR : 90 * 24 * HOUR);
}

async function fetchMonths(key: string, lawdCd: string, months: string[], now: Date): Promise<void> {
  let failure: unknown = null;
  const queue = [...months];
  const worker = async () => {
    for (let ym = queue.shift(); ym; ym = queue.shift()) {
      try {
        const { items, source } = await fetchMonth(key, lawdCd, ym);
        run(
          `INSERT INTO real_estate_months(lawd_cd, deal_ym, items, fetched_at, source) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(lawd_cd, deal_ym) DO UPDATE SET items = excluded.items, fetched_at = excluded.fetched_at, source = excluded.source`,
          lawdCd,
          ym,
          JSON.stringify(items),
          now.toISOString(),
          source,
        );
      } catch (err) {
        failure ??= err;
        // 인증키가 틀렸거나 횟수를 넘었으면 남은 달도 같다: 더 묻지 않는다
        if (err instanceof AuthError || (err instanceof MolitError && /횟수/.test(err.message))) queue.length = 0;
      }
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  if (failure) throw failure instanceof MolitError ? failure : new MolitError("실거래가를 가져오지 못했습니다");
}

/** 뒤에서 받는 중인 시군구 (같은 곳을 두 번 받지 않게) */
const filling = new Map<string, Promise<void>>();

/** 10년 가운데 받지 못했거나 오래된 달을 뒤에서 받는다 (기다리지 않는다) */
function fillInBackground(lawdCd: string, now: Date) {
  if (filling.has(lawdCd)) return;
  const key = normalizeMolitKey(getSettings().molitApiKey);
  if (!key) return;
  const have = readMonths(lawdCd);
  const stale = recentMonths(now).filter((ym, k) => isStale(have.get(ym), k, now));
  if (stale.length === 0) return;
  const job = fetchMonths(key, lawdCd, stale, now)
    .catch(() => {
      // 다음에 찾거나 볼 때 다시 받는다
    })
    .finally(() => filling.delete(lawdCd));
  filling.set(lawdCd, job);
}

/** 테스트: 뒤에서 받는 것이 끝나기를 기다린다 */
export async function settleBackgroundForTests() {
  while (filling.size) await Promise.all(filling.values());
}

/**
 * 최근 1년 가운데 받지 못했거나 오래된 달을 받아 적고 (기다린다), 그 앞의 달은 뒤에서 받는다.
 * partial: 10년 가운데 아직 한 번도 받지 못한 달이 있다. 최근 1년을 받지 못하면 MolitError (받은 달은 적어 둔다)
 */
export async function refreshRegion(lawdCd: string, now = new Date()): Promise<{ partial: boolean }> {
  const key = normalizeMolitKey(getSettings().molitApiKey);
  if (!key) throw new MolitError(NO_KEY);
  const months = recentMonths(now);
  const have = readMonths(lawdCd);
  const recentStale = months.slice(0, NOW_MONTHS).filter((ym, k) => isStale(have.get(ym), k, now));
  if (recentStale.length) await fetchMonths(key, lawdCd, recentStale, now);
  fillInBackground(lawdCd, now);
  const after = readMonths(lawdCd);
  return { partial: months.some((ym) => !after.has(ym)) };
}

const sameComplex = (d: StoredDeal, t: Pick<RealEstateTarget, "umdNm" | "aptNm" | "jibun">) =>
  d.aptNm === t.aptNm && d.umdNm === t.umdNm && d.jibun === t.jibun;

/** 그 집(같은 단지 · 같은 전용면적)의 거래, 날짜 순서 */
export function dealsFor(target: RealEstateTarget, deals: StoredDeal[]): RealEstateDeal[] {
  return deals
    .filter((d) => sameComplex(d, target) && Math.abs(d.area - target.area) <= REAL_ESTATE_AREA_TOLERANCE)
    .map((d) => ({ date: d.date, amount: d.amount, floor: d.floor, area: d.area }))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

/** 단지명 맞추기: 띄어쓰기와 '아파트'를 빼고 견준다 */
const compactName = (s: string) => s.replace(/\s+/g, "").replace(/아파트$|APT$/i, "").toLowerCase();

/**
 * 단지 찾기: 시군구에서 최근 10년 동안 거래가 있었던 단지 가운데 **단지명(또는 법정동)에 q 가 든 것, 또는 q 의 도로명 주소에 있는 것**.
 * 지역을 고르지 않았어도 q 가 "경기도 성남시 분당구 정자일로 95" 처럼 시군구로 시작하면 그 시군구에서 찾는다
 */
export async function searchComplexes(lawdCd: string, q: string): Promise<RealEstateSearch> {
  let text = q.trim();
  const fromAddress = regionFromAddress(text);
  if (fromAddress) {
    lawdCd = fromAddress.region.code;
    text = fromAddress.rest;
  }
  if (!regionByCode(lawdCd)) throw new MolitError("지역을 고르거나, 주소를 시/군/구부터 적으세요");
  const { partial } = await refreshRegion(lawdCd);

  const road = parseRoadAddress(text);
  const needle = compactName(text);
  const deals = cachedDeals(lawdCd);
  const hasRoadData = deals.some((d) => d.roadNm);
  const groups = new Map<string, RealEstateComplex & { areaSet: Set<number> }>();
  for (const d of deals) {
    const byName = !needle || `${compactName(d.aptNm)}${d.umdNm}`.includes(needle);
    const byRoad =
      !!road &&
      d.roadNm === road.road.replace(/\s+/g, "") &&
      (road.main === null || d.roadMain === road.main) &&
      (road.sub === null || (d.roadSub ?? 0) === road.sub);
    if (!byName && !byRoad) continue;
    const id = `${d.umdNm}|${d.aptNm}|${d.jibun}`;
    let g = groups.get(id);
    if (!g) {
      g = {
        umdNm: d.umdNm,
        aptNm: d.aptNm,
        jibun: d.jibun,
        road: null,
        areas: [],
        deals: 0,
        buildYear: d.buildYear,
        lastDeal: null,
        areaSet: new Set(),
      };
      groups.set(id, g);
    }
    g.deals++;
    g.areaSet.add(d.area);
    if (!g.lastDeal || d.date > g.lastDeal) g.lastDeal = d.date;
    if (!g.road && d.roadNm)
      g.road = `${d.roadNm}${d.roadMain ? ` ${d.roadMain}${d.roadSub ? `-${d.roadSub}` : ""}` : ""}`;
  }
  const complexes = [...groups.values()]
    .map(({ areaSet, ...g }) => ({ ...g, areas: mergeAreas([...areaSet]) }))
    .sort((a, b) => a.aptNm.localeCompare(b.aptNm, "ko") || a.umdNm.localeCompare(b.umdNm, "ko"))
    .slice(0, 100);
  return {
    lawdCd,
    complexes,
    partial,
    byRoad: !!road,
    notice: road && !hasRoadData ? DETAIL_NEEDED : null,
  };
}

/** 거의 같은 전용면적(± 0.5㎡)은 하나로 (거래마다 소수 끝자리가 다를 수 있다) */
function mergeAreas(areas: number[]): number[] {
  const out: number[] = [];
  for (const a of areas.sort((x, y) => x - y)) {
    if (out.length && a - out[out.length - 1]! <= REAL_ESTATE_AREA_TOLERANCE) continue;
    out.push(a);
  }
  return out;
}

/** 인증키로 상세 · 기본 실거래가를 각각 물어본다 (서울 종로구의 지난달) */
export async function molitCheck(key: string): Promise<{ basic: string; detail: string; ok: boolean }> {
  const ym = addMonths(currentYearMonth(), -1).replace("-", "");
  const ask = async (url: string) => {
    try {
      const { total } = await askPage(url, key, "11110", ym, 1);
      return { ok: true, text: `됩니다 (서울 종로구 ${ym.slice(0, 4)}-${ym.slice(4)} 거래 ${total}건)` };
    } catch (err) {
      return {
        ok: false,
        text: err instanceof AuthError ? "활용신청이 필요합니다" : err instanceof MolitError ? err.message : "확인하지 못했습니다",
      };
    }
  };
  const [basic, detail] = await Promise.all([ask(BASIC_URL), ask(DETAIL_URL)]);
  if (detail.ok) {
    detailOk = true;
    detailDeniedUntil = 0;
  }
  return { basic: basic.text, detail: detail.text, ok: basic.ok || detail.ok };
}

/** 적어 둔 달의 수 (테스트) */
export function cachedMonthCount(lawdCd: string): number {
  return Number(one<{ c: number }>("SELECT COUNT(*) AS c FROM real_estate_months WHERE lawd_cd = ?", lawdCd)?.c ?? 0);
}
