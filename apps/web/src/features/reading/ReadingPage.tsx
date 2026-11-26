import { PageHeader } from "@/components/PageHeader";
import { Badge } from "@/components/reui/badge";
import { EmptyState, ErrorState, ListSkeleton } from "@/components/States";
import { Panel } from "@/components/Panel";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Check,
  CircleAlert,
  TriangleAlert,
  Mic as MicIcon,
  Play,
  RotateCw,
  SkipForward,
  Square,
  Volume2,
  X,
} from "lucide-react";
import {
  checkReading,
  ReadingTracker,
  readingScore,
  type Reading,
  type ReadingState,
  type ReadingWord,
} from "@famtable/shared";
import { api, ApiError, errorMessage } from "@/lib/api";
import { micSupported, openMic, type Mic } from "@/lib/listen";
import {
  playAudio,
  setAudioRate,
  speak,
  stopSpeaking,
  unlockSpeech,
  useSpeech,
} from "@/lib/speech";
import { cn } from "@/lib/utils";
import { keepAwake } from "@/lib/wakeLock";
import { PageTurner } from "@/components/PageTurner";
import { Alert, AlertAction, AlertDescription } from "@/components/reui/alert";
import { IconTile } from "@/components/reui/icon-tile";
import {
  NumberField,
  NumberFieldDecrement,
  NumberFieldGroup,
  NumberFieldIncrement,
  NumberFieldInput,
  NumberFieldScrubArea,
} from "@/components/reui/number-field";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
  FieldTitle,
} from "@/components/ui/field";
import { Progress } from "@/components/ui/progress";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { studyTime, VoiceOffNote } from "@/features/study/parts";
import { readingKeys } from "./ReadingsPage";
import { useVoiceStatus } from "@/hooks/use-status";

/**
 * 책읽기의 한 권: 준비가 끝나면 읽기 모드를 골라 읽는다.
 *  - 일반 읽기 (FreeReading): 책을 보며 이어서 읽으면, 쉴 때마다 받아 적어 어디까지 제대로 읽었는지 표시하고, 마치면 점수를 준다
 *  - 따라 읽기 (FollowReading): 한 문장을 읽어 주고, 띵동 소리 뒤에 따라 읽은 것을 듣고, 맞으면 다음 문장으로 간다
 *  - 따라 읽고 번역하기: 따라 읽기에, 맞게 읽고 나면 한국어 번역을 들려준다 (영어 책만)
 * 제대로 읽었는지는 받아 적은 글을 책의 글과 견주어 정한다 (shared 의 reading.ts).
 */

type Mode = "free" | "follow" | "translate";

/** 일반 읽기에서 보는 것: 글(문장들의 목록) 또는 찍은 사진 */
type View = "text" | "photo";
const VIEW_KEY = "famtable.readingView";
function readView(): View {
  try {
    return localStorage.getItem(VIEW_KEY) === "photo" ? "photo" : "text";
  } catch {
    return "text";
  }
}

/** 사진을 둘 자리의 가장 작은 높이 (화면이 아주 낮을 때: 그때는 밀어서 본다) */
const FIT_MIN = 160;

/**
 * 사진 보기에서 사진을 밀지 않고 한 화면에 다 보이게, 사진을 둘 자리의 높이를 잰다:
 * 화면의 높이에서 그 자리의 위에 있는 것들과 아래에 비워 둔 곳(아래 탭의 자리)을 뺀 만큼.
 * 화면의 크기가 바뀌거나 위에 있는 것들의 높이가 바뀌면 다시 잰다 (그릴 때마다 잰다. 값이 같으면 다시 그리지 않는다)
 */
function useFitHeight(active: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState<number | null>(null);
  const measure = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const top = el.getBoundingClientRect().top + window.scrollY;
    const main = el.closest("main");
    const below = main ? parseFloat(getComputedStyle(main).paddingBottom) || 0 : 0;
    const next = Math.max(FIT_MIN, Math.floor(window.innerHeight - top - below));
    setHeight((prev) => (prev === next ? prev : next));
  }, []);
  useLayoutEffect(() => {
    if (active) measure();
  });
  useEffect(() => {
    if (!active) return;
    window.addEventListener("resize", measure);
    window.visualViewport?.addEventListener("resize", measure);
    return () => {
      window.removeEventListener("resize", measure);
      window.visualViewport?.removeEventListener("resize", measure);
    };
  }, [active, measure]);
  return { ref, height };
}

/** 다시 읽은 결과를 보이는 움직임의 길이 (index.css 의 reading-leave, reading-shake 와 같다) */
const FX_MS = 300;
const wait = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

const LANG_NAMES = { ko: "한국어", en: "영어", other: "그 밖의 말" } as const;

/** 문장의 낱말들: 틀린 낱말에 표시를 한다 */
function Words({ words }: { words: ReadingWord[] }) {
  return (
    <>
      {words.map((w, i) => (
        <span
          key={i}
          className={cn(!w.ok && "text-destructive underline decoration-2 underline-offset-4")}
        >
          {w.text}{" "}
        </span>
      ))}
    </>
  );
}

