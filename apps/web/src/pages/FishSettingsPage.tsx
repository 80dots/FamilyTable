import { PageHeader } from "@/components/PageHeader";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { ErrorState, ListSkeleton } from "@/components/States";
import { Panel } from "@/components/Panel";
import { useEffect, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, RotateCw, Square, Volume2 } from "lucide-react";
import {
  FISH_TTS_MODELS,
  type FishSettingsPatch,
  type FishSettingsView,
  type FishTtsModel,
} from "@famtable/shared";
import { api, errorMessage } from "@/lib/api";
import { stopSpeaking, toggleSpeak, useSpeech } from "@/lib/speech";
import { Badge } from "@/components/reui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SecretField } from "@/components/SecretField";
import { VOICE_STATUS_KEY } from "@/hooks/use-status";
import { SettingsSection } from "@/components/SettingsSection";

const MODEL_NAMES: Record<FishTtsModel, string> = {
  "s2.1-pro": "S2.1 Pro",
  "s2.1-pro-free": "S2.1 Pro 무료",
  "s2-pro": "S2 Pro",
  s1: "S1",
};

const MODEL_HELP: Record<FishTtsModel, string> = {
  "s2.1-pro": "Fish Audio 의 기본 모델입니다.",
  "s2.1-pro-free": "무료 개발자 등급의 키로 쓸 때 고릅니다.",
  "s2-pro": "앞선 세대의 모델입니다.",
  s1: "가장 오래된 모델입니다.",
};

const SAMPLE = "안녕하세요. 문제 풀이를 이렇게 읽어 드릴게요.";

/** 목소리 id 한 칸: 비워 두면 모델의 기본 목소리 */
function VoiceField({
  saved,
  busy,
  onSave,
}: {
  saved: string;
  busy: boolean;
  onSave: (value: string) => void;
}) {
  const [value, setValue] = useState(saved);
  // 서버가 주소에서 id 만 골라 저장한다 → 저장된 값으로 칸을 맞춘다
  useEffect(() => setValue(saved), [saved]);

  function submit(e: FormEvent) {
    e.preventDefault();
    onSave(value.trim());
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-2">
      <Label htmlFor="fish-voice">목소리 id</Label>
      <div className="flex gap-2">
        <Input
          id="fish-voice"
          autoComplete="off"
          spellCheck={false}
          placeholder="비워 두면 기본 목소리"
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
        <Button type="submit" disabled={busy || value.trim() === saved}>
          저장
        </Button>
      </div>
      <p className="text-muted-foreground text-sm">
        fish.audio 에서 고른 목소리의 id 입니다. 그 목소리 페이지의 주소를 통째로 붙여 넣어도 id 만
        골라 저장합니다.
      </p>
    </form>
  );
}

/** 이보다 적게 남으면 곧 떨어진다고 알린다 (달러) */
const LOW_BALANCE = 1;

/** 달러 금액: "$12.50" */
const formatDollars = (amount: number) => (amount < 0 ? "-$" : "$") + Math.abs(amount).toFixed(2);

/** 남은 충전금. 화면을 열 때와 "새로 고침"을 누를 때 Fish Audio 에 묻는다 (요금이 들지 않는다) */
function Balance() {
  const q = useQuery({
    queryKey: ["admin", "fish-balance"],
    queryFn: api.admin.fish.balance,
    // 읽어 줄 때마다 줄어든다: 화면에 다시 들어오면 새로 묻는다
    staleTime: 0,
    retry: false,
  });
  return (
    <Panel className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end gap-x-4 gap-y-2">
        <div className="flex min-w-32 flex-1 flex-col gap-0.5" aria-live="polite">
          {q.isPending ? (
            <Loader2 className="text-muted-foreground my-2 size-5 animate-spin" />
          ) : q.isError ? (
            <ErrorState message={errorMessage(q.error)} onRetry={() => void q.refetch()} />
          ) : (
            <>
              <p className="text-3xl font-semibold tabular-nums">{formatDollars(q.data.credit)}</p>
              <p className="text-muted-foreground text-xs">
                {new Date(q.data.checkedAt).toLocaleTimeString("ko-KR", {
                  hour: "numeric",
                  minute: "2-digit",
                })}
                에 확인함
              </p>
            </>
          )}
        </div>
        <Button
          variant="outline"
          size="sm"
          disabled={q.isFetching}
          onClick={() => void q.refetch()}
        >
          {q.isFetching ? <Loader2 className="animate-spin" /> : <RotateCw />}
          새로 고침
        </Button>
      </div>
      {q.data && q.data.credit < LOW_BALANCE && (
        <p role="status" className="text-sm font-medium text-warning-foreground dark:text-warning">
          {q.data.credit <= 0
            ? "충전금이 없습니다. 무료 모델이 아니면 읽어 주기와 받아 적기가 되지 않습니다."
            : "충전금이 얼마 남지 않았습니다. 다 쓰면 읽어 주기와 받아 적기가 멈춥니다."}
        </p>
      )}
      <p className="text-muted-foreground text-sm">
        Fish Audio 계정의 API 충전금(미국 달러)입니다. 읽어 주고 받아 적을 때마다 줄어들고, 충전은
        fish.audio 의 결제(Billing) 화면에서 합니다.
      </p>
    </Panel>
  );
}

