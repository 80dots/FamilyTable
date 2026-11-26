import type { CSSProperties } from "react";
import { Cell, Label, Pie, PieChart } from "recharts";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart";

/**
 * 메모리의 조각들. 색은 조각의 뜻을 따른다 (자리를 따르지 않는다):
 *  - 서버와 다른 프로그램은 서로 견줄 두 가지이므로 색을 다르게 (index.css 의 --chart-1 파랑과 --chart-2 주황)
 *  - 여유는 쓰지 않는 자리이므로 색 없이 옅은 회색 (--chart-track)
 * 글자에는 조각의 색을 쓰지 않는다: 색은 옆의 네모가 맡는다
 */
const chartConfig = {
  mb: { label: "MB" },
  server: { label: "FamilyTable 서버", color: "var(--chart-1)" },
  others: { label: "다른 프로그램", color: "var(--chart-2)" },
  free: { label: "여유", color: "var(--chart-track)" },
} satisfies ChartConfig;

type Part = "server" | "others" | "free";

const mb = (value: number) => `${Math.round(value).toLocaleString("ko-KR")} MB`;

/**
 * 기기의 메모리를 누가 쓰고 있는가: 가운데에 전체 용량을 적은 도넛.
 * ReUI 의 chart 예제 "Donut chart with center total" (c-chart-19) 의 구성이다
 * (shadcn 의 Card 와 ChartContainer, recharts 의 PieChart: 둥근 모서리의 조각, 조각마다 위에서 아래로 옅어지는 색, 아래로 지는 그림자, 가운데의 합).
 * 예제에 더한 것: 옆의 목록. 손가락으로는 조각 위에 머물 수 없고, 서버의 조각은 가늘어서 수를 늘 보여야 한다.
 *
 * recharts 가 크므로 이 파일은 시스템 상태 화면을 열 때에야 받는다 (SystemPage 의 lazy)
 */
export default function MemoryChart({
  totalMb,
  freeMb,
  serverMb,
}: {
  /** 기기의 메모리 전체 */
  totalMb: number;
  /** 지금 쓸 수 있는 양 */
  freeMb: number;
  /** FamilyTable 서버가 쓰는 양 */
  serverMb: number;
}) {
  // 세 조각의 합이 전체가 되게 한다: 다른 프로그램 = 전체 - 여유 - 서버
  const free = Math.min(Math.max(freeMb, 0), totalMb);
  const server = Math.min(Math.max(serverMb, 0), totalMb - free);
  const data: { part: Part; mb: number }[] = [
    { part: "server", mb: server },
    { part: "others", mb: totalMb - free - server },
    { part: "free", mb: free },
  ];
  // 몫: 0 이 아닌데 1% 에 못 미치면 "0%" 가 아니라 "<1%" 로 적는다
  const share = (value: number) => {
    const percent = totalMb > 0 ? (value / totalMb) * 100 : 0;
    return percent > 0 && percent < 0.5 ? "<1%" : `${Math.round(percent)}%`;
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>메모리 사용량</CardTitle>
        <CardDescription>
          기기의 메모리 {mb(totalMb)} 가운데 {mb(totalMb - free)} 를 쓰고 있습니다.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col items-center gap-2 sm:flex-row sm:gap-6">
        <ChartContainer
          config={chartConfig}
          className="aspect-square w-full max-w-[240px] shrink-0"
        >
          <PieChart accessibilityLayer>
            <defs>
              <filter id="memory-3d" x="-20%" y="-20%" width="140%" height="140%">
                <feDropShadow dx="0" dy="8" stdDeviation="5" floodOpacity="0.2" />
              </filter>
              {data.map(({ part }) => (
                <linearGradient key={part} id={`memory-${part}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={`var(--color-${part})`} stopOpacity={1} />
                  <stop offset="100%" stopColor={`var(--color-${part})`} stopOpacity={0.8} />
                </linearGradient>
              ))}
            </defs>
            <ChartTooltip
              content={
                <ChartTooltipContent
                  className="min-w-40 gap-2.5"
                  hideLabel
                  formatter={(value, name) => (
                    <div className="flex w-full items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <div
                          className="h-2.5 w-2.5 shrink-0 rounded-xs bg-(--color-bg)"
                          style={{ "--color-bg": `var(--color-${name})` } as CSSProperties}
                        />
                        <span className="text-muted-foreground">
                          {chartConfig[name as Part]?.label ?? name}
                        </span>
                      </div>
                      <span className="text-foreground font-semibold tabular-nums">
                        {mb(Number(value))}
                      </span>
                    </div>
                  )}
                />
              }
            />
            <Pie
              data={data}
              dataKey="mb"
              nameKey="part"
              innerRadius={65}
              outerRadius={95}
              cornerRadius={8}
              paddingAngle={4}
              // 조각 사이의 틈은 카드의 바탕색이다
              stroke="var(--card)"
              strokeWidth={4}
              startAngle={90}
              endAngle={-270}
              style={{ filter: "url(#memory-3d)" }}
            >
              {data.map(({ part }) => (
                <Cell key={part} fill={`url(#memory-${part})`} />
              ))}
              <Label
                content={({ viewBox }) => {
                  if (viewBox && "cx" in viewBox && "cy" in viewBox) {
                    return (
                      <text
                        x={viewBox.cx}
                        y={viewBox.cy}
                        textAnchor="middle"
                        dominantBaseline="middle"
                      >
                        <tspan
                          x={viewBox.cx}
                          y={viewBox.cy}
                          className="fill-foreground text-2xl font-bold tabular-nums"
                        >
                          {(totalMb / 1024).toFixed(1)} GB
                        </tspan>
                        <tspan
                          x={viewBox.cx}
                          y={(viewBox.cy || 0) + 22}
                          className="fill-muted-foreground text-xs"
                        >
                          전체 메모리
                        </tspan>
                      </text>
                    );
                  }
                }}
              />
            </Pie>
          </PieChart>
        </ChartContainer>

        {/* 조각의 이름과 수: 색에만 기대지 않게, 그리고 조각 위에 머물 수 없는 화면에서도 수가 보이게 */}
        <dl className="flex w-full min-w-0 flex-1 flex-col divide-y text-sm">
            {data.map(({ part, mb: value }) => (
              <div key={part} className="flex items-center gap-2 py-2.5">
                <span
                  aria-hidden="true"
                  className="size-2.5 shrink-0 rounded-xs bg-(--color-bg)"
                  style={{ "--color-bg": chartConfig[part].color } as CSSProperties}
                />
                <dt className="text-muted-foreground min-w-0 flex-1 truncate">
                  {chartConfig[part].label}
                </dt>
                <dd className="flex shrink-0 items-baseline gap-2 tabular-nums">
                  <span className="font-medium">{mb(value)}</span>
                  <span className="text-muted-foreground w-9 text-end text-xs">{share(value)}</span>
                </dd>
              </div>
            ))}
        </dl>
      </CardContent>
    </Card>
  );
}
