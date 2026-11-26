import { ConfirmDialog } from "@/components/ConfirmDialog";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type CSSProperties,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import { Link } from "react-router-dom";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowDown,
  ArrowUp,
  ChevronLeft,
  CircleAlert,
  Copy,
  ImagePlus,
  Loader2,
  RotateCw,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { CHAT_IMAGE_MAX_BYTES, CHAT_TEXT_MAX, type ChatMessage } from "@famtable/shared";
import { api, errorMessage } from "@/lib/api";
import { shrinkPhoto, type ShrunkPhoto } from "@/lib/image";
import { useRealtimeState } from "@/lib/realtime";
import { cn } from "@/lib/utils";
import { useAuth } from "@/app/auth";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { chatKeys, flattenMessages, putMessages, setActiveRoom, useChatRooms } from "./store";
import {
  AI_NAME,
  Avatar,
  dayKey,
  dayLabel,
  Linkified,
  roomName,
  sameMinute,
  timeLabel,
} from "./parts";
import { useAiStatus } from "@/hooks/use-status";
import { dayString, pad } from "@/lib/format";

/** 대화방 하나: 위에 방 이름, 가운데에 오간 말, 아래에 입력 칸 */

/** 붙이는 사진을 줄이는 [긴 변, 품질]: 앞에서부터 해 보고 크기 안에 들어오는 첫 것을 쓴다 */
const PHOTO_SIZES = [
  [1600, 0.82],
  [1280, 0.78],
  [1000, 0.72],
] as const;

/** 아직 서버에 닿지 않은, 보내는 중인 말 */
interface Outgoing {
  key: number;
  text: string;
  photo: ShrunkPhoto | null;
  askAi: boolean;
  /** 보내지 못했으면 그 이유 */
  error: string | null;
}

