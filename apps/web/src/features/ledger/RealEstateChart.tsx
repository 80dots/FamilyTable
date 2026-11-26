import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CartesianGrid, Line, LineChart, ReferenceLine, XAxis, YAxis } from "recharts";
import type { LedgerAsset } from "@famtable/shared";
import { api, errorMessage } from "@/lib/api";
import { Skeleton } from "@/components/ui/skeleton";
import { Segmented } from "@/components/Segmented";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart";
import { ASSETS_KEY, manwon } from "./assetParts";

const config = {
  amount: { label: "거래금액", color: "var(--chart-1)" },
} satisfies ChartConfig;

type Range = "1y" | "3y" | "10y";
const RANGE_YEARS: Record<Range, number> = { "1y": 1, "3y": 3, "10y": 10 };
const RANGES: { value: Range; label: string }[] = [
  { value: "1y", label: "1년" },
  { value: "3y", label: "3년" },
  { value: "10y", label: "10년" },
];

/** "2026-10-12" → 그날 0시 (ms) */
const dayValue = (date: string) => Date.parse(`${date}T00:00:00`);

/** 눈금: "26.10" */
function monthTick(value: number): string {
  const d = new Date(value);
  return `${String(d.getFullYear()).slice(2)}.${d.getMonth() + 1}`;
}

/** 10년 눈금: "2019" */
function yearTick(value: number): string {
  return String(new Date(value).getFullYear());
}

/** 세로 눈금: "9.2억", "14억" (소수 첫째 자리까지) */
function eokTick(value: number): string {
  return `${Number((value / 100_000_000).toFixed(1))}억`;
}

/**
 * 부동산의 실거래가 차트 (2026-11-26, 사용자가 정함: 실거래가를 가져와 차트와 함께 표시한다. 같은 날 10년으로 늘렸다).
 * 기간은 1년 · 3년 · 10년을 고른다 (Segmented). 처음에는 최근 1년에 거래가 있으면 1년, 없으면 10년.
 * 서버가 오래된 달을 뒤에서 받는 동안(partial)은 몇 초마다 다시 받는다.
 * 같은 단지 · 같은 전용면적의 거래를 계약일 순서로 점과 선으로 잇는다. 점에 올리면 날짜 · 금액 · 층.
 * 호가를 적었으면 점선의 가로줄로 함께 보인다. 한 계열이라 범례는 없다 (제목이 대신한다).
 * 구성은 ReUI 의 chart 예제들(그리고 대출 카드의 막대 그래프)과 같다: shadcn 의 ChartContainer, recharts 의 LineChart,
 * 가로줄만 있는 눈금, 축 선 없는 축, 점 표시의 말풍선.
 *
 * 볼 때마다 서버가 오래된 달을 다시 받아 온다. 최근 거래가 바뀌었으면 자산 목록(값)도 다시 받는다.
 * recharts 가 크므로 이 파일은 부동산의 실거래가를 펼칠 때에야 받는다 (AssetsView 의 lazy)
 */
export default function RealEstateChart({ asset }: { asset: LedgerAsset }) {
  const qc = useQueryClient();
  const deals = useQuery({
    queryKey: ["realEstate", "deals", asset.id],
    queryFn: () => api.ledger.assetDeals(asset.id),
    staleTime: 10 * 60 * 1000,
    refetchInterval: (query) => (query.state.data?.partial ? 5000 : false),
  });
  const [range, setRange] = useState<Range | null>(null);
  const latest = deals.data?.deals.at(-1) ?? null;
  const known = asset.realEstate?.latestDeal ?? null;
  useEffect(() => {
    if (deals.data && (latest?.date !== known?.date || latest?.amount !== known?.amount))
      void qc.invalidateQueries({ queryKey: ASSETS_KEY });
  }, [deals.data, latest?.date, latest?.amount, known?.date, known?.amount, qc]);

  if (deals.isPending) return <Skeleton className="h-48 w-full rounded-lg" />;
  if (deals.isError)
    return <p className="text-destructive text-sm">{errorMessage(deals.error)}</p>;

  const asking = asset.realEstate?.askingPrice ?? null;
  const now = Date.now();
  const all = deals.data.deals.map((d) => ({ ...d, t: dayValue(d.date) }));
  const yearMs = 365.25 * 24 * 60 * 60 * 1000;
  const shown: Range = range ?? (all.some((d) => d.t >= now - yearMs) ? "1y" : "10y");
  const from = now - RANGE_YEARS[shown] * yearMs;
  const data = all.filter((d) => d.t >= from);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Segmented<Range> label="기간" value={shown} onChange={setRange} options={RANGES} className="w-44" />
        {deals.data.partial && (
          <span className="text-muted-foreground flex items-center gap-1.5 text-xs">
            <Loader2 className="size-3 animate-spin" />
            오래된 거래를 받는 중
          </span>
        )}
      </div>
      {deals.data.error && <p className="text-muted-foreground text-xs">{deals.data.error}</p>}
      {data.length === 0 ? (
        <p className="text-muted-foreground rounded-lg border border-dashed p-4 text-center text-sm">
          {RANGE_YEARS[shown] === 10 ? "최근 10년" : `최근 ${RANGE_YEARS[shown]}년`} 동안 이 면적의 거래가 없습니다
        </p>
      ) : (
        <ChartContainer config={config} className="aspect-auto h-48 w-full">
          <LineChart accessibilityLayer data={data} margin={{ top: 12, right: 12, bottom: 0, left: 0 }}>
            <CartesianGrid vertical={false} />
            <XAxis
              dataKey="t"
              type="number"
              scale="time"
              domain={[from, now]}
              tickLine={false}
              axisLine={false}
              tickMargin={8}
              minTickGap={24}
              tickFormatter={shown === "10y" ? yearTick : monthTick}
            />
            <YAxis
              width={44}
              tickLine={false}
              axisLine={false}
              tickMargin={4}
              tickFormatter={eokTick}
              domain={[
                (min: number) => Math.min(min, asking ?? min) * 0.97,
                (max: number) => Math.max(max, asking ?? max) * 1.03,
              ]}
            />
            {asking !== null && (
              <ReferenceLine
                y={asking}
                stroke="var(--muted-foreground)"
                strokeDasharray="4 4"
                label={{ value: "호가", position: "insideTopLeft", fill: "var(--muted-foreground)", fontSize: 11 }}
              />
            )}
            <ChartTooltip
              cursor={false}
              content={
                <ChartTooltipContent
                  indicator="dot"
                  labelFormatter={(_, items) => {
                    const d = items[0]?.payload as (typeof data)[number] | undefined;
                    return d ? `${d.date.replaceAll("-", ".")}${d.floor !== null ? ` · ${d.floor}층` : ""}` : "";
                  }}
                  formatter={(value) => (
                    <div className="flex w-full items-center justify-between gap-3">
                      <span className="text-muted-foreground">거래금액</span>
                      <span className="text-foreground font-semibold tabular-nums">{manwon(Number(value))}</span>
                    </div>
                  )}
                />
              }
            />
            <Line
              dataKey="amount"
              type="linear"
              stroke="var(--color-amount)"
              strokeWidth={2}
              // 점이 많으면(긴 기간) 작게
              dot={{ r: data.length > 60 ? 2 : 4, fill: "var(--color-amount)", strokeWidth: data.length > 60 ? 0 : 2, stroke: "var(--background)" }}
              activeDot={{ r: 5 }}
              isAnimationActive={false}
            />
          </LineChart>
        </ChartContainer>
      )}
    </div>
  );
}
