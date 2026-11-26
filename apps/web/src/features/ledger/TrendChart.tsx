import { useState, type CSSProperties } from "react";
import { Area, AreaChart, CartesianGrid, XAxis } from "recharts";
import { TrendingDown, TrendingUp } from "lucide-react";
import type { LedgerCategory, LedgerTrend } from "@famtable/shared";
import { won } from "@/lib/format";
import { Badge } from "@/components/reui/badge";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

const ALL = "__all__";
const NONE = "__none__";

/**
 * 가계부 통계의 분류별 월별 추이 (가족이 공개한 표): 분류를 고르면 고른 기간의 그 분류의 지출을 달마다 보인다
 * (2026-11-24, 사용자가 정함. 2026-11-25 부터 기간은 통계 화면에서 고른다: 처음에는 이번 달까지 열두 달).
 * ReUI 의 chart 예제 "Area chart with glowing dot markers" (c-chart-16) 의 구성이다
 * (shadcn 의 Card 와 ChartContainer, recharts 의 AreaChart: 아래로 옅어지는 채움, 빛나는 선과 점, 제목 옆의 오르내림 배지).
 * 예제에 더한 것: 분류를 고르는 드롭다운(shadcn 의 Select). 처음에는 모든 지출을 보인다.
 * 선은 예제의 natural 이 아니라 monotone 으로 그린다: 지출이 없는 달(0)이 이어지면 natural 은 0 아래로 휜다.
 *
 * 기간이 길 때: 열두 달이 넘으면 달 이름에 해를 붙이고("25.12"), 스물넉 달이 넘으면 점을 그리지 않는다 (선만).
 *
 * recharts 가 크므로 이 파일은 통계를 열 때에야 받는다 (LedgerPage 의 lazy)
 */
