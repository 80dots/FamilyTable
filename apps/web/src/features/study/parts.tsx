import { Badge } from "@/components/reui/badge";
import { useMemo, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { CircleAlert, Square, TriangleAlert, Volume2, VolumeX } from "lucide-react";
import {
  TTS_TEXT_MAX,
  type StudyCounts,
  type StudyVerdict,
  type TtsLang,
} from "@famtable/shared";
import { toggleSpeak, useSpeech } from "@/lib/speech";
import { cn } from "@/lib/utils";
import { useAuth } from "@/app/auth";
import { Alert, AlertAction, AlertDescription } from "@/components/reui/alert";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { relatedRanges } from "./related";

/** 채점 결과의 이름과 배지의 색. 색만으로 가리지 않게 늘 글자를 함께 쓴다 */
export const VERDICTS: Record<
  StudyVerdict,
  { label: string; badge: "success-light" | "destructive-light" | "warning-light" | "outline" }
> = {
  correct: { label: "맞음", badge: "success-light" },
  wrong: { label: "틀림", badge: "destructive-light" },
  blank: { label: "안 풂", badge: "outline" },
  unsure: { label: "확인 필요", badge: "warning-light" },
};

const ORDER: StudyVerdict[] = ["correct", "wrong", "blank", "unsure"];

export function VerdictBadge({
  verdict,
  className,
}: {
  verdict: StudyVerdict;
  className?: string;
}) {
  return (
    <Badge variant={VERDICTS[verdict].badge} className={className}>
      {VERDICTS[verdict].label}
    </Badge>
  );
}

/** "맞음 3", "틀림 1" 처럼 센 것을 배지로 늘어놓는다. 0 인 것은 뺀다 */
export function CountLine({ counts, className }: { counts: StudyCounts; className?: string }) {
  const shown = ORDER.filter((v) => counts[v] > 0);
  if (shown.length === 0) return null;
  return (
    <span className={cn("flex flex-wrap gap-1.5", className)}>
      {shown.map((v) => (
        <Badge key={v} variant={VERDICTS[v].badge}>
          {VERDICTS[v].label} {counts[v]}
        </Badge>
      ))}
    </span>
  );
}

/** 이 글을 지금 읽고 있는지, 읽다가 못 읽었는지 */
export function useListening(text: string) {
  const speech = useSpeech();
  const key = text.trim().slice(0, TTS_TEXT_MAX);
  const active = speech.phase !== "idle" && speech.text === key;
  return {
    /** 읽고 있거나 소리를 받아 오는 중 */
    active,
    loading: active && speech.phase === "loading",
    /** 지금 읽는 문장: splitSentences(key) 의 순번. 읽는 소리가 나지 않을 때는 -1 */
    part: active ? speech.part : -1,
    /** 이 글을 읽지 못한 까닭 */
    error: speech.failed === key ? speech.error : null,
  };
}

/**
 * 글 가운데, 지금 읽어 주는 문장(spoken)이 말하는 낱말과 숫자에 색을 입혀 보여 준다.
 * spoken 이 없으면(읽는 중이 아니면) 글을 그대로 보여 준다
 */
export function Related({ text, spoken }: { text: string; spoken: string | null }) {
  const ranges = useMemo(() => (spoken ? relatedRanges(text, spoken) : []), [text, spoken]);
  if (ranges.length === 0) return <>{text}</>;
  const out: ReactNode[] = [];
  let at = 0;
  for (const [start, end] of ranges) {
    if (start > at) out.push(text.slice(at, start));
    out.push(
      <mark key={start} className="bg-primary/25 rounded-sm text-inherit">
        {text.slice(start, end)}
      </mark>,
    );
    at = end;
  }
  if (at < text.length) out.push(text.slice(at));
  return <>{out}</>;
}

/** 글을 소리로 읽어 주는 단추. 읽는 중에 누르면 멈춘다. 읽지 못하면 까닭을 바로 아래에 보여 준다 */
export function ListenButton({ text, label = "듣기" }: { text: string; label?: string }) {
  const { active, loading, error } = useListening(text);
  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        aria-pressed={active}
        onClick={() => toggleSpeak(text)}
      >
        {active ? loading ? <Spinner /> : <Square /> : <Volume2 />}
        {active ? "멈추기" : label}
      </Button>
      {error && (
        <Alert variant="destructive" className="basis-full">
          <CircleAlert />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
    </>
  );
}

/**
 * 스피커 단추 (그림만). 누르면 글을 읽어 주고, 읽는 중에 누르면 멈춘다.
 * 음성이 꺼져 있으면(off) 읽지 않고 onOff 만 부른다 (안내를 보여 주는 데 쓴다).
 * lang 은 글의 언어 (주지 않으면 한국어), size 는 단추의 크기 (주지 않으면 크게)
 */
export function SpeakerButton({
  text,
  label,
  lang,
  size = "icon-lg",
  off = false,
  onOff,
  onStart,
  className,
}: {
  text: string;
  /** 읽어 주는 것의 이름: "3번 풀이" */
  label: string;
  lang?: TtsLang;
  size?: "icon-sm" | "icon" | "icon-lg";
  off?: boolean;
  onOff?: () => void;
  /** 읽기를 시작할 때 */
  onStart?: () => void;
  className?: string;
}) {
  const { active, loading } = useListening(text);
  return (
    <Button
      type="button"
      variant={active ? "default" : "outline"}
      size={size}
      aria-label={active ? `${label} 그만 듣기` : `${label} 듣기`}
      aria-pressed={active}
      className={cn("shrink-0 rounded-full", off && "text-muted-foreground", className)}
      onClick={() => {
        if (off) {
          onOff?.();
          return;
        }
        if (!active) onStart?.();
        toggleSpeak(text, lang);
      }}
    >
      {active ? loading ? <Spinner /> : <Square /> : <Volume2 />}
    </Button>
  );
}

/** AI 가 꺼져 있어 할 수 없을 때의 안내. children 은 무엇을 못 하는지: "AI 가 꺼져 있어 채점할 수 없습니다." */
export function AiOffAlert({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const admin = user?.role === "admin";
  return (
    <Alert variant="warning">
      <TriangleAlert />
      <AlertDescription>
        {children}
        {!admin && " 관리자가 설정 → AI 에서 켤 수 있습니다."}
      </AlertDescription>
      {admin && (
        <AlertAction>
          <Button asChild variant="outline" size="xs">
            <Link to="/settings/ai">설정에서 켜기</Link>
          </Button>
        </AlertAction>
      )}
    </Alert>
  );
}

/** 음성(Fish Audio)이 꺼져 있어 읽어 주지 못할 때의 안내 */
export function VoiceOffNote() {
  const { user } = useAuth();
  const admin = user?.role === "admin";
  return (
    <Alert variant="warning" role="status">
      <VolumeX />
      <AlertDescription>
        음성이 꺼져 있어 읽어 주지 못합니다.
        {!admin && " 관리자가 설정 → Fish Audio 에서 켤 수 있습니다."}
      </AlertDescription>
      {admin && (
        <AlertAction>
          <Button asChild variant="outline" size="xs">
            <Link to="/settings/fish-audio">설정에서 켜기</Link>
          </Button>
        </AlertAction>
      )}
    </Alert>
  );
}

/** 기록의 날짜와 시각: "11월 18일 오후 4:05" */
export function studyTime(iso: string): string {
  return new Date(iso).toLocaleString("ko-KR", {
    month: "long",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}
