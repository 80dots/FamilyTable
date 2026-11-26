import { PageHeader } from "@/components/PageHeader";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { EmptyState, ErrorState, ListSkeleton } from "@/components/States";
import { Panel } from "@/components/Panel";
import { Fragment, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowUp,
  ChevronDown,
  CircleAlert,
  Image as ImageIcon,
  Mic,
  RotateCw,
  Square,
  Trash2,
} from "lucide-react";
import {
  STUDY_BOX_MAX,
  STUDY_QUESTION_MAX,
  TTS_TEXT_MAX,
  type StudyProblem,
  type StudySession,
} from "@famtable/shared";
import { api, ApiError, errorMessage } from "@/lib/api";
import { recorderSupported, useRecorder } from "@/lib/recorder";
import { splitSentences } from "@/lib/sentences";
import { speak, stopSpeaking, unlockSpeech } from "@/lib/speech";
import { cn } from "@/lib/utils";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/reui/alert";
import { Badge } from "@/components/reui/badge";
import { Frame, FramePanel } from "@/components/reui/frame";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import {
  Attachment,
  AttachmentContent,
  AttachmentDescription,
  AttachmentGroup,
  AttachmentMedia,
  AttachmentTitle,
  AttachmentTrigger,
} from "@/components/ui/attachment";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Field, FieldDescription, FieldError } from "@/components/ui/field";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";
import { Marker, MarkerContent, MarkerIcon } from "@/components/ui/marker";
import { Message, MessageContent, MessageFooter } from "@/components/ui/message";
import { Progress } from "@/components/ui/progress";
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import {
  CountLine,
  ListenButton,
  Related,
  SpeakerButton,
  studyTime,
  useListening,
  VerdictBadge,
  VoiceOffNote,
} from "./parts";
import { useVoiceStatus } from "@/hooks/use-status";

/**
 * 문제 하나에 대해 묻고 답을 본다. 음성을 쓸 수 있으면 말로 묻고, 답을 소리로 듣는다.
 * 말풍선은 ReUI 의 message 예제의 구성이다: 양쪽으로 나뉜 대화 "Two-Sided Chat"(c-message-1),
 * 답을 기다리는 모습 "Streaming Reply"(c-message-7), 답 아래의 단추 "Reply Actions"(c-message-4).
 * 적는 칸은 input-group 예제 "Multiple End Actions"(c-input-group-21)의 구성이다
 */
