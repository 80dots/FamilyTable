import { PageHeader } from "@/components/PageHeader";
import { ErrorState, ListSkeleton } from "@/components/States";
import { Panel } from "@/components/Panel";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import type { AiModel, AiProvider, AiSettingsPatch, AiSettingsView } from "@famtable/shared";
import { api, errorMessage } from "@/lib/api";
import { Badge } from "@/components/reui/badge";
import { Button } from "@/components/ui/button";
import { SecretField } from "@/components/SecretField";
import { Segmented } from "@/components/Segmented";
import { AI_STATUS_KEY } from "@/hooks/use-status";
import { SettingsSection } from "@/components/SettingsSection";

function Settings({ view }: { view: AiSettingsView }) {
  const qc = useQueryClient();
  const update = useMutation({
    mutationFn: (patch: AiSettingsPatch) => api.admin.ai.update(patch),
    onSuccess: (next) => {
      qc.setQueryData(["admin", "ai"], next);
      // 말로 적기 칸을 보여 줄지가 바뀐다
      void qc.invalidateQueries({ queryKey: AI_STATUS_KEY });
    },
  });
  const test = useMutation({ mutationFn: api.admin.ai.test });
  // 설정을 바꾸면 앞서 한 시험의 결과는 더 맞지 않는다
  const save = (patch: AiSettingsPatch) => {
    test.reset();
    update.mutate(patch);
  };

  return (
    <>
      <SettingsSection title="방식">
        <Segmented<AiProvider>
          label="AI 방식"
          value={view.provider}
          onChange={(provider) => save({ provider })}
          options={[
            { value: "off", label: "쓰지 않음" },
            { value: "nas", label: "NAS Claude" },
            { value: "api", label: "Claude API" },
          ]}
        />
      </SettingsSection>

      {view.provider === "nas" && (
        <SettingsSection title="NAS 의 Claude Code">
          <Panel className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="text-muted-foreground">패키지의 Claude Code</span>
              {view.nas.version ? (
                <Badge variant="success-light">실행됨</Badge>
              ) : (
                <Badge variant="destructive-light">{view.nas.present ? "실행 실패" : "없음"}</Badge>
              )}
              <span className="break-all">{view.nas.version ?? view.nas.error}</span>
            </div>
            <SecretField
              id="claude-token"
              label="Claude 토큰"
              saved={view.tokenSet}
              placeholder="sk-ant-…"
              busy={update.isPending}
              onSave={(claudeOAuthToken) => save({ claudeOAuthToken })}
            />
            {/* 안내 문구는 이것만 남겼다 (2026-11-24, 사용자가 정함): 토큰을 어디서 받는지는 화면에서 알 길이 없다 */}
            <p className="text-muted-foreground text-sm">
              Claude Code 가 설치된 PC 의 터미널에서{" "}
              <code className="text-foreground">claude setup-token</code> 을 실행하고, 나온 값을
              붙여 넣으세요. 출력을 통째로 붙여 넣어도 토큰만 골라 저장합니다.
            </p>
          </Panel>
        </SettingsSection>
      )}

      {view.provider === "api" && (
        <SettingsSection title="Claude API">
          <Panel className="flex flex-col gap-4">
            <SecretField
              id="api-key"
              label="API 키"
              saved={view.apiKeySet}
              placeholder="sk-ant-…"
              busy={update.isPending}
              onSave={(anthropicApiKey) => save({ anthropicApiKey })}
            />
          </Panel>
        </SettingsSection>
      )}

      {view.provider !== "off" && (
        <>
          <SettingsSection title="모델">
            <Segmented<AiModel>
              label="모델"
              value={view.model}
              onChange={(model) => save({ model })}
              options={[
                { value: "opus", label: "Opus" },
                { value: "sonnet", label: "Sonnet" },
                { value: "haiku", label: "Haiku" },
              ]}
            />
          </SettingsSection>

          <SettingsSection title="확인">
            <Panel className="flex flex-col gap-3">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <Badge variant={view.enabled ? "success-light" : "outline"}>
                  {view.enabled ? "사용 가능" : "아직 사용 불가"}
                </Badge>
                {!view.enabled && (
                  <span className="text-muted-foreground">
                    {view.provider === "nas" ? "Claude 토큰이 필요합니다." : "API 키가 필요합니다."}
                  </span>
                )}
              </div>
              <Button
                variant="outline"
                className="self-start"
                disabled={!view.enabled || test.isPending}
                onClick={() => test.mutate()}
              >
                {test.isPending && <Loader2 className="animate-spin" />}
                Claude 에 물어보기
              </Button>
              {test.isPending && (
                <p className="text-muted-foreground text-sm">
                  답을 기다리는 중입니다.
                </p>
              )}
              {test.data && (
                <p role="status" className={test.data.ok ? "text-sm" : "text-destructive text-sm"}>
                  {test.data.message}
                </p>
              )}
              {test.error && (
                <p role="alert" className="text-destructive text-sm">
                  {errorMessage(test.error)}
                </p>
              )}
              {view.lastError && !test.data && (
                <p className="text-muted-foreground text-sm">마지막 실패: {view.lastError}</p>
              )}
            </Panel>
          </SettingsSection>
        </>
      )}

      {update.error && (
        <p role="alert" className="text-destructive text-sm">
          {errorMessage(update.error)}
        </p>
      )}
    </>
  );
}

/** AI 설정 (관리자): 방식, 토큰·키, 모델, 실제로 답하는지 확인 */
export function AiSettingsPage() {
  const q = useQuery({ queryKey: ["admin", "ai"], queryFn: api.admin.ai.get, staleTime: 0 });
  return (
    <div className="flex flex-col gap-8">
      <PageHeader back={{ to: "/settings", label: "설정" }} title="AI" />
      {q.isPending ? (
        <ListSkeleton />
      ) : q.isError ? (
        <ErrorState message={errorMessage(q.error)} onRetry={() => void q.refetch()} />
      ) : (
        <Settings view={q.data} />
      )}
    </div>
  );
}
