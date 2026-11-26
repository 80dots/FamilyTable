import { PageHeader } from "@/components/PageHeader";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { EmptyState, ErrorState, ListSkeleton } from "@/components/States";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { CircleAlert, Info, RotateCw, Square, Trash2, Volume2, X } from "lucide-react";
import type {
  Book,
  BookLayout,
  BookPage as Page,
  BookWordNote,
  TtsLang,
} from "@famtable/shared";
import { api, ApiError, errorMessage } from "@/lib/api";
import { speakAll, stopSpeaking, unlockSpeech, useSpeech } from "@/lib/speech";
import { keepAwake } from "@/lib/wakeLock";
import { cn } from "@/lib/utils";
import { PageTurner } from "@/components/PageTurner";
import { Alert, AlertDescription } from "@/components/reui/alert";
import { Badge } from "@/components/reui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Marker, MarkerContent, MarkerIcon } from "@/components/ui/marker";
import { Spinner } from "@/components/ui/spinner";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import {
  ListenButton,
  SpeakerButton,
  studyTime,
  useListening,
  VoiceOffNote,
} from "@/features/study/parts";
import { bookKeys } from "./keys";
import { PageView } from "./PageView";
import { useVoiceStatus } from "@/hooks/use-status";

/** 문장 하나의 자리: 몇 번째 면(1부터)의 몇 번째 문장(0부터)인가 */
interface Cursor {
  page: number;
  sentence: number;
}

/** 설명을 볼 낱말: 사진에서 눌렀으면 그 면의 낱말 순번, 문장의 글에서 눌렀으면 문장의 순번과 그 낱말 */
type Target = { page: number; index: number } | { page: number; sentence: number; word: string };

/** 글이 놓인 모양을 아직 받지 못했거나, 사진에서 글자를 찾지 못했을 때 */
const NO_LAYOUT: BookLayout = { angle: 0, lines: [], words: [] };

/** 낱말로 볼 만한 것인가 (글자나 숫자가 들어 있다) */
const wordLike = (token: string) => /[\p{L}\p{N}]/u.test(token);

/**
 * 원문의 언어 이름(번역할 때 AI 가 적어 둔 "영어", "일본어" …)을 낱말을 읽어 줄 언어로 바꾼다.
 * 영어와 한국어가 아니면 Fish Audio 가 알아서 고르게 둔다
 */
const speakLang = (language: string): TtsLang =>
  language.includes("영어") ? "en" : language.includes("한국") ? "ko" : "auto";

/** 읽어 줄 낱말: 앞뒤에 붙은 문장 부호를 뗀다 ("years," → "years") */
const spokenWord = (word: string) => word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");

/**
 * 고른 낱말의 설명. shadcn 의 Card 다: 머리에 낱말과 그것을 읽어 주는 단추와 품사, 오른쪽에 닫는 단추, 아래에 뜻과 풀이.
 * 낱말을 읽어 주는 단추는 설명이 오기 전에도 누를 수 있다 (원문의 언어로 읽는다)
 */