function Questions({
  sessionId,
  problem,
  voice,
}: {
  sessionId: string;
  problem: StudyProblem;
  voice: boolean;
}) {
  const qc = useQueryClient();
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  /** 방금 물어 답을 기다리는 말의 id. 답이 오면 소리로 읽어 준다 */
  const waitingRef = useRef<string | null>(null);
  const pending = problem.messages.some((m) => m.status === "pending");
  /** 묻고 답한 것(대화)을 펼쳐 두었는가. 길어지면 접어 둘 수 있다 */
  const [logOpen, setLogOpen] = useState(true);
  /** 물은 수 (접는 단추에 적는다) */
  const asked = problem.messages.filter((m) => m.role === "user").length;

  const ask = useMutation({
    mutationFn: (question: string) => api.study.ask(problem.id, { text: question }),
    onSuccess: (next) => {
      qc.setQueryData(["study", "session", sessionId], next);
      const mine = next.problems.find((p) => p.id === problem.id);
      waitingRef.current = mine?.messages.findLast((m) => m.status === "pending")?.id ?? null;
      setText("");
      setError(null);
      // 접어 두었어도 새로 물으면 펼쳐, 물은 것과 답이 보이게 한다
      setLogOpen(true);
    },
    onError: (err) => setError(errorMessage(err)),
  });

  // 기다리던 답이 왔다 → 음성을 쓸 수 있으면 읽어 준다
  useEffect(() => {
    const id = waitingRef.current;
    if (!id) return;
    const answer = problem.messages.find((m) => m.id === id);
    if (!answer || answer.status === "pending") return;
    waitingRef.current = null;
    if (voice && answer.status === "done") void speak(answer.text);
  }, [problem.messages, voice]);

  const transcribe = useMutation({
    mutationFn: (recording: Blob) => api.voice.stt(recording),
    onSuccess: ({ text: heard }) => {
      if (!heard) {
        setError("말을 알아듣지 못했습니다. 다시 말해 주세요");
        return;
      }
      // 받아 적은 것을 칸에 넣어 보여 준다 (잘못 들었으면 고쳐서 보낸다)
      setText((t) => (t ? `${t} ${heard}` : heard).slice(0, STUDY_QUESTION_MAX));
      setError(null);
      inputRef.current?.focus();
    },
    onError: (err) => setError(errorMessage(err)),
  });
  const recorder = useRecorder((recording) => transcribe.mutate(recording));

  function submit(e: FormEvent) {
    e.preventDefault();
    const question = text.trim();
    if (!question || pending || ask.isPending) return;
    // 답이 오면 소리로 읽을 수 있게, 누른 지금 재생기를 열어 둔다
    if (voice) unlockSpeech();
    ask.mutate(question);
  }

  return (
    <div className="flex flex-col gap-4">
      <Separator />
      {problem.messages.length > 0 && (
        // 대화는 접었다 펼 수 있다 (shadcn 의 Collapsible. "사진 고르기"와 같은 모양의 단추로 여닫는다)
        <Collapsible open={logOpen} onOpenChange={setLogOpen} className="flex flex-col gap-4">
          <CollapsibleTrigger asChild>
            <Button variant="ghost" size="sm" className="group/log self-start">
              <ChevronDown className="transition-transform group-data-[state=open]/log:rotate-180" />
              묻고 답한 것 {asked}개{/* 접혀 있는 동안에도 답을 기다리는 중임을 알린다 */}
              {pending && !logOpen && <Spinner />}
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent className="flex flex-col gap-4">
            {problem.messages.map((m) =>
              m.role === "user" ? (
                <Message key={m.id} align="end">
                  <MessageContent>
                    <Bubble>
                      <BubbleContent>{m.text}</BubbleContent>
                    </Bubble>
                  </MessageContent>
                </Message>
              ) : (
                <Message key={m.id}>
                  <MessageContent>
                    <Bubble
                      variant={m.status === "failed" ? "destructive" : "muted"}
                      aria-busy={m.status === "pending"}
                    >
                      <BubbleContent>
                        {m.status === "pending" ? (
                          <Marker>
                            <MarkerIcon>
                              <Spinner />
                            </MarkerIcon>
                            <MarkerContent>
                              <span className="animate-pulse motion-reduce:animate-none">
                                답을 생각하는 중입니다
                              </span>
                            </MarkerContent>
                          </Marker>
                        ) : (
                          m.text
                        )}
                      </BubbleContent>
                    </Bubble>
                    {voice && m.status === "done" && (
                      <MessageFooter className="flex-wrap gap-2">
                        <ListenButton text={m.text} />
                      </MessageFooter>
                    )}
                  </MessageContent>
                </Message>
              ),
            )}
          </CollapsibleContent>
        </Collapsible>
      )}
      <form onSubmit={submit}>
        <Field>
          <InputGroup>
            <InputGroupInput
              ref={inputRef}
              aria-label={`${problem.label}번 문제에 대해 묻기`}
              placeholder="이 문제에 대해 물어보세요"
              maxLength={STUDY_QUESTION_MAX}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
            <InputGroupAddon align="inline-end">
              {voice && recorderSupported() && (
                <InputGroupButton
                  size="icon-xs"
                  variant={recorder.recording ? "destructive" : "ghost"}
                  aria-label={recorder.recording ? "녹음 멈추고 받아 적기" : "말로 묻기"}
                  aria-pressed={recorder.recording}
                  disabled={transcribe.isPending}
                  // 손가락으로 누르기 쉽게 누르는 자리만 넓힌다 (보이는 크기는 그대로)
                  className="relative after:absolute after:-inset-1"
                  onClick={() => {
                    if (recorder.recording) recorder.stop();
                    else {
                      // 읽어 주던 소리가 녹음에 섞이지 않게 멈춘다
                      stopSpeaking();
                      void recorder.start();
                    }
                  }}
                >
                  {transcribe.isPending ? <Spinner /> : recorder.recording ? <Square /> : <Mic />}
                </InputGroupButton>
              )}
              <InputGroupButton
                type="submit"
                size="icon-xs"
                variant="default"
                aria-label="질문 보내기"
                disabled={!text.trim() || pending || ask.isPending}
                className="relative after:absolute after:-inset-1"
              >
                {ask.isPending ? <Spinner /> : <ArrowUp />}
              </InputGroupButton>
            </InputGroupAddon>
          </InputGroup>
          {recorder.recording && (
            <FieldDescription role="status">
              듣고 있습니다. 다 말했으면 멈춤 단추를 누르세요.
            </FieldDescription>
          )}
          <FieldError>{error ?? recorder.error}</FieldError>
        </Field>
      </form>
    </div>
  );
}

