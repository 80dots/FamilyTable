import { PageHeader } from "@/components/PageHeader";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { IconTile } from "@/components/reui/icon-tile";
import { Panel } from "@/components/Panel";
import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AudioLines,
  Building2,
  ChevronRight,
  Loader2,
  LogOut,
  Minus,
  Plus,
  School,
  Server,
  Sparkles,
  Users,
} from "lucide-react";
import { PASSWORD_MIN, STUDY_AGE_ADULT, STUDY_AGE_MIN, studyAgeLabel } from "@famtable/shared";
import { api, errorMessage } from "@/lib/api";
import { FONT_SCALES, setDisplay, UI_SCALES, useDisplay } from "@/lib/display";
import { setTheme, useTheme, type Theme } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { useAuth, useLogout } from "@/app/auth";
import { Badge } from "@/components/reui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SettingsSection } from "@/components/SettingsSection";

const THEMES: { value: Theme; label: string }[] = [
  { value: "system", label: "기기 설정" },
  { value: "light", label: "밝게" },
  { value: "dark", label: "어둡게" },
];

/** 정해 둔 단계 가운데 하나를 고른다: 줄이기 · 지금 값 · 키우기 */
function ScaleStepper({
  label,
  steps,
  value,
  onChange,
}: {
  label: string;
  steps: readonly number[];
  value: number;
  onChange: (value: number) => void;
}) {
  const at = steps.indexOf(value);
  const prev = steps[at - 1];
  const next = steps[at + 1];
  return (
    // 좁거나 글자가 크면 단추 묶음이 아랫줄로 내려간다
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <span className="min-w-36 flex-1 font-medium">{label}</span>
      <div role="group" aria-label={label} className="flex shrink-0 items-center gap-1">
        <Button
          type="button"
          variant="outline"
          size="icon"
          aria-label={`${label} 줄이기`}
          disabled={prev === undefined}
          onClick={() => prev !== undefined && onChange(prev)}
        >
          <Minus />
        </Button>
        <output aria-live="polite" className="w-14 text-center font-medium">
          {value}%
        </output>
        <Button
          type="button"
          variant="outline"
          size="icon"
          aria-label={`${label} 키우기`}
          disabled={next === undefined}
          onClick={() => next !== undefined && onChange(next)}
        >
          <Plus />
        </Button>
      </div>
    </div>
  );
}

