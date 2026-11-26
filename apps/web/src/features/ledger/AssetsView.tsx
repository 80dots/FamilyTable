import { lazy, Suspense, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Banknote,
  Bitcoin,
  Briefcase,
  Building2,
  Car,
  ChartPie,
  ChevronDown,
  Gem,
  HandCoins,
  Home,
  KeyRound,
  Landmark,
  Loader2,
  MapPinned,
  Package,
  Pencil,
  PiggyBank,
  Plus,
  ScrollText,
  Search,
  ShieldCheck,
  Trash2,
  TrendingUp,
  Wallet,
  X,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import {
  ASSET_KIND_GROUPS,
  ASSET_KIND_LABELS,
  STOCK_ACCOUNT_LABELS,
  STOCK_ACCOUNTS,
  isManualAssetKind,
  ASSET_NAME_MAX,
  REGION_SIDOS,
  REGIONS,
  assetShareOf,
  assetValueOf,
  regionByCode,
  regionLabel,
  type AssetKind,
  type AssetShare,
  type LedgerAsset,
  type LedgerAssetMember,
  type RealEstateComplex,
  type StockPrice,
  type PortfolioHolding,
  type StockAccount,
  type StockSearchItem,
  type StockTarget,
  type RealEstateTarget,
} from "@famtable/shared";
import { api, errorMessage } from "@/lib/api";
import { shortDay, won } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useAuth } from "@/app/auth";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { ErrorState, ListSkeleton } from "@/components/States";
import { Panel } from "@/components/Panel";
import { Badge } from "@/components/reui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from "@/components/ui/input-group";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemSeparator,
  ItemTitle,
} from "@/components/ui/item";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { WonInput } from "./WonInput";
import { NetWorthPanel } from "./NetWorthPanel";
import { ASSETS_KEY, areaLabel, manwon } from "./assetParts";
import { BreakdownList } from "./parts";

// 차트(recharts)는 크다: 부동산의 실거래가를 펼칠 때 · 자산 화면을 그릴 때에야 받는다
const RealEstateChart = lazy(() => import("./RealEstateChart"));
const CategoryChart = lazy(() => import("./CategoryChart"));

/**
 * 순자산의 구성 (2026-11-26, 사용자가 정함: 순자산의 구성을 한눈에 볼 수 있도록 파이차트를 더한다).
 * 가족의 자산(지분을 나눈 자산은 한 번)을 자산 종류의 묶음(ASSET_KIND_GROUPS)마다 더해 도넛으로 그리고,
 * 옆에 묶음마다 금액 · 몫(총자산에서), 그 아래에 대출(남은 원금)을 빼 순자산을 적는다.
 * 도넛은 가계부의 분류별 도넛(CategoryChart)을 그대로 쓴다. 색은 묶음을 따라간다 (묶음이 비어도 다른 묶음의 색이 바뀌지 않는다)
 */
function NetWorthComposition({ assets, loans }: { assets: LedgerAsset[]; loans: number }) {
  const total = assets.reduce((a, x) => a + Math.max(0, x.balance), 0);
  const rows = ASSET_KIND_GROUPS.map((g, i) => {
    const value = assets.filter((a) => g.kinds.includes(a.kind)).reduce((s, a) => s + Math.max(0, a.balance), 0);
    return {
      key: `g${i}`,
      label: g.label,
      total: value,
      share: total > 0 ? Math.round((value / total) * 100) : 0,
      color: `var(--chart-${i + 1})`,
    };
  }).filter((r) => r.total > 0);
  if (rows.length === 0) return null;
  return (
    <div className="flex flex-col gap-6 border-t pt-5 md:flex-row md:items-center md:justify-center md:gap-10">
      <div className="w-full shrink-0 md:w-1/2 md:max-w-[360px]">
        <Suspense
          fallback={<Skeleton className="mx-auto aspect-square w-full max-w-[220px] rounded-full md:max-w-[360px]" />}
        >
          <CategoryChart slices={rows.map((r) => ({ key: r.key, label: r.label, value: r.total, color: r.color }))} />
        </Suspense>
      </div>
      {/* 묶음별 목록은 가계부 카드의 분류별 목록(BreakdownList)과 같은 부품이다 */}
      <div className="flex min-w-0 flex-1 flex-col gap-3 md:max-w-sm">
        <BreakdownList title="순자산의 구성" rows={rows} />
        <dl className="flex flex-col gap-1.5 border-t pt-3 text-sm">
          <div className="flex items-baseline justify-between gap-3">
            <dt className="text-muted-foreground">대출 (남은 원금)</dt>
            <dd className="tabular-nums">{loans > 0 ? `− ${won(loans)}` : won(0)}</dd>
          </div>
          <div className="flex items-baseline justify-between gap-3">
            <dt className="font-medium">순자산</dt>
            <dd className="font-semibold tabular-nums">{won(total - loans)}</dd>
          </div>
        </dl>
      </div>
    </div>
  );
}

/** 자산 종류의 아이콘 */
const KIND_ICONS: Record<AssetKind, LucideIcon> = {
  deposit: Landmark,
  savings: PiggyBank,
  subscription: Home,
  cash: Banknote,
  stock: TrendingUp,
  crypto: Bitcoin,
  fund: ChartPie,
  bond: ScrollText,
  pension_db: Briefcase,
  pension_other: Wallet,
  insurance: ShieldCheck,
  real_estate: Building2,
  real_estate_other: MapPinned,
  lease_deposit: KeyRound,
  car: Car,
  gold: Gem,
  receivable: HandCoins,
  other: Package,
};

/** 직접 적는 종류의 금액 칸 이름과 이름 칸의 예 */
const MANUAL_FIELDS: Partial<Record<AssetKind, { amount: string; example: string }>> = {
  deposit: { amount: "현재 잔고", example: "생활비 통장" },
  savings: { amount: "현재 잔고 (낸 돈 + 이자)", example: "청년 적금" },
  subscription: { amount: "납입 총액", example: "주택청약종합저축" },
  cash: { amount: "금액", example: "CMA" },
  fund: { amount: "평가액", example: "글로벌 주식형 펀드" },
  bond: { amount: "평가액", example: "국고채 10년" },
  pension_db: { amount: "예상 퇴직급여", example: "회사 퇴직연금(DB)" },
  pension_other: { amount: "적립금 (평가액)", example: "연금저축보험" },
  insurance: { amount: "해지환급금", example: "저축보험" },
  real_estate_other: { amount: "현재 가치", example: "토지 · 상가 · 빌라" },
  lease_deposit: { amount: "보증금", example: "전세 보증금" },
  car: { amount: "현재 가치 (중고 시세)", example: "자동차" },
  gold: { amount: "평가액", example: "골드바" },
  receivable: { amount: "받을 돈", example: "동생에게 빌려준 돈" },
  other: { amount: "금액", example: "기타 자산" },
};

/** 지분 칸의 글자 → 숫자 (소수 둘째 자리까지) */
const percentOf = (text: string) => (text.trim() === "" ? 0 : Number(text));