/** 문제의 자리 둘레에 두는 여유 (사진의 폭·높이를 1000 으로 본 값). AI 가 어림한 자리라 글이 잘리지 않게 넉넉히 둔다 */
const BOX_MARGIN = 25;

/**
 * 문제의 사진: 그 문제가 있는 사진에서 문제가 있는 곳만 잘라, 카드의 폭에 꼭 맞게 보여 준다.
 * 자리를 모르는 문제(앞서 채점한 기록, AI 가 알려 주지 않은 문제)는 그 사진을 통째로 보여 준다.
 */
function ProblemPhoto({ sessionId, problem }: { sessionId: string; problem: StudyProblem }) {
  /** 사진의 본디 크기 (다 받아야 안다). 잘라 낸 곳의 가로세로 비를 여기서 얻는다 */
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const [failed, setFailed] = useState(false);
  const [left, top, right, bottom] = problem.box
    ? [
        Math.max(0, problem.box[0] - BOX_MARGIN),
        Math.max(0, problem.box[1] - BOX_MARGIN),
        Math.min(STUDY_BOX_MAX, problem.box[2] + BOX_MARGIN),
        Math.min(STUDY_BOX_MAX, problem.box[3] + BOX_MARGIN),
      ]
    : [0, 0, STUDY_BOX_MAX, STUDY_BOX_MAX];
  // 잘라 낸 곳이 사진에서 차지하는 비율
  const w = (right - left) / STUDY_BOX_MAX;
  const h = (bottom - top) / STUDY_BOX_MAX;
  if (failed)
    return (
      <Alert variant="destructive">
        <CircleAlert />
        <AlertDescription>사진을 불러오지 못했습니다.</AlertDescription>
      </Alert>
    );
  return (
    <figure className="flex flex-col gap-1.5">
      <div
        className="bg-muted relative w-full overflow-hidden rounded-lg border"
        // 사진을 받기 전에는 가로세로 비를 모르므로 어림한 비로 자리를 잡아 둔다
        style={{ aspectRatio: size ? `${w * size.width} / ${h * size.height}` : "3 / 2" }}
      >
        <img
          src={api.study.imageUrl(sessionId, problem.page - 1)}
          alt={`${problem.label}번 문제의 사진`}
          onLoad={(e) =>
            setSize({ width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight })
          }
          onError={() => setFailed(true)}
          // 틀(잘라 낸 곳)보다 크게 그리고 왼쪽 위로 당겨, 틀 안에 그 문제만 보이게 한다
          className={cn("absolute max-w-none", !size && "opacity-0")}
          style={{
            width: `${100 / w}%`,
            left: `${(-left / STUDY_BOX_MAX / w) * 100}%`,
            top: `${(-top / STUDY_BOX_MAX / h) * 100}%`,
          }}
        />
        {!size && <Spinner className="text-muted-foreground absolute inset-0 m-auto size-5" />}
      </div>
      {!problem.box && (
        <figcaption className="text-muted-foreground text-xs">
          이 문제의 자리를 알지 못해 사진을 통째로 보여 줍니다. 다시 채점하면 문제가 있는 곳만
          보입니다.
        </figcaption>
      )}
    </figure>
  );
}