function WordCard({
  label,
  note,
  voice,
  lang,
  onClose,
  className,
}: {
  /** 누른 낱말 (설명이 오기 전에 보여 준다) */
  label: string;
  note: UseQueryResult<BookWordNote>;
  voice: boolean;
  /** 낱말을 읽어 줄 언어 (원문의 언어) */
  lang: TtsLang;
  onClose: () => void;
  className?: string;
}) {
  const data = note.data;
  const word = spokenWord(data?.word ?? label);
  const wordError = useListening(word).error;
  return (
    <Card
      size="sm"
      role="region"
      aria-label="낱말 설명"
      aria-live="polite"
      className={cn("shrink-0", className)}
    >
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className="break-words">{data?.word ?? label}</span>
          {voice && word && (
            // 단추는 작게 그리되, 손가락으로 누르는 자리는 둘레로 넓힌다
            <SpeakerButton
              text={word}
              label="낱말"
              lang={lang}
              size="icon-sm"
              className="relative after:absolute after:-inset-2"
            />
          )}
          {data?.pos && <Badge variant="secondary">{data.pos}</Badge>}
        </CardTitle>
        {data && data.base && data.base.toLowerCase() !== data.word.toLowerCase() && (
          <CardDescription>기본형 {data.base}</CardDescription>
        )}
        <CardAction>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="낱말 설명 닫기"
            onClick={onClose}
          >
            <X />
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-col gap-2">
        {wordError && (
          <Alert variant="destructive">
            <CircleAlert />
            <AlertDescription>{wordError}</AlertDescription>
          </Alert>
        )}
        {note.isPending ? (
          <Marker role="status">
            <MarkerIcon>
              <Spinner />
            </MarkerIcon>
            <MarkerContent>뜻을 찾는 중입니다</MarkerContent>
          </Marker>
        ) : note.isError ? (
          <ErrorState
            title="뜻을 찾지 못했습니다"
            message={errorMessage(note.error)}
            onRetry={() => void note.refetch()}
          />
        ) : (
          data && (
            <>
              {data.meaning && <p className="text-sm font-medium">{data.meaning}</p>}
              {data.explanation && <p className="text-sm leading-relaxed">{data.explanation}</p>}
              {voice && (
                <div className="flex flex-wrap items-center gap-2">
                  <ListenButton
                    text={[data.meaning, data.explanation].filter(Boolean).join(". ")}
                    label="설명 듣기"
                  />
                </div>
              )}
            </>
          )
        )}
      </CardContent>
    </Card>
  );
}

/**
 * 한 면의 번역: 문장마다 한국어와 원문. 문장을 누르면 거기서부터 읽고, 원문의 낱말을 누르면 설명한다.
 * 줄은 직접 만든 채로 둔다: 여러 줄로 이어지는 글이고 낱말마다 누르는 자리가 있어, 한두 줄로 자르는 Item 에 맞지 않는다
 */
