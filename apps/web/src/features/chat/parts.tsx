import { Fragment, type ReactNode } from "react";
import { Sparkles, Users } from "lucide-react";
import type { ChatMessage, ChatRoom } from "@famtable/shared";
import { cn } from "@/lib/utils";

/** 대화방과 방 목록이 함께 쓰는 작은 것들: 얼굴 동그라미, 시각 적는 법, 글 속의 주소를 링크로 */

export const AI_NAME = "AI 비서";
export const FAMILY_ROOM_NAME = "가족 대화방";

export function roomName(room: ChatRoom | undefined): string {
  if (!room) return "대화방";
  return room.kind === "family" ? FAMILY_ROOM_NAME : (room.peer?.name ?? "대화방");
}

/** 구성원마다 다른 색: id 에서 색상을 정한다 (같은 사람은 늘 같은 색) */
function hueOf(id: string): number {
  let hash = 0;
  for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) % 360;
  return hash;
}

/** 얼굴 동그라미: 구성원은 이름의 첫 글자, AI 비서와 가족 대화방은 그림 */
export function Avatar({
  kind = "member",
  id = "",
  name = "",
  className,
}: {
  kind?: "member" | "ai" | "family";
  id?: string;
  name?: string;
  className?: string;
}) {
  const base = cn(
    "flex size-9 shrink-0 items-center justify-center rounded-full font-semibold",
    className,
  );
  if (kind === "ai")
    return (
      <span aria-hidden="true" className={cn(base, "bg-primary text-primary-foreground")}>
        <Sparkles className="size-1/2" />
      </span>
    );
  if (kind === "family")
    return (
      <span aria-hidden="true" className={cn(base, "bg-primary/15 text-primary-ink")}>
        <Users className="size-1/2" />
      </span>
    );
  const hue = hueOf(id);
  return (
    <span
      aria-hidden="true"
      className={base}
      // 옅은 바탕에 같은 색상의 짙은 글자 (밝은 테마와 어두운 테마에서 함께 쓴다)
      style={{ background: `oklch(0.88 0.08 ${hue})`, color: `oklch(0.35 0.1 ${hue})` }}
    >
      {name.slice(0, 1)}
    </span>
  );
}

// ---- 시각 ----

const TIME = new Intl.DateTimeFormat("ko-KR", { hour: "numeric", minute: "2-digit" });
const DAY = new Intl.DateTimeFormat("ko-KR", {
  year: "numeric",
  month: "long",
  day: "numeric",
  weekday: "long",
});
const MONTH_DAY = new Intl.DateTimeFormat("ko-KR", { month: "long", day: "numeric" });
const FULL_DATE = new Intl.DateTimeFormat("ko-KR", {
  year: "numeric",
  month: "numeric",
  day: "numeric",
});

/** "오후 2:05" */
export function timeLabel(iso: string): string {
  return TIME.format(new Date(iso));
}

/** "2026년 11월 22일 일요일" */
export function dayLabel(iso: string): string {
  return DAY.format(new Date(iso));
}

/** 이 기기의 시간대로 본 날짜 (같은 날인지 가리는 데 쓴다) */
export function dayKey(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

/** 같은 분에 보낸 말인가 (시각을 한 번만 적는 데 쓴다) */
export function sameMinute(a: string, b: string): boolean {
  return Math.floor(new Date(a).getTime() / 60_000) === Math.floor(new Date(b).getTime() / 60_000);
}

/** 방 목록에 적는 시각: 오늘은 "오후 2:05", 어제는 "어제", 올해는 "11월 20일", 그 전은 "2025. 11. 20." */
export function listTimeLabel(iso: string): string {
  const d = new Date(iso);
  const now = new Date();
  if (dayKey(iso) === dayKey(now.toISOString())) return TIME.format(d);
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (dayKey(iso) === dayKey(yesterday.toISOString())) return "어제";
  return d.getFullYear() === now.getFullYear() ? MONTH_DAY.format(d) : FULL_DATE.format(d);
}

/** 방 목록에 보여 줄 마지막 말 한 줄 */
export function previewOf(message: ChatMessage): string {
  if (message.deleted) return "지운 메시지입니다";
  if (message.senderId === null && message.status === "pending")
    return `${AI_NAME}가 답하는 중입니다`;
  if (message.senderId === null && message.status === "failed")
    return `${AI_NAME}가 답하지 못했습니다`;
  if (message.text) return message.text;
  return message.image ? "사진" : "";
}

// ---- 글 속의 주소 ----

const URL_PATTERN = /(https?:\/\/[^\s<>"']+)/g;

/** 글 속의 http(s) 주소를 누를 수 있는 링크로 바꾼다. 끝에 붙은 문장 부호는 주소에서 뺀다 */
export function Linkified({
  text,
  linkClassName,
}: {
  text: string;
  linkClassName?: string;
}): ReactNode {
  return text.split(URL_PATTERN).map((part, i) => {
    if (i % 2 === 0) return <Fragment key={i}>{part}</Fragment>;
    const tail = /[.,!?)\]}]+$/.exec(part)?.[0] ?? "";
    const url = tail ? part.slice(0, -tail.length) : part;
    return (
      <Fragment key={i}>
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => e.stopPropagation()}
          className={cn("underline underline-offset-2", linkClassName)}
        >
          {url}
        </a>
        {tail}
      </Fragment>
    );
  });
}