/**
 * 문제 하나: 눌러서 답과 풀이를 펼친다. ReUI 의 accordion 예제 "In Frame"(c-accordion-7)의 구성이다
 * (이어 붙은 Frame 의 패널마다 아코디언이 하나씩 있어, 여러 문제를 함께 펼쳐 둘 수 있다)
 */
function ProblemCard({
  sessionId,
  problem,
  voice,
  voiceOff,
  many,
}: {
  sessionId: string;
  problem: StudyProblem;
  voice: boolean;
  /** 음성이 꺼져 있음을 확인했다 (아직 모를 때는 false) */
  voiceOff: boolean;
  /** 사진이 여러 장인가 (몇 번째 사진의 문제인지 적어 준다) */
  many: boolean;
}) {
  /** "문제 사진 보기"를 눌러 이 문제의 사진을 펼쳐 두었는가 */
  const [photo, setPhoto] = useState(false);
  // 맞은 문제는 접어 두고, 틀렸거나 확인이 필요한 문제는 펼쳐 둔다. 묻고 답한 것이 있으면 펼친다
  const [open, setOpen] = useState(problem.verdict !== "correct" || problem.messages.length > 0);
  /** 음성이 꺼져 있는데 스피커 단추를 눌렀다 → 안내를 보여 준다 */
  const [offNote, setOffNote] = useState(false);
  const listening = useListening(problem.explanation);
  // 풀이를 읽어 주는 단위(문장). 읽어 주는 쪽(speak)과 똑같이 나눠야 순번이 맞는다
  const sentences = useMemo(
    () => splitSentences(problem.explanation.trim().slice(0, TTS_TEXT_MAX)),
    [problem.explanation],
  );
  /** 지금 읽어 주는 문장. 이 문장이 말하는 곳을 문제와 답에서 표시한다 */
  const spoken = sentences[listening.part] ?? null;
  return (
    <FramePanel>
      <Accordion
        type="single"
        collapsible
        value={open ? problem.id : ""}
        onValueChange={(value) => setOpen(value !== "")}
        className="border-none"
      >
        <AccordionItem
          value={problem.id}
          className="border-none bg-transparent **:data-[slot=accordion-content]:p-0!"
        >
          <AccordionTrigger
            // 스피커 단추가 놓일 자리를 오른쪽에 비워 둔다
            className={cn(
              "px-1 py-1 font-semibold hover:no-underline",
              problem.explanation && "pe-12",
            )}
          >
            <div className="flex min-w-0 flex-1 flex-col gap-1.5">
              <div className="flex items-center gap-2">
                <span>{problem.label}번</span>
                <VerdictBadge verdict={problem.verdict} />
                {many && <Badge variant="outline">사진 {problem.page}</Badge>}
              </div>
              <span className={cn("leading-relaxed font-normal", !open && "line-clamp-2")}>
                <Related text={problem.question} spoken={spoken} />
              </span>
            </div>
          </AccordionTrigger>
          {/* h-auto: 펼친 뒤에 내용이 늘어도(묻고 답하기, 문제 사진) 잘리지 않게, 펼칠 때 잰 높이에 묶어 두지 않는다 */}
          <AccordionContent className="h-auto p-0 ps-1!">
            <div className="flex flex-col gap-3 pe-1 pt-3">
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
                <dt className="text-muted-foreground">내 답</dt>
                <dd
                  className={cn(
                    "min-w-0 break-words",
                    !problem.studentAnswer && "text-muted-foreground",
                  )}
                >
                  {problem.studentAnswer ? (
                    <Related text={problem.studentAnswer} spoken={spoken} />
                  ) : (
                    "적지 않음"
                  )}
                </dd>
                <dt className="text-muted-foreground">정답</dt>
                <dd className="min-w-0 font-medium break-words">
                  {problem.correctAnswer ? (
                    <Related text={problem.correctAnswer} spoken={spoken} />
                  ) : (
                    "—"
                  )}
                </dd>
              </dl>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="self-start"
                aria-expanded={photo}
                onClick={() => setPhoto((v) => !v)}
              >
                <ImageIcon />
                {photo ? "문제 사진 접기" : "문제 사진 보기"}
              </Button>
              {photo && <ProblemPhoto sessionId={sessionId} problem={problem} />}
              {problem.explanation && (
                <p className="text-sm leading-relaxed">
                  {/* 읽어 주는 문장을 따라가며 표시한다 */}
                  {sentences.map((s, i) => (
                    <Fragment key={i}>
                      {i > 0 && " "}
                      <span
                        className={cn(
                          i === listening.part && "bg-accent rounded-sm box-decoration-clone",
                        )}
                      >
                        {s}
                      </span>
                    </Fragment>
                  ))}
                </p>
              )}
              <Questions sessionId={sessionId} problem={problem} voice={voice} />
            </div>
          </AccordionContent>
        </AccordionItem>
      </Accordion>
      {/* 풀이를 읽어 주는 스피커 단추. 접혀 있어도 바로 들을 수 있게 제목 줄의 오른쪽에 둔다 */}
      {problem.explanation && (
        <SpeakerButton
          text={problem.explanation}
          label={`${problem.label}번 풀이`}
          off={voiceOff}
          onOff={() => setOffNote(true)}
          // 읽어 주는 풀이를 눈으로도 따라갈 수 있게 펼친다
          onStart={() => setOpen(true)}
          className="absolute end-(--frame-panel-px) top-(--frame-panel-py)"
        />
      )}
      {voiceOff && offNote ? (
        <div className="pt-3">
          <VoiceOffNote />
        </div>
      ) : (
        listening.error && (
          <Alert variant="destructive" className="mt-3">
            <CircleAlert />
            <AlertDescription>{listening.error}</AlertDescription>
          </Alert>
        )
      )}
    </FramePanel>
  );
}

