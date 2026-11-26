import {
  ASSETS_MAX,
  STOCK_ACCOUNTS,
  type PortfolioHolding,
  type StockAccount,
  type StockPortfolio,
  type AssetKind,
  type AssetShare,
  type LedgerAsset,
  type LedgerAssetMember,
  type RealEstateDealsView,
  type RealEstateTarget,
  type StockTarget,
  type User,
} from "@famtable/shared";
import type { z } from "zod";
import type { createAssetSchema, patchAssetSchema, portfolioSchema } from "@famtable/shared";
import { all, one, run } from "../../db/index.js";
import { newId } from "../../core/id.js";
import { publish } from "../../core/events.js";
import { LedgerError } from "./service.js";
import { cachedDeals, dealsFor, MolitError, molitEnabled, refreshRegion } from "./realEstate.js";
import { cachedPrice, krxSymbol, refreshPrice, refreshStalePricesInBackground } from "./stocks.js";
import { loanBalancesByOwner } from "./loans.js";

/**
 * 가계부의 자산 (2026-11-26, 사용자가 정함).
 *
 * 누가 무엇을 보는가: **가족 모두가 구성원별로 나눠 보고, 고치는 것은 등록한 사람만** 한다 (계정별로 나눠 입력. 모두 보고, 제 것만 입력).
 * 종류는 shared 의 ASSET_KINDS (같은 날 늘렸다: 예금 · 적금 · 주식 · 가상자산 · 펀드 · 연금 · 보험 · 부동산 · 보증금 · 자동차 …).
 * 값을 찾아 오는 것은 아파트(실거래가) · 주식 · 가상자산(현재가 × 수량)뿐이고, 나머지(퇴직연금(DB) 의 예상 액수 따위)는 직접 적는다.
 * 주식은 **계좌 하나가 자산 하나**다 (같은 날 바꿈: 계좌 단위로 여러 종목과 수량을 손으로 적는다. 계좌 구분은 일반 · 퇴직연금(DC) ·
 * 개인연금 · IRP · ISA). 계좌의 값 = 종목마다 (원화로 본 현재가 × 수량) + 예수금 · 예금성 상품.
 * 예전 판에서 종목 하나로 적은 주식은 그 종목 하나를 담은 계좌로 읽는다. 부동산은 국토교통부 실거래가에서 그 집(같은 단지 · 같은 전용면적)의 최근 10년 거래를 찾아
 * 가장 최근 거래를 값으로 쓰고, 호가를 적었으면 호가를 쓴다 (같은 날 사용자가 정함).
 * 주식은 종목과 수량을 적고, 최근 값 × 수량이 평가액이다 (같은 날 사용자가 정함: 현재가를 조사해 평가액을 적는다.
 * 같은 날 바꿈: yfinance(Yahoo Finance)의 현재가. 해외 주식은 원화로 바꾼 값: stocks.ts).
 * **지분**: 자산마다 구성원별 지분(%)을 두고 (더하면 100), 지분을 가진 구성원의 칸마다 '값 × 지분'으로 나온다.
 * 지분과 값은 등록한 사람만 고친다 (같은 날 사용자가 정함). 나누지 않은 자산은 등록한 사람 100%.
 * 바뀌면 가족 모두의 화면에 알린다
 */

const NOW_SQL = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";

function publishAssets() {
  publish({ type: "ledger.changed", yearMonth: "" });
}

interface AssetRow {
  id: string;
  owner_id: string;
  kind: AssetKind;
  name: string;
  balance: number;
  /** 부동산이면 그 집과 호가, 주식이면 종목과 수량 (JSON) */
  detail: string | null;
  /** 지분들 (JSON). 비어 있으면 등록한 사람 100% */
  shares: string;
  updated_at: string;
}

const ASSET_COLUMNS = "id, owner_id, kind, name, balance, detail, shares, updated_at";

/** DB 에 둔 부동산의 집과 호가 */
interface StoredDetail extends RealEstateTarget {
  askingPrice: number | null;
}

