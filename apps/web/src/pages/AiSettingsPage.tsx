import { useState, type FormEvent, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, Loader2 } from "lucide-react";
import type { AiModel, AiProvider, AiSettingsPatch, AiSettingsView } from "@famtable/shared";
import { api, errorMessage } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Segmented } from "@/components/Segmented";

const PROVIDER_HELP: Record<AiProvider, string> = {
  off: "AI 기능을 쓰지 않습니다. 가계부의 말로 적기가 보이지 않습니다.",
  nas: "NAS 가 패키지에 든 Claude Code 를 직접 실행합니다. Claude 구독의 사용량을 쓰고, 따로 요금이 들지 않습니다.",
  api: "Claude API 로 요청합니다. 쓴 만큼 요금이 나갑니다.",
};

const MODEL_HELP: Record<AiModel, string> = {
  opus: "Claude Opus 5.5 — 가장 정확합니다. 가장 느리고, 구독 한도나 요금을 가장 많이 씁니다.",
  sonnet: "Claude Sonnet 5.5 — 정확도와 속도의 중간입니다.",
  haiku: "Claude Haiku 5.5 — 가장 빠르고 가볍습니다. 가계부 입력 같은 짧은 일에는 충분한 경우가 많습니다.",
};

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-muted-foreground text-sm font-medium">{title}</h2>
      {children}
    </section>
  );
}

/** 토큰·키 한 칸: 값은 다시 보여 주지 않고, 있는지만 알린다 */
function SecretField({
  id,
  label,
  saved,
  placeholder,
  busy,
  onSave,
}: {
  id: string;
  label: string;
  saved: boolean;
  placeholder: string;
  busy: boolean;
  onSave: (value: string) => void;
}) {
  const [value, setValue] = useState("");

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!value.trim()) return;
    onSave(value);
    setValue("");
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <Label htmlFor={id}>{label}</Label>
        <Badge variant={saved ? "success" : "outline"}>{saved ? "저장됨" : "없음"}</Badge>
      </div>
      <div className="flex gap-2">
        <Input
          id={id}
          type="password"
          autoComplete="off"
          placeholder={saved ? "새 값으로 바꾸려면 붙여 넣으세요" : placeholder}
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
        <Button type="submit" className="h-10" disabled={busy || !value.trim()}>
          저장
        </Button>
        {saved && (
          <Button type="button" variant="outline" className="h-10" disabled={busy} onClick={() => onSave("")}>
            지우기
          </Button>
        )}
      </div>
    </form>
  );
}

function Settings({ view }: { view: AiSettingsView }) {
  const qc = useQueryClient();
  const update = useMutation({
    mutationFn: (patch: AiSettingsPatch) => api.admin.ai.update(patch),
    onSuccess: (next) => {
      qc.setQueryData(["admin", "ai"], next);
      // 말로 적기 칸을 보여 줄지가 바뀐다
      void qc.invalidateQueries({ queryKey: ["ai", "status"] });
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
      <Section title="방식">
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
        <p className="text-muted-foreground text-sm">{PROVIDER_HELP[view.provider]}</p>
      </Section>

      {view.provider === "nas" && (
        <Section title="NAS 의 Claude Code">
          <div className="flex flex-col gap-4 rounded-xl border p-4">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="text-muted-foreground">패키지의 Claude Code</span>
              {view.nas.version ? (
                <Badge variant="success">실행됨</Badge>
              ) : (
                <Badge variant="destructive">{view.nas.present ? "실행 실패" : "없음"}</Badge>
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
            <p className="text-muted-foreground text-sm">
              Claude Code 가 설치된 PC 의 터미널에서 <code className="text-foreground">claude setup-token</code>{" "}
              을 실행하고, 나온 값을 붙여 넣으세요. 출력을 통째로 붙여 넣어도 토큰만 골라 저장합니다.
            </p>
          </div>
        </Section>
      )}

      {view.provider === "api" && (
        <Section title="Claude API">
          <div className="flex flex-col gap-4 rounded-xl border p-4">
            <SecretField
              id="api-key"
              label="API 키"
              saved={view.apiKeySet}
              placeholder="sk-ant-…"
              busy={update.isPending}
              onSave={(anthropicApiKey) => save({ anthropicApiKey })}
            />
          </div>
        </Section>
      )}

      {view.provider !== "off" && (
        <>
          <Section title="모델">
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
            <p className="text-muted-foreground text-sm">{MODEL_HELP[view.model]}</p>
          </Section>

          <Section title="확인">
            <div className="flex flex-col gap-3 rounded-xl border p-4">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <Badge variant={view.enabled ? "success" : "outline"}>
                  {view.enabled ? "쓸 수 있음" : "아직 쓸 수 없음"}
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
                  답을 기다리는 중입니다. NAS 에서는 십여 초가 걸릴 수 있습니다.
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
            </div>
          </Section>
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
      <div className="flex flex-col gap-2">
        <Link
          to="/settings"
          className="text-muted-foreground hover:text-foreground flex items-center gap-1 self-start text-sm"
        >
          <ChevronLeft className="size-4" />
          설정
        </Link>
        <h1 className="text-2xl font-semibold">AI</h1>
        <p className="text-muted-foreground text-sm">
          가계부의 말로 적기처럼 AI 가 돕는 기능이 Claude 를 어떻게 부를지 정합니다. AI 를 쓰면 적은 글이
          Anthropic 으로 전송됩니다.
        </p>
      </div>
      {q.isPending ? (
        <Loader2 className="text-muted-foreground size-5 animate-spin" />
      ) : q.isError ? (
        <p role="alert" className="text-destructive text-sm">
          {errorMessage(q.error)}
        </p>
      ) : (
        <Settings view={q.data} />
      )}
    </div>
  );
}