/** 이 기기의 지금 시각 "2026-11-22T14:05" (AI 비서가 "오늘", "내일"을 풀 때 쓴다) */
function localNow(): string {
  const d = new Date();
  return `${dayString(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * 화면 자판이 올라오면 실제로 보이는 높이가 줄어든다. 휴대폰에서는 방을 그 높이에 맞춰, 입력 칸이 자판 바로 위에 오게 한다.
 * (안드로이드는 index.html 의 interactive-widget 설정으로 화면 높이 자체가 줄지만, iOS 는 줄지 않아 이 값이 필요하다)
 */
function useViewportBox(): CSSProperties {
  const [box, setBox] = useState<{ height: number; top: number } | null>(null);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const read = () =>
      setBox((was) => {
        const next = { height: Math.round(vv.height), top: Math.round(vv.offsetTop) };
        return was && was.height === next.height && was.top === next.top ? was : next;
      });
    read();
    vv.addEventListener("resize", read);
    vv.addEventListener("scroll", read);
    return () => {
      vv.removeEventListener("resize", read);
      vv.removeEventListener("scroll", read);
    };
  }, []);
  return box ? ({ "--vvh": `${box.height}px`, "--vvt": `${box.top}px` } as CSSProperties) : {};
}

// ---------------------------------------------------------------------------------------------
// 말풍선
// ---------------------------------------------------------------------------------------------

const BUBBLE =
  "rounded-2xl px-3.5 py-2 text-sm leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]";

function Photo({
  src,
  width,
  height,
  onOpen,
}: {
  src: string;
  width: number;
  height: number;
  onOpen?: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onOpen}
      disabled={!onOpen}
      aria-label="사진 크게 보기"
      // 사진을 받기 전에도 자리를 잡아 둔다 (받은 뒤에 글이 밀리지 않게). 너무 긴 사진은 가운데만 보인다
      style={{ aspectRatio: `${width} / ${Math.min(height, width * 1.6)}` }}
      className="bg-muted focus-visible:ring-ring/50 block w-56 max-w-full overflow-hidden rounded-2xl outline-none focus-visible:ring-[3px] sm:w-72"
    >
      <img src={src} alt="보낸 사진" loading="lazy" className="size-full object-cover" />
    </button>
  );
}

function MessageItem({
  message,
  mine,
  name,
  head,
  showTime,
  selected,
  onSelect,
  onOpenPhoto,
  onDelete,
}: {
  message: ChatMessage;
  mine: boolean;
  /** 보낸 사람의 이름 (남의 말과 AI 비서의 말에만 보여 준다) */
  name: string;
  /** 이어진 말들의 첫 번째인가 (얼굴과 이름을 보여 준다) */
  head: boolean;
  showTime: boolean;
  selected: boolean;
  onSelect: () => void;
  onOpenPhoto: () => void;
  onDelete: () => Promise<unknown> | void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [copied, setCopied] = useState(false);
  const ai = message.senderId === null;
  const canDelete = !message.deleted && (mine || ai);
  // 주소가 https 가 아니면(내부망의 http) 브라우저가 복사를 허락하지 않는다
  const canCopy = !message.deleted && message.text !== "" && !!navigator.clipboard;
  const pending = ai && message.status === "pending";
  const failed = ai && message.status === "failed";

  const actions = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!selected) {
      setConfirming(false);
      setCopied(false);
      return;
    }
    // 맨 아래의 말을 눌렀을 때 단추가 입력 칸 뒤에 가리지 않게, 보이는 곳으로 민다
    actions.current?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  const selectable = canDelete || canCopy;
  const bubbleProps = selectable
    ? {
        role: "button",
        tabIndex: 0,
        "aria-expanded": selected,
        onClick: onSelect,
        onKeyDown: (e: KeyboardEvent) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onSelect();
          }
        },
      }
    : {};

  return (
    <div className={cn("flex gap-2", mine && "justify-end", head ? "mt-3" : "mt-1")}>
      {!mine && (
        <div className="w-9 shrink-0">
          {head && (ai ? <Avatar kind="ai" /> : <Avatar id={message.senderId ?? ""} name={name} />)}
        </div>
      )}
      <div
        className={cn(
          "flex max-w-[80%] min-w-0 flex-col gap-1",
          mine ? "items-end" : "items-start",
        )}
      >
        {!mine && head && <span className="text-muted-foreground text-xs">{name}</span>}
        {mine && message.askedAi && !message.deleted && (
          <span className="text-primary-ink flex items-center gap-1 text-xs">
            <Sparkles className="size-3" />
            {AI_NAME}에게
          </span>
        )}
        <div className={cn("flex max-w-full items-end gap-1.5", mine && "flex-row-reverse")}>
          <div className={cn("flex min-w-0 flex-col gap-1", mine ? "items-end" : "items-start")}>
            {message.deleted ? (
              <p className={cn(BUBBLE, "text-muted-foreground border border-dashed")}>
                지운 메시지입니다
              </p>
            ) : (
              <>
                {message.image && (
                  <Photo
                    src={api.chat.imageUrl(message.id)}
                    width={message.image.width}
                    height={message.image.height}
                    onOpen={onOpenPhoto}
                  />
                )}
                {pending ? (
                  <p
                    role="status"
                    className={cn(BUBBLE, "text-muted-foreground flex items-center gap-2 border")}
                  >
                    <Loader2 className="text-primary-ink size-4 animate-spin" />
                    답하는 중입니다
                  </p>
                ) : (
                  message.text && (
                    <div
                      {...bubbleProps}
                      className={cn(
                        BUBBLE,
                        "focus-visible:ring-ring/50 outline-none focus-visible:ring-[3px]",
                        mine
                          ? "bg-primary text-primary-foreground rounded-br-md"
                          : ai
                            ? "bg-background rounded-bl-md border"
                            : "bg-muted rounded-bl-md",
                        failed && "text-destructive",
                      )}
                    >
                      {failed && <CircleAlert className="mr-1.5 inline size-4 align-text-bottom" />}
                      <Linkified
                        text={message.text}
                        linkClassName={mine ? undefined : "text-primary-ink"}
                      />
                    </div>
                  )
                )}
              </>
            )}
          </div>
          {showTime && (
            <time
              dateTime={message.createdAt}
              className="text-muted-foreground text-xs shrink-0 pb-0.5"
            >
              {timeLabel(message.createdAt)}
            </time>
          )}
        </div>
        {selected && selectable && (
          <div ref={actions} className="flex flex-wrap items-center gap-1">
            {canCopy && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  void navigator.clipboard.writeText(message.text).then(() => setCopied(true));
                }}
              >
                <Copy />
                {copied ? "복사했습니다" : "복사"}
              </Button>
            )}
            {canDelete && (
              <>
                <Button variant="ghost" size="sm" onClick={() => setConfirming(true)}>
                  <Trash2 />
                  지우기
                </Button>
                {confirming && (
                  <ConfirmDialog
                    title="이 말을 지울까요?"
                    description="대화방의 모두에게서 지워지고, 되돌릴 수 없습니다."
                    action="지우기"
                    onConfirm={async () => {
                      await onDelete();
                    }}
                    onClose={() => setConfirming(false)}
                  />
                )}
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/** 보내는 중인 말 (아직 서버에 닿지 않았다) */
function OutgoingItem({
  item,
  onRetry,
  onDiscard,
}: {
  item: Outgoing;
  onRetry: () => void;
  onDiscard: () => void;
}) {
  return (
    <div className="mt-1 flex justify-end">
      <div className="flex max-w-[80%] min-w-0 flex-col items-end gap-1">
        <div className={cn("flex min-w-0 flex-col items-end gap-1", !item.error && "opacity-60")}>
          {item.photo && (
            <Photo
              src={`data:image/jpeg;base64,${item.photo.base64}`}
              width={item.photo.width}
              height={item.photo.height}
            />
          )}
          {item.text && (
            <p className={cn(BUBBLE, "bg-primary text-primary-foreground rounded-br-md")}>
              {item.text}
            </p>
          )}
        </div>
        {item.error ? (
          <div role="alert" className="flex flex-wrap items-center justify-end gap-1">
            <span className="text-destructive text-sm">{item.error}</span>
            <Button variant="ghost" size="sm" onClick={onRetry}>
              <RotateCw />
              다시 보내기
            </Button>
            <Button variant="ghost" size="sm" onClick={onDiscard}>
              <X />
              지우기
            </Button>
          </div>
        ) : (
          <span className="text-muted-foreground text-xs">보내는 중</span>
        )}
      </div>
    </div>
  );
}

/** 사진 크게 보기. 두 손가락 확대를 막아 두었으므로, 사진을 누르면 두 배로 키워 밀어서 볼 수 있게 한다 */
function PhotoViewer({
  message,
  caption,
  canDelete,
  onDelete,
  onClose,
}: {
  message: ChatMessage | null;
  caption: string;
  canDelete: boolean;
  onDelete: () => Promise<unknown> | void;
  onClose: () => void;
}) {
  const [zoomed, setZoomed] = useState(false);
  const [confirming, setConfirming] = useState(false);
  useEffect(() => {
    setZoomed(false);
    setConfirming(false);
  }, [message?.id]);
  return (
    <Dialog open={message !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="gap-3 p-3 sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle className="text-base">사진</DialogTitle>
          <DialogDescription>{caption}</DialogDescription>
        </DialogHeader>
        {message && (
          <div className="bg-muted max-h-[70dvh] overflow-auto rounded-lg">
            <button
              type="button"
              onClick={() => setZoomed((z) => !z)}
              aria-label={zoomed ? "사진 줄이기" : "사진 키우기"}
              className={cn("block", zoomed ? "w-[200%] cursor-zoom-out" : "w-full cursor-zoom-in")}
            >
              <img
                src={api.chat.imageUrl(message.id)}
                alt="보낸 사진"
                className={cn(
                  "mx-auto block",
                  zoomed ? "w-full" : "max-h-[70dvh] max-w-full object-contain",
                )}
              />
            </button>
          </div>
        )}
        {canDelete && (
          <div className="flex flex-wrap items-center justify-end gap-1">
            <Button variant="ghost" size="sm" onClick={() => setConfirming(true)}>
              <Trash2 />
              지우기
            </Button>
            {confirming && (
              <ConfirmDialog
                title="이 사진을 지울까요?"
                description="대화방의 모두에게서 지워지고, 되돌릴 수 없습니다."
                action="지우기"
                onConfirm={async () => {
                  await onDelete();
                }}
                onClose={() => setConfirming(false)}
              />
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------------------------
// 입력 칸
// ---------------------------------------------------------------------------------------------

function Composer({
  aiEnabled,
  aiBusy,
  onSend,
}: {
  aiEnabled: boolean;
  /** AI 비서가 이 방에서 답하는 중이다 (끝날 때까지 더 묻지 못한다) */
  aiBusy: boolean;
  onSend: (item: Omit<Outgoing, "key" | "error">) => void;
}) {
  const [text, setText] = useState("");
  const [photo, setPhoto] = useState<ShrunkPhoto | null>(null);
  const [askAi, setAskAi] = useState(false);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  // 손가락으로 쓰는 기기에서는 Enter 가 줄바꿈이다 (보내기는 단추로). 자판이 있는 기기에서는 Enter 로 보낸다
  const enterSends = useMemo(() => !window.matchMedia("(pointer: coarse)").matches, []);

  // 적은 만큼 입력 칸이 자란다 (가장 큰 높이는 CSS 의 max-h 가 정하고, 넘으면 안에서 민다)
  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = "auto";
    // 높이에는 테두리도 들어간다: 그만큼 더하지 않으면 한 줄일 때도 안에서 밀린다
    el.style.height = `${el.scrollHeight + (el.offsetHeight - el.clientHeight)}px`;
  }, [text]);

  useEffect(() => {
    if (aiBusy || !aiEnabled) setAskAi(false);
  }, [aiBusy, aiEnabled]);

  async function attach(file: Blob | undefined) {
    if (!file) return;
    setError(null);
    setReading(true);
    try {
      setPhoto(await shrinkPhoto(file, PHOTO_SIZES, CHAT_IMAGE_MAX_BYTES));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setReading(false);
    }
  }

  function submit() {
    const body = text.trim();
    if (reading || (!body && !photo)) return;
    if (askAi && !body) {
      setError(`${AI_NAME}에게 물을 메시지를 적어 주세요`);
      return;
    }
    setError(null);
    onSend({ text: body, photo, askAi });
    setText("");
    setPhoto(null);
    setAskAi(false);
    area.current?.focus();
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    // 한글을 조합하는 중의 Enter 는 글자를 확정하는 것이다 → 보내지 않는다
    if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing || !enterSends) return;
    e.preventDefault();
    submit();
  }

  function onPaste(e: ClipboardEvent<HTMLTextAreaElement>) {
    const image = [...e.clipboardData.files].find((f) => f.type.startsWith("image/"));
    if (!image) return;
    e.preventDefault();
    void attach(image);
  }

  const canSend = !reading && (text.trim() !== "" || photo !== null);

  return (
    <form
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        submit();
      }}
      className="bg-background flex shrink-0 flex-col gap-2 border-t p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] md:px-6"
    >
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-2">
        {(photo || reading) && (
          <div className="flex items-center gap-2 px-1">
            {photo ? (
              <img
                src={`data:image/jpeg;base64,${photo.base64}`}
                alt="붙일 사진"
                className="size-16 rounded-lg object-cover"
              />
            ) : (
              <span className="bg-muted flex size-16 items-center justify-center rounded-lg">
                <Loader2 className="text-primary-ink size-5 animate-spin" />
              </span>
            )}
            <span className="text-muted-foreground flex-1 text-sm">
              {photo ? "사진을 붙였습니다. 글을 함께 적어도 됩니다." : "사진을 읽는 중입니다"}
            </span>
            {photo && (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="붙인 사진 빼기"
                onClick={() => setPhoto(null)}
              >
                <X />
              </Button>
            )}
          </div>
        )}
        {askAi && (
          <p className="text-primary-ink flex items-center gap-1.5 px-1 text-sm">
            <Sparkles className="size-4 shrink-0" />이 메시지에 {AI_NAME}가 답합니다. 이 대화방에
            오간 말만 보고 답합니다.
          </p>
        )}
        {error && (
          <p role="alert" className="text-destructive px-1 text-sm">
            {error}
          </p>
        )}
        <div className="flex items-end gap-1.5">
          <input
            ref={picker}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => {
              void attach(e.target.files?.[0]);
              // 같은 사진을 다시 골라도 알 수 있게 비워 둔다
              e.target.value = "";
            }}
          />
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="사진 붙이기"
            onClick={() => picker.current?.click()}
          >
            <ImagePlus className="size-5" />
          </Button>
          {aiEnabled && (
            <Button
              type="button"
              variant={askAi ? "default" : "ghost"}
              size="icon"
              aria-pressed={askAi}
              aria-label={`${AI_NAME}에게 묻기`}
              title={aiBusy ? `${AI_NAME}가 답하는 중입니다` : `${AI_NAME}에게 묻기`}
              disabled={aiBusy}
              onClick={() => {
                // 곧 물을 것이므로 서버가 미리 준비하게 한다 (NAS 에서는 띄우는 데 몇 초가 걸린다)
                if (!askAi) void api.chat.aiWarm().catch(() => {});
                setAskAi((on) => !on);
                area.current?.focus();
              }}
            >
              <Sparkles className="size-5" />
            </Button>
          )}
          <textarea
            ref={area}
            rows={1}
            value={text}
            maxLength={CHAT_TEXT_MAX}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            aria-label="메시지"
            placeholder={askAi ? `${AI_NAME}에게 물어보기` : "메시지"}
            enterKeyHint={enterSends ? "send" : "enter"}
            className="border-input placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-ring/50 max-h-36 min-h-10 min-w-0 flex-1 resize-none rounded-2xl border bg-transparent px-3.5 py-2 text-base outline-none focus-visible:ring-[3px]"
          />
          <Button
            type="submit"
            size="icon"
            className="rounded-full"
            aria-label="보내기"
            disabled={!canSend}
          >
            <ArrowUp className="size-5" />
          </Button>
        </div>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------------------------------------
// 대화방
// ---------------------------------------------------------------------------------------------

export function Room({ roomId }: { roomId: string }) {
  const { user } = useAuth();
  const qc = useQueryClient();
  const realtime = useRealtimeState();
  const viewport = useViewportBox();
  const room = useChatRooms().data?.find((r) => r.id === roomId);
  const members = useQuery({ queryKey: ["members"], queryFn: api.members.list });
  const ai = useAiStatus(5 * 60_000);
  const names = useMemo(
    () => new Map((members.data ?? []).map((m) => [m.id, m.name])),
    [members.data],
  );

  const q = useInfiniteQuery({
    queryKey: chatKeys.messages(roomId),
    queryFn: ({ pageParam }) => api.chat.messages(roomId, pageParam),
    initialPageParam: undefined as number | undefined,
    // 다음 묶음은 지금 가진 것의 맨 앞보다 더 오래된 것이다
    getNextPageParam: (last) => (last.hasMore ? last.messages[0]?.seq : undefined),
    // 방을 다시 열 때마다 서버의 것으로 맞춘다 (그 사이 놓친 말이 있을 수 있다)
    staleTime: 0,
  });
  const messages = useMemo(() => flattenMessages(q.data), [q.data]);
  const firstSeq = messages[0]?.seq ?? 0;
  const lastSeq = messages.at(-1)?.seq ?? 0;

  const [outbox, setOutbox] = useState<Outgoing[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [viewing, setViewing] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [jump, setJump] = useState(false);

  // ---- 보내기: 누른 순서대로 하나씩 보낸다 (동시에 보내면 서버에 닿는 순서가 뒤바뀔 수 있다) ----
  const nextKey = useRef(1);
  const queue = useRef<Promise<void>>(Promise.resolve());

  function deliver(item: Outgoing) {
    queue.current = queue.current.then(async () => {
      try {
        const created = await api.chat.send(roomId, {
          text: item.text,
          image: item.photo
            ? { data: item.photo.base64, width: item.photo.width, height: item.photo.height }
            : undefined,
          askAi: item.askAi,
          now: item.askAi ? localNow() : undefined,
        });
        putMessages(qc, roomId, created);
        setOutbox((list) => list.filter((x) => x.key !== item.key));
        void qc.invalidateQueries({ queryKey: chatKeys.rooms });
      } catch (err) {
        setOutbox((list) =>
          list.map((x) => (x.key === item.key ? { ...x, error: errorMessage(err) } : x)),
        );
      }
    });
  }

  function send(draft: Omit<Outgoing, "key" | "error">) {
    const item: Outgoing = { ...draft, key: nextKey.current++, error: null };
    // 내가 보낸 말은 늘 보이게 맨 아래로 내려간다
    stick.current = true;
    setJump(false);
    setOutbox((list) => [...list, item]);
    deliver(item);
  }

  function retry(item: Outgoing) {
    const again = { ...item, error: null };
    setOutbox((list) => list.map((x) => (x.key === item.key ? again : x)));
    deliver(again);
  }

  async function remove(message: ChatMessage) {
    setFailure(null);
    try {
      putMessages(qc, roomId, [await api.chat.remove(message.id)]);
      void qc.invalidateQueries({ queryKey: chatKeys.rooms });
      setSelected(null);
      setViewing(null);
    } catch (err) {
      setFailure(errorMessage(err));
    }
  }

  // ---- 스크롤: 맨 아래를 보고 있으면 새 말을 따라 내려가고, 위를 보고 있으면 "새 메시지" 단추를 띄운다 ----
  const list = useRef<HTMLDivElement>(null);
  /** 맨 아래를 보고 있는가 */
  const stick = useRef(true);
  /** 앞의 말을 더 받기 직전의 스크롤 자리 (받은 뒤에 보던 자리를 지킨다) */
  const anchor = useRef<{ height: number; top: number } | null>(null);
  const seen = useRef({ first: 0, last: 0 });

  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    const was = seen.current;
    seen.current = { first: firstSeq, last: lastSeq };
    if (anchor.current && was.first !== 0 && firstSeq < was.first) {
      el.scrollTop = anchor.current.top + (el.scrollHeight - anchor.current.height);
      anchor.current = null;
    } else if (stick.current) {
      el.scrollTop = el.scrollHeight;
    } else if (was.last !== 0 && lastSeq > was.last) {
      setJump(true);
    }
  }, [messages, outbox, firstSeq, lastSeq]);

  // 자판이 올라오거나 입력 칸이 자라 목록의 높이가 줄어도 맨 아래를 지킨다
  useEffect(() => {
    const el = list.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (stick.current) el.scrollTop = el.scrollHeight;
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  function loadOlder() {
    const el = list.current;
    if (!el || !q.hasNextPage || q.isFetchingNextPage) return;
    anchor.current = { height: el.scrollHeight, top: el.scrollTop };
    void q.fetchNextPage();
  }

  function onScroll() {
    const el = list.current;
    if (!el) return;
    stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    if (stick.current) setJump(false);
    if (el.scrollTop < 200) loadOlder();
  }

  function toBottom() {
    const el = list.current;
    if (!el) return;
    stick.current = true;
    setJump(false);
    el.scrollTop = el.scrollHeight;
  }

  // ---- 읽음: 방을 보고 있는 동안에는 온 말을 바로 읽은 것으로 적는다 ----
  const marked = useRef(0);
  useEffect(() => {
    const sync = () => {
      const visible = document.visibilityState === "visible";
      setActiveRoom(visible ? roomId : null);
      if (!visible || lastSeq === 0 || marked.current >= lastSeq) return;
      marked.current = lastSeq;
      api.chat
        .read(roomId, lastSeq)
        .then(() => qc.invalidateQueries({ queryKey: chatKeys.rooms }))
        .catch(() => {
          // 적지 못했으면 다음 기회에 다시 적는다
          marked.current = 0;
        });
    };
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => document.removeEventListener("visibilitychange", sync);
  }, [roomId, lastSeq, qc]);
  useEffect(() => () => setActiveRoom(null), []);

  if (!user) return null;

  const title = roomName(room);
  const subtitle =
    room?.kind === "family"
      ? `가족 ${(members.data ?? []).filter((m) => m.status === "active").length}명`
      : room?.peer && !room.peer.active
        ? "지금은 쓰지 않는 계정입니다"
        : "";
  const aiBusy = messages.some((m) => m.senderId === null && m.status === "pending" && !m.deleted);
  const viewed = messages.find((m) => m.id === viewing && m.image && !m.deleted) ?? null;
  const senderName = (m: ChatMessage) =>
    m.senderId === null ? AI_NAME : (names.get(m.senderId) ?? "알 수 없는 구성원");

  return (
    <section
      aria-label={title}
      style={viewport}
      // 휴대폰에서는 화면 전체를 덮는다 (위의 머리와 아래의 메뉴 대신 방의 머리와 입력 칸이 놓인다)
      className="bg-background flex min-h-0 flex-col max-md:fixed max-md:inset-x-0 max-md:top-[var(--vvt,0px)] max-md:z-30 max-md:h-[var(--vvh,100dvh)] md:h-full md:flex-1"
    >
      <header className="flex h-14 shrink-0 items-center gap-2 border-b px-2 md:px-6">
        <Button asChild variant="ghost" size="icon" className="md:hidden">
          <Link to="/chat" aria-label="대화방 목록으로">
            <ChevronLeft className="size-5" />
          </Link>
        </Button>
        {room?.kind === "family" ? (
          <Avatar kind="family" />
        ) : (
          <Avatar id={room?.peer?.id ?? ""} name={room?.peer?.name ?? ""} />
        )}
        <div className="flex min-w-0 flex-col">
          <h1 className="truncate leading-tight font-semibold">{title}</h1>
          {subtitle && <span className="text-muted-foreground truncate text-xs">{subtitle}</span>}
        </div>
      </header>
      {realtime === "closed" && (
        <p
          role="status"
          className="bg-muted text-muted-foreground shrink-0 px-4 py-1.5 text-center text-xs"
        >
          서버와 연결이 끊겼습니다. 다시 연결하는 중입니다.
        </p>
      )}

      <div className="relative flex min-h-0 flex-1 flex-col">
        <div
          ref={list}
          onScroll={onScroll}
          role="log"
          aria-label="오간 메시지"
          // 앞의 말을 받았을 때 보던 자리는 위에서 직접 지킨다 (브라우저마다 다른 자동 보정을 끈다)
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-3 [overflow-anchor:none] md:px-6"
        >
          <div className="mx-auto flex w-full max-w-3xl flex-col">
            {q.isPending ? (
              <div
                role="status"
                className="text-muted-foreground flex items-center justify-center gap-2 py-10 text-sm"
              >
                <Loader2 className="text-primary-ink size-4 animate-spin" />
                불러오는 중입니다
              </div>
            ) : q.isError && messages.length === 0 ? (
              <div className="flex flex-col items-center gap-3 py-10 text-center">
                <p role="alert" className="text-destructive text-sm">
                  {errorMessage(q.error)}
                </p>
                <Button variant="outline" size="sm" onClick={() => void q.refetch()}>
                  <RotateCw />
                  다시 불러오기
                </Button>
              </div>
            ) : (
              <>
                {q.hasNextPage && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="self-center"
                    disabled={q.isFetchingNextPage}
                    onClick={loadOlder}
                  >
                    {q.isFetchingNextPage && <Loader2 className="animate-spin" />}
                    앞의 대화 더 보기
                  </Button>
                )}
                {messages.length === 0 && outbox.length === 0 && (
                  <p className="text-muted-foreground py-10 text-center text-sm">
                    아직 나눈 대화가 없습니다. 첫 메시지를 보내 보세요.
                  </p>
                )}
                {messages.map((m, i) => {
                  const prev = messages[i - 1];
                  const next = messages[i + 1];
                  const newDay = !prev || dayKey(prev.createdAt) !== dayKey(m.createdAt);
                  const mine = m.senderId === user.id;
                  // 같은 사람이 이어서 보낸 말은 얼굴과 이름을 한 번만, 같은 분의 말은 시각을 마지막에 한 번만 보여 준다
                  const head = !prev || newDay || prev.senderId !== m.senderId;
                  const showTime =
                    !next ||
                    next.senderId !== m.senderId ||
                    !sameMinute(next.createdAt, m.createdAt);
                  return (
                    <div key={m.id} className="flex flex-col">
                      {newDay && (
                        <div role="separator" className="my-3 flex justify-center">
                          <span className="bg-muted text-muted-foreground rounded-full px-3 py-1 text-xs">
                            {dayLabel(m.createdAt)}
                          </span>
                        </div>
                      )}
                      <MessageItem
                        message={m}
                        mine={mine}
                        name={senderName(m)}
                        head={head}
                        showTime={showTime}
                        selected={selected === m.id}
                        onSelect={() => setSelected((id) => (id === m.id ? null : m.id))}
                        onOpenPhoto={() => setViewing(m.id)}
                        onDelete={() => remove(m)}
                      />
                    </div>
                  );
                })}
                {outbox.map((item) => (
                  <OutgoingItem
                    key={item.key}
                    item={item}
                    onRetry={() => retry(item)}
                    onDiscard={() => setOutbox((items) => items.filter((x) => x.key !== item.key))}
                  />
                ))}
              </>
            )}
          </div>
        </div>
        {jump && (
          <Button
            size="sm"
            className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full shadow-md"
            onClick={toBottom}
          >
            <ArrowDown />새 메시지
          </Button>
        )}
      </div>

      {failure && (
        <p role="alert" className="text-destructive shrink-0 px-4 py-1 text-center text-sm">
          {failure}
        </p>
      )}
      <Composer aiEnabled={ai.data?.enabled === true} aiBusy={aiBusy} onSend={send} />

      <PhotoViewer
        message={viewed}
        caption={
          viewed
            ? `${senderName(viewed)} · ${dayLabel(viewed.createdAt)} ${timeLabel(viewed.createdAt)}`
            : ""
        }
        canDelete={viewed !== null && (viewed.senderId === user.id || viewed.senderId === null)}
        onDelete={() => (viewed ? remove(viewed) : undefined)}
        onClose={() => setViewing(null)}
      />
    </section>
  );
}