function parseJson(text: string | null): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function parseDetail(text: string | null): StoredDetail | null {
  const v = parseJson(text) as Partial<StoredDetail> | null;
  if (!v || typeof v.lawdCd !== "string" || typeof v.aptNm !== "string" || typeof v.area !== "number") return null;
  return {
    lawdCd: v.lawdCd,
    umdNm: String(v.umdNm ?? ""),
    aptNm: v.aptNm,
    jibun: String(v.jibun ?? ""),
    area: v.area,
    askingPrice: Number.isInteger(v.askingPrice) ? Number(v.askingPrice) : null,
  };
}

/** DB 에 둔 주식의 종목과 수량 */
interface StoredStock extends StockTarget {
  quantity: number;
}

function parseStock(text: string | null): StoredStock | null {
  const v = parseJson(text) as Partial<StoredStock> | null;
  if (!v || typeof v.srtnCd !== "string" || typeof v.quantity !== "number") return null;
  const mrktCtg = String(v.mrktCtg ?? "");
  return {
    // 예전 판(금융위원회 · 키움)은 6자리 코드만 적어 두었다: 국내 종목의 Yahoo 심볼로 바꿔 읽는다
    symbol: typeof v.symbol === "string" ? v.symbol : krxSymbol(v.srtnCd, mrktCtg),
    srtnCd: v.srtnCd,
    itmsNm: String(v.itmsNm ?? v.srtnCd),
    mrktCtg,
    ...(STOCK_ACCOUNTS.find((a) => a === v.account) ? { account: v.account } : {}),
    quantity: v.quantity,
  };
}

function parseShares(text: string, ownerId: string): AssetShare[] {
  const v = parseJson(text);
  const list = Array.isArray(v)
    ? (v as Partial<AssetShare>[])
        .filter((s) => typeof s.userId === "string" && typeof s.percent === "number" && s.percent > 0)
        .map((s) => ({ userId: s.userId!, percent: s.percent! }))
    : [];
  return list.length ? list : [{ userId: ownerId, percent: 100 }];
}

/** DB 에 둔 주식 계좌: 계좌 구분 · 예수금 · 종목들 (값은 읽을 때 붙인다) */
interface StoredPortfolio {
  account: StockAccount;
  cash: number;
  holdings: (Omit<StoredStock, "account">)[];
}

/** 주식 계좌를 읽는다. 예전 판(종목 하나 + 수량)이면 그 종목 하나를 담은 계좌로 */
function parsePortfolio(text: string | null): StoredPortfolio | null {
  const v = parseJson(text) as (Partial<StoredPortfolio> & { srtnCd?: unknown; account?: unknown }) | null;
  if (!v) return null;
  const account = STOCK_ACCOUNTS.find((a) => a === v.account) ?? "general";
  if (Array.isArray(v.holdings)) {
    const holdings = v.holdings
      .map((h) => parseStock(JSON.stringify(h)))
      .filter((h): h is StoredStock => h !== null)
      .map(({ account: _a, ...h }) => h);
    return { account, cash: Number.isInteger(v.cash) ? Number(v.cash) : 0, holdings };
  }
  const single = parseStock(text);
  if (!single) return null;
  const { account: _a, ...holding } = single;
  return { account, cash: 0, holdings: [holding] };
}

/** 계좌에 값을 붙인다: 종목마다 원화로 본 현재가 × 수량 */
function valuePortfolio(p: StoredPortfolio): StockPortfolio {
  const holdings: PortfolioHolding[] = p.holdings.map((h) => {
    const price = cachedPrice(h.symbol);
    return { ...h, price, value: price ? Math.round(price.krw * h.quantity) : 0 };
  });
  return { account: p.account, cash: p.cash, holdings };
}

function storedPortfolio(input: z.infer<typeof portfolioSchema>): StoredPortfolio {
  return {
    account: input.account,
    cash: input.cash ?? 0,
    holdings: input.holdings.map((h) => ({
      symbol: h.symbol,
      srtnCd: h.srtnCd,
      itmsNm: h.itmsNm,
      mrktCtg: h.mrktCtg,
      quantity: Math.round(h.quantity * 1e8) / 1e8,
    })),
  };
}

