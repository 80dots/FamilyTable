import { PageHeader } from "@/components/PageHeader";
import { ErrorState, ListSkeleton } from "@/components/States";
import { Panel } from "@/components/Panel";
import { lazy, Suspense, useEffect, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, RefreshCw } from "lucide-react";
import type { SystemInfo } from "@famtable/shared";
import { api, errorMessage } from "@/lib/api";
import { useRealtimeState, type RealtimeState } from "@/lib/realtime";
import { Badge } from "@/components/reui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";

// 차트(recharts)는 크다: 이 화면을 열 때에야 받는다
const MemoryChart = lazy(() => import("./MemoryChart"));

const REALTIME_LABEL: Record<RealtimeState, string> = {
  idle: "연결 안 함",
  connecting: "연결하는 중",
  open: "연결됨",
  closed: "끊김",
};

function Status({ ok, children }: { ok: boolean; children: ReactNode }) {
  return <Badge variant={ok ? "success-light" : "destructive-light"}>{children}</Badge>;
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1 p-4 sm:flex-row sm:items-center sm:gap-4">
      <dt className="text-muted-foreground w-40 shrink-0 text-sm">{label}</dt>
      <dd className="flex min-w-0 flex-wrap items-center gap-2 text-sm break-all">{children}</dd>
    </div>
  );
}

function formatUptime(sec: number): string {
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d > 0) return `${d}일 ${h}시간`;
  if (h > 0) return `${h}시간 ${m}분`;
  return `${m}분`;
}

function Details({ info, realtime }: { info: SystemInfo; realtime: RealtimeState }) {
  return (
    <>
      <section className="flex flex-col gap-3">
        <h2 className="text-muted-foreground text-sm font-medium">설치 점검</h2>
        <Panel as="dl" flush className="flex flex-col divide-y">
          <Row label="데이터 폴더">
            <Status ok={info.dataDirWritable}>
              {info.dataDirWritable ? "쓰기 가능" : "쓰기 불가"}
            </Status>
            <span>{info.paths.dataDir}</span>
          </Row>
          <Row label="SQLite">
            <Status ok={!!info.sqliteVersion}>동작</Status>
            <span>{info.sqliteVersion}</span>
          </Row>
          <Row label="Claude Code">
            {info.claude.version ? (
              <Status ok>실행됨</Status>
            ) : (
              <Status ok={false}>{info.claude.present ? "실행 실패" : "없음"}</Status>
            )}
            <span>{info.claude.version ?? info.claude.error}</span>
          </Row>
          <Row label="실시간 연결">
            <Status ok={realtime === "open"}>{REALTIME_LABEL[realtime]}</Status>
            <span>서버에 붙은 연결 {info.realtimeClients}개</span>
          </Row>
          <Row label="접속 경로">
            {/* 내부망에서는 http 가 정상이다. 밖에서 역방향 프록시로 들어오면 https 로 보여야 한다 */}
            {info.request.protocol === "https" ? (
              <Status ok>https</Status>
            ) : (
              <Badge variant="outline">{info.request.protocol}</Badge>
            )}
            <span>
              {info.request.host} · 접속 주소 {info.request.ip}
            </span>
          </Row>
        </Panel>
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-muted-foreground text-sm font-medium">서버</h2>
        <Panel as="dl" flush className="flex flex-col divide-y">
          <Row label="FamilyTable">
            {info.version} · {formatUptime(info.uptimeSec)} 전에 시작
          </Row>
          <Row label="Node.js">
            {info.nodeVersion} ({info.platform} {info.arch})
          </Row>
          <Row label="기기">
            {info.hostname} · {info.cpuModel} × {info.cpuCount}
          </Row>
        </Panel>
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-muted-foreground text-sm font-medium">메모리</h2>
        <Suspense fallback={<Skeleton className="h-72 w-full rounded-xl" />}>
          <MemoryChart
            totalMb={info.totalMemMb}
            freeMb={info.freeMemMb}
            serverMb={info.rssMb}
          />
        </Suspense>
      </section>
    </>
  );
}

/** 설치 직후 점검과 평소 상태 확인 (docs/phase0-nas-checklist.md 의 확인 항목과 같다) */
export function SystemPage() {
  const qc = useQueryClient();
  const realtime = useRealtimeState();
  const q = useQuery({ queryKey: ["system"], queryFn: () => api.admin.system(), staleTime: 0 });
  // "다시 점검" 은 Claude Code 를 다시 실행해 본다 (NAS 에서는 몇 초가 걸린다)
  const recheck = () =>
    qc.fetchQuery({ queryKey: ["system"], queryFn: () => api.admin.system(true), staleTime: 0 });
  // 실시간 연결이 붙거나 끊기면 서버 쪽 연결 수도 다시 받는다 (화면을 열 때는 아직 붙기 전이라 0 으로 보인다)
  useEffect(() => {
    void qc.invalidateQueries({ queryKey: ["system"] });
  }, [realtime, qc]);

  return (
    <div className="flex flex-col gap-8">
      <PageHeader
        back={{ to: "/settings", label: "설정" }}
        title="시스템 상태"
        actions={
          <Button variant="outline" size="sm" onClick={recheck} disabled={q.isFetching}>
            {q.isFetching ? <Loader2 className="animate-spin" /> : <RefreshCw />}
            다시 점검
          </Button>
        }
      />
      {q.isPending ? (
        <ListSkeleton />
      ) : q.isError ? (
        <ErrorState message={errorMessage(q.error)} onRetry={() => void q.refetch()} />
      ) : (
        <Details info={q.data} realtime={realtime} />
      )}
    </div>
  );
}