function Settings({ view }: { view: FishSettingsView }) {
  const qc = useQueryClient();
  const speech = useSpeech();
  const update = useMutation({
    mutationFn: (patch: FishSettingsPatch) => api.admin.fish.update(patch),
    onSuccess: (next) => {
      qc.setQueryData(["admin", "fish"], next);
      // 키가 바뀌면 다른 계정의 충전금이다
      void qc.invalidateQueries({ queryKey: ["admin", "fish-balance"] });
      // 듣기·말하기 단추를 보여 줄지가 바뀐다
      void qc.invalidateQueries({ queryKey: VOICE_STATUS_KEY });
    },
  });
  const test = useMutation({
    mutationFn: api.admin.fish.test,
    // 확인하며 충전금도 새로 물었다 → 위의 숫자도 맞춘다
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["admin", "fish-balance"] }),
  });
  // 설정을 바꾸면 앞서 한 확인의 결과는 더 맞지 않는다
  const save = (patch: FishSettingsPatch) => {
    test.reset();
    stopSpeaking();
    update.mutate(patch);
  };
  const sampling = speech.text === SAMPLE && speech.phase !== "idle";
  // 화면을 떠나면 들려주던 소리를 멈춘다
  useEffect(() => stopSpeaking, []);

  return (
    <>
      <SettingsSection title="API 키">
        <Panel className="flex flex-col gap-4">
          <SecretField
            id="fish-key"
            label="Fish Audio API 키"
            saved={view.apiKeySet}
            placeholder="fish.audio 에서 만든 키"
            busy={update.isPending}
            onSave={(apiKey) => save({ apiKey })}
          />
          <p className="text-muted-foreground text-sm">
            fish.audio 에 로그인해 API Keys 에서 만든 키를 붙여 넣으세요. 읽어 주는 글자 수와 받아
            적는 시간만큼 Fish Audio 의 요금이 나갑니다.
          </p>
        </Panel>
      </SettingsSection>

      {view.enabled && (
        <SettingsSection title="남은 충전금">
          <Balance />
        </SettingsSection>
      )}

      <SettingsSection title="읽어 주는 목소리">
        <Panel className="flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <Label htmlFor="fish-model">읽어 주는 모델</Label>
            <NativeSelect
              id="fish-model"
              className="w-full"
              value={view.ttsModel}
              disabled={update.isPending}
              onChange={(e) => save({ ttsModel: e.target.value as FishTtsModel })}
            >
              {FISH_TTS_MODELS.map((m) => (
                <NativeSelectOption key={m} value={m}>
                  {MODEL_NAMES[m]}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            <p className="text-muted-foreground text-sm">{MODEL_HELP[view.ttsModel]}</p>
          </div>
          <VoiceField
            saved={view.voiceId}
            busy={update.isPending}
            onSave={(voiceId) => save({ voiceId })}
          />
        </Panel>
      </SettingsSection>

      <SettingsSection title="확인">
        <Panel className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <Badge variant={view.enabled ? "success-light" : "outline"}>
              {view.enabled ? "사용 가능" : "아직 사용 불가"}
            </Badge>
            {!view.enabled && <span className="text-muted-foreground">API 키가 필요합니다.</span>}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              disabled={!view.enabled || test.isPending}
              onClick={() => test.mutate()}
            >
              {test.isPending && <Loader2 className="animate-spin" />}
              연결 확인
            </Button>
            <Button variant="outline" disabled={!view.enabled} onClick={() => toggleSpeak(SAMPLE)}>
              {sampling ? (
                speech.phase === "loading" ? (
                  <Loader2 className="animate-spin" />
                ) : (
                  <Square />
                )
              ) : (
                <Volume2 />
              )}
              {sampling ? "멈추기" : "들어 보기"}
            </Button>
          </div>
          <p className="text-muted-foreground text-sm">
            연결 확인은 요금이 들지 않습니다. 들어 보기는 짧은 글을 실제로 읽어 요금이 아주 조금
            나갑니다.
          </p>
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
          {speech.error && (
            <p role="alert" className="text-destructive text-sm">
              {speech.error}
            </p>
          )}
        </Panel>
      </SettingsSection>

      {update.error && (
        <p role="alert" className="text-destructive text-sm">
          {errorMessage(update.error)}
        </p>
      )}
    </>
  );
}

/** Fish Audio 설정 (관리자): API 키, 읽어 주는 모델과 목소리, 실제로 되는지 확인 */
export function FishSettingsPage() {
  const q = useQuery({ queryKey: ["admin", "fish"], queryFn: api.admin.fish.get, staleTime: 0 });
  return (
    <div className="flex flex-col gap-8">
      <PageHeader
        back={{ to: "/settings", label: "설정" }}
        title="Fish Audio"
        description={
          <>
            학습에서 풀이를 소리로 읽어 주고, 말로 한 질문을 받아 적는 데 Fish Audio 를 씁니다.
            음성을 쓰면 읽을 글과 녹음한 말이 Fish Audio 로 전송됩니다.
          </>
        }
      />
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
