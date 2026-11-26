import type { CSSProperties } from "react";
import { Bar, BarChart, CartesianGrid, XAxis } from "recharts";
import type { LoanYear } from "@famtable/shared";
import { won } from "@/lib/format";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart";

const config = {
  balance: { label: "연말에 남는 원금", color: "var(--chart-1)" },
} satisfies ChartConfig;

/**
 * 대출 카드의 연도별 원금 그래프 (2026-11-26, 사용자가 정함: 년도별 원금을 그래프로 표시한다).
 * 해마다 그 해 끝에 남는 원금을 막대로 그린다. 막대에 올리면 그 해에 갚는 원금과 내는 이자도 보인다.
 * ReUI 의 chart 예제 "Bar chart" (c-chart-1) 의 구성이다 (shadcn 의 ChartContainer, recharts 의 BarChart:
 * 가로줄만 있는 눈금, 축 선 없는 가로축, 점 표시의 말풍선, 둥근 막대). 예제의 Card 와 제목은 대출 카드가 대신한다.
 *
 * recharts 가 크므로 이 파일은 대출 보기를 열 때에야 받는다 (LoansView 의 lazy)
 */
export default function LoanChart({ years, thisYear }: { years: LoanYear[]; thisYear: number }) {
  const data = years.map((y) => ({ ...y, label: String(y.year) }));
  // 해가 많으면 두 자리로 적는다 ("26")
  const short = years.length > 12;
  return (
    <ChartContainer config={config} className="aspect-auto h-44 w-full">
      <BarChart accessibilityLayer data={data} margin={{ top: 8, right: 4, bottom: 0, left: 4 }}>
        <CartesianGrid vertical={false} />
        <XAxis
          dataKey="label"
          tickLine={false}
          axisLine={false}
          tickMargin={8}
          interval="preserveStartEnd"
          minTickGap={12}
          tickFormatter={(value: string) => (short ? value.slice(2) : value)}
        />
        <ChartTooltip
          cursor={false}
          content={
            <ChartTooltipContent
              indicator="dot"
              className="min-w-44 gap-2.5"
              labelFormatter={(_, items) => {
                const year = Number(items[0]?.payload?.year);
                return (
                  <div className="border-border/50 mb-0.5 flex flex-col gap-0.5 border-b pb-2">
                    <span className="text-xs font-medium">
                      {year}년{year === thisYear ? " (올해)" : ""}
                    </span>
                  </div>
                );
              }}
              formatter={(value, _name, item) => {
                const year = item.payload as LoanYear;
                return (
                  <div className="flex w-full flex-col gap-1.5">
                    <div className="flex w-full items-center justify-between gap-3">
                      <div className="flex items-center gap-1.5">
                        <div
                          className="h-2.5 w-2.5 shrink-0 rounded-xs bg-(--color-bg)"
                          style={{ "--color-bg": "var(--color-balance)" } as CSSProperties}
                        />
                        <span className="text-muted-foreground">{config.balance.label}</span>
                      </div>
                      <span className="text-foreground font-semibold tabular-nums">{won(Number(value))}</span>
                    </div>
                    <div className="text-muted-foreground flex w-full items-center justify-between gap-3">
                      <span>그 해에 갚는 원금</span>
                      <span className="tabular-nums">{won(year.principal)}</span>
                    </div>
                    <div className="text-muted-foreground flex w-full items-center justify-between gap-3">
                      <span>그 해에 내는 이자</span>
                      <span className="tabular-nums">{won(year.interest)}</span>
                    </div>
                  </div>
                );
              }}
            />
          }
        />
        <Bar dataKey="balance" fill="var(--color-balance)" radius={4} maxBarSize={32} />
      </BarChart>
    </ChartContainer>
  );
}