type Filter = "all" | "review";

function Graded({
  session,
  voice,
  voiceOff,
}: {
  session: StudySession;
  voice: boolean;
  voiceOff: boolean;
}) {
  const [filter, setFilter] = useState<Filter>("all");
  const review = session.problems.filter((p) => p.verdict !== "correct");
  const shown = filter === "all" ? session.problems : review;

  if (session.problems.length === 0)
    return (
      <EmptyState
        title="문제를 찾지 못했습니다"
        description={
          session.comment ||
          "사진에서 문제를 찾지 못했습니다. 문제가 또렷하게 보이게 다시 찍어 주세요."
        }
      />
    );

  /** 문제들: 이어 붙은 Frame 하나에 문제마다 패널 하나 (ReUI 의 accordion 예제 "In Frame") */
  const list = (
    <Frame stacked spacing="sm">
      {shown.map((p) => (
        <ProblemCard
          key={p.id}
          sessionId={session.id}
          problem={p}
          voice={voice}
          voiceOff={voiceOff}
          many={session.imageCount > 1}
        />
      ))}
    </Frame>
  );

  return (
    <>
      <Panel as="section" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <p className="text-2xl font-semibold tracking-tight">
            {session.counts.correct}
            <span className="text-muted-foreground text-base font-normal">
              {" "}
              / {session.problems.length} 문제
            </span>
          </p>
          <CountLine counts={session.counts} />
        </div>
        {session.comment && (
          <div className="flex flex-col items-start gap-2">
            <p className="text-sm leading-relaxed">{session.comment}</p>
            {voice && <ListenButton text={session.comment} />}
          </div>
        )}
      </Panel>

      {review.length > 0 && review.length < session.problems.length ? (
        // 보여 줄 문제를 고른다: ReUI 의 tabs 예제 "Segmented Control"(c-tabs-9)
        <Tabs value={filter} onValueChange={(value) => setFilter(value as Filter)}>
          <TabsList className="w-full" aria-label="보여 줄 문제">
            <TabsTrigger value="all">모든 문제 {session.problems.length}</TabsTrigger>
            <TabsTrigger value="review">다시 볼 문제 {review.length}</TabsTrigger>
          </TabsList>
          <TabsContent value={filter}>{list}</TabsContent>
        </Tabs>
      ) : (
        list
      )}
      <p className="text-muted-foreground text-xs">
        AI 의 채점과 풀이는 틀릴 수 있습니다. 이상하면 "다시 채점"을 눌러 보거나 직접 확인하세요.
      </p>
    </>
  );
}