/** 마이크가 듣고 있음을 보이는 동그라미: 들리는 소리가 클수록 커진다 */
function MicLevel({ mic }: { mic: Mic }) {
  const [level, setLevel] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setLevel(mic.level()), 120);
    return () => window.clearInterval(timer);
  }, [mic]);
  return (
    <span className="relative flex shrink-0">
      <span
        aria-hidden
        className="bg-primary/25 absolute inset-0 rounded-full transition-transform duration-100"
        style={{ transform: `scale(${1 + level * 0.6})` }}
      />
      <IconTile radius="full" className="relative">
        <MicIcon />
      </IconTile>
    </span>
  );
}

/**
 * 문장을 읽어 주는 단추 (준비해 둔 소리를 튼다). 읽는 중에 누르면 멈춘다.
 * 틀린 문장을 다시 읽기 전에, 어떻게 읽는지 먼저 들어 보는 데 쓴다
 */
function HearButton({
  book,
  index,
  disabled,
}: {
  book: Reading;
  index: number;
  disabled: boolean;
}) {
  const speech = useSpeech();
  const key = `reading:${book.id}:${index}`;
  const active = speech.phase !== "idle" && speech.text === key;
  return (
    <Button
      variant={active ? "default" : "outline"}
      size="sm"
      aria-pressed={active}
      disabled={disabled}
      onClick={() => {
        if (active) stopSpeaking();
        else {
          unlockSpeech();
          void playAudio(key, api.readings.audioUrl(book.id, index));
        }
      }}
    >
      {active ? speech.phase === "loading" ? <Spinner /> : <Square /> : <Volume2 />}
      {active ? "멈추기" : "듣기"}
    </Button>
  );
}

// ---------------------------------------------------------------------------------------------
// 일반 읽기
// ---------------------------------------------------------------------------------------------

