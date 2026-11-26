import { PageHeader } from "@/components/PageHeader";
import { ErrorState, ListSkeleton } from "@/components/States";
import { Panel } from "@/components/Panel";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import type { NeisSettingsView } from "@famtable/shared";
import { api, errorMessage } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { SecretField } from "@/components/SecretField";

/** 관리자의 NEIS 설정: 학교 시간표를 가져올 때 쓰는 인증키 */
export function NeisSettingsPage() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["admin", "neis"], queryFn: api.admin.neis.get });
  const update = useMutation({
    mutationFn: (apiKey: string) => api.admin.neis.update({ apiKey }),
    onSuccess: (view: NeisSettingsView) => {
      qc.setQueryData(["admin", "neis"], view);
      void qc.invalidateQueries({ queryKey: ["neis"] });
      test.reset();
    },
  });
  const test = useMutation({ mutationFn: api.admin.neis.test });

  return (
    <div className="flex flex-col gap-6">
      <PageHeader back={{ to: "/settings", label: "설정" }} title="학교 시간표 (NEIS)" />

      {q.isPending ? (
        <ListSkeleton />
      ) : q.isError ? (
        <ErrorState message={errorMessage(q.error)} onRetry={() => void q.refetch()} />
      ) : (
        <Panel className="flex flex-col gap-4">
          <SecretField
            id="neis-key"
            label="인증키"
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