function PasswordForm() {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  async function handle(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    if (next.length < PASSWORD_MIN) {
      setMessage({ ok: false, text: `새 비밀번호는 ${PASSWORD_MIN}자 이상이어야 합니다` });
      return;
    }
    setBusy(true);
    try {
      await api.auth.changePassword({ current, next });
      setCurrent("");
      setNext("");
      setMessage({ ok: true, text: "비밀번호를 바꿨습니다. 다른 기기는 로그아웃됐습니다." });
    } catch (err) {
      setMessage({ ok: false, text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel as="form" onSubmit={handle} className="flex flex-col gap-3">
      <div className="flex flex-col gap-2">
        <Label htmlFor="current">현재 비밀번호</Label>
        <Input
          id="current"
          type="password"
          autoComplete="current-password"
          value={current}
          onChange={(e) => setCurrent(e.target.value)}
          required
        />
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor="next">새 비밀번호</Label>
        <Input
          id="next"
          type="password"
          autoComplete="new-password"
          value={next}
          onChange={(e) => setNext(e.target.value)}
          required
        />
      </div>
      {message && (
        <p
          role={message.ok ? "status" : "alert"}
          className={cn("text-sm", message.ok ? "text-muted-foreground" : "text-destructive")}
        >
          {message.text}
        </p>
      )}
      <Button
        type="submit"
        variant="outline"
        className="self-start"
        disabled={busy || !current || !next}
      >
        {busy && <Loader2 className="animate-spin" />}
        비밀번호 바꾸기
      </Button>
    </Panel>
  );
}

/** 고를 수 있는 학습 연령 */
const STUDY_AGES = Array.from(
  { length: STUDY_AGE_ADULT - STUDY_AGE_MIN + 1 },
  (_, i) => STUDY_AGE_MIN + i,
);

/** 학습 연령: 학습의 모든 설명을 이 나이의 눈높이에 맞춘다. 계정에 저장한다 (어느 기기에서든 같다) */
function StudyAgeField() {
  const qc = useQueryClient();
  const profile = useQuery({ queryKey: ["study", "profile"], queryFn: api.study.profile });
  const save = useMutation({
    mutationFn: (age: number | null) => api.study.setProfile({ age }),
    onSuccess: (next) => qc.setQueryData(["study", "profile"], next),
  });
  // 저장하는 동안에는 고른 값을 먼저 보여 준다
  const age = save.isPending ? save.variables : profile.data?.age;
  return (
    <Panel className="flex flex-col gap-2">
      <Label htmlFor="study-age">학습 연령</Label>
      <div className="flex items-center gap-2">
        <NativeSelect
          id="study-age"
          className="min-w-0 flex-1"
          value={age ?? ""}
          disabled={profile.isPending || profile.isError || save.isPending}
          onChange={(e) => save.mutate(e.target.value === "" ? null : Number(e.target.value))}
        >
          <NativeSelectOption value="">정하지 않음</NativeSelectOption>
          {STUDY_AGES.map((a) => (
            <NativeSelectOption key={a} value={a}>
              {studyAgeLabel(a)}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        {(profile.isPending || save.isPending) && (
          <Loader2 className="text-muted-foreground size-4 animate-spin" />
        )}
      </div>
      {(profile.error ?? save.error) && (
        <p role="alert" className="text-destructive text-sm">
          {errorMessage(profile.error ?? save.error)}
        </p>
      )}
    </Panel>
  );
}

export function SettingsPage() {
  const { user } = useAuth();
  const { logout, pending: loggingOut } = useLogout();
  const theme = useTheme();
  const display = useDisplay();
  if (!user) return null;

  return (
    <div className="flex flex-col gap-8">
      <PageHeader title="설정" />

      <SettingsSection title="내 계정">
        <Panel className="flex items-center gap-3">
          <span className="bg-primary text-primary-foreground flex size-10 shrink-0 items-center justify-center rounded-full font-semibold">
            {user.name.slice(0, 1)}
          </span>
          <span className="min-w-0 flex-1 truncate font-medium">{user.name}</span>
          <Badge variant="outline">{user.role === "admin" ? "관리자" : "구성원"}</Badge>
        </Panel>
        <PasswordForm />
      </SettingsSection>

      <SettingsSection title="학습">
        <StudyAgeField />
      </SettingsSection>

      <SettingsSection title="화면">
        <div role="radiogroup" aria-label="테마" className="bg-muted flex rounded-lg p-1">
          {THEMES.map((t) => (
            <button
              key={t.value}
              type="button"
              role="radio"
              aria-checked={theme === t.value}
              onClick={() => setTheme(t.value)}
              className={cn(
                "flex-1 rounded-md px-3 py-1.5 text-sm font-medium",
                theme === t.value ? "bg-background shadow-sm" : "text-muted-foreground",
              )}
            >
              {t.label}
            </button>
          ))}
        </div>
        <Panel className="flex flex-col gap-4">
          <ScaleStepper
            label="UI 스케일"
            steps={UI_SCALES}
            value={display.ui}
            onChange={(ui) => setDisplay({ ui })}
          />
          <ScaleStepper
            label="글자 크기"
            steps={FONT_SCALES}
            value={display.font}
            onChange={(font) => setDisplay({ font })}
          />
          {(display.ui !== 100 || display.font !== 100) && (
            <div className="flex justify-end border-t pt-3">
              <Button variant="ghost" size="sm" onClick={() => setDisplay({ ui: 100, font: 100 })}>
                기본 크기로
              </Button>
            </div>
          )}
        </Panel>
      </SettingsSection>

      {user.role === "admin" && (
        <SettingsSection title="관리">
          <Panel flush className="flex flex-col divide-y">
            <Link
              to="/settings/members"
              className="hover:bg-muted/50 transition-colors flex items-center gap-3 p-4"
            >
              <IconTile size="sm" aria-hidden="true">
                <Users />
              </IconTile>
              <span className="flex-1 font-medium">구성원과 초대</span>
              <ChevronRight className="text-muted-foreground size-4" />
            </Link>
            <Link
              to="/settings/ai"
              className="hover:bg-muted/50 transition-colors flex items-center gap-3 p-4"
            >
              <IconTile size="sm" aria-hidden="true">
                <Sparkles />
              </IconTile>
              <span className="flex-1 font-medium">AI</span>
              <ChevronRight className="text-muted-foreground size-4" />
            </Link>
            <Link
              to="/settings/fish-audio"
              className="hover:bg-muted/50 transition-colors flex items-center gap-3 p-4"
            >
              <IconTile size="sm" aria-hidden="true">
                <AudioLines />
              </IconTile>
              <span className="flex-1 font-medium">Fish Audio (음성)</span>
              <ChevronRight className="text-muted-foreground size-4" />
            </Link>
            <Link
              to="/settings/neis"
              className="hover:bg-muted/50 transition-colors flex items-center gap-3 p-4"
            >
              <IconTile size="sm" aria-hidden="true">
                <School />
              </IconTile>
              <span className="flex-1 font-medium">학교 시간표 (NEIS)</span>
              <ChevronRight className="text-muted-foreground size-4" />
            </Link>
            <Link
              to="/settings/molit"
              className="hover:bg-muted/50 transition-colors flex items-center gap-3 p-4"
            >
              <IconTile size="sm" aria-hidden="true">
                <Building2 />
              </IconTile>
              <span className="flex-1 font-medium">공공데이터포털 (실거래가)</span>
              <ChevronRight className="text-muted-foreground size-4" />
            </Link>
            <Link
              to="/settings/system"
              className="hover:bg-muted/50 transition-colors flex items-center gap-3 p-4"
            >
              <IconTile size="sm" aria-hidden="true">
                <Server />
              </IconTile>
              <span className="flex-1 font-medium">시스템 상태</span>
              <ChevronRight className="text-muted-foreground size-4" />
            </Link>
          </Panel>
        </SettingsSection>
      )}

      <Button variant="outline" className="self-start" onClick={logout} disabled={loggingOut}>
        {loggingOut ? <Loader2 className="animate-spin" /> : <LogOut />}
        로그아웃
      </Button>
    </div>
  );
}
