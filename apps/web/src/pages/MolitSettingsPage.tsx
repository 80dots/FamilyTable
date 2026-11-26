import { PageHeader } from "@/components/PageHeader";
import { ErrorState, ListSkeleton } from "@/components/States";
import { Panel } from "@/components/Panel";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import type { MolitSettingsView } from "@famtable/shared";
import { api, errorMessage } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { SecretField } from "@/components/SecretField";

/**
 * 관리자의 공공데이터포털(data.go.kr) 설정: 인증키로 가계부의 부동산 실거래가를 가져온다.
 * 포털에서 '국토교통부_아파트 매매 실거래가 자료' · '…상세 자료'(도로명으로 찾기)를 각각 활용신청해야 한다.
 * '연결 확인'은 둘을 따로 알려 준다. (주식 시세는 키가 필요 없는 Yahoo Finance 에서 받는다: stocks.ts)
 * 학교 시간표(NEIS) 설정과 같은 구성이다
 */
export function MolitSettingsPage() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["admin", "molit"], queryFn: api.admin.molit.get });
  const update = useMutation({
    mutationFn: (apiKey: string) => api.admin.molit.update({ apiKey }),
    onSuccess: (view: MolitSettingsView) => {
      qc.setQueryData(["admin", "molit"], view);
      void qc.invalidateQueries({ queryKey: ["realEstate"] });
      test.reset();
    },
  });
  const test = useMutation({ mutationFn: api.admin.molit.test });

  return (
    <div className="flex flex-col gap-6">
      <PageHeader back={{ to: "/settings", label: "설정" }} title="공공데이터포털 (실거래가)" />

      {q.isPending ? (
        <ListSkeleton />
      ) : q.isError ? (
        <ErrorState message={errorMessage(q.error)} onRetry={() => void q.refetch()} />
      ) : (
        <Panel className="flex flex-col gap-4">
          <SecretField
            id="molit-key"
            label="공공데이터포털 인증키"
            saved={q.data.apiKeySet}
            placeholder="포털의 마이페이지에서 받은 인증키"
            busy={update.isPending}
            onSave={(value) => update.mutate(value)}
          />
          {update.error && (
            <p role="alert" className="text-destructive text-sm">
              {errorMessage(update.error)}
            </p>
          )}
          {q.data.apiKeySet && (
            <div className="flex flex-wrap items-center gap-3">
              <Button variant="outline" disabled={test.isPending} onClick={() => test.mutate()}>
                {test.isPending && <Loader2 className="animate-spin" />}
                연결 확인
              </Button>
              {test.data && (
                <p
                  role="status"
                  className={test.data.ok ? "text-primary-ink text-sm" : "text-destructive text-sm"}
                >
                  {test.data.message}
                </p>
              )}
            </div>
          )}
        </Panel>
      )}
    </div>
  );
}
