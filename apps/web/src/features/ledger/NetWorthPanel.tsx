import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, RotateCcw, Sparkles } from "lucide-react";
import { netWorthRank, type NetWorthStatsView } from "@famtable/shared";
import { api, errorMessage } from "@/lib/api";
import { dotDay, won } from "@/lib/format";
import { useAuth } from "@/app/auth";
import { Panel } from "@/components/Panel";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";

export const NET_WORTH_KEY = ["ledger", "netWorth"] as const;

/** 상위 몇 % 를 적는 글: 1% 보다 작으면 소수 둘째 자리까지 */
function percentText(p: number): string {
  return p < 1 ? p.toFixed(2) : p.toFixed(1);
}

/** 가구 수를 어림해 적는다: "약 225만 가구", 만 가구가 안 되면 "약 9,400 가구" */
function householdsText(n: number): string {
  if (n >= 10_000) return `약 ${Math.round(n / 10_000).toLocaleString("ko-KR")}만 가구`;
  return `약 ${(Math.round(n / 100) * 100).toLocaleString("ko-KR")} 가구`;
}

/**
 * 가족 순자산의 전국 비교 (2026-11-26, 사용자가 정함: 순자산을 보일 때 상위 몇 % 이고 위에 몇 가구가 있는지 보인다.
 * 같은 날 더함: 차트로 보이고, 'AI 분석' 단추로 AI 가 통계를 리서치해 숫자를 바꾼다. 전체 가구 수 · 더 높은/낮은 가구 수 · 상위 % ·
 * 연령대별 상위 % · 연령대별 평균 순자산 · 순자산 중위값을 보인다. 같은 날 사용자가 정함: 분위 경계값 차트와 연령대별 통계는 없앴다).
 * 숫자는 서버의 순자산 통계(기본값은 2025년 가계금융복지조사 · 인구총조사, AI 분석으로 바꿀 수 있다)이고, 순위는 화면이 셈한다
 * (shared 의 netWorthStats.ts). 상위 10% 안쪽은 추정이다.
 * AI 분석은 몇 분 걸려 서버가 뒤에서 돌린다: 그동안 몇 초마다 상태를 다시 받는다.
 * 구성: Panel 안에 상위 %, 숫자들(dl), 출처와 AI 분석 단추
 */
export function NetWorthPanel({ netWorth }: { netWorth: number }) {
  const qc = useQueryClient();
  const { user } = useAuth();
  const q = useQuery({
    queryKey: NET_WORTH_KEY,
    queryFn: api.ledger.netWorth,
    refetchInterval: (query) => (query.state.data?.research.running ? 5000 : false),
  });
  const put = (v: NetWorthStatsView) => qc.setQueryData(NET_WORTH_KEY, v);
  const research = useMutation({ mutationFn: api.ledger.researchNetWorth, onSuccess: put });
  const reset = useMutation({ mutationFn: api.ledger.resetNetWorth, onSuccess: put });

  if (q.isPending) return <Skeleton className="h-40 w-full rounded-xl" />;
  if (q.isError) return <p className="text-destructive text-sm">{errorMessage(q.error)}</p>;

  const { stats } = q.data;
  const rank = netWorthRank(netWorth, stats);
  const running = q.data.research.running || research.isPending;
  const figure = (label: string, value: string, strong = false) => (
    <div className="flex min-w-0 flex-col">
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd className={strong ? "text-lg font-semibold tabular-nums" : "font-medium tabular-nums"}>{value}</dd>
    </div>
  );

  return (
    <Panel className="@container/nw flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col">
          <h3 className="text-sm font-medium">전국 가구와 비교</h3>
          <p className="text-muted-foreground text-xs">
            {stats.surveyYear}년 가계금융복지조사 · {stats.householdsYear}년 인구총조사
            {q.data.origin === "ai" && q.data.updatedAt ? ` · AI 분석 ${dotDay(q.data.updatedAt)}` : ""}
          </p>
        </div>
        <div className="flex items-center gap-1">
          {q.data.origin === "ai" && user?.role === "admin" && (
            <Button
              variant="ghost"
              size="icon-sm"
              title="앱의 기본값으로 되돌리기"
              aria-label="통계를 앱의 기본값으로 되돌리기"
              disabled={running || reset.isPending}
              onClick={() => reset.mutate()}
            >
              <RotateCcw />
            </Button>
          )}
          <Button variant="outline" size="sm" disabled={running} onClick={() => research.mutate()}>
            {running ? <Loader2 className="animate-spin" /> : <Sparkles />}
            {running ? "AI 분석 중" : "AI 분석"}
          </Button>
        </div>
      </div>

      {running && (
        <p className="text-muted-foreground text-xs break-keep">
          AI 가 통계청 자료를 찾고 있습니다. 몇 분 걸릴 수 있고, 다른 화면으로 가도 계속됩니다.
        </p>
      )}
      {(research.error || (!running && q.data.research.error)) && (
        <p role="alert" className="text-destructive text-sm break-keep">
          {research.error ? errorMessage(research.error) : q.data.research.error}
        </p>
      )}

      <p className="break-keep">
        {rank.belowRange ? (
          <span className="font-semibold">전국 가구의 하위 5% 안쪽</span>
        ) : (
          <>
            전국 가구의 <span className="text-lg font-semibold tabular-nums">상위 {percentText(rank.topPercent)}%</span>
            {rank.estimated && <span className="text-muted-foreground text-xs"> (추정)</span>}
          </>
        )}
      </p>

      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 @md/nw:grid-cols-4">
        {figure("전국 가구 수", `${stats.households.toLocaleString("ko-KR")} 가구`)}
        {figure("우리보다 순자산이 많은 가구", householdsText(rank.householdsAbove))}
        {figure("우리보다 적은 가구", rank.belowRange ? "—" : householdsText(rank.householdsBelow))}
        {figure("순자산 중위값", won(stats.median))}
      </dl>

      {(q.data.note || stats.sources.length > 0) && (
        <details className="text-muted-foreground text-xs">
          <summary className="cursor-pointer select-none">출처{q.data.note ? " · AI 의 메모" : ""}</summary>
          <div className="mt-2 flex flex-col gap-1">
            {q.data.note && <p className="break-keep">{q.data.note}</p>}
            {q.data.model && <p>{q.data.model}</p>}
            <ul className="flex flex-col gap-0.5">
              {stats.sources.map((s) => (
                <li key={s.url} className="truncate">
                  <a className="underline underline-offset-2" href={s.url} target="_blank" rel="noreferrer">
                    {s.title}
                  </a>
                </li>
              ))}
            </ul>
          </div>
        </details>
      )}
    </Panel>
  );
}
