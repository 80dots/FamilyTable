import { useId, type CSSProperties } from "react";
import { Cell, Pie, PieChart } from "recharts";
import { won } from "@/lib/format";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart";

/** 차트의 한 조각 */
export interface CategorySlice {
  /** 조각을 가리키는 이름 (CSS 변수의 이름에 들어간다: 영문자와 숫자) */
  key: string;
  label: string;
  value: number;
  color: string;
}

/**
 * 분류별 비중을 그린 도넛. ReUI 의 chart 예제 "Bug priority pie with stripe patterns" (c-chart-21) 의 구성이다
 * (shadcn 의 ChartContainer 와 recharts 의 PieChart: 둥근 모서리의 조각, 조각 사이의 틈,
 *  그리고 이웃한 조각이 색만으로 갈리지 않게 번갈아 넣는 줄무늬와 점무늬).
 * 예제의 아래쪽 범례는 두지 않았다: 바로 옆의 분류별 목록이 같은 색의 네모와 함께 이름·금액·몫을 적는다.
 *
 * 자산 화면의 '순자산의 구성'도 이 도넛을 쓴다 (2026-11-26, 조각은 자산 종류의 묶음).
 * recharts 가 크므로 이 파일은 차트를 펼칠 때에야 받는다 (parts.tsx · AssetsView.tsx 의 lazy)
 */
export default function CategoryChart({ slices }: { slices: CategorySlice[] }) {
  const id = useId().replace(/[^a-zA-Z0-9]/g, "");
  const config: ChartConfig = { value: { label: "금액" } };
  for (const s of slices) config[s.key] = { label: s.label, color: s.color };
  /** 조각의 채움: 셋에 하나는 줄무늬, 하나는 점무늬 (예제와 같은 무늬) */
  const fill = (index: number, key: string) =>
    index % 3 === 0 ? `var(--color-${key})` : `url(#${id}-${key})`;
  return (
    // 휴대폰에서는 220px 까지, 목록과 나란히 놓이는 넓은 화면에서는 그 두 배까지 (2026-11-25, 사용자가 정함)
    <ChartContainer config={config} className="mx-auto aspect-square w-full max-w-[220px] md:max-w-[440px]">
      <PieChart accessibilityLayer>
        <defs>
          {slices.map((s, i) =>
            i % 3 === 1 ? (
              <pattern key={s.key} id={`${id}-${s.key}`} patternUnits="userSpaceOnUse" width="6" height="6">
                <rect width="6" height="6" fill={`var(--color-${s.key})`} opacity="0.3" />
                <path
                  d="M0,6 L6,0 M-2,2 L2,-2 M4,8 L8,4"
                  stroke={`var(--color-${s.key})`}
                  strokeWidth="1.5"
                  opacity="0.9"
                />
              </pattern>
            ) : i % 3 === 2 ? (
              <pattern key={s.key} id={`${id}-${s.key}`} patternUnits="userSpaceOnUse" width="5" height="5">
                <rect width="5" height="5" fill={`var(--color-${s.key})`} opacity="0.2" />
                <circle cx="2.5" cy="2.5" r="1.2" fill={`var(--color-${s.key})`} opacity="0.7" />
              </pattern>
            ) : null,
          )}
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
                    <span className="text-muted-foreground">{config[String(name)]?.label ?? name}</span>
                  </div>
                  <span className="text-foreground font-semibold tabular-nums">{won(Number(value))}</span>
                </div>
              )}
            />
          }
        />
        <Pie
          data={slices}
          dataKey="value"
          nameKey="key"
          // 구멍은 차트의 크기를 따라간다 (220px 일 때 40px)
          innerRadius="36%"
          cornerRadius={4}
          paddingAngle={3}
          // 조각 사이의 틈은 카드의 바탕색이다
          stroke="var(--card)"
          strokeWidth={3}
          startAngle={90}
          endAngle={-270}
        >
          {slices.map((s, i) => (
            <Cell key={s.key} fill={fill(i, s.key)} />
          ))}
        </Pie>
      </PieChart>
    </ChartContainer>
  );
}