function Sentences({
  page,
  current,
  picked,
  onSentence,
  onWord,
}: {
  page: Page;
  /** 지금 읽는(또는 고른) 문장의 순번. 없으면 -1 */
  current: number;
  /** 문장의 글에서 고른 낱말 */
  picked: { sentence: number; word: string } | null;
  onSentence: (index: number) => void;
  onWord: (sentence: number, word: string) => void;
}) {
  const currentRef = useRef<HTMLLIElement>(null);
  // 읽는 문장이 목록에서 보이게 민다
  useEffect(() => {
    currentRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [current]);
  return (
    <ol className="flex flex-col gap-1">
      {page.sentences.map((s, i) => (
        <li
          key={i}
          ref={i === current ? currentRef : undefined}
          aria-current={i === current ? "true" : undefined}
          className={cn(
            // 휴대폰에서는 위에 붙어 있는 머리와 사진, 아래 메뉴에 가리지 않는 곳까지 민다
            "flex scroll-mt-[calc(var(--book-sticky,0px)+4.25rem)] scroll-mb-28 flex-col gap-1 rounded-lg px-3 py-2 md:scroll-my-2",
            i === current && "bg-accent",
          )}
        >
          <button
            type="button"
            onClick={() => onSentence(i)}
            className="text-left text-sm leading-relaxed outline-none focus-visible:underline"
          >
            {s.ko}
          </button>
          {s.original && s.original !== s.ko && (
            <p className="text-muted-foreground text-sm leading-relaxed">
              {s.original.split(/(\s+)/).map((token, j) =>
                wordLike(token) ? (
                  <button
                    key={j}
                    type="button"
                    onClick={() => onWord(i, token)}
                    className={cn(
                      "hover:text-foreground focus-visible:text-foreground rounded-sm outline-none hover:underline focus-visible:underline",
                      picked?.sentence === i &&
                        picked.word === token &&
                        "bg-primary/25 text-foreground",
                    )}
                  >
                    {token}
                  </button>
                ) : (
                  token
                ),
              )}
            </p>
          )}
        </li>
      ))}
    </ol>
  );
}

/** 번역한 책: 사진 위에 읽는 곳을 표시하며 번역을 읽어 주고, 낱말을 누르면 설명한다 */
export function BookPage() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const qc = useQueryClient();
  /** 이 책을 읽어 주는 소리의 이름 (lib/speech 의 상태에서 이것으로 알아본다) */
  const speechKey = `book:${id}`;
  const speech = useSpeech();
  const q = useQuery({
    queryKey: bookKeys.detail(id),
    queryFn: () => api.books.get(id),
    retry: (count, err) => !(err instanceof ApiError && err.status === 404) && count < 2,
    // 한 면이 끝날 때마다 서버가 알려 주지만(실시간 연결), 연결이 끊겨 있을 때를 대비해 가끔 다시 묻는다
    refetchInterval: (query) => (query.state.data?.status === "translating" ? 6000 : false),
  });
  const book: Book | undefined = q.data;
  // 음성을 쓸 수 있는지. 아직 모를 때(undefined)는 켜짐도 꺼짐도 아니다
  const voiceEnabled = useVoiceStatus().data
    ?.enabled;
  const voice = voiceEnabled === true;

  /** 보고 있는 면 (1부터) */
  const [pageNo, setPageNo] = useState(1);
  /** 지금 읽는(또는 고른) 문장. 사진과 목록에 표시한다 */
  const [cursor, setCursor] = useState<Cursor | null>(null);
  const [target, setTarget] = useState<Target | null>(null);
  /**
   * 이 면이 번역되기를 기다렸다가 거기서부터 읽는다 (없으면 null).
   * "번역하기"를 누르고 막 들어왔으면 첫 면을 기다리고, 번역된 데까지 다 읽었으면 다음 면을 기다린다
   */
  const [waitPage, setWaitPage] = useState<number | null>(() =>
    (location.state as { autoplay?: boolean } | null)?.autoplay ? 1 : null,
  );
  const [offNote, setOffNote] = useState(false);
  const [confirming, setConfirming] = useState(false);
  /** 지금 읽는 목록 (읽기 시작할 때의 문장들). 소리 상태의 item 이 이 목록의 순번이다 */
  const playing = useRef<Cursor[]>([]);
  /** 읽는 면을 따라 넘기는가. 읽는 동안 다른 면을 보러 가면 끈다 */
  const follow = useRef(true);
  const rootRef = useRef<HTMLDivElement>(null);
  /** 휴대폰에서 위에 붙어 있는 칸 (듣기 단추와 사진) */
  const stickyRef = useRef<HTMLDivElement>(null);

  // 새로 고쳐도 스스로 읽기 시작하지 않게, 들어올 때 받은 표시를 지운다 (누름 없이 시작한 소리는 브라우저가 막는다)
  useEffect(() => {
    if ((location.state as { autoplay?: boolean } | null)?.autoplay)
      void navigate(location.pathname, { replace: true, state: null });
  }, [location, navigate]);

  // 화면을 떠나면 읽어 주던 소리를 멈춘다
  useEffect(() => stopSpeaking, []);

  // 다음 면의 번역을 기다렸다가 이어 읽으려는 동안에도 화면이 꺼지지 않게 한다 (읽는 동안에는 lib/speech 가 켜 둔다)
  const waitingToRead = waitPage !== null;
  useEffect(() => {
    keepAwake("book-wait", waitingToRead);
    return () => keepAwake("book-wait", false);
  }, [waitingToRead]);

  const pageCount = book?.pageCount ?? 0;
  const shown = Math.min(Math.max(1, pageNo), Math.max(1, pageCount));
  const page = book?.pages[shown - 1];
  const layoutQuery = useQuery({
    queryKey: bookKeys.layout(id, shown),
    queryFn: () => api.books.layout(id, shown),
    enabled: page !== undefined && page.wordCount > 0,
    // 낱말의 자리는 올린 뒤로 바뀌지 않는다
    staleTime: Infinity,
  });
  const layout = layoutQuery.data ?? NO_LAYOUT;
  const words = layout.words;

  /** from 문장부터 번역된 끝까지 읽는다. 그 문장이 없으면 그 면의(없으면 그 뒤 면의) 첫 문장부터 */
  const start = useCallback(
    (from: Cursor) => {
      if (!book) return;
      const list: Cursor[] = [];
      const texts: string[] = [];
      book.pages.forEach((p, i) => {
        if (p.status !== "done") return;
        p.sentences.forEach((s, j) => {
          list.push({ page: i + 1, sentence: j });
          texts.push(s.ko);
        });
      });
      let at = list.findIndex((c) => c.page === from.page && c.sentence === from.sentence);
      if (at < 0) at = list.findIndex((c) => c.page >= from.page);
      const first = list[at];
      if (!first) return;
      playing.current = list;
      follow.current = true;
      setWaitPage(null);
      setTarget(null);
      setCursor(first);
      setPageNo(first.page);
      void speakAll(speechKey, texts, at).then((result) => {
        // 번역된 데까지 다 읽었다: 뒤에 아직 번역하는 면이 있으면 그 면을 기다렸다가 잇는다
        if (result === "done") setWaitPage(list[list.length - 1]!.page + 1);
      });
    },
    [book, speechKey],
  );

  // 기다리던 면이 번역됐으면 거기서부터 읽는다
  useEffect(() => {
    if (waitPage === null || !book) return;
    // 번역하지 못한 면과 글이 없는 면은 건너뛴다
    let next = waitPage;
    while (next <= book.pageCount) {
      const p = book.pages[next - 1]!;
      if (p.status === "failed" || (p.status === "done" && p.sentences.length === 0)) next++;
      else break;
    }
    if (next > book.pageCount) {
      // 끝까지 읽었다 (또는 읽을 것이 없다)
      setWaitPage(null);
      setCursor(null);
      return;
    }
    if (next !== waitPage) {
      setWaitPage(next);
      return;
    }
    if (book.pages[next - 1]!.status !== "done" || voiceEnabled === undefined) return;
    if (!voice) {
      setWaitPage(null);
      return;
    }
    start({ page: next, sentence: 0 });
  }, [waitPage, book, voice, voiceEnabled, start]);

  // 읽는 문장을 따라간다: 표시를 옮기고, 면이 바뀌면 넘긴다
  const reading = speech.text === speechKey && speech.phase !== "idle";
  useEffect(() => {
    if (speech.text !== speechKey || speech.item < 0) return;
    const at = playing.current[speech.item];
    if (!at) return;
    setCursor((old) => (old && old.page === at.page && old.sentence === at.sentence ? old : at));
    if (follow.current) setPageNo(at.page);
  }, [speech.text, speech.item, speechKey]);

  // 낱말을 누를 것 같다 (번역된 면이 보인다) → AI 를 미리 준비해 둔다 (NAS 방식은 띄우는 데 몇 초가 걸린다)
  const anyDone = book?.pages.some((p) => p.status === "done") === true;
  useEffect(() => {
    if (anyDone) void api.books.aiWarm().catch(() => {});
  }, [anyDone, id]);

  const targetKey = target
    ? "index" in target
      ? `i${target.index}`
      : `s${target.sentence}:${target.word}`
    : "";
  const note = useQuery({
    queryKey: bookKeys.note(id, target?.page ?? 0, targetKey),
    queryFn: async () => {
      const t = target!;
      const result = await api.books.explain(
        id,
        t.page,
        "index" in t ? { index: t.index } : { sentence: t.sentence, word: t.word },
      );
      // 다음 낱말을 위해 다시 준비해 둔다
      void api.books.aiWarm().catch(() => {});
      return result;
    },
    enabled: target !== null,
    // 한 번 받은 설명은 다시 묻지 않는다
    staleTime: Infinity,
    retry: false,
  });

  const retranslate = useMutation({
    mutationFn: (p: number) => api.books.retranslate(id, p),
    onSuccess: (next, p) => {
      halt();
      setCursor(null);
      setTarget(null);
      qc.setQueryData(bookKeys.detail(id), next);
      // 그 면의 문장이 달라지므로 받아 둔 낱말 설명을 버린다
      qc.removeQueries({ queryKey: ["book-note", id, p] });
      void qc.invalidateQueries({ queryKey: bookKeys.list });
    },
  });
  const remove = useMutation({
    mutationFn: () => api.books.remove(id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: bookKeys.list });
      void navigate("/study/books", { replace: true });
    },
  });

  /** 읽기를 멈춘다 (기다리던 것도 그만둔다) */
  function halt() {
    stopSpeaking();
    setWaitPage(null);
  }

  function toggleReading() {
    if (voiceEnabled === false) {
      setOffNote(true);
      return;
    }
    if (reading || waitPage !== null) {
      halt();
      return;
    }
    // 누른 지금 재생기를 열어 둔다 (소리를 받아 온 뒤에 틀어도 브라우저가 막지 않게)
    unlockSpeech();
    start(cursor && cursor.page === shown ? cursor : { page: shown, sentence: 0 });
  }

  function turnTo(next: number) {
    setPageNo(next);
    setTarget(null);
    // 읽는 면으로 돌아오면 다시 따라간다
    follow.current = cursor?.page === next;
  }

  function onSentence(index: number) {
    const at = { page: shown, sentence: index };
    setTarget(null);
    if (voice) {
      unlockSpeech();
      start(at);
    } else {
      halt();
      setCursor(at);
    }
  }

  /** 낱말을 골랐다: 읽기를 멈추고, 그 낱말이 든 문장을 표시하고, 설명을 청한다 */
  function pick(next: Target, sentence: number) {
    halt();
    setTarget(next);
    if (sentence >= 0) setCursor({ page: next.page, sentence });
  }

  function onPhotoWord(index: number) {
    if (index < 0 || !page) {
      setTarget(null);
      return;
    }
    pick(
      { page: shown, index },
      page.sentences.findIndex((s) => s.from >= 0 && s.from <= index && index <= s.to),
    );
  }

  // 표시할 문장의 자리. 책을 다시 받아도(값이 같으면) 새로 만들지 않게 숫자로 견준다
  const current = cursor && cursor.page === shown ? cursor.sentence : -1;
  const sentence = current >= 0 ? page?.sentences[current] : undefined;
  const from = sentence?.from ?? -1;
  const to = sentence?.to ?? -1;
  const readingRange = useMemo(() => (from >= 0 ? { from, to } : null), [from, to]);

  const shownTarget = target && target.page === shown ? target : null;
  const targetLabel = target
    ? "index" in target
      ? (words[target.index]?.[0] ?? "")
      : target.word
    : "";
  const waiting = waitPage !== null && !reading;
  const loading = reading && speech.phase === "loading";
  const speechError = speech.failed === speechKey ? speech.error : null;
  const placed = page?.sentences.some((s) => s.from >= 0) === true;

  // 휴대폰에서는 사진이 위에 붙어 있다: 그 높이를 알려 두어, 읽는 문장을 사진 아래의 보이는 곳까지 밀게 한다
  const ready = book !== undefined && page !== undefined;
  useEffect(() => {
    const root = rootRef.current;
    const sticky = stickyRef.current;
    if (!ready || !root || !sticky) return;
    const measure = () => root.style.setProperty("--book-sticky", sticky.offsetHeight + "px");
    measure();
    const observer = new ResizeObserver(() => {
      measure();
      // 붙어 있는 칸이 커졌으면(낱말 설명이 열렸으면) 표시한 문장이 그 뒤에 가리지 않게 다시 민다
      root.querySelector('li[aria-current="true"]')?.scrollIntoView({ block: "nearest" });
    });
    observer.observe(sticky);
    return () => observer.disconnect();
  }, [ready]);

  return (
    <div ref={rootRef} className="flex flex-col gap-3 md:h-[calc(100dvh-7rem)] md:min-h-[30rem]">
      <PageHeader
        className="shrink-0"
        back={{ to: "/study/books", label: "책 번역" }}
        title={book && (book.title || "책")}
        description={
          book && (
            <>
              {book.language ? `${book.language} · ` : ""}
              {book.pageCount > 1 ? `${book.pageCount}면 · ` : ""}
              {studyTime(book.createdAt)}
              {book.status === "translating" &&
                book.pageCount > 1 &&
                ` · ${book.pagesDone}면 번역함`}
            </>
          )
        }
      />

      {q.isPending ? (
        <ListSkeleton />
      ) : q.isError || !book || !page ? (
        <ErrorState message={errorMessage(q.error)} onRetry={() => void q.refetch()} />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-3 md:flex-row md:gap-6">
          {/* 휴대폰: 목록을 밀어도 사진이 보이게 머리 아래에 붙여 둔다. 넓은 화면: 왼쪽 칸 */}
          <div
            ref={stickyRef}
            className="bg-background sticky top-14 z-[9] -mx-4 flex min-h-0 flex-col gap-2 px-4 pt-1 pb-2 md:static md:mx-0 md:flex-1 md:p-0"
          >
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              <Button
                type="button"
                variant={reading || waiting ? "default" : "outline"}
                aria-pressed={reading || waiting}
                className={cn(voiceEnabled === false && "text-muted-foreground")}
                onClick={toggleReading}
              >
                {reading || waiting ? loading || waiting ? <Spinner /> : <Square /> : <Volume2 />}
                {reading || waiting ? "멈추기" : "듣기"}
              </Button>
              {/* 듣기 오른쪽에 그림만 있는 단추 둘: 이 면 다시 번역, 이 책 지우기 */}
              <TooltipProvider>
                {page?.status === "done" && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="text-muted-foreground"
                        aria-label="이 면 다시 번역"
                        disabled={book.status === "translating" || retranslate.isPending}
                        onClick={() => retranslate.mutate(shown)}
                      >
                        {retranslate.isPending ? <Spinner /> : <RotateCw />}
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>AI 에게 이 면을 다시 번역하게 합니다</TooltipContent>
                  </Tooltip>
                )}
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="text-muted-foreground"
                      aria-label="이 책 지우기"
                      onClick={() => setConfirming(true)}
                    >
                      <Trash2 />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>이 책과 사진을 지웁니다</TooltipContent>
                </Tooltip>
              </TooltipProvider>
              {confirming && (
                <ConfirmDialog
                  title="이 책을 지울까요?"
                  description="사진도 함께 지워지고, 되돌릴 수 없습니다."
                  action="지우기"
                  onConfirm={() => remove.mutateAsync()}
                  onClose={() => setConfirming(false)}
                />
              )}
              {book.pageCount > 1 && (
                <PageTurner
                  className="mx-0 ml-auto w-auto"
                  page={shown}
                  count={book.pageCount}
                  onTurn={turnTo}
                />
              )}
            </div>
            {retranslate.error && (
              <Alert variant="destructive">
                <CircleAlert />
                <AlertDescription>{errorMessage(retranslate.error)}</AlertDescription>
              </Alert>
            )}
            {waiting && (
              <Marker role="status">
                <MarkerIcon>
                  <Spinner />
                </MarkerIcon>
                <MarkerContent>{waitPage}면의 번역이 끝나면 읽어 드립니다.</MarkerContent>
              </Marker>
            )}
            {voiceEnabled === false && offNote && <VoiceOffNote />}
            {speechError && (
              <Alert variant="destructive">
                <CircleAlert />
                <AlertDescription>{speechError}</AlertDescription>
              </Alert>
            )}
            <PageView
              // 면을 넘기면 크기와 밀어 둔 자리를 처음으로 돌린다
              key={shown}
              src={api.books.imageUrl(id, shown)}
              alt={`책 사진 ${shown}면`}
              width={page.width}
              height={page.height}
              layout={layout}
              reading={readingRange}
              selected={shownTarget && "index" in shownTarget ? shownTarget.index : -1}
              onWord={onPhotoWord}
              className="max-h-[38dvh] md:max-h-none md:flex-1"
            />
            {/* 휴대폰: 낱말 설명을 사진 바로 아래에 함께 붙여 둔다 (넓은 화면에서는 오른쪽 칸의 맨 위) */}
            {target && (
              <WordCard
                label={targetLabel}
                note={note}
                voice={voice}
                lang={speakLang(book.language)}
                onClose={() => setTarget(null)}
                className="flex max-h-[30dvh] overflow-y-auto md:hidden"
              />
            )}
          </div>

          <div className="flex min-h-0 flex-1 flex-col gap-3 md:overflow-y-auto md:pr-1">
            {target && (
              <WordCard
                label={targetLabel}
                note={note}
                voice={voice}
                lang={speakLang(book.language)}
                onClose={() => setTarget(null)}
                className="sticky top-0 z-10 hidden md:flex"
              />
            )}

            {page.status === "pending" || page.status === "translating" ? (
              // 번역하는 중: ReUI 의 spinner 예제 "In Empty State"(c-spinner-5)
              <Empty role="status" className="border border-dashed">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <Spinner className="size-4" />
                  </EmptyMedia>
                  <EmptyTitle>
                    {page.status === "translating"
                      ? "이 면을 번역하는 중입니다"
                      : "이 면은 차례를 기다리는 중입니다"}
                  </EmptyTitle>
                  <EmptyDescription>
                    한 면씩 차례로 번역합니다. 한 면에 1~2분 걸릴 수 있고, 이 화면을 떠나도 번역은
                    계속됩니다.
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : page.status === "failed" ? (
              <ErrorState title="이 면을 번역하지 못했습니다" message={page.error}>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={book.status === "translating" || retranslate.isPending}
                  onClick={() => retranslate.mutate(shown)}
                >
                  {retranslate.isPending ? <Spinner /> : <RotateCw />}
                  다시 번역
                </Button>
              </ErrorState>
            ) : page.sentences.length === 0 ? (
              <EmptyState
                title={"이 면에서 글을 찾지 못했습니다."}
                description={"글자가 또렷하게 보이게 다시 찍어 주세요."}
              />
            ) : (
              <>
                {!placed && (
                  <Alert>
                    <Info />
                    <AlertDescription>
                      이 사진에서는 글자의 자리를 찾지 못해, 읽는 곳을 사진에 표시하지 못합니다.
                      아래 원문의 낱말을 누르면 뜻을 볼 수 있습니다.
                    </AlertDescription>
                  </Alert>
                )}
                <Sentences
                  page={page}
                  current={current}
                  picked={shownTarget && "word" in shownTarget ? shownTarget : null}
                  onSentence={onSentence}
                  onWord={(i, word) => pick({ page: shown, sentence: i, word }, i)}
                />
                <p className="text-muted-foreground text-xs">
                  AI 의 번역과 설명은 틀릴 수 있습니다. 문장을 누르면 거기서부터 읽고, 사진이나
                  원문의 낱말을 누르면 뜻을 설명합니다.
                </p>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