/**
 * 올린 사진들: 작게 나란히 보여 주고, 누르면 그 사진을 아래에 크게 보여 준다 (다시 누르면 접는다).
 * 문제 사진들 뒤에 지문 사진들을 잇는다. 크게 보는 사진의 번호(zoomed)는 그 순서대로 센다.
 * ReUI 의 attachment 예제 "Image Strip"(c-attachment-3)의 구성이다: 옆으로 미는 사진 카드의 띠,
 * 카드 전체가 누르는 자리이고 누른 카드가 눌린 표시가 된다. 사진의 채점 상태는 카드의 state 로 알린다
 */
function Photos({
  session,
  zoomed,
  onZoom,
}: {
  session: StudySession;
  /** 크게 보고 있는 사진 (0부터. 문제 사진들 다음에 지문 사진들). 없으면 null */
  zoomed: number | null;
  onZoom: (index: number | null) => void;
}) {
  const photos = [
    ...Array.from({ length: session.imageCount }, (_, i) => {
      const status = session.pages[i]?.status;
      return {
        src: api.study.imageUrl(session.id, i),
        name: `사진 ${i + 1}`,
        // 카드의 상태: 채점하는 중(processing), 차례를 기다리는 중(idle), 채점하지 못함(error)
        state:
          status === "grading"
            ? ("processing" as const)
            : status === "pending"
              ? ("idle" as const)
              : status === "failed"
                ? ("error" as const)
                : ("done" as const),
        // 사진의 채점 상태를 말로 (끝난 것은 말하지 않는다)
        note:
          status === "grading"
            ? "채점하는 중"
            : status === "pending"
              ? "차례를 기다리는 중"
              : status === "failed"
                ? "채점하지 못함"
                : "",
      };
    }),
    ...Array.from({ length: session.passageCount }, (_, i) => ({
      src: api.study.passageUrl(session.id, i),
      name: session.passageCount > 1 ? `지문 ${i + 1}` : "지문",
      state: "done" as const,
      note: "",
    })),
  ];
  const big = zoomed !== null ? photos[zoomed] : undefined;
  return (
    <div className="flex flex-col gap-2">
      <AttachmentGroup role="group" aria-label="올린 사진">
        {photos.map((photo, i) => (
          <Attachment
            key={photo.src}
            orientation="vertical"
            state={photo.state}
            className={cn(zoomed === i && "border-ring bg-muted")}
          >
            <AttachmentMedia variant="image">
              <img src={photo.src} alt={`올린 ${photo.name}`} loading="lazy" decoding="async" />
            </AttachmentMedia>
            <AttachmentContent>
              <AttachmentTitle>{photo.name}</AttachmentTitle>
              {photo.note && <AttachmentDescription>{photo.note}</AttachmentDescription>}
            </AttachmentContent>
            <AttachmentTrigger
              type="button"
              aria-label={
                (zoomed === i ? `${photo.name} 접기` : `${photo.name} 크게 보기`) +
                (photo.note ? ` (${photo.note})` : "")
              }
              aria-pressed={zoomed === i}
              onClick={() => onZoom(zoomed === i ? null : i)}
            />
          </Attachment>
        ))}
      </AttachmentGroup>
      <p className="text-muted-foreground text-xs" aria-live="polite">
        {big ? `${big.name}. 사진을 누르면 접습니다.` : "사진을 누르면 크게 봅니다."}
      </p>
      {big && (
        <button
          type="button"
          aria-label={`${big.name} 접기`}
          onClick={() => onZoom(null)}
          className="bg-muted overflow-hidden rounded-xl border"
        >
          <img
            src={big.src}
            alt={`올린 ${big.name} (크게)`}
            className="block w-full object-contain"
          />
        </button>
      )}
    </div>
  );
}