// ---------------------------------------------------------------------------------------------
// 부동산 고르기 (지역 → 단지 → 전용면적)
// ---------------------------------------------------------------------------------------------

/**
 * 부동산(아파트) 고르기: 시/도와 시/군/구를 고르고, **단지명이나 도로명 주소**로 찾아(그 지역에서 최근 10년 동안 거래가 있었던 단지),
 * 단지와 전용면적을 고른다 (2026-11-26, 사용자가 정함: 10년으로 늘리고, 도로명 주소로도 찾는다).
 * 주소를 "경기도 성남시 분당구 정자일로 95" 처럼 시/군/구부터 적으면 지역을 고르지 않아도 된다 (찾으면 지역 고르개도 따라 바뀐다).
 * 처음 찾을 때 서버는 최근 1년만 바로 받고 나머지는 뒤에서 받는다: 그동안은 몇 초마다 다시 찾는다.
 * 지역은 shadcn 의 Select 두 개, 찾은 단지는 Item 을 단추로 쓴 목록 (대출 고르기 창과 같다)
 */
function RealEstatePicker({
  value,
  onChange,
}: {
  value: RealEstateTarget | null;
  onChange: (target: RealEstateTarget | null, complex: RealEstateComplex | null) => void;
}) {
  const status = useQuery({ queryKey: ["realEstate", "status"], queryFn: api.ledger.realEstateStatus });
  const start = value ? regionByCode(value.lawdCd) : undefined;
  const [sido, setSido] = useState(start?.sido ?? "");
  const [lawdCd, setLawdCd] = useState(value?.lawdCd ?? "");
  const [q, setQ] = useState(value?.aptNm ?? "");
  /** 찾기를 누른 때의 지역과 글 (찾기 결과는 이것으로 받는다) */
  const [asked, setAsked] = useState<{ lawdCd: string; q: string } | null>(null);
  const [complex, setComplex] = useState<RealEstateComplex | null>(
    value
      ? { umdNm: value.umdNm, aptNm: value.aptNm, jibun: value.jibun, road: null, areas: [value.area], deals: 0, buildYear: null, lastDeal: null }
      : null,
  );
  const search = useQuery({
    queryKey: ["realEstate", "complexes", asked?.lawdCd, asked?.q],
    queryFn: () => api.ledger.complexes(asked!.lawdCd, asked!.q),
    enabled: !!asked,
    // 10년 가운데 아직 받지 못한 달이 있으면 몇 초마다 다시 찾는다
    refetchInterval: (query) => (query.state.data?.partial ? 4000 : false),
    staleTime: 60_000,
  });
  // 주소에서 알아들은 시군구로 지역 고르개를 맞춘다
  const found = search.data;
  const foundRegion = found ? regionByCode(found.lawdCd) : undefined;
  if (foundRegion && found!.lawdCd !== lawdCd) {
    setSido(foundRegion.sido);
    setLawdCd(found!.lawdCd);
  }
  const regions = REGIONS.filter((r) => r.sido === sido);
  const canSearch = !!q.trim() && (!!lawdCd || /\s/.test(q.trim()));

  function pick(c: RealEstateComplex) {
    setComplex(c);
    const code = found?.lawdCd ?? lawdCd;
    onChange(
      c.areas.length === 1 ? { lawdCd: code, umdNm: c.umdNm, aptNm: c.aptNm, jibun: c.jibun, area: c.areas[0]! } : null,
      c,
    );
  }

  function reset() {
    setComplex(null);
    setAsked(null);
    onChange(null, null);
  }

  if (status.data && !status.data.enabled)
    return (
      <p className="text-muted-foreground rounded-lg border border-dashed p-3 text-sm break-keep">
        실거래가를 가져오려면 관리자가 설정 → 공공데이터포털 에 인증키를 넣어야 합니다.
      </p>
    );

  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-2 gap-2">
        <Select
          value={sido}
          onValueChange={(v) => {
            setSido(v);
            setLawdCd("");
            reset();
          }}
        >
          <SelectTrigger aria-label="시/도" className="w-full">
            <SelectValue placeholder="시/도" />
          </SelectTrigger>
          <SelectContent position="popper" className="max-h-72">
            <SelectGroup>
              {REGION_SIDOS.map((s) => (
                <SelectItem key={s} value={s}>
                  {s}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
        <Select
          value={lawdCd}
          disabled={!sido}
          onValueChange={(v) => {
            setLawdCd(v);
            reset();
          }}
        >
          <SelectTrigger aria-label="시/군/구" className="w-full">
            <SelectValue placeholder="시/군/구" />
          </SelectTrigger>
          <SelectContent position="popper" className="max-h-72">
            <SelectGroup>
              {regions.map((r) => (
                <SelectItem key={r.code} value={r.code}>
                  {r.name}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      </div>

      <div className="flex gap-2">
        <Input
          aria-label="단지명 또는 도로명 주소"
          placeholder="단지명 또는 도로명 주소"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              if (canSearch) setAsked({ lawdCd, q: q.trim() });
            }
          }}
        />
        <Button
          type="button"
          variant="outline"
          disabled={!canSearch || search.isFetching}
          onClick={() => setAsked({ lawdCd, q: q.trim() })}
        >
          {search.isFetching ? <Loader2 className="animate-spin" /> : <Search />}
          찾기
        </Button>
      </div>
      {search.isPending && asked && (
        <p className="text-muted-foreground text-xs">실거래가를 받는 중입니다 (처음에는 조금 걸립니다)</p>
      )}
      {search.error && (
        <p role="alert" className="text-destructive text-sm">
          {errorMessage(search.error)}
        </p>
      )}
      {found?.notice && <p className="text-muted-foreground text-xs break-keep">{found.notice}</p>}
      {found?.partial && (
        <p className="text-muted-foreground flex items-center gap-1.5 text-xs">
          <Loader2 className="size-3 animate-spin" />
          더 오래된 거래(10년)를 받는 중입니다
        </p>
      )}
      {found &&
        (found.complexes.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            {found.partial ? "아직 찾지 못했습니다" : "최근 10년 동안 거래가 있었던 단지 가운데 찾지 못했습니다"}
          </p>
        ) : (
          <ItemGroup className="max-h-56 gap-1.5 overflow-y-auto">
            {found.complexes.map((c) => {
              const on = complex?.aptNm === c.aptNm && complex.umdNm === c.umdNm && complex.jibun === c.jibun;
              return (
                <Item key={`${c.umdNm}|${c.aptNm}|${c.jibun}`} variant="outline" size="sm" asChild>
                  <button
                    type="button"
                    aria-pressed={on}
                    className={cn("hover:bg-muted/60 w-full text-left", on && "border-primary bg-primary/5")}
                    onClick={() => pick(c)}
                  >
                    <ItemContent className="min-w-0">
                      <ItemTitle className="max-w-full">
                        <span className="truncate">{c.aptNm}</span>
                      </ItemTitle>
                      <ItemDescription className="line-clamp-none">
                        {c.road ?? `${c.umdNm} ${c.jibun}`}
                        {c.road ? ` (${c.umdNm})` : ""}
                        {c.buildYear ? ` · ${c.buildYear}년` : ""} · 거래 {c.deals}건
                        {c.lastDeal ? ` · 최근 ${shortDay(c.lastDeal)}` : ""}
                      </ItemDescription>
                    </ItemContent>
                  </button>
                </Item>
              );
            })}
          </ItemGroup>
        ))}

      {complex && (
        <Field>
          <FieldLabel htmlFor="asset-area">전용면적</FieldLabel>
          <Select
            value={value ? String(value.area) : ""}
            onValueChange={(v) =>
              onChange(
                {
                  lawdCd: found?.lawdCd ?? lawdCd,
                  umdNm: complex.umdNm,
                  aptNm: complex.aptNm,
                  jibun: complex.jibun,
                  area: Number(v),
                },
                complex,
              )
            }
          >
            <SelectTrigger id="asset-area" className="w-full">
              <SelectValue placeholder="전용면적 고르기" />
            </SelectTrigger>
            <SelectContent position="popper">
              <SelectGroup>
                {complex.areas.map((a) => (
                  <SelectItem key={a} value={String(a)}>
                    {areaLabel(a)}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </Field>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// 주식 고르기
// ---------------------------------------------------------------------------------------------

/** 통화의 기호 (원화가 아니면 값 앞에 붙인다) */
const CURRENCY_SIGNS: Record<string, string> = { USD: "$", EUR: "€", JPY: "¥", GBP: "£", CNY: "¥", HKD: "HK$" };

/** 그 통화로 적은 값: 원화는 "173,700원", 달러는 "$232.50" */
function money(value: number, currency: string): string {
  if (currency === "KRW") return won(Math.round(value));
  const sign = CURRENCY_SIGNS[currency];
  const text = value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return sign ? `${sign}${text}` : `${text} ${currency}`;
}

/**
 * "173,700원 (11.26 15:30, +1.76%)" · 해외는 "$232.50 ≈ 325,500원 (11.26 05:00, +0.5%)".
 * 시각은 시장의 시각(한국 시각으로): 장중이면 그때의 값, 장이 끝났으면 종가의 시각
 */
function priceLabel(p: StockPrice): string {
  const rate = p.changeRate === null ? "" : `, ${p.changeRate > 0 ? "+" : ""}${p.changeRate}%`;
  const at = new Date(p.marketTime);
  const day = at.toLocaleDateString("ko-KR", { month: "numeric", day: "numeric", timeZone: "Asia/Seoul" }).replace(/\.\s*/g, ".").replace(/\.$/, "");
  const time = at.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Seoul" });
  const value = p.currency === "KRW" ? money(p.price, "KRW") : `${money(p.price, p.currency)} ≈ ${won(Math.round(p.krw))}`;
  return `${value} (${day} ${time}${rate})`;
}

/**
 * 주식 고르기 (2026-11-26, 사용자가 정함: 주식명과 수량을 적으면 현재가를 조사해 평가액을 적는다).
 * 같은 날 바꿈: yfinance(Yahoo Finance)로 등록할 때부터 찾고 현재가를 받는다. 한글 이름은 한국거래소 목록에서,
 * 종목코드(6자리) · 영문 이름 · 티커(AAPL)는 Yahoo 에서 찾는다. 해외 주식은 원화로 바꾼 값도 보인다.
 * 찾은 종목은 Item 을 단추로 쓴 목록 (부동산 고르기와 같다)
 */
function StockPicker({
  value,
  onChange,
  crypto = false,
}: {
  value: StockTarget | null;
  onChange: (target: StockSearchItem | null) => void;
  /** 가상자산을 찾는다 (같은 Yahoo Finance: BTC-KRW 따위) */
  crypto?: boolean;
}) {
  const [q, setQ] = useState(value?.itmsNm ?? "");
  const search = useMutation({ mutationFn: () => api.ledger.stocks(q.trim(), crypto ? "crypto" : "stock") });

  return (
    <div className="flex flex-col gap-3">
      <div className="flex gap-2">
        <Input
          aria-label={crypto ? "가상자산 이름 또는 기호" : "종목명, 종목코드 또는 티커"}
          placeholder={crypto ? "이름 또는 기호 (예: 비트코인, BTC)" : "종목명, 종목코드, 티커 (예: 삼성전자, AAPL)"}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              if (q.trim()) search.mutate();
            }
          }}
        />
        <Button type="button" variant="outline" disabled={!q.trim() || search.isPending} onClick={() => search.mutate()}>
          {search.isPending ? <Loader2 className="animate-spin" /> : <Search />}
          찾기
        </Button>
      </div>
      {search.error && (
        <p role="alert" className="text-destructive text-sm">
          {errorMessage(search.error)}
        </p>
      )}
      {search.data &&
        (search.data.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            {crypto ? "찾지 못했습니다 (영문 이름이나 기호로 찾아 보세요)" : "찾지 못했습니다 (해외 종목은 영문 이름이나 티커로 찾아 보세요)"}
          </p>
        ) : (
          <ItemGroup className="max-h-56 gap-1.5 overflow-y-auto">
            {search.data.map((s) => {
              const on = value?.symbol === s.symbol;
              return (
                <Item key={s.symbol} variant="outline" size="sm" asChild>
                  <button
                    type="button"
                    aria-pressed={on}
                    className={cn("hover:bg-muted/60 w-full text-left", on && "border-primary bg-primary/5")}
                    onClick={() => onChange(s)}
                  >
                    <ItemContent className="min-w-0">
                      <ItemTitle className="max-w-full">
                        <span className="truncate">{s.itmsNm}</span>
                      </ItemTitle>
                      <ItemDescription className="line-clamp-none tabular-nums">
                        {s.mrktCtg} {s.srtnCd}
                        {s.price ? ` · ${priceLabel(s.price)}` : ""}
                      </ItemDescription>
                    </ItemContent>
                  </button>
                </Item>
              );
            })}
          </ItemGroup>
        ))}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// 주식 계좌의 종목들
// ---------------------------------------------------------------------------------------------

/** 계좌 창에서 고치는 종목 한 줄 (수량은 적는 중의 글자) */
interface HoldingDraft {
  symbol: string;
  srtnCd: string;
  itmsNm: string;
  mrktCtg: string;
  quantity: string;
  /** 원화로 본 한 주의 값 (알면: 평가액 미리 보기) */
  krw: number | null;
}

/**
 * 주식 계좌의 종목들 (2026-11-26, 사용자가 정함: 주식은 계좌 단위로, 그 안에 여러 주식과 각각의 보유 수량을 손으로 적고 관리한다.
 * 퇴직연금(DC) 계좌에도 ETF 등 상품을 담는다). 줄마다 종목 이름 · 코드, 수량 칸, 평가액, 빼기(X).
 * '종목 추가'를 누르면 종목 찾기(StockPicker)가 열리고, 고르면 줄이 하나 늘어난다 (이미 있는 종목은 그 줄로).
 * 줄은 shadcn 의 InputGroup 과 Button 으로, 찾기는 주식 자산을 처음 만들던 때의 StockPicker 를 그대로 쓴다
 */
function HoldingsEditor({
  holdings,
  onChange,
}: {
  holdings: HoldingDraft[];
  onChange: (next: HoldingDraft[]) => void;
}) {
  const [adding, setAdding] = useState(holdings.length === 0);
  const set = (i: number, patch: Partial<HoldingDraft>) => onChange(holdings.map((h, j) => (j === i ? { ...h, ...patch } : h)));
  const total = holdings.reduce((a, h) => a + (h.krw !== null ? Math.round(h.krw * (Number(h.quantity) || 0)) : 0), 0);
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-2 flex w-full items-baseline justify-between text-sm font-medium">
        보유 종목
        {holdings.length > 0 && (
          <span className="text-muted-foreground text-xs font-normal tabular-nums">
            {holdings.length}종목 · {won(total)}
          </span>
        )}
      </legend>
      {holdings.map((h, i) => (
        <div key={h.symbol} className="flex items-center gap-2 rounded-lg border p-2">
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium">{h.itmsNm}</p>
            <p className="text-muted-foreground truncate text-xs tabular-nums">
              {h.srtnCd}
              {h.krw !== null && Number(h.quantity) > 0 ? ` · ${won(Math.round(h.krw * Number(h.quantity)))}` : ""}
            </p>
          </div>
          <InputGroup className="w-32 shrink-0">
            <InputGroupInput
              aria-label={`${h.itmsNm} 수량`}
              inputMode="decimal"
              autoComplete="off"
              className="text-right tabular-nums"
              placeholder="수량"
              value={h.quantity}
              onChange={(e) => {
                const v = e.target.value.replace(/[^\d.]/g, "");
                if (/^\d{0,9}(\.\d{0,8})?$/.test(v)) set(i, { quantity: v });
              }}
            />
            <InputGroupAddon align="inline-end">
              <InputGroupText>주</InputGroupText>
            </InputGroupAddon>
          </InputGroup>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={`${h.itmsNm} 빼기`}
            title="빼기"
            onClick={() => onChange(holdings.filter((_, j) => j !== i))}
          >
            <X />
          </Button>
        </div>
      ))}
      {adding ? (
        <div className="flex flex-col gap-2 rounded-lg border border-dashed p-2">
          <StockPicker
            value={null}
            onChange={(picked) => {
              if (!picked) return;
              if (!holdings.some((h) => h.symbol === picked.symbol))
                onChange([
                  ...holdings,
                  {
                    symbol: picked.symbol,
                    srtnCd: picked.srtnCd,
                    itmsNm: picked.itmsNm,
                    mrktCtg: picked.mrktCtg,
                    quantity: "",
                    krw: picked.price?.krw ?? null,
                  },
                ]);
              setAdding(false);
            }}
          />
          {holdings.length > 0 && (
            <Button type="button" variant="ghost" size="sm" className="self-end" onClick={() => setAdding(false)}>
              닫기
            </Button>
          )}
        </div>
      ) : (
        <Button type="button" variant="outline" size="sm" className="self-start" onClick={() => setAdding(true)}>
          <Plus />
          종목 추가
        </Button>
      )}
    </fieldset>
  );
}

/**
 * 계좌를 펼치면 보이는 보유 종목 표: 종목 · 수량 · 현재가(등락) · 평가액, 맨 아래에 예수금.
 * shadcn 의 Table 부품 (대출의 납입 내역 표와 같은 모양). 휴대폰에서는 현재가 열을 감춘다
 */
function HoldingsTable({ holdings, cash }: { holdings: PortfolioHolding[]; cash: number }) {
  if (holdings.length === 0 && cash === 0)
    return <p className="text-muted-foreground rounded-lg border border-dashed p-3 text-center text-sm">담은 종목이 없습니다</p>;
  return (
    <div className="overflow-x-auto rounded-lg border">
      <table className="w-full text-sm">
        <TableHeader className="bg-muted">
          <TableRow>
            <TableHead>종목</TableHead>
            <TableHead className="text-right">수량</TableHead>
            <TableHead className="hidden text-right sm:table-cell">현재가</TableHead>
            <TableHead className="text-right">평가액</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {holdings.map((h) => (
            <TableRow key={h.symbol}>
              <TableCell className="max-w-40">
                <span className="block truncate">{h.itmsNm}</span>
                <span className="text-muted-foreground text-xs">{h.srtnCd}</span>
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {h.quantity.toLocaleString("ko-KR", { maximumFractionDigits: 8 })}
              </TableCell>
              <TableCell className="hidden text-right tabular-nums sm:table-cell">
                {h.price ? (
                  <>
                    {money(h.price.price, h.price.currency)}
                    {h.price.changeRate !== null && (
                      <span className="text-muted-foreground block text-xs">
                        {h.price.changeRate > 0 ? "+" : ""}
                        {h.price.changeRate}%
                      </span>
                    )}
                  </>
                ) : (
                  "—"
                )}
              </TableCell>
              <TableCell className="text-right font-medium tabular-nums">{h.price ? won(h.value) : "—"}</TableCell>
            </TableRow>
          ))}
          {cash > 0 && (
            <TableRow>
              <TableCell colSpan={2} className="text-muted-foreground">
                예수금 · 예금성 상품
              </TableCell>
              <TableCell className="hidden sm:table-cell" />
              <TableCell className="text-right font-medium tabular-nums">{won(cash)}</TableCell>
            </TableRow>
          )}
        </TableBody>
      </table>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// 지분
// ---------------------------------------------------------------------------------------------

/**
 * 지분 (2026-11-26, 사용자가 정함: 지분을 등록해 다른 구성원과 나눈다). 구성원마다 % 칸 (shadcn 의 InputGroup).
 * 빈 칸은 0%. 더해서 100% 여야 저장할 수 있다
 */
function SharesField({
  members,
  values,
  onChange,
}: {
  members: { userId: string; name: string }[];
  values: Record<string, string>;
  onChange: (values: Record<string, string>) => void;
}) {
  const sum = Math.round(members.reduce((a, m) => a + percentOf(values[m.userId] ?? ""), 0) * 100) / 100;
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-2 flex w-full items-baseline justify-between text-sm font-medium">
        지분
        <span
          className={cn("text-xs font-normal tabular-nums", sum === 100 ? "text-muted-foreground" : "text-destructive")}
        >
          합계 {sum}%
        </span>
      </legend>
      {members.map((m) => (
        <div key={m.userId} className="flex items-center gap-3">
          <label htmlFor={`share-${m.userId}`} className="min-w-0 flex-1 truncate text-sm">
            {m.name}
          </label>
          <InputGroup className="w-28">
            <InputGroupInput
              id={`share-${m.userId}`}
              inputMode="decimal"
              autoComplete="off"
              className="text-right tabular-nums"
              placeholder="0"
              value={values[m.userId] ?? ""}
              onChange={(e) => {
                const v = e.target.value.replace(/[^\d.]/g, "");
                if (/^\d{0,3}(\.\d{0,2})?$/.test(v)) onChange({ ...values, [m.userId]: v });
              }}
            />
            <InputGroupAddon align="inline-end">
              <InputGroupText>%</InputGroupText>
            </InputGroupAddon>
          </InputGroup>
        </div>
      ))}
    </fieldset>
  );
}

// ---------------------------------------------------------------------------------------------
// 자산 추가 / 고치기
// ---------------------------------------------------------------------------------------------

/**
 * 자산 추가 / 자산 고치기. 예금은 이름과 현재 잔고, 부동산은 집(지역 · 단지 · 전용면적)과 이름, 호가(손으로, 없어도 된다),
 * 지분을 적는다 (2026-11-26, 사용자가 정함: 부동산은 최근 실거래가를 자동으로, 호가는 손으로 적는다).
 * 창은 shadcn 의 Dialog, 칸은 Field 와 Select · Input · InputGroup 이다 (대출 창과 같은 구성)
 */
function AssetDialog({
  asset,
  members,
  meId,
  onClose,
}: {
  asset: LedgerAsset | null;
  members: { userId: string; name: string }[];
  meId: string;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [kind, setKind] = useState<AssetKind>(asset?.kind ?? "deposit");
  const [name, setName] = useState(asset?.name ?? "");
  const [balance, setBalance] = useState<number | null>(asset && isManualAssetKind(asset.kind) ? asset.balance : null);
  const [target, setTarget] = useState<RealEstateTarget | null>(
    asset?.realEstate
      ? {
          lawdCd: asset.realEstate.lawdCd,
          umdNm: asset.realEstate.umdNm,
          aptNm: asset.realEstate.aptNm,
          jibun: asset.realEstate.jibun,
          area: asset.realEstate.area,
        }
      : null,
  );
  /** 고치는 부동산이면 처음에는 고른 집만 보이고, '다시 고르기'로 찾는다 */
  const [repick, setRepick] = useState(!asset?.realEstate);
  const [asking, setAsking] = useState<number | null>(asset?.realEstate?.askingPrice ?? null);
  const [stock, setStock] = useState<StockTarget | null>(
    asset?.stock
      ? { symbol: asset.stock.symbol, srtnCd: asset.stock.srtnCd, itmsNm: asset.stock.itmsNm, mrktCtg: asset.stock.mrktCtg }
      : null,
  );
  /** 주식 계좌의 구분 (2026-11-26, 사용자가 정함: 일반주식 · 퇴직연금(DC) · 개인연금주식 · 퇴직연금(DB)) */
  const [account, setAccount] = useState<StockAccount>(asset?.portfolio?.account ?? "general");
  /** 주식 계좌의 종목들과 예수금 (같은 날 사용자가 정함: 계좌 단위로 여러 종목과 수량을 적는다) */
  const [holdings, setHoldings] = useState<HoldingDraft[]>(
    () =>
      asset?.portfolio?.holdings.map((h) => ({
        symbol: h.symbol,
        srtnCd: h.srtnCd,
        itmsNm: h.itmsNm,
        mrktCtg: h.mrktCtg,
        quantity: String(h.quantity),
        krw: h.price?.krw ?? null,
      })) ?? [],
  );
  const [cash, setCash] = useState<number | null>(asset?.portfolio ? asset.portfolio.cash || null : null);
  /** 고르면서 받은 원화로 본 한 개의 값 (평가액 미리 보기) */
  const [stockPrice, setStockPrice] = useState<number | null>(asset?.stock?.price?.krw ?? null);
  const [quantity, setQuantity] = useState(asset?.stock ? String(asset.stock.quantity) : "");
  const [restock, setRestock] = useState(!asset?.stock);
  const [shares, setShares] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      (asset?.shares ?? [{ userId: meId, percent: 100 }]).map((s) => [s.userId, String(s.percent)]),
    ),
  );
  const [confirmDelete, setConfirmDelete] = useState(false);

  const isRealEstate = kind === "real_estate";
  /** 종목 하나와 수량 (가상자산) */
  const isCrypto = kind === "crypto";
  /** 주식 계좌 */
  const isPortfolio = kind === "stock";
  /** 이름을 적지 않은 계좌는 계좌 구분의 이름으로 */
  const nameValue = name.trim() || (isPortfolio ? STOCK_ACCOUNT_LABELS[account] : "");
  const manual = MANUAL_FIELDS[kind];
  const quantityValue = quantity.trim() === "" ? null : Number(quantity);
  const shareList: AssetShare[] = members
    .map((m) => ({ userId: m.userId, percent: percentOf(shares[m.userId] ?? "") }))
    .filter((s) => s.percent > 0);
  const shareSum = Math.round(shareList.reduce((a, s) => a + s.percent, 0) * 100) / 100;
  const problem = !nameValue
    ? "이름을 적으세요"
    : isPortfolio && holdings.some((h) => !(Number(h.quantity) > 0))
      ? "종목마다 수량을 적으세요"
    : isRealEstate && !target
      ? "집(지역 · 단지 · 전용면적)을 고르세요"
      : isCrypto && !stock
        ? "가상자산을 고르세요"
        : isCrypto && !(quantityValue && quantityValue > 0)
          ? "수량을 적으세요"
          : manual && balance === null
        ? `${manual.amount}을(를) 적으세요`
        : isRealEstate && shareSum !== 100
          ? "지분을 더하면 100% 여야 합니다"
          : null;

  /** 서버에 보낼 계좌 */
  const portfolio = () => ({
    account,
    cash: cash ?? 0,
    holdings: holdings.map((h) => ({
      symbol: h.symbol,
      srtnCd: h.srtnCd,
      itmsNm: h.itmsNm,
      mrktCtg: h.mrktCtg,
      quantity: Number(h.quantity),
    })),
  });
  const save = useMutation({
    mutationFn: async () => {
      // 고칠 때와 더할 때의 본문은 종류(kind)만 다르다
      const body = isRealEstate
        ? { name: nameValue, realEstate: target!, askingPrice: asking, shares: shareList }
        : isPortfolio
          ? { name: nameValue, portfolio: portfolio() }
          : isCrypto
            ? { name: nameValue, stock: stock!, quantity: quantityValue! }
            : { name: nameValue, balance: balance ?? 0 };
      return asset ? api.ledger.updateAsset(asset.id, body) : api.ledger.createAsset({ kind, ...body });
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ASSETS_KEY });
      onClose();
    },
  });
  const busy = save.isPending;
  /** 처음 저장하려 하기 전에는 빈칸을 탓하지 않는다 */
  const [tried, setTried] = useState(false);

  function submit(e: FormEvent) {
    e.preventDefault();
    setTried(true);
    if (!problem) save.mutate();
  }

  const region = target ? regionByCode(target.lawdCd) : undefined;

  return (
    <>
      <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{asset ? "자산 고치기" : "자산 추가"}</DialogTitle>
            <DialogDescription className="sr-only">
              자산의 종류와 이름, 아파트면 집과 호가 · 지분, 주식이면 계좌와 보유 종목 · 수량 · 예수금, 가상자산이면 종목과 수량, 그 밖은 금액을 적습니다.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={submit} className="flex flex-col gap-4">
            <FieldGroup className="gap-4">
              {!asset && (
                <Field>
                  <FieldLabel htmlFor="asset-kind">종류</FieldLabel>
                  {/* 연금 묶음의 '퇴직연금(DC)' · '개인연금 (주식 · ETF)' 은 그 계좌 구분의 주식 계좌다 (같은 날 사용자가 정함: 퇴직연금(DC) 을 추가하고 그 안에 ETF 등을 담는다) */}
                  <Select
                    value={kind === "stock" && account !== "general" ? `stock:${account}` : kind}
                    onValueChange={(v) => {
                      if (v.startsWith("stock:")) {
                        setKind("stock");
                        setAccount(v.slice(6) as StockAccount);
                      } else {
                        setKind(v as AssetKind);
                        if (v === "stock") setAccount("general");
                      }
                    }}
                  >
                    <SelectTrigger id="asset-kind" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    {/* 종류가 많아 묶음으로 나눈다 (예금 · 현금 / 투자 / 연금 · 보험 / 부동산 / 그 밖) */}
                    <SelectContent position="popper" className="max-h-80">
                      {ASSET_KIND_GROUPS.map((g) => (
                        <SelectGroup key={g.label}>
                          <SelectLabel>{g.label}</SelectLabel>
                          {g.label === "연금 · 보험" && (
                            <>
                              <SelectItem value="stock:dc">퇴직연금(DC)</SelectItem>
                              <SelectItem value="stock:irp">IRP</SelectItem>
                              <SelectItem value="stock:personal_pension">개인연금 (주식 · ETF)</SelectItem>
                            </>
                          )}
                          {g.kinds.map((k) => (
                            <SelectItem key={k} value={k}>
                              {k === "stock" ? "주식 (계좌)" : ASSET_KIND_LABELS[k]}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
              )}

              {/* 주식의 계좌 구분. 퇴직연금(DB) 는 종목이 아니라 예상 액수를 직접 적는다 (자산 종류가 바뀐다) */}
              {!asset && (kind === "stock" || kind === "pension_db") && (
                <Field>
                  <FieldLabel htmlFor="asset-account">계좌</FieldLabel>
                  <Select
                    value={kind === "pension_db" ? "db" : account}
                    onValueChange={(v) => {
                      if (v === "db") setKind("pension_db");
                      else {
                        setKind("stock");
                        setAccount(v as StockAccount);
                      }
                    }}
                  >
                    <SelectTrigger id="asset-account" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent position="popper">
                      <SelectGroup>
                        {STOCK_ACCOUNTS.map((a) => (
                          <SelectItem key={a} value={a}>
                            {STOCK_ACCOUNT_LABELS[a]}
                          </SelectItem>
                        ))}
                        <SelectItem value="db">퇴직연금(DB) · 예상 액수 직접 입력</SelectItem>
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </Field>
              )}
              {asset && kind === "stock" && (
                <Field>
                  <FieldLabel htmlFor="asset-account">계좌</FieldLabel>
                  <Select value={account} onValueChange={(v) => setAccount(v as StockAccount)}>
                    <SelectTrigger id="asset-account" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent position="popper">
                      <SelectGroup>
                        {STOCK_ACCOUNTS.map((a) => (
                          <SelectItem key={a} value={a}>
                            {STOCK_ACCOUNT_LABELS[a]}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </Field>
              )}

              {isRealEstate &&
                (repick ? (
                  <RealEstatePicker
                    value={target}
                    onChange={(next, complex) => {
                      setTarget(next);
                      // 이름을 적지 않았으면 단지명을 넣어 둔다
                      if (complex && !name.trim()) setName(complex.aptNm.slice(0, ASSET_NAME_MAX));
                    }}
                  />
                ) : (
                  target && (
                    <div className="bg-muted/50 flex items-center gap-3 rounded-lg p-3 text-sm">
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-medium">{target.aptNm}</p>
                        <p className="text-muted-foreground truncate text-xs">
                          {region ? regionLabel(region) : target.lawdCd} {target.umdNm} {target.jibun} ·{" "}
                          {areaLabel(target.area)}
                        </p>
                      </div>
                      <Button type="button" variant="outline" size="sm" onClick={() => setRepick(true)}>
                        다시 고르기
                      </Button>
                    </div>
                  )
                ))}

              {isPortfolio && <HoldingsEditor holdings={holdings} onChange={setHoldings} />}

              {isCrypto &&
                (restock ? (
                  <StockPicker
                    value={stock}
                    crypto
                    onChange={(s) => {
                      setStock(s ? { symbol: s.symbol, srtnCd: s.srtnCd, itmsNm: s.itmsNm, mrktCtg: s.mrktCtg } : null);
                      setStockPrice(s?.price?.krw ?? null);
                      // 이름을 적지 않았거나 고른 종목의 이름이었으면 새 종목의 이름을 넣는다
                      if (s && (!name.trim() || name === stock?.itmsNm)) setName(s.itmsNm.slice(0, ASSET_NAME_MAX));
                    }}
                  />
                ) : (
                  stock && (
                    <div className="bg-muted/50 flex items-center gap-3 rounded-lg p-3 text-sm">
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-medium">{stock.itmsNm}</p>
                        <p className="text-muted-foreground truncate text-xs">
                          {stock.mrktCtg} {stock.srtnCd}
                        </p>
                      </div>
                      <Button type="button" variant="outline" size="sm" onClick={() => setRestock(true)}>
                        다시 고르기
                      </Button>
                    </div>
                  )
                ))}

              <Field>
                <FieldLabel htmlFor="asset-name">이름</FieldLabel>
                <Input
                  id="asset-name"
                  autoFocus={!asset && !isRealEstate}
                  maxLength={ASSET_NAME_MAX}
                  placeholder={
                    isRealEstate
                      ? "우리 집"
                      : isCrypto
                        ? "비트코인"
                        : isPortfolio
                          ? `${STOCK_ACCOUNT_LABELS[account]} (예: OO증권 ${account === "general" ? "일반계좌" : "계좌"})`
                          : (manual?.example ?? "")
                  }
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </Field>

              {isRealEstate ? (
                <>
                  <Field>
                    <FieldLabel htmlFor="asset-asking">호가 (선택)</FieldLabel>
                    <WonInput id="asset-asking" value={asking} onChange={setAsking} />
                  </Field>
                  <SharesField members={members} values={shares} onChange={setShares} />
                </>
              ) : isPortfolio ? (
                <Field>
                  <FieldLabel htmlFor="asset-cash">예수금 · 예금성 상품 (선택)</FieldLabel>
                  <WonInput id="asset-cash" value={cash} onChange={setCash} />
                </Field>
              ) : isCrypto ? (
                <Field>
                  <FieldLabel htmlFor="asset-quantity">수량</FieldLabel>
                  <InputGroup>
                    <InputGroupInput
                      id="asset-quantity"
                      inputMode="decimal"
                      autoComplete="off"
                      className="text-right tabular-nums"
                      value={quantity}
                      onChange={(e) => {
                        const v = e.target.value.replace(/[^\d.]/g, "");
                        // 소수 여덟째 자리까지
                        if (/^\d{0,9}(\.\d{0,8})?$/.test(v)) setQuantity(v);
                      }}
                    />
                    <InputGroupAddon align="inline-end">
                      <InputGroupText>개</InputGroupText>
                    </InputGroupAddon>
                  </InputGroup>
                  {stockPrice !== null && quantityValue ? (
                    <p className="text-muted-foreground text-xs tabular-nums">
                      평가액 {won(Math.round(stockPrice * quantityValue))} ({won(Math.round(stockPrice))} × {quantityValue.toLocaleString("ko-KR", { maximumFractionDigits: 8 })}개)
                    </p>
                  ) : null}
                </Field>
              ) : (
                <Field>
                  <FieldLabel htmlFor="asset-balance">{manual?.amount ?? "금액"}</FieldLabel>
                  <WonInput id="asset-balance" autoFocus={!!asset} value={balance} onChange={setBalance} />
                </Field>
              )}
            </FieldGroup>

            {(save.error || (tried && problem)) && (
              <p role="alert" className="text-destructive text-sm">
                {save.error ? errorMessage(save.error) : problem}
              </p>
            )}
            <div className="flex gap-2">
              {asset && (
                <Button
                  type="button"
                  variant="destructive"
                  size="lg"
                  aria-label="자산 지우기"
                  title="자산 지우기"
                  disabled={busy}
                  onClick={() => setConfirmDelete(true)}
                >
                  <Trash2 />
                </Button>
              )}
              <Button type="submit" size="lg" className="flex-1" disabled={busy}>
                {busy && <Loader2 className="animate-spin" />}
                {asset ? "저장" : "자산 추가"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
      {asset && confirmDelete && (
        <ConfirmDialog
          title={`"${asset.name}" 자산을 지울까요?`}
          description={
            asset.shares.length > 1 ? "지분을 나눈 구성원의 칸에서도 함께 사라집니다." : "적어 둔 값이 함께 지워집니다."
          }
          action="지우기"
          onConfirm={async () => {
            await api.ledger.deleteAsset(asset.id);
            await qc.invalidateQueries({ queryKey: ASSETS_KEY });
            toast.success("자산을 지웠습니다");
            onClose();
          }}
          onClose={() => setConfirmDelete(false)}
        />
      )}
    </>
  );
}

// ---------------------------------------------------------------------------------------------
// 구성원의 칸
// ---------------------------------------------------------------------------------------------

/**
 * 자산 한 줄. 이 구성원의 몫(값 × 지분)을 보인다. 지분을 나눈 자산에는 '지분 n%'가 붙는다.
 * 부동산은 최근 실거래(날짜)와 호가를 적고, 펼치면(▾) 최근 1년의 실거래가 차트가 보인다.
 * 고치기(연필)는 내 칸의, 내가 등록한 자산에만 있다
 */
function AssetRow({
  asset,
  member,
  canEdit,
  ownerName,
  onEdit,
}: {
  asset: LedgerAsset;
  member: LedgerAssetMember;
  canEdit: boolean;
  ownerName: string | null;
  onEdit: () => void;
}) {
  const [open, setOpen] = useState(false);
  const share = assetShareOf(asset, member.userId);
  const value = assetValueOf(asset, member.userId);
  const re = asset.realEstate;
  const details: string[] = [];
  if (re) {
    details.push(areaLabel(re.area));
    details.push(
      re.latestDeal ? `실거래 ${manwon(re.latestDeal.amount)} (${shortDay(re.latestDeal.date)})` : "최근 10년 실거래 없음",
    );
    if (re.askingPrice !== null) details.push(`호가 ${manwon(re.askingPrice)}`);
  }
  const st = asset.stock;
  if (st) {
    details.push(`${st.quantity.toLocaleString("ko-KR", { maximumFractionDigits: 8 })}${asset.kind === "crypto" ? "개" : "주"}`);
    details.push(st.price ? priceLabel(st.price) : "시세를 아직 받지 못했습니다");
  }
  const pf = asset.portfolio;
  if (pf) {
    details.push(pf.holdings.length ? `${pf.holdings.length}종목` : "담은 종목 없음");
    if (pf.cash > 0) details.push(`예수금 ${won(pf.cash)}`);
    if (pf.holdings.some((h) => !h.price)) details.push("시세를 아직 받지 못한 종목이 있습니다");
  }
  if (share < 100) details.push(`전체 ${won(asset.balance)}`);
  const KindIcon = KIND_ICONS[asset.kind] ?? Package;
  if (ownerName) details.push(`${ownerName} 등록`);

  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <Item>
        <ItemMedia variant="icon">
          <KindIcon />
        </ItemMedia>
        <ItemContent className="min-w-0">
          <ItemTitle className="max-w-full">
            <span className="truncate">{asset.name}</span>
            {/* 주식 계좌는 계좌 구분을 보인다 (일반주식 · 퇴직연금(DC) …) */}
            <Badge variant="outline">{pf ? STOCK_ACCOUNT_LABELS[pf.account] : ASSET_KIND_LABELS[asset.kind]}</Badge>
            {share < 100 && <Badge variant="secondary">지분 {share}%</Badge>}
          </ItemTitle>
          {details.length > 0 && (
            // 실거래 · 호가 · 전체 값이 잘리지 않게 줄 수를 막지 않는다
            <ItemDescription className="line-clamp-none break-keep tabular-nums">{details.join(" · ")}</ItemDescription>
          )}
          <ItemDescription className="sm:hidden">
            <span className="text-foreground font-semibold tabular-nums">{won(value)}</span>
          </ItemDescription>
        </ItemContent>
        <ItemActions>
          <span className="hidden text-base font-semibold tabular-nums sm:inline">{won(value)}</span>
          {(re || pf) && (
            <CollapsibleTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="group/deals"
                aria-label={`${asset.name} ${re ? "실거래가" : "보유 종목"} ${open ? "접기" : "펼치기"}`}
                title={re ? "실거래가" : "보유 종목"}
              >
                <ChevronDown className="transition-transform group-data-[state=open]/deals:rotate-180" />
              </Button>
            </CollapsibleTrigger>
          )}
          {canEdit && (
            <Button variant="ghost" size="icon" aria-label={`${asset.name} 고치기`} title="고치기" onClick={onEdit}>
              <Pencil />
            </Button>
          )}
        </ItemActions>
      </Item>
      {pf && (
        <CollapsibleContent className="px-4 pb-4">
          <HoldingsTable holdings={pf.holdings} cash={pf.cash} />
        </CollapsibleContent>
      )}
      {re && (
        <CollapsibleContent className="px-4 pb-4">
          <h4 className="mb-2 text-sm font-medium">
            실거래가 <span className="text-muted-foreground font-normal">· 같은 단지 · 같은 전용면적</span>
          </h4>
          <Suspense fallback={<Skeleton className="h-48 w-full rounded-lg" />}>
            <RealEstateChart asset={asset} />
          </Suspense>
        </CollapsibleContent>
      )}
    </Collapsible>
  );
}

/** 한 구성원의 칸: 이름과 합계(몫의 합), 그 사람이 지분을 가진 자산 목록. 내 칸에만 '자산 추가'가 있다 */
function MemberAssets({
  member,
  meId,
  names,
  onAdd,
  onEdit,
}: {
  member: LedgerAssetMember;
  meId: string;
  names: Map<string, string>;
  onAdd: () => void;
  onEdit: (asset: LedgerAsset) => void;
}) {
  const total = member.assets.reduce((a, x) => a + assetValueOf(x, member.userId), 0);
  return (
    <section className="flex flex-col gap-2" aria-label={`${member.name}의 자산`}>
      <div className="flex min-h-9 items-center justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h3 className="flex min-w-0 items-baseline gap-2">
            <span className="truncate font-semibold">{member.name}</span>
            {member.mine && <Badge variant="outline">나</Badge>}
            {member.loanBalance === 0 && (
              <span className="text-muted-foreground text-sm whitespace-nowrap tabular-nums">{won(total)}</span>
            )}
          </h3>
          {/* 대출이 있으면 총자산 − 대출 = 순자산 (2026-11-26, 사용자가 정함: 구성원별로 모두 보인다) */}
          {member.loanBalance > 0 && (
            <p className="text-muted-foreground text-xs break-keep tabular-nums">
              총자산 {won(total)} · 대출 {won(member.loanBalance)} ·{" "}
              <span className="text-foreground font-medium">순자산 {won(total - member.loanBalance)}</span>
            </p>
          )}
        </div>
        {member.mine && (
          <Button size="sm" className="shrink-0" onClick={onAdd}>
            <Plus />
            자산 추가
          </Button>
        )}
      </div>
      {member.assets.length === 0 ? (
        <p className="text-muted-foreground rounded-lg border border-dashed p-4 text-center text-sm">
          등록한 자산이 없습니다
        </p>
      ) : (
        <Panel flush>
          <ItemGroup>
            {member.assets.map((asset, i) => (
              <div key={asset.id}>
                {i > 0 && <ItemSeparator />}
                <AssetRow
                  asset={asset}
                  member={member}
                  canEdit={member.mine && asset.ownerId === meId}
                  // 지분으로 들어온 남의 자산이면 누가 등록했는지 적는다
                  ownerName={asset.ownerId !== member.userId ? (names.get(asset.ownerId) ?? null) : null}
                  onEdit={() => onEdit(asset)}
                />
              </div>
            ))}
          </ItemGroup>
        </Panel>
      )}
    </section>
  );
}

/**
 * 가계부의 자산 (2026-11-26, 사용자가 정함): 여러 가지 자산을 등록한다. 예금은 현재 잔고, 부동산(아파트)은
 * 국토교통부 실거래가에서 찾은 최근 실거래가(호가를 적으면 호가)가 값이다.
 * 가족 구성원 계정별로 나눠 입력한다 (같은 날 사용자가 정함: 모두 보고, 제 것만 입력한다): 구성원마다 칸이 있고
 * (내 칸이 맨 앞), 칸마다 합계, 맨 위에 가족 합계. 지분을 나눈 자산은 지분을 가진 구성원의 칸마다 그 몫으로 나오고,
 * 가족 합계에는 한 번만 들어간다. 추가 · 고치기는 내 칸에서, 내가 등록한 자산만 한다.
 * 목록은 shadcn 의 Item 이다 (ReUI 의 목록 예제들이 쓰는 것과 같은 부품: 아이콘 · 이름과 설명 · 오른쪽의 값과 단추)
 */
export default function AssetsView() {
  const { user } = useAuth();
  const meId = user?.id ?? "";
  const assets = useQuery({ queryKey: ASSETS_KEY, queryFn: api.ledger.assets });
  /** 열려 있는 창: 새로 더하기("new") 또는 고치는 자산 */
  const [target, setTarget] = useState<LedgerAsset | "new" | null>(null);

  if (assets.isPending) return <ListSkeleton />;
  if (assets.isError)
    return <ErrorState message={errorMessage(assets.error)} onRetry={() => void assets.refetch()} />;

  // 지분을 나눈 자산은 여러 칸에 나오지만 가족 합계에는 한 번만 들어간다
  const unique = new Map(assets.data.flatMap((m) => m.assets.map((a) => [a.id, a] as const)));
  const total = [...unique.values()].reduce((a, x) => a + x.balance, 0);
  // 대출의 남은 원금 (구성원마다의 합계를 더한다). 순자산 = 총자산 − 대출
  const loans = assets.data.reduce((a, m) => a + m.loanBalance, 0);
  const members = assets.data.map((m) => ({ userId: m.userId, name: m.name }));
  const names = new Map(members.map((m) => [m.userId, m.name]));
  const figure = (label: string, value: number, strong = false) => (
    <div className="flex flex-col">
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd className={cn("tabular-nums whitespace-nowrap", strong ? "text-xl font-semibold" : "text-lg font-medium")}>
        {won(value)}
      </dd>
    </div>
  );

  return (
    <div className="flex flex-col gap-6">
      {/* 가족 전체: 총자산 · 대출(남은 원금) · 순자산 (2026-11-26, 사용자가 정함: 대출의 원금을 고려해 총자산 · 순자산을 보인다) */}
      {/* 같은 날 더함: 그 아래에 순자산의 구성(도넛과 묶음별 목록) */}
      <Panel spacing="lg" className="flex flex-col gap-5">
        <dl className="flex flex-wrap items-end gap-x-6 gap-y-2">
          {figure("가족 순자산", total - loans, true)}
          {figure("총자산", total)}
          {figure("대출 (남은 원금)", loans)}
        </dl>
        <NetWorthComposition assets={[...unique.values()]} loans={loans} />
      </Panel>
      <NetWorthPanel netWorth={total - loans} />
      {assets.data.map((member) => (
        <MemberAssets
          key={member.userId}
          member={member}
          meId={meId}
          names={names}
          onAdd={() => setTarget("new")}
          onEdit={setTarget}
        />
      ))}
      {target && (
        <AssetDialog
          // 다른 자산을 열면 창의 값을 새로 잡는다
          key={target === "new" ? "new" : target.id}
          asset={target === "new" ? null : target}
          members={members}
          meId={meId}
          onClose={() => setTarget(null)}
        />
      )}
    </div>
  );
}