export default function TrendChart({
  trend,
  categories,
}: {
  trend: LedgerTrend;
  categories: LedgerCategory[];
}) {
  const [picked, setPicked] = useState(ALL);
  const byId = new Map(categories.map((c) => [c.id, c]));
  // 고를 수 있는 것: 모든 지출과, 그 기간에 지출이 있는 분류 (많이 쓴 것부터)
  const options = trend.categories
    .map((c) => ({
      value: c.categoryId ?? NONE,
      label: c.categoryId ? (byId.get(c.categoryId)?.name ?? "지워진 분류") : "분류 없음",
      color: (c.categoryId && byId.get(c.categoryId)?.color) || null,
      totals: c.totals,
      sum: c.totals.reduce((a, b) => a + b, 0),
    }))
    .sort((a, b) => b.sum - a.sum);
  const chosen = options.find((o) => o.value === picked);
  const totals = chosen?.totals ?? trend.total;
  // 열두 달까지는 달만 적는다 (해는 말풍선에). 더 길면 같은 달이 여러 번 나오므로 해를 붙인다
  const long = trend.months.length > 12;
  const data = trend.months.map((ym, i) => ({
    // "2026-01" → "1월", 긴 기간에서는 "26.1"
    month: long ? `${ym.slice(2, 4)}.${Number(ym.slice(5))}` : `${Number(ym.slice(5))}월`,
    full: `${ym.slice(0, 4)}년 ${Number(ym.slice(5))}월`,
    amount: totals[i] ?? 0,
  }));
  // 기간의 마지막 달을 그 앞 달과 견준다 (한 달짜리 기간에는 견줄 것이 없다)
  const now = totals.at(-1) ?? 0;
  const before = totals.length > 1 ? (totals.at(-2) ?? 0) : 0;
  const change = before > 0 ? Math.round(((now - before) / before) * 100) : null;
  const sum = totals.reduce((a, b) => a + b, 0);
  const average = Math.round(sum / Math.max(1, totals.length));
  /** 점이 서로 붙지 않을 만큼일 때만 달마다 점을 그린다 */
  const dots = totals.length <= 24;
  const config = {
    amount: { label: chosen?.label ?? "모든 지출", color: chosen?.color ?? "var(--chart-1)" },
  } satisfies ChartConfig;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          분류별 지출 추이
          {change !== null && change !== 0 && (
            // 지출이므로 늘면 조심하라는 색, 줄면 좋은 색. 색만으로 알리지 않게 화살표와 부호를 함께 적는다
            <Badge variant={change > 0 ? "warning-light" : "success-light"}>
              {change > 0 ? <TrendingUp aria-hidden="true" /> : <TrendingDown aria-hidden="true" />}
              전달보다 {change > 0 ? "+" : ""}
              {change}%
            </Badge>
          )}
        </CardTitle>
        {/* 좁은 화면에서 낱말 가운데서 줄이 바뀌지 않게 */}
        <CardDescription className="break-keep">
          합계 {won(sum)} · 월 평균 {won(average)}
        </CardDescription>
        <CardAction>
          <Select value={picked} onValueChange={setPicked}>
            <SelectTrigger aria-label="분류" className="w-40">
              <SelectValue />
            </SelectTrigger>
            <SelectContent align="end">
              <SelectGroup>
                <SelectItem value={ALL}>모든 지출</SelectItem>
                {options.map((o) => (
                  <SelectItem key={o.value} value={o.value}>
                    {o.label}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </CardAction>
      </CardHeader>
      <CardContent>
        <ChartContainer config={config} className="aspect-auto h-56 w-full">
          <AreaChart accessibilityLayer data={data} margin={{ top: 20, right: 12, bottom: 0, left: 12 }}>
            <defs>
              <linearGradient id="trend-fill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor="var(--color-amount)" stopOpacity={0.35} />
                <stop offset="95%" stopColor="var(--color-amount)" stopOpacity={0} />
              </linearGradient>
              <filter id="trend-dot-glow" x="-50%" y="-50%" width="200%" height="200%">
                <feGaussianBlur stdDeviation="3" result="blur" />
                <feComposite in="SourceGraphic" in2="blur" operator="over" />
              </filter>
              <filter id="trend-line-glow" x="-10%" y="-20%" width="120%" height="140%">
                <feGaussianBlur stdDeviation="8" result="blur" />
                <feComposite in="SourceGraphic" in2="blur" operator="over" />
              </filter>
            </defs>
            <CartesianGrid vertical={false} strokeDasharray="3 3" />
            <XAxis dataKey="month" tickLine={false} axisLine={false} tickMargin={8} interval="preserveStartEnd" />
            <ChartTooltip
              cursor={false}
              content={
                <ChartTooltipContent
                  indicator="dot"
                  className="min-w-40 gap-2.5"
                  labelFormatter={(_, items) => items[0]?.payload?.full ?? ""}
                  formatter={(value) => (
                    <div className="flex w-full items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <div
                          className="h-2.5 w-2.5 shrink-0 rounded-xs bg-(--color-bg)"
                          style={{ "--color-bg": "var(--color-amount)" } as CSSProperties}
                        />
                        <span className="text-muted-foreground">{config.amount.label}</span>
                      </div>
                      <span className="text-foreground font-semibold tabular-nums">{won(Number(value))}</span>
                    </div>
                  )}
                />
              }
            />
            <Area
              dataKey="amount"
              type="monotone"
              fill="url(#trend-fill)"
              stroke="var(--color-amount)"
              strokeWidth={2}
              filter="url(#trend-line-glow)"
              dot={
                dots && {
                  r: 4,
                  fill: "var(--color-amount)",
                  strokeWidth: 2,
                  stroke: "var(--card)",
                  filter: "url(#trend-dot-glow)",
                }
              }
              activeDot={{ r: 6, strokeWidth: 3, stroke: "var(--card)" }}
            />
          </AreaChart>
        </ChartContainer>
      </CardContent>
    </Card>
  );
}