/** 채점한 문제집: 사진들, 점수, 문제별 풀이와 질문 */
export function StudySessionPage() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  /** 크게 보고 있는 사진 (0부터) */
  const [zoomed, setZoomed] = useState<number | null>(null);
  const [confirming, setConfirming] = useState(false);
  const q = useQuery({
    queryKey: ["study", "session", id],
    queryFn: () => api.study.session(id),
    retry: (count, err) => !(err instanceof ApiError && err.status === 404) && count < 2,
    // 채점이나 답이 끝나면 서버가 알려 주지만(실시간 연결), 연결이 끊겨 있을 때를 대비해 가끔 다시 묻는다
    refetchInterval: (query) => {
      const s = query.state.data;
      const waiting =
        s &&
        (s.status === "grading" ||
          s.problems.some((p) => p.messages.some((m) => m.status === "pending")));
      return waiting ? 4000 : false;
    },
  });
  // 음성을 쓸 수 있는지. 아직 모를 때(undefined)는 켜짐도 꺼짐도 아니다
  const voiceEnabled = useVoiceStatus().data
    ?.enabled;
  const voice = voiceEnabled === true;

  const regrade = useMutation({
    mutationFn: () => api.study.regrade(id),
    onSuccess: (next) => {
      stopSpeaking();
      qc.setQueryData(["study", "session", id], next);
      void qc.invalidateQueries({ queryKey: ["study", "sessions"] });
    },
  });
  const regradePage = useMutation({
    mutationFn: (page: number) => api.study.regradePage(id, page),
    onSuccess: (next) => {
      qc.setQueryData(["study", "session", id], next);
      void qc.invalidateQueries({ queryKey: ["study", "sessions"] });
    },
  });
  const remove = useMutation({
    mutationFn: () => api.study.remove(id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["study", "sessions"] });
      navigate("/study/grade", { replace: true });
    },
  });

  // 화면을 떠나면 읽어 주던 소리를 멈춘다
  useEffect(() => stopSpeaking, []);

  const session = q.data;
  /** 지금 채점하는 사진의 번호 (1부터) */
  const gradingPage = session
    ? Math.min(
        session.pages.findIndex((p) => p.status === "grading") + 1 || session.pagesDone + 1,
        session.imageCount,
      )
    : 0;
  const failedPages = (session?.pages ?? [])
    .map((p, i) => ({ ...p, page: i + 1 }))
    .filter((p) => p.status === "failed");
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        back={{ to: "/study/grade", label: "문제집 채점" }}
        title={session && (session.title || "문제집")}
        description={
          session && (
            <>
              {session.subject ? `${session.subject} · ` : ""}
              {studyTime(session.createdAt)}
            </>
          )
        }
        actions={
          session && (
            <>
              {session.status !== "grading" && (
                <TooltipProvider>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={regrade.isPending}
                        onClick={() => regrade.mutate()}
                      >
                        {regrade.isPending ? <Spinner /> : <RotateCw />}
                        다시 채점
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>
                      AI 에게 처음부터 다시 채점하게 합니다. 묻고 답한 것은 지워집니다
                    </TooltipContent>
                  </Tooltip>
                </TooltipProvider>
              )}
            </>
          )
        }
      />

      {q.isPending ? (
        <ListSkeleton />
      ) : q.isError || !session ? (
        <ErrorState message={errorMessage(q.error)} onRetry={() => void q.refetch()} />
      ) : (
        <>
          <Photos session={session} zoomed={zoomed} onZoom={setZoomed} />

          {session.status === "grading" &&
            (session.problems.length === 0 ? (
              // 아직 끝난 사진이 없다: ReUI 의 spinner 예제 "In Empty State"(c-spinner-5)
              <Empty role="status" className="border border-dashed">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <Spinner className="size-4" />
                  </EmptyMedia>
                  <EmptyTitle>
                    {session.imageCount > 1
                      ? `사진 ${gradingPage} / ${session.imageCount} 채점하는 중입니다`
                      : "채점하는 중입니다"}
                  </EmptyTitle>
                  <EmptyDescription>
                    {session.imageCount > 1
                      ? "한 장씩 차례로 채점합니다. 끝난 사진의 문제부터 여기에 나타납니다. 한 장에 1~2분 걸릴 수 있고, 이 화면을 떠나도 채점은 계속됩니다."
                      : "문제를 하나씩 풀어 보느라 1~2분 걸릴 수 있습니다. 이 화면을 떠나도 채점은 계속됩니다."}
                  </EmptyDescription>
                </EmptyHeader>
                {session.imageCount > 1 && (
                  <EmptyContent>
                    <Progress
                      aria-label="채점을 마친 사진"
                      value={(session.pagesDone / session.imageCount) * 100}
                    />
                  </EmptyContent>
                )}
              </Empty>
            ) : (
              // 끝난 사진이 있다: 그 문제들은 아래에 이미 보인다
              <Alert variant="info" role="status">
                <Spinner />
                <AlertTitle>
                  사진 {gradingPage} / {session.imageCount} 채점하는 중입니다
                </AlertTitle>
                <AlertDescription>
                  끝난 사진의 문제는 아래에서 바로 볼 수 있습니다.
                </AlertDescription>
              </Alert>
            ))}

          {session.status !== "failed" && failedPages.length > 0 && (
            <div role="group" aria-label="채점하지 못한 사진" className="flex flex-col gap-2">
              {failedPages.map((p) => (
                <Alert key={p.page} variant="destructive">
                  <CircleAlert />
                  <AlertTitle>사진 {p.page} · 채점하지 못했습니다</AlertTitle>
                  <AlertDescription>{p.error}</AlertDescription>
                  <AlertAction>
                    <Button
                      variant="outline"
                      size="xs"
                      disabled={session.status === "grading" || regradePage.isPending}
                      onClick={() => regradePage.mutate(p.page)}
                    >
                      {regradePage.isPending && regradePage.variables === p.page ? (
                        <Spinner />
                      ) : (
                        <RotateCw />
                      )}
                      이 사진 다시 채점
                    </Button>
                  </AlertAction>
                </Alert>
              ))}
            </div>
          )}

          {session.status === "grading" && session.problems.length === 0 ? null : session.status ===
            "failed" ? (
            <ErrorState title="채점하지 못했습니다" message={session.error}>
              <Button
                variant="outline"
                size="sm"
                disabled={regrade.isPending}
                onClick={() => regrade.mutate()}
              >
                {regrade.isPending ? <Spinner /> : <RotateCw />}
                다시 채점
              </Button>
            </ErrorState>
          ) : (
            <Graded session={session} voice={voice} voiceOff={voiceEnabled === false} />
          )}

          {(regrade.error ?? regradePage.error ?? remove.error) && (
            <Alert variant="destructive">
              <CircleAlert />
              <AlertDescription>
                {errorMessage(regrade.error ?? regradePage.error ?? remove.error)}
              </AlertDescription>
            </Alert>
          )}

          <Separator />
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="ghost"
              size="sm"
              className="text-muted-foreground"
              onClick={() => setConfirming(true)}
            >
              <Trash2 />이 기록 지우기
            </Button>
            {confirming && (
              <ConfirmDialog
                title="이 기록을 지울까요?"
                description="사진도 함께 지워지고, 되돌릴 수 없습니다."
                action="지우기"
                onConfirm={() => remove.mutateAsync()}
                onClose={() => setConfirming(false)}
              />
            )}
          </div>
        </>
      )}
    </div>
  );
}