function FreeReading({
  book,
  mic,
  onExit,
  onRestart,
  onResult,
}: {
  book: Reading;
  mic: Mic;
  onExit: () => void;
  onRestart: () => void;
  /** 끝까지 읽었다 (다시 읽어 점수가 바뀌었을 때도 부른다): 점수를 적어 둔다 */
  onResult: (score: number) => void;
}) {
  const tracker = useMemo(
    () =>
      new ReadingTracker(
        book.sentences.map((s) => s.text),
        book.lang,
      ),
    [book],
  );
  const [states, setStates] = useState<ReadingState[]>(() => tracker.states());
  const [phase, setPhase] = useState<"listening" | "finishing" | "done">("listening");
  const [error, setError] = useState<string | null>(null);
  /** 다시 읽은 결과를 보이는 움직임: 맞으면 카드가 옆으로 나가고(leave), 틀리면 흔들린다(shake) */
  const [effect, setEffect] = useState<{ index: number; kind: "leave" | "shake" } | null>(null);
  /** 다시 읽고 있는 문장과, 방금 다시 읽은 결과 */
  const [retrying, setRetrying] = useState<number | null>(null);
  const [note, setNote] = useState<{ index: number; text: string } | null>(null);
  const stopRef = useRef<(() => void) | null>(null);
  const doneRef = useRef(false);
  /** 받아 적은 도막을 온 차례대로 넣는다 (뒤의 도막이 먼저 오면 읽는 곳이 어긋난다) */
  const queue = useRef<Promise<void>>(Promise.resolve());
  const currentRef = useRef<HTMLLIElement>(null);

  useEffect(() => {
    let alive = true;
    keepAwake("reading", true);
    mic
      .stream((wav) => {
        const heard = api.readings.hear(book.id, wav);
        heard.catch(() => {});
        queue.current = queue.current.then(async () => {
          try {
            const { text } = await heard;
            if (!alive) return;
            tracker.feed(text);
            setStates(tracker.states(doneRef.current));
            setError(null);
          } catch (err) {
            if (alive) setError(errorMessage(err));
          }
        });
      })
      .then(
        (stop) => {
          if (alive) stopRef.current = stop;
          else stop();
        },
        (err: unknown) => {
          if (alive) setError(errorMessage(err));
        },
      );
    return () => {
      alive = false;
      stopRef.current?.();
      mic.cancel();
      keepAwake("reading", false);
    };
  }, [book.id, mic, tracker]);

  /** 지금 읽는 문장: 아직 판정하지 않은 첫 문장 (다 읽었으면 -1) */
  const reading = states.findIndex((s) => s === "reading" || s === "pending");
  /** 글로 볼지(문장들의 목록), 찍은 사진으로 볼지. 이 기기에 적어 둔다 */
  const [view, setView] = useState<View>(readView);
  /** 지금 읽는 문장이 있는 면 (1부터). 다 읽었으면 마지막 문장의 면 */
  const autoPage = (book.sentences[reading] ?? book.sentences.at(-1))?.page ?? 1;
  /** 사진 보기에서 손으로 넘겨 보고 있는 면. 읽는 곳이 다른 면으로 넘어가면 그 면으로 돌아간다 */
  const [manual, setManual] = useState<number | null>(null);
  const page = manual ?? autoPage;
  useEffect(() => setManual(null), [autoPage]);

  // 읽어 나가는 대로 따라간다: 글 보기에서는 지금 읽는 문장이 화면의 가운데에 오게 밀고,
  // 사진 보기에서는 그 문장이 있는 면으로 넘긴다 (면의 마지막 문장을 읽으면 다음 면이 된다) → 새 면의 위부터 보이게 한다
  useEffect(() => {
    if (phase !== "listening") return;
    if (view === "text")
      currentRef.current?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [reading, phase, view]);
  useEffect(() => {
    if (phase === "listening" && view === "photo") window.scrollTo({ top: 0, behavior: "smooth" });
  }, [page, phase, view]);

  function changeView(next: View) {
    setView(next);
    try {
      if (next === "text") localStorage.removeItem(VIEW_KEY);
      else localStorage.setItem(VIEW_KEY, next);
    } catch {
      /* 적어 두지 못해도 이번에는 그렇게 본다 */
    }
  }

  async function finish() {
    setPhase("finishing");
    // 마지막 도막까지 내놓게 하고, 받아 적기가 모두 끝나기를 기다린다
    stopRef.current?.();
    stopRef.current = null;
    await queue.current;
    doneRef.current = true;
    setStates(tracker.states(true));
    setPhase("done");
    onResult(readingScore(tracker.states(true)));
    keepAwake("reading", false);
  }

  /** 틀린 문장을 다시 읽는다: 띵동 소리 뒤에 그 문장만 듣고 판정한다 */
  async function retry(index: number) {
    // 읽어 주던 소리가 마이크에 섞이지 않게 멈춘다
    stopSpeaking();
    setRetrying(index);
    setNote(null);
    setError(null);
    try {
      await mic.ding();
      const wav = await mic.once({
        maxMs: Math.max(8000, book.sentences[index]!.text.length * 400),
      });
      if (!wav) {
        setNote({ index, text: "소리가 들리지 않았어요. 다시 눌러 읽어 주세요." });
        return;
      }
      const { text } = await api.readings.hear(book.id, wav);
      const check = tracker.retry(index, text);
      if (check.ok) {
        // 맞았다: "딩동" 소리와 함께 카드가 옆으로 밀려 나간 다음에 목록에서 뺀다 (점수도 그때 오른다)
        setEffect({ index, kind: "leave" });
        await Promise.all([mic.cheer(), wait(FX_MS)]);
        setStates(tracker.states(true));
      } else {
        // 틀렸다: "삐" 소리와 함께 카드가 흔들린다
        setStates(tracker.states(true));
        setEffect({ index, kind: "shake" });
        setNote({ index, text: "아직 틀린 곳이 있어요. 빨간 낱말을 다시 읽어 보세요." });
        await Promise.all([mic.buzz(), wait(FX_MS)]);
      }
      setEffect(null);
      onResult(readingScore(tracker.states(true)));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setRetrying(null);
    }
  }

  const right = states.filter((s) => s === "ok").length;
  /** 사진 보기에서 사진을 둘 자리: 한 화면에 다 보이는 높이로 맞춘다 */
  const fit = useFitHeight(phase !== "done" && view === "photo");

  if (phase === "done") {
    const wrong = states.map((s, i) => (s === "ok" ? -1 : i)).filter((i) => i >= 0);
    return (
      <div className="flex flex-col gap-4">
        <Panel as="section" className="flex flex-col items-center gap-2 text-center py-2">
          <p className="text-muted-foreground text-sm">읽기 점수</p>
          <p aria-live="polite" className="text-4xl font-semibold">
            {readingScore(states)}
            <span className="text-muted-foreground text-xl font-normal">점</span>
          </p>
          <p className="text-muted-foreground text-sm">
            {states.length}문장 가운데 {right}문장을 제대로 읽었습니다
          </p>
          <div className="mt-2 flex flex-wrap justify-center gap-2">
            <Button variant="outline" onClick={onRestart}>
              <RotateCw />
              처음부터 다시
            </Button>
            <Button variant="outline" onClick={onExit}>
              나가기
            </Button>
          </div>
        </Panel>
        {error && (
          <Alert variant="destructive">
            <CircleAlert />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        {wrong.length === 0 ? (
          <EmptyState title={"모든 문장을 제대로 읽었습니다."} />
        ) : (
          <section className="flex flex-col gap-3">
            <h2 className="text-muted-foreground text-sm font-medium">
              다시 읽을 문장 {wrong.length}개 (빨간 낱말이 틀린 곳입니다)
            </h2>
            {/* 맞은 카드가 옆으로 밀려 나갈 때 화면이 옆으로 늘어나지 않게 넘치는 것을 가린다 */}
            <ul className="flex flex-col gap-3 overflow-hidden">
              {wrong.map((i) => (
                <li
                  key={i}
                  className={cn(
                    effect?.index === i &&
                      (effect.kind === "leave" ? "reading-leave" : "reading-shake"),
                  )}
                >
                  <Panel className="flex flex-col gap-3">
                    <p className="text-sm leading-relaxed">
                      <Words words={tracker.words(i)} />
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      {/* 다시 읽기 전에 먼저 들어 본다 (소리를 만들어 둔 문장만. 듣고 있는 동안에는 틀지 않는다) */}
                      {book.sentences[i]!.audio && (
                        <HearButton book={book} index={i} disabled={retrying !== null} />
                      )}
                      <Button
                        variant={retrying === i ? "default" : "outline"}
                        size="sm"
                        disabled={retrying !== null}
                        onClick={() => void retry(i)}
                      >
                        {retrying === i ? <Spinner /> : <MicIcon />}
                        {retrying === i ? "듣고 있습니다" : "다시 읽기"}
                      </Button>
                      {note?.index === i && (
                        <span className="text-muted-foreground text-sm">{note.text}</span>
                      )}
                    </div>
                  </Panel>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {/* 머리는 한 줄로 작게 둔다: 사진 보기에서 사진이 한 화면에 다 들어가게 자리를 아낀다 */}
      <section className="bg-background sticky top-14 z-[9] -mx-4 -mt-4 flex items-center gap-2 border-b px-4 py-2 md:static md:mx-0 md:mt-0 md:rounded-xl md:border md:p-3">
        <MicLevel mic={mic} />
        <div className="flex min-w-0 flex-1 items-center">
          {phase === "finishing" ? (
            <span className="truncate text-sm font-medium">점수 내는 중</span>
          ) : (
            <Badge variant="success-light" className="tabular-nums">
              <Check />
              <span className="sr-only">제대로 읽은 문장</span>
              {right} / {states.length}
            </Badge>
          )}
        </div>
        {/* 글로 볼지, 찍은 사진으로 볼지: ReUI 의 tabs 예제 "Segmented Control"(c-tabs-9). 보이는 것은 아래에서 따로 바꾼다 */}
        <Tabs value={view} onValueChange={(next) => changeView(next as View)} className="shrink-0">
          <TabsList aria-label="보기">
            <TabsTrigger value="text">글</TabsTrigger>
            <TabsTrigger value="photo">사진</TabsTrigger>
          </TabsList>
        </Tabs>
        <Button size="sm" disabled={phase === "finishing"} onClick={() => void finish()}>
          {phase === "finishing" && <Spinner />}
          읽기 완료
        </Button>
        <Button
          variant="ghost"
          size="icon"
          aria-label="그만두기"
          className="shrink-0"
          disabled={phase === "finishing"}
          onClick={onExit}
        >
          <X />
        </Button>
      </section>
      {error && (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {view === "photo" && (
        // 사진 보기: 지금 읽는 문장이 있는 면의 사진만 보인다 (글은 보이지 않는다).
        // 읽는 곳이 다음 면으로 넘어가면 저절로 넘어간다
        <figure className="-my-1 flex flex-col gap-1">
          <figcaption>
            <PageTurner
              page={page}
              count={book.pageCount}
              onTurn={setManual}
              note={
                manual !== null && manual !== autoPage ? ` (읽는 곳은 ${autoPage}면)` : undefined
              }
            />
          </figcaption>
          {/* 사진을 둘 자리의 높이를 화면에 맞추고, 사진은 그 안에 다 들어가는 크기로 줄인다 (밀지 않고 한 번에 본다) */}
          <div ref={fit.ref} style={{ height: fit.height ?? undefined }}>
            <img
              key={page}
              src={api.readings.imageUrl(book.id, page - 1)}
              alt={`책의 ${page}번째 면`}
              className="bg-muted mx-auto block max-h-full max-w-full rounded-xl border object-contain"
            />
          </div>
          {/* 다음 면의 사진을 미리 받아 둔다 (넘어갈 때 기다리지 않게) */}
          {page < book.pageCount && (
            <img hidden alt="" src={api.readings.imageUrl(book.id, page)} />
          )}
        </figure>
      )}
      <ol className={cn("flex flex-col gap-1.5", view === "photo" && "hidden")}>
        {book.sentences.map((s, i) => {
          const state = states[i] ?? "pending";
          return (
            <li
              key={i}
              ref={i === reading ? currentRef : undefined}
              className={cn(
                "flex scroll-mt-40 items-start gap-2 rounded-lg px-3 py-2 text-sm leading-relaxed",
                state === "reading" && "bg-accent",
                state === "pending" && "text-muted-foreground",
              )}
            >
              <span className="mt-1 flex size-4 shrink-0 items-center justify-center">
                {state === "ok" && (
                  <Check aria-label="제대로 읽음" className="size-4 text-success" />
                )}
                {state === "wrong" && <X aria-label="틀림" className="text-destructive size-4" />}
              </span>
              <span className="min-w-0 flex-1">
                {state === "wrong" ? <Words words={tracker.words(i)} /> : s.text}
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// 따라 읽기 (그리고 번역하기)
// ---------------------------------------------------------------------------------------------

/** 따라 읽기에서 읽어 주는 빠르기 (%): 5 씩, 50 에서 130 까지 */
const RATE_MIN = 50;
const RATE_MAX = 130;
const RATE_STEP = 5;
const RATE_KEY = "famtable.readingRate";

/** 이 기기에 적어 둔 빠르기. 없거나 고를 수 없는 값이면 100 */
function readRate(): number {
  try {
    const saved = Number(localStorage.getItem(RATE_KEY));
    if (saved >= RATE_MIN && saved <= RATE_MAX && saved % RATE_STEP === 0) return saved;
  } catch {
    /* 저장소를 못 쓰면 본디 빠르기 */
  }
  return 100;
}

type Stage = "play" | "listen" | "check" | "wrong" | "right" | "silent" | "paused" | "done";

const STAGE_TEXT: Record<Exclude<Stage, "done" | "paused">, string> = {
  play: "잘 들어 보세요",
  listen: "따라 읽으세요",
  check: "확인하는 중입니다",
  wrong: "틀렸어요. 빨간 낱말을 잘 듣고 다시 읽어 보세요",
  right: "잘했어요",
  silent: "소리가 들리지 않았어요. 다시 읽어 주세요",
};

function FollowReading({
  book,
  mic,
  translate,
  onExit,
  onResult,
}: {
  book: Reading;
  mic: Mic;
  /** 맞게 읽고 나면 한국어 번역을 들려준다 */
  translate: boolean;
  onExit: () => void;
  /** 끝까지 읽었다: 완료했다고 적어 둔다 */
  onResult: () => void;
}) {
  const sentences = book.sentences;
  const [index, setIndex] = useState(0);
  const [stage, setStage] = useState<Stage>("play");
  // 끝까지 갔으면 완료했다고 알린다 (처음부터 다시 해서 또 끝나면 다시 알린다)
  const resultRef = useRef(onResult);
  resultRef.current = onResult;
  useEffect(() => {
    if (stage === "done") resultRef.current();
  }, [stage]);
  const [words, setWords] = useState<ReadingWord[] | null>(null);
  const [showKo, setShowKo] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** 한 번에 맞게 읽은 문장과 건너뛴 문장의 수 */
  const [stats, setStats] = useState({ first: 0, skipped: 0 });
  /** 차례의 번호. 다시 듣기·넘어가기·나가기를 하면 올라, 앞서 돌던 차례가 스스로 그친다 */
  const run = useRef(0);
  /** 읽어 주는 빠르기 (%). 이 기기에 적어 둔다 */
  const [rate, setRate] = useState(readRate);
  const rateRef = useRef(rate);
  /** 빠르기를 바꾼다: 다음에 읽어 줄 때부터 쓰고, 지금 문장을 읽어 주는 중이면 바로 바꾼다 */
  function changeRate(next: number) {
    const value = Math.min(RATE_MAX, Math.max(RATE_MIN, next));
    rateRef.current = value;
    setRate(value);
    setAudioRate(`reading:${book.id}:${index}`, value / 100);
    try {
      if (value === 100) localStorage.removeItem(RATE_KEY);
      else localStorage.setItem(RATE_KEY, String(value));
    } catch {
      /* 적어 두지 못해도 이번에는 그 빠르기로 읽는다 */
    }
  }

  const loop = useCallback(
    async (from: number) => {
      const mine = ++run.current;
      const alive = () => mine === run.current;
      setError(null);
      for (let i = from; i < sentences.length; i++) {
        const s = sentences[i]!;
        setIndex(i);
        setWords(null);
        setShowKo(false);
        for (let tries = 1; ; tries++) {
          // ① 읽어 준다 ② 띵동 ③ 따라 읽는 것을 듣는다 ④ 받아 적어 견준다
          setStage("play");
          if (s.audio)
            await playAudio(
              `reading:${book.id}:${i}`,
              api.readings.audioUrl(book.id, i),
              rateRef.current / 100,
            );
          if (!alive()) return;
          await mic.ding();
          if (!alive()) return;
          setStage("listen");
          let heard: string;
          try {
            const wav = await mic.once({ maxMs: Math.max(8000, s.text.length * 400) });
            if (!alive()) return;
            if (!wav) {
              setStage("silent");
              await speak("소리가 들리지 않았어요. 다시 읽어 주세요.");
              if (!alive()) return;
              tries--;
              continue;
            }
            setStage("check");
            heard = (await api.readings.hear(book.id, wav)).text;
          } catch (err) {
            if (!alive()) return;
            setError(errorMessage(err));
            setStage("paused");
            return;
          }
          if (!alive()) return;
          const check = checkReading(s.text, heard, book.lang);
          if (check.ok) {
            if (tries === 1) setStats((v) => ({ ...v, first: v.first + 1 }));
            setWords(null);
            setStage("right");
            await mic.chime();
            if (!alive()) return;
            // 번역하기: 맞게 읽고 나면 한국어로 옮긴 것을 보여 주고 들려준다
            if (translate && s.ko) {
              setShowKo(true);
              if (s.koAudio)
                await playAudio(
                  `reading:${book.id}:${i}:ko`,
                  api.readings.audioUrl(book.id, i, true),
                );
              else await speak(s.ko);
              if (!alive()) return;
            }
            break;
          }
          setWords(check.words);
          setStage("wrong");
          await speak("틀렸어요. 다시 들어 보세요.");
          if (!alive()) return;
        }
      }
      setStage("done");
    },
    [book.id, book.lang, mic, sentences, translate],
  );

  useEffect(() => {
    keepAwake("reading", true);
    void loop(0);
    return () => {
      run.current++;
      mic.cancel();
      stopSpeaking();
      keepAwake("reading", false);
    };
  }, [loop, mic]);

  /** 지금 하던 것을 그치고 from 번째 문장부터 다시 돈다 */
  function jump(from: number) {
    run.current++;
    mic.cancel();
    stopSpeaking();
    if (from >= sentences.length) setStage("done");
    else void loop(from);
  }

  if (stage === "done")
    return (
      <Panel as="section" className="flex flex-col items-center gap-2 text-center py-2">
        <p className="text-xl font-semibold">끝까지 읽었습니다</p>
        <p className="text-muted-foreground text-sm">
          {sentences.length}문장 가운데 {stats.first}문장을 한 번에 맞게 읽었습니다
          {stats.skipped > 0 && ` (건너뛴 문장 ${stats.skipped}개)`}
        </p>
        <div className="mt-2 flex flex-wrap justify-center gap-2">
          <Button
            variant="outline"
            onClick={() => {
              setStats({ first: 0, skipped: 0 });
              jump(0);
            }}
          >
            <RotateCw />
            처음부터 다시
          </Button>
          <Button variant="outline" onClick={onExit}>
            나가기
          </Button>
        </div>
      </Panel>
    );

  const sentence = sentences[index]!;
  return (
    <div className="flex flex-col gap-4">
      <Panel as="section" spacing="lg" className="flex flex-col gap-4">
        <div className="flex items-center gap-3">
          {stage === "listen" ? (
            <MicLevel mic={mic} />
          ) : (
            // 지금 하는 일의 그림: 동그란 IconTile. 맞음과 틀림은 색으로도 알린다
            <IconTile
              radius="full"
              variant={stage === "right" || stage === "wrong" ? "solid" : "outline"}
              className={cn(
                stage === "right" && "bg-success text-white",
                stage === "wrong" && "bg-destructive text-white",
              )}
            >
              {stage === "play" ? (
                <Volume2 />
              ) : stage === "check" ? (
                <Spinner />
              ) : stage === "right" ? (
                <Check />
              ) : stage === "wrong" ? (
                <X />
              ) : (
                <MicIcon />
              )}
            </IconTile>
          )}
          <p role="status" aria-live="polite" className="min-w-0 flex-1 font-medium">
            {stage === "paused" ? "멈췄습니다" : STAGE_TEXT[stage]}
          </p>
          <Badge variant="outline" className="shrink-0 tabular-nums">
            {index + 1} / {sentences.length}
          </Badge>
        </div>
        <p className="text-xl leading-relaxed font-medium">
          {words ? <Words words={words} /> : sentence.text}
        </p>
        {showKo && sentence.ko && (
          <p className="text-muted-foreground text-sm leading-relaxed">{sentence.ko}</p>
        )}
        {error && (
          <Alert variant="destructive">
            <CircleAlert />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
      </Panel>
      {/* 읽어 주는 빠르기: 5% 씩, 50% 에서 130% 까지 */}
      {/* ReUI 의 Number Field (예제 "Default Size", c-number-field-1): − 값 + 가 한 칸에 묶여 있다 */}
      <div className="w-full max-w-48">
        <NumberField
          value={rate}
          min={RATE_MIN}
          max={RATE_MAX}
          step={RATE_STEP}
          format={{ style: "unit", unit: "percent" }}
          onValueChange={(next) => {
            // 손으로 적은 값도 5 의 배수로 맞춘다
            if (next !== null) changeRate(Math.round(next / RATE_STEP) * RATE_STEP);
          }}
        >
          <NumberFieldScrubArea label="읽어 주는 빠르기" />
          <NumberFieldGroup>
            <NumberFieldDecrement aria-label="느리게" />
            <NumberFieldInput />
            <NumberFieldIncrement aria-label="빠르게" />
          </NumberFieldGroup>
        </NumberField>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" onClick={() => jump(index)}>
          {stage === "paused" ? <Play /> : <Volume2 />}
          {stage === "paused" ? "이어서 하기" : "다시 듣기"}
        </Button>
        <Button
          variant="outline"
          onClick={() => {
            setStats((v) => ({ ...v, skipped: v.skipped + 1 }));
            jump(index + 1);
          }}
        >
          <SkipForward />
          넘어가기
        </Button>
        <Button variant="outline" className="ml-auto" onClick={onExit}>
          그만두기
        </Button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// 책 한 권
// ---------------------------------------------------------------------------------------------

export function ReadingPage() {
  const { id = "" } = useParams();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: readingKeys.detail(id),
    queryFn: () => api.readings.get(id),
    retry: (count, err) => !(err instanceof ApiError && err.status === 404) && count < 2,
    // 준비가 나아가면 서버가 알려 주지만(실시간 연결), 연결이 끊겨 있을 때를 대비해 가끔 다시 묻는다
    refetchInterval: (query) => (query.state.data?.status === "preparing" ? 4000 : false),
  });
  const voiceEnabled = useVoiceStatus().data
    ?.enabled;
  const retry = useMutation({
    mutationFn: () => api.readings.retry(id),
    onSuccess: (next) => {
      qc.setQueryData(readingKeys.detail(id), next);
      void qc.invalidateQueries({ queryKey: readingKeys.list });
    },
  });
  /** 그 모드로 끝까지 읽은 결과를 적어 둔다 (모드를 고르는 곳에 점수나 "완료"로 보인다). 적지 못해도 읽기는 그대로다 */
  const saveResult = useMutation({
    mutationFn: (r: { mode: Mode; score: number | null }) =>
      api.readings.saveResult(id, r.mode, r.score),
    onSuccess: (next) => qc.setQueryData(readingKeys.detail(id), next),
  });
  const [mode, setMode] = useState<Mode>("free");
  /** 읽고 있는 중이면: 그 모드와 마이크. round 는 "처음부터 다시"를 누를 때마다 오른다 */
  const [session, setSession] = useState<{
    mode: Mode;
    mic: Mic;
    round: number;
    /** 읽기를 시작할 때의 책. 읽는 동안에는 이것만 쓴다: 결과를 적거나 서버가 알려 와 책을 다시 받아도, 읽던 것이 처음으로 돌아가지 않는다 */
    book: Reading;
  } | null>(null);
  const [startError, setStartError] = useState<string | null>(null);
  const micRef = useRef<Mic | null>(null);

  // 화면을 떠나면 마이크와 소리를 놓는다
  useEffect(
    () => () => {
      micRef.current?.close();
      stopSpeaking();
    },
    [],
  );

  const book = q.data;

  async function start() {
    setStartError(null);
    if (!micSupported()) {
      setStartError("이 브라우저에서는 마이크를 쓸 수 없습니다 (https 주소로 접속해야 합니다)");
      return;
    }
    // 읽어 주는 소리를 누름 없이도 틀 수 있게, 누른 지금 재생기를 열어 둔다
    unlockSpeech();
    try {
      const mic = await openMic();
      micRef.current = mic;
      // 고를 수 없는 모드가 골라져 있었으면 일반 읽기로 한다
      if (!book) return;
      setSession({ mode: chosen.value, mic, round: 0, book });
    } catch (err) {
      setStartError(errorMessage(err));
    }
  }

  function exit() {
    micRef.current?.close();
    micRef.current = null;
    stopSpeaking();
    setSession(null);
  }

  const hasAudio = book?.sentences.some((s) => s.audio) ?? false;
  const hasKo = book?.lang === "en" && book.sentences.some((s) => s.ko);
  const modes: { value: Mode; label: string; desc: string; off: string | null }[] = [
    {
      value: "free",
      label: "일반 읽기",
      desc: "책을 보며 소리 내어 읽으면, 제대로 읽었는지 듣고 점수를 알려 줍니다",
      off: null,
    },
    {
      value: "follow",
      label: "따라 읽기",
      desc: "한 문장씩 읽어 주면 띵동 소리 뒤에 따라 읽습니다",
      off: hasAudio ? null : "읽어 주는 소리가 없습니다",
    },
    {
      value: "translate",
      label: "따라 읽고 번역하기",
      desc: "따라 읽고 나면 한국어로 옮겨 들려줍니다",
      off: !hasKo ? "영어 책에서만 할 수 있습니다" : hasAudio ? null : "읽어 주는 소리가 없습니다",
    },
  ];
  const chosen = modes.find((m) => m.value === mode && !m.off) ?? modes[0]!;

  return (
    <div className="flex flex-col gap-5">
      {/* 일반 읽기를 하는 동안에는 제목을 접는다: 사진이 한 화면에 다 들어가게 자리를 아낀다 (그만두면 다시 보인다) */}
      <PageHeader
        className={cn(session?.mode === "free" && "hidden")}
        back={{ to: "/study/reading", label: "책읽기" }}
        title={book && (book.title || "책")}
        description={
          book && (
            <>
              {book.status === "ready" &&
                `${LANG_NAMES[book.lang]} · 문장 ${book.sentenceCount}개 · `}
              {studyTime(book.createdAt)}
            </>
          )
        }
      />

      {q.isPending ? (
        <ListSkeleton />
      ) : q.isError || !book ? (
        <ErrorState message={errorMessage(q.error)} onRetry={() => void q.refetch()} />
      ) : session ? (
        session.mode === "free" ? (
          <FreeReading
            key={session.round}
            book={session.book}
            mic={session.mic}
            onExit={exit}
            onRestart={() => setSession({ ...session, round: session.round + 1 })}
            onResult={(score) => saveResult.mutate({ mode: "free", score })}
          />
        ) : (
          <FollowReading
            book={session.book}
            mic={session.mic}
            translate={session.mode === "translate"}
            onExit={exit}
            onResult={() => saveResult.mutate({ mode: session.mode, score: null })}
          />
        )
      ) : book.status === "preparing" ? (
        // 준비하는 중: ReUI 의 spinner 예제 "In Empty State"(c-spinner-5)에 진행 막대
        <Empty role="status" className="border border-dashed">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Spinner className="size-4" />
            </EmptyMedia>
            <EmptyTitle>책을 준비하는 중입니다</EmptyTitle>
            <EmptyDescription>
              {book.pagesDone < book.pageCount
                ? `글을 읽는 중 ${book.pagesDone} / ${book.pageCount}면`
                : `읽어 주는 소리를 만드는 중 ${book.audioDone} / ${book.audioTotal}`}
              . 이 화면을 떠나도 준비는 계속됩니다.
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Progress
              aria-label="준비한 정도"
              value={
                book.pagesDone < book.pageCount
                  ? (book.pagesDone / Math.max(1, book.pageCount)) * 100
                  : (book.audioDone / Math.max(1, book.audioTotal)) * 100
              }
            />
          </EmptyContent>
        </Empty>
      ) : book.status === "failed" ? (
        <ErrorState title="책을 준비하지 못했습니다" message={book.error}>
          <Button
            variant="outline"
            size="sm"
            disabled={retry.isPending}
            onClick={() => retry.mutate()}
          >
            {retry.isPending ? <Spinner /> : <RotateCw />}
            다시 준비
          </Button>
        </ErrorState>
      ) : (
        <>
          {(book.error || book.pagesDone < book.pageCount) && (
            <Alert variant="warning">
              <TriangleAlert />
              <AlertDescription>{book.error || "글을 읽지 못한 면이 있습니다."}</AlertDescription>
              <AlertAction>
                <Button
                  variant="outline"
                  size="xs"
                  disabled={retry.isPending}
                  onClick={() => retry.mutate()}
                >
                  {retry.isPending ? <Spinner /> : <RotateCw />}
                  다시 준비
                </Button>
              </AlertAction>
            </Alert>
          )}
          <Panel as="section" className="flex flex-col gap-3">
            <h2 className="text-muted-foreground text-sm font-medium">읽기 모드</h2>
            {/* ReUI 의 radio-group 예제 "Pricing Tiers"(c-radio-group-17): 이름 옆에 값(점수·완료), 아래에 설명 */}
            <RadioGroup
              aria-label="읽기 모드"
              value={chosen.value}
              onValueChange={(next) => setMode(next as Mode)}
            >
              {modes.map((m) => (
                <FieldLabel key={m.value} htmlFor={`reading-mode-${m.value}`}>
                  <Field orientation="horizontal" data-disabled={m.off !== null}>
                    <RadioGroupItem
                      value={m.value}
                      id={`reading-mode-${m.value}`}
                      disabled={m.off !== null}
                    />
                    <FieldContent>
                      <FieldTitle className="flex w-full items-center justify-between">
                        <span>{m.label}</span>
                        {/* 그 모드로 끝까지 읽었으면: 일반 읽기는 점수, 따라 읽기는 "완료" */}
                        {book.results[m.value] &&
                          (book.results[m.value]!.score !== null ? (
                            <Badge variant="primary-light">{book.results[m.value]!.score}점</Badge>
                          ) : (
                            <Badge variant="success-light">
                              <Check />
                              완료
                            </Badge>
                          ))}
                      </FieldTitle>
                      <FieldDescription>{m.off ?? m.desc}</FieldDescription>
                    </FieldContent>
                  </Field>
                </FieldLabel>
              ))}
            </RadioGroup>
            {voiceEnabled === false ? (
              <VoiceOffNote />
            ) : (
              <Button size="lg" disabled={voiceEnabled === undefined} onClick={() => void start()}>
                <Play />
                읽기 시작
              </Button>
            )}
            {(startError ?? retry.error) && (
              <Alert variant="destructive">
                <CircleAlert />
                <AlertDescription>{startError ?? errorMessage(retry.error)}</AlertDescription>
              </Alert>
            )}
          </Panel>
        </>
      )}
    </div>
  );
}