/** 계좌에 새로 들어온 종목들의 값을 받아 둔다 (스무 개까지는 기다리고, 나머지는 목록을 볼 때) */
async function warmPortfolio(p: StoredPortfolio, before: StoredPortfolio | null) {
  const had = new Set(before?.holdings.map((h) => h.symbol) ?? []);
  const fresh = p.holdings.filter((h) => !had.has(h.symbol) || !cachedPrice(h.symbol)).slice(0, 20);
  // 넷씩 함께 받는다 (스무 종목을 차례로 받으면 저장이 그만큼 늦어진다)
  const queue = [...fresh];
  const worker = async () => {
    for (let h = queue.shift(); h; h = queue.shift()) await warmPrice(h.symbol);
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
}

/** 소수 둘째 자리까지 */
const round2 = (n: number) => Math.round(n * 100) / 100;

/** 적어 둔 실거래를 시군구마다 한 번만 읽는다 */
type DealsCache = Map<string, ReturnType<typeof cachedDeals>>;

function rowToAsset(r: AssetRow, cache: DealsCache = new Map()): LedgerAsset {
  const shares = parseShares(r.shares, r.owner_id);
  const base = { id: r.id, ownerId: r.owner_id, kind: r.kind, name: r.name, shares, updatedAt: r.updated_at };
  const none = { realEstate: null, stock: null, portfolio: null };
  if (r.kind === "stock") {
    const stored = parsePortfolio(r.detail);
    if (!stored) return { ...base, ...none, balance: 0 };
    const portfolio = valuePortfolio(stored);
    // 종목마다의 평가액(해외 주식은 그때의 환율로 바꾼 값) + 예수금
    const balance = portfolio.holdings.reduce((a, h) => a + h.value, 0) + portfolio.cash;
    return { ...base, ...none, balance, portfolio };
  }
  if (r.kind === "crypto") {
    const stock = parseStock(r.detail);
    if (!stock) return { ...base, ...none, balance: 0 };
    const { account: _a, ...coin } = stock;
    const price = cachedPrice(coin.symbol);
    return { ...base, ...none, balance: price ? Math.round(price.krw * coin.quantity) : 0, stock: { ...coin, price } };
  }
  if (r.kind !== "real_estate") return { ...base, ...none, balance: Number(r.balance) };
  const detail = parseDetail(r.detail);
  if (!detail) return { ...base, ...none, balance: 0 };
  let deals = cache.get(detail.lawdCd);
  if (!deals) {
    deals = cachedDeals(detail.lawdCd);
    cache.set(detail.lawdCd, deals);
  }
  const latestDeal = dealsFor(detail, deals).at(-1) ?? null;
  return {
    ...base,
    balance: detail.askingPrice ?? latestDeal?.amount ?? 0,
    realEstate: { ...detail, latestDeal },
    stock: null,
    portfolio: null,
  };
}

/** 고치려는 자산: 등록한 사람의 것만 */
function getOwnAssetRow(user: User, id: string): AssetRow {
  const row = one<AssetRow>(
    `SELECT ${ASSET_COLUMNS} FROM ledger_assets WHERE id = ? AND owner_id = ? AND deleted_at IS NULL`,
    id,
    user.id,
  );
  // 남의 자산은 볼 수 있어도 고칠 수 없다
  if (!row) throw new LedgerError(404, "자산을 찾을 수 없습니다");
  return row;
}

/**
 * 가족의 자산을 구성원별로: 그 사람이 지분을 가진 자산들. 내 것이 맨 앞이고, 다른 구성원은 가입한 순서다.
 * 지금 활동하는 구성원과, 비활성이더라도 자산을 가진 구성원이 나온다
 */
export function listAssets(user: User): LedgerAssetMember[] {
  const cache: DealsCache = new Map();
  const assets = all<AssetRow>(
    `SELECT ${ASSET_COLUMNS} FROM ledger_assets WHERE deleted_at IS NULL ORDER BY sort, created_at`,
  ).map((r) => rowToAsset(r, cache));
  // 주식의 종가가 오래되었으면 뒤에서 다시 받는다 (바뀌면 화면들이 다시 받는다)
  refreshStalePricesInBackground(
    assets.flatMap((a) => [...(a.stock ? [a.stock.symbol] : []), ...(a.portfolio?.holdings.map((h) => h.symbol) ?? [])]),
  );
  const users = all<{ id: string; name: string; status: string }>(
    "SELECT id, name, status FROM users ORDER BY created_at",
  );
  const loans = loanBalancesByOwner();
  const members: LedgerAssetMember[] = [];
  for (const u of users) {
    const own = assets.filter((a) => a.shares.some((s) => s.userId === u.id));
    const mine = u.id === user.id;
    const loanBalance = loans.get(u.id) ?? 0;
    if (!mine && u.status !== "active" && own.length === 0 && loanBalance === 0) continue;
    members.push({ userId: u.id, name: u.name, mine, assets: own, loanBalance });
  }
  return [...members.filter((m) => m.mine), ...members.filter((m) => !m.mine)];
}

/** 지분을 확인한다: 가족의 구성원이어야 한다. 소수 둘째 자리로 맞춘다 */
function checkShares(shares: AssetShare[]): AssetShare[] {
  const known = new Set(all<{ id: string }>("SELECT id FROM users").map((u) => u.id));
  if (shares.some((s) => !known.has(s.userId))) throw new LedgerError(400, "지분을 가진 사람은 가족의 구성원이어야 합니다");
  return shares.map((s) => ({ userId: s.userId, percent: round2(s.percent) }));
}

function storedDetail(target: RealEstateTarget, askingPrice: number | null): StoredDetail {
  return {
    lawdCd: target.lawdCd,
    umdNm: target.umdNm,
    aptNm: target.aptNm,
    jibun: target.jibun,
    area: round2(target.area),
    askingPrice,
  };
}

/** 적어 둘 가상자산의 종목과 수량 */
function storedStock(target: StockTarget, quantity: number): StoredStock {
  return {
    symbol: target.symbol,
    srtnCd: target.srtnCd,
    itmsNm: target.itmsNm,
    mrktCtg: target.mrktCtg,
    quantity: Math.round(quantity * 1e8) / 1e8,
  };
}

/** 주식을 적은 뒤에 그 종목의 최근 종가를 받아 둔다 (받지 못해도 자산은 적힌다: 목록을 볼 때 다시 받는다) */
async function warmPrice(symbol: string) {
  try {
    await refreshPrice(symbol);
  } catch {
    // 목록을 볼 때 다시 받는다
  }
}

/** 부동산을 적은 뒤에 그 시군구의 실거래를 받아 둔다 (받지 못해도 자산은 적힌다: 실거래가 보기에서 다시 받는다) */
async function warmDeals(lawdCd: string) {
  if (!molitEnabled()) return;
  try {
    await refreshRegion(lawdCd);
  } catch {
    // 화면의 '실거래가'가 다시 받으면서 까닭을 보인다
  }
}

export async function createAsset(user: User, input: z.infer<typeof createAssetSchema>): Promise<LedgerAsset> {
  const count = Number(
    one<{ c: number }>(
      "SELECT COUNT(*) AS c FROM ledger_assets WHERE owner_id = ? AND deleted_at IS NULL",
      user.id,
    )?.c ?? 0,
  );
  if (count >= ASSETS_MAX) throw new LedgerError(400, `자산은 ${ASSETS_MAX}개까지 등록할 수 있습니다`);
  const shares = input.shares ? checkShares(input.shares) : [];
  const realEstate = input.kind === "real_estate" ? input.realEstate! : null;
  const stock = input.kind === "crypto" ? storedStock(input.stock!, input.quantity!) : null;
  const portfolio = input.kind === "stock" ? storedPortfolio(input.portfolio!) : null;
  const id = newId();
  const sort =
    Number(
      one<{ m: number | null }>("SELECT MAX(sort) AS m FROM ledger_assets WHERE owner_id = ?", user.id)?.m ?? -1,
    ) + 1;
  run(
    "INSERT INTO ledger_assets(id, owner_id, kind, name, balance, detail, shares, sort) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    id,
    user.id,
    input.kind,
    input.name,
    realEstate || stock || portfolio ? 0 : (input.balance ?? 0),
    realEstate
      ? JSON.stringify(storedDetail(realEstate, input.askingPrice ?? null))
      : stock
        ? JSON.stringify(stock)
        : portfolio
          ? JSON.stringify(portfolio)
          : null,
    JSON.stringify(shares),
    sort,
  );
  if (realEstate) await warmDeals(realEstate.lawdCd);
  if (stock) await warmPrice(stock.symbol);
  if (portfolio) await warmPortfolio(portfolio, null);
  publishAssets();
  return rowToAsset(getOwnAssetRow(user, id));
}

export async function updateAsset(
  user: User,
  id: string,
  patch: z.infer<typeof patchAssetSchema>,
): Promise<LedgerAsset> {
  const had = getOwnAssetRow(user, id);
  const isRealEstate = had.kind === "real_estate";
  const isStock = had.kind === "crypto";
  const isPortfolio = had.kind === "stock";
  if ((isRealEstate || isStock || isPortfolio) && patch.balance !== undefined)
    throw new LedgerError(
      400,
      isRealEstate ? "부동산의 값은 실거래가와 호가로 정합니다" : "주식 · 가상자산의 값은 현재가와 수량으로 정합니다",
    );
  if (!isPortfolio && patch.portfolio !== undefined) throw new LedgerError(400, "주식이 아니면 계좌를 적을 수 없습니다");
  if (!isRealEstate && (patch.realEstate !== undefined || patch.askingPrice !== undefined))
    throw new LedgerError(400, "부동산이 아니면 집과 호가를 적을 수 없습니다");
  if (!isStock && (patch.stock !== undefined || patch.quantity !== undefined))
    throw new LedgerError(400, "가상자산이 아니면 종목과 수량을 적을 수 없습니다");
  const hadStock = isStock ? parseStock(had.detail) : null;
  const nextStock =
    isStock && hadStock
      ? storedStock(patch.stock ?? hadStock, patch.quantity ?? hadStock.quantity)
      : null;
  const hadPortfolio = isPortfolio ? parsePortfolio(had.detail) : null;
  const nextPortfolio = isPortfolio
    ? patch.portfolio
      ? storedPortfolio(patch.portfolio)
      : hadPortfolio
    : null;
  const detail = parseDetail(had.detail);
  const nextDetail = isRealEstate
    ? storedDetail(
        patch.realEstate ?? detail ?? { lawdCd: "", umdNm: "", aptNm: "", jibun: "", area: 0 },
        patch.askingPrice !== undefined ? patch.askingPrice : (detail?.askingPrice ?? null),
      )
    : null;
  run(
    `UPDATE ledger_assets SET name = ?, balance = ?, detail = ?, shares = ?, updated_at = ${NOW_SQL} WHERE id = ?`,
    patch.name ?? had.name,
    isRealEstate || isStock || isPortfolio ? 0 : (patch.balance ?? Number(had.balance)),
    nextDetail
      ? JSON.stringify(nextDetail)
      : nextStock
        ? JSON.stringify(nextStock)
        : nextPortfolio
          ? JSON.stringify(nextPortfolio)
          : null,
    patch.shares ? JSON.stringify(checkShares(patch.shares)) : had.shares,
    id,
  );
  if (nextDetail && patch.realEstate) await warmDeals(nextDetail.lawdCd);
  if (nextStock && patch.stock) await warmPrice(nextStock.symbol);
  if (nextPortfolio && patch.portfolio) await warmPortfolio(nextPortfolio, hadPortfolio);
  publishAssets();
  return rowToAsset(getOwnAssetRow(user, id));
}

export function deleteAsset(user: User, id: string) {
  getOwnAssetRow(user, id);
  run(`UPDATE ledger_assets SET deleted_at = ${NOW_SQL} WHERE id = ?`, id);
  publishAssets();
}

/**
 * 부동산의 최근 10년 실거래 (같은 단지 · 같은 전용면적). 가족 누구나 본다.
 * 최근 1년의 오래된 달은 다시 받아 오고 그 앞은 뒤에서 받는다 (partial). 받지 못하면 적어 둔 것과 까닭을 돌려준다
 */
export async function assetDeals(id: string): Promise<RealEstateDealsView> {
  const row = one<AssetRow>(`SELECT ${ASSET_COLUMNS} FROM ledger_assets WHERE id = ? AND deleted_at IS NULL`, id);
  if (!row) throw new LedgerError(404, "자산을 찾을 수 없습니다");
  const detail = row.kind === "real_estate" ? parseDetail(row.detail) : null;
  if (!detail) throw new LedgerError(400, "부동산이 아닙니다");
  let error: string | null = null;
  let partial = false;
  try {
    ({ partial } = await refreshRegion(detail.lawdCd));
  } catch (err) {
    error = err instanceof MolitError ? err.message : "실거래가를 가져오지 못했습니다";
  }
  return { deals: dealsFor(detail, cachedDeals(detail.lawdCd)), partial, error };
}
