import { DateField } from "@/components/DayPicker";
import { TimeField } from "@/components/TimeFields";
import { ListSkeleton } from "@/components/States";
import { Panel } from "@/components/Panel";
import { useMemo, useState, type FormEvent, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Mic,
  Search,
  Sparkles,
  Square,
  Wand2,
} from "lucide-react";
import {
  clockText,
  durationText,
  parseClock,
  periodSlot,
  proposeTimetables,
  schoolPeriodRule,
  TIMETABLE_ADD_MAX,
  TIMETABLE_ASSIST_TEXT_MAX,
  TIMETABLE_DAY_NAMES,
  TIMETABLE_TITLE_MAX,
  timetableChoices,
  type NeisSchool,
  type NeisTimetable,
  type SchoolPeriodRule,
  type Timetable,
  type TimetableAssistResult,
  type TimetableProgram,
  type TimetableProposal,
} from "@famtable/shared";
import { api, errorMessage } from "@/lib/api";
import { todayString } from "@/lib/format";
import { recorderSupported, useRecorder } from "@/lib/recorder";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/reui/badge";
import {
  NumberField,
  NumberFieldDecrement,
  NumberFieldGroup,
  NumberFieldIncrement,
  NumberFieldInput,
  NumberFieldScrubArea,
} from "@/components/reui/number-field";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@/components/ui/item";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { TimetableGrid, type GridBlock } from "./LazyGrid";
import {
  ClashBadge,
  clashes,
  Failure,
  NeisOffAlert,
  Notice,
  slotsText,
  slotText,
  TIMETABLE_PATH,
  tablePath,
  timetableKeys,
  useTimetableCache,
} from "./parts";
import { useVoiceStatus } from "@/hooks/use-status";

/**
 * 시간표에 칸을 넣는 창들: 레퍼런스에서, 학교 시간표, 말로 넣기, 자동으로 짜기.
 * 목록은 테두리 있는 Item 의 묶음이다 (ReUI 의 item 예제 "File Rows", c-item-6 의 구성: 이름과 배지, 설명, 오른쪽의 단추).
 * 고르는 목록은 줄 전체가 이름표(label)이고 앞에 Checkbox 가 있다.
 */

/** 프로그램을 시간표에 넣을 칸들로 */
const programEntries = (p: TimetableProgram) =>
  p.slots.map((s) => ({ ...s, title: p.name, note: p.note }));

function Shell({
  title,
  description,
  wide,
  busy,
  onClose,
  children,
}: {
  title: string;
  description: string;
  wide?: boolean;
  busy?: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent
        className={cn("max-h-[calc(100dvh-2rem)] overflow-y-auto", wide && "sm:max-w-2xl")}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {children}
      </DialogContent>
    </Dialog>
  );
}

/** 시간표 화면으로 가는 작은 단추 (알림의 오른쪽에 둔다) */
const ToTimetables = () => (
  <Button asChild variant="outline" size="xs">
    <Link to={TIMETABLE_PATH}>시간표로 가기</Link>
  </Button>
);

/** 읽어 둔 레퍼런스들 */
function useRefs() {
  return useQuery({ queryKey: timetableKeys.refs, queryFn: api.timetableRefs.list });
}

// ---------------------------------------------------------------------------------------------
// 레퍼런스에서
// ---------------------------------------------------------------------------------------------

/** 레퍼런스의 프로그램을 골라 시간표에 넣는다 */
export function RefPickDialog({ table, onClose }: { table: Timetable; onClose: () => void }) {
  const { putTimetable } = useTimetableCache();
  const refs = useRefs();
  const ready = (refs.data ?? []).filter((r) => r.status === "ready" && r.programs.length > 0);
  const [chosen, setChosen] = useState<string | null>(null);
  const ref = ready.find((r) => r.id === chosen) ?? (ready.length === 1 ? ready[0] : undefined);
  const [added, setAdded] = useState<string[]>([]);
  const add = useMutation({
    mutationFn: (p: TimetableProgram) =>
      api.timetables.addEntries(table.id, {
        entries: programEntries(p),
        source: "reference",
        refId: ref!.id,
      }),
    onSuccess: (next, p) => {
      putTimetable(next);
      setAdded((list) => [...list, p.name]);
    },
  });

  return (
    <Shell
      title="레퍼런스에서 넣기"
      description="찍어 둔 안내문의 프로그램을 골라 넣습니다."
      onClose={onClose}
    >
      {refs.isPending ? (
        <ListSkeleton />
      ) : ready.length === 0 ? (
        <Notice action={<ToTimetables />}>
          아직 읽어 둔 레퍼런스가 없습니다. 시간표 화면에서 안내문을 찍어 프로그램 목록을 만들어
          두세요.
        </Notice>
      ) : !ref ? (
        <ItemGroup aria-label="레퍼런스" className="gap-2">
          {ready.map((r) => (
            <Item key={r.id} asChild variant="outline" className="hover:bg-muted cursor-pointer">
              <button type="button" className="text-left" onClick={() => setChosen(r.id)}>
                <ItemContent className="min-w-0">
                  <ItemTitle>
                    <span className="truncate">{r.title}</span>
                  </ItemTitle>
                  <ItemDescription>프로그램 {r.programs.length}개</ItemDescription>
                </ItemContent>
                <ItemActions>
                  <ChevronRight className="text-muted-foreground size-4" />
                </ItemActions>
              </button>
            </Item>
          ))}
        </ItemGroup>
      ) : (
        <div className="flex flex-col gap-3">
          <div className="flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate font-medium">{ref.title}</span>
            {ready.length > 1 && (
              <Button variant="ghost" size="sm" onClick={() => setChosen("")}>
                다른 레퍼런스
              </Button>
            )}
          </div>
          <ItemGroup aria-label="프로그램" className="gap-2">
            {ref.programs.map((p, i) => {
              const done = added.includes(p.name);
              return (
                <Item key={i} variant="outline">
                  <ItemContent className="min-w-0">
                    <ItemTitle className="w-full">
                      <span className="truncate">{p.name}</span>
                      {!done && clashes(p.slots, table.entries) && <ClashBadge />}
                    </ItemTitle>
                    <ItemDescription>{slotsText(p.slots)}</ItemDescription>
                    {p.note && <ItemDescription className="text-xs">{p.note}</ItemDescription>}
                  </ItemContent>
                  <ItemActions>
                    {done ? (
                      <Badge variant="success-light">
                        <Check />
                        넣음
                      </Badge>
                    ) : (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={add.isPending || p.slots.length === 0}
                        onClick={() => add.mutate(p)}
                      >
                        넣기
                      </Button>
                    )}
                  </ItemActions>
                </Item>
              );
            })}
          </ItemGroup>
          {add.error && <Failure>{errorMessage(add.error)}</Failure>}
          <Button onClick={onClose}>닫기</Button>
        </div>
      )}
    </Shell>
  );
}

// ---------------------------------------------------------------------------------------------
// 학교 시간표 (NEIS)
// ---------------------------------------------------------------------------------------------

const SCHOOL_KEY = "famtable.timetableSchool";
interface SavedSchool {
  school: NeisSchool;
  grade: string;
  classNm: string;
  rule: SchoolPeriodRule;
}
function readSchool(): SavedSchool | null {
  try {
    const saved = JSON.parse(localStorage.getItem(SCHOOL_KEY) ?? "null") as SavedSchool | null;
    return saved?.school?.code && saved.rule ? saved : null;
  } catch {
    return null;
  }
}

/**
 * 교시를 시각으로 바꾸는 규칙을 고치는 칸들. 평소에는 접어 두고 지금의 규칙을 한 줄로 보인다 (shadcn 의 Collapsible).
 * 분을 적는 칸은 ReUI 의 Number Field 다
 */
function RuleFields({
  rule,
  onChange,
}: {
  rule: SchoolPeriodRule;
  onChange: (r: SchoolPeriodRule) => void;
}) {
  const number = (key: keyof SchoolPeriodRule, label: string, min: number, max: number) => (
    <NumberField
      value={rule[key]}
      min={min}
      max={max}
      onValueChange={(next) => {
        if (next !== null) onChange({ ...rule, [key]: Math.round(next) });
      }}
    >
      <NumberFieldScrubArea label={label} />
      <NumberFieldGroup>
        <NumberFieldDecrement />
        <NumberFieldInput />
        <NumberFieldIncrement />
      </NumberFieldGroup>
    </NumberField>
  );
  return (
    <Collapsible className="flex flex-col gap-3">
      <div className="flex flex-col items-start gap-1">
        <CollapsibleTrigger asChild>
          <Button type="button" variant="ghost" size="sm" className="group/rule">
            <ChevronDown className="transition-transform group-data-[state=open]/rule:rotate-180" />
            교시 시간 맞추기
          </Button>
        </CollapsibleTrigger>
        <p className="text-muted-foreground text-xs">
          1교시 {clockText(rule.first)} · 수업 {rule.lesson}분 · 쉬는 시간 {rule.rest}분 ·{" "}
          {rule.lunchAfter}교시 뒤 점심 {rule.lunch}분
        </p>
      </div>
      <CollapsibleContent className="grid grid-cols-2 gap-3">
        <TimeField
          label="1교시 시작"
          value={clockText(rule.first)}
          onChange={(next) => {
            const v = next ? parseClock(next) : null;
            if (v !== null) onChange({ ...rule, first: v });
          }}
        />
        {number("lesson", "수업 (분)", 20, 120)}
        {number("rest", "쉬는 시간 (분)", 0, 60)}
        {number("lunch", "점심 (분)", 0, 120)}
        {number("lunchAfter", "점심은 몇 교시 뒤", 1, 10)}
      </CollapsibleContent>
    </Collapsible>
  );
}

/** 나이스(NEIS)에서 학교 시간표를 가져와 넣는다 */
export function SchoolDialog({ table, onClose }: { table: Timetable; onClose: () => void }) {
  const { putTimetable } = useTimetableCache();
  const status = useQuery({ queryKey: ["neis", "status"], queryFn: api.neis.status });
  const saved = useMemo(readSchool, []);
  const [name, setName] = useState("");
  const [school, setSchool] = useState<NeisSchool | null>(saved?.school ?? null);
  const [grade, setGrade] = useState(saved?.grade ?? "1");
  const [classNm, setClassNm] = useState(saved?.classNm ?? "1");
  const [date, setDate] = useState(todayString());
  const [rule, setRule] = useState<SchoolPeriodRule>(saved?.rule ?? schoolPeriodRule("초등학교"));
  const [week, setWeek] = useState<NeisTimetable | null>(null);

  const search = useMutation({ mutationFn: (q: string) => api.neis.schools(q) });
  const fetchWeek = useMutation({
    mutationFn: () =>
      api.neis.timetable({
        office: school!.office,
        code: school!.code,
        kind: school!.kind,
        grade,
        classNm,
        date,
      }),
    onSuccess: setWeek,
  });
  const entries = (week?.lessons ?? [])
    .slice(0, TIMETABLE_ADD_MAX)
    .map((l) => ({ day: l.day, ...periodSlot(rule, l.period), title: l.subject }));
  const had = table.entries.filter((e) => e.source === "school").length;
  const add = useMutation({
    mutationFn: () =>
      api.timetables.addEntries(table.id, { entries, source: "school", replaceSchool: true }),
    onSuccess: (next) => {
      try {
        localStorage.setItem(
          SCHOOL_KEY,
          JSON.stringify({ school: school!, grade, classNm, rule } satisfies SavedSchool),
        );
      } catch {
        /* 적어 두지 못해도 넣은 것은 그대로다 */
      }
      putTimetable(next);
      onClose();
    },
  });

  function pick(s: NeisSchool) {
    setSchool(s);
    setRule(schoolPeriodRule(s.kind));
    setWeek(null);
  }

  function submitSearch(e: FormEvent) {
    e.preventDefault();
    if (name.trim().length >= 2) search.mutate(name.trim());
  }

  return (
    <Shell
      title="학교 시간표 가져오기"
      description="나이스(NEIS) 교육정보 개방 포털에서 그 반의 한 주 시간표를 가져옵니다."
      busy={add.isPending}
      onClose={onClose}
    >
      {status.isPending ? (
        <ListSkeleton />
      ) : !status.data?.enabled ? (
        <NeisOffAlert />
      ) : !school ? (
        <div className="flex flex-col gap-3">
          <form onSubmit={submitSearch}>
            <Field>
              <FieldLabel htmlFor="tt-school">학교 이름</FieldLabel>
              <InputGroup>
                <InputGroupInput
                  id="tt-school"
                  autoComplete="off"
                  autoFocus
                  maxLength={30}
                  placeholder="두 글자 넘게"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
                <InputGroupAddon align="inline-end">
                  <InputGroupButton
                    type="submit"
                    variant="secondary"
                    disabled={search.isPending || name.trim().length < 2}
                  >
                    {search.isPending ? <Spinner /> : <Search />}
                    찾기
                  </InputGroupButton>
                </InputGroupAddon>
              </InputGroup>
            </Field>
          </form>
          {search.error && <Failure>{errorMessage(search.error)}</Failure>}
          {search.data &&
            (search.data.length === 0 ? (
              <Notice>그런 이름의 학교를 찾지 못했습니다.</Notice>
            ) : (
              <ItemGroup aria-label="찾은 학교" className="max-h-72 gap-2 overflow-y-auto">
                {search.data.map((s) => (
                  <Item
                    key={s.office + s.code}
                    asChild
                    variant="outline"
                    className="hover:bg-muted cursor-pointer"
                  >
                    <button type="button" className="text-left" onClick={() => pick(s)}>
                      <ItemContent className="min-w-0">
                        <ItemTitle>
                          <span className="truncate">{s.name}</span>
                        </ItemTitle>
                        <ItemDescription className="text-xs">{s.address || s.kind}</ItemDescription>
                      </ItemContent>
                    </button>
                  </Item>
                ))}
              </ItemGroup>
            ))}
        </div>
      ) : (
        <FieldGroup className="gap-4">
          <Item variant="muted">
            <ItemContent className="min-w-0">
              <ItemTitle>
                <span className="truncate">{school.name}</span>
              </ItemTitle>
              <ItemDescription className="line-clamp-1 text-xs">{school.address}</ItemDescription>
            </ItemContent>
            <ItemActions>
              <Button variant="outline" size="sm" onClick={() => setSchool(null)}>
                다른 학교
              </Button>
            </ItemActions>
          </Item>
          <div className="grid grid-cols-3 gap-3">
            <Field>
              <FieldLabel htmlFor="tt-grade">학년</FieldLabel>
              <Input
                id="tt-grade"
                inputMode="numeric"
                maxLength={2}
                value={grade}
                onChange={(e) => {
                  setGrade(e.target.value.replace(/\D/g, ""));
                  setWeek(null);
                }}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="tt-class">반</FieldLabel>
              <Input
                id="tt-class"
                maxLength={20}
                value={classNm}
                onChange={(e) => {
                  setClassNm(e.target.value.trim());
                  setWeek(null);
                }}
              />
            </Field>
            <Field className="col-span-3 sm:col-span-1">
              <FieldLabel htmlFor="tt-week">가져올 주</FieldLabel>
              <DateField
                id="tt-week"
                className="w-full"
                value={date || null}
                onChange={(day) => {
                  setDate(day);
                  setWeek(null);
                }}
              />
            </Field>
          </div>
          <RuleFields rule={rule} onChange={setRule} />
          {!week ? (
            <Button
              disabled={fetchWeek.isPending || !grade || !classNm || !date}
              onClick={() => fetchWeek.mutate()}
            >
              {fetchWeek.isPending && <Spinner />}
              시간표 가져오기
            </Button>
          ) : week.lessons.length === 0 ? (
            <Notice>
              {week.from} ~ {week.to} 주의 시간표가 없습니다. 학년과 반, 주(방학이 아닌 주)를 확인해
              주세요.
            </Notice>
          ) : (
            <>
              <Panel spacing="sm" className="flex flex-col gap-1 text-sm">
                <p className="text-muted-foreground text-xs">
                  {week.from} ~ {week.to}
                </p>
                {[0, 1, 2, 3, 4].map((day) => {
                  const lessons = week.lessons.filter((l) => l.day === day);
                  return (
                    <p key={day} className="flex gap-2">
                      <span className="text-muted-foreground shrink-0 font-medium">
                        {TIMETABLE_DAY_NAMES[day]}
                      </span>
                      <span className="min-w-0">
                        {lessons.length > 0
                          ? lessons.map((l) => l.subject).join(" · ")
                          : "수업 없음"}
                      </span>
                    </p>
                  );
                })}
              </Panel>
              <Button disabled={add.isPending} onClick={() => add.mutate()}>
                {add.isPending && <Spinner />}
                {entries.length}칸 넣기
              </Button>
              {had > 0 && (
                <FieldDescription className="text-xs">
                  앞서 가져온 학교 시간표 {had}칸은 지우고 새로 넣습니다.
                </FieldDescription>
              )}
            </>
          )}
          {(fetchWeek.error ?? add.error) && (
            <Failure>{errorMessage(fetchWeek.error ?? add.error)}</Failure>
          )}
        </FieldGroup>
      )}
    </Shell>
  );
}

// ---------------------------------------------------------------------------------------------
// 말로 넣기
// ---------------------------------------------------------------------------------------------

type Found = TimetableAssistResult["entries"][number];

/** 말하거나 적은 것에서 AI 가 칸들을 찾고, 고른 것을 넣는다 */
export function VoiceDialog({ table, onClose }: { table: Timetable; onClose: () => void }) {
  const { putTimetable } = useTimetableCache();
  const voice = useVoiceStatus();
  const [text, setText] = useState("");
  const [found, setFound] = useState<Found[] | null>(null);
  const [off, setOff] = useState<number[]>([]);
  const [problem, setProblem] = useState<string | null>(null);

  const assist = useMutation({
    mutationFn: (value: string) => api.timetables.assist(value),
    onSuccess: (res) => {
      setFound(res.entries);
      setOff([]);
    },
  });
  const transcribe = useMutation({
    mutationFn: (recording: Blob) => api.voice.stt(recording),
    onSuccess: ({ text: heard }) => {
      if (!heard) return setProblem("말을 알아듣지 못했습니다. 다시 말해 주세요");
      // 받아 적은 것을 칸에 보여 주고 (잘못 들었으면 고쳐서 다시 보낸다) 바로 정리한다
      const value = heard.slice(0, TIMETABLE_ASSIST_TEXT_MAX);
      setText(value);
      setProblem(null);
      assist.mutate(value);
    },
  });
  const recorder = useRecorder((recording) => transcribe.mutate(recording));
  const canSpeak = voice.data?.enabled === true && recorderSupported();
  const picked = (found ?? []).filter((_, i) => !off.includes(i));
  const add = useMutation({
    mutationFn: () =>
      api.timetables.addEntries(table.id, { entries: picked, source: "voice", separate: true }),
    onSuccess: (next) => {
      putTimetable(next);
      onClose();
    },
  });
  const working = assist.isPending || transcribe.isPending;
  const failure = recorder.error ?? problem ?? transcribe.error ?? assist.error ?? add.error;

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!text.trim() || working) return;
    setProblem(null);
    assist.mutate(text.trim());
  }

  return (
    <Shell
      title="말로 넣기"
      description="요일과 시각, 무엇을 하는지 말하거나 적으면 칸으로 정리합니다."
      busy={add.isPending}
      onClose={onClose}
    >
      <form onSubmit={submit}>
        <Field>
          <FieldLabel htmlFor="tt-say">넣을 것</FieldLabel>
          <Textarea
            id="tt-say"
            rows={3}
            maxLength={TIMETABLE_ASSIST_TEXT_MAX}
            placeholder="화요일 목요일 3시부터 한 시간 피아노, 금요일 5시 수영"
            className="resize-none"
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          {recorder.recording && (
            <FieldDescription role="status">
              듣고 있습니다. 다 말했으면 "말하기 끝"을 누르세요.
            </FieldDescription>
          )}
          <div className="flex gap-2">
            {canSpeak && (
              <Button
                type="button"
                variant={recorder.recording ? "default" : "outline"}
                disabled={working}
                onClick={() => (recorder.recording ? recorder.stop() : void recorder.start())}
              >
                {recorder.recording ? <Square /> : <Mic />}
                {recorder.recording ? "말하기 끝" : "말하기"}
              </Button>
            )}
            <Button type="submit" className="flex-1" disabled={working || !text.trim()}>
              {working ? <Spinner /> : <Sparkles />}
              {transcribe.isPending
                ? "받아 적는 중"
                : assist.isPending
                  ? "정리하는 중"
                  : "정리하기"}
            </Button>
          </div>
        </Field>
      </form>
      {failure && (
        <Failure>{typeof failure === "string" ? failure : errorMessage(failure)}</Failure>
      )}
      {found &&
        !working &&
        (found.length === 0 ? (
          <Notice>넣을 것을 찾지 못했습니다. 요일과 시각을 함께 말해 주세요.</Notice>
        ) : (
          <div className="flex flex-col gap-3">
            <ItemGroup aria-label="찾은 칸" className="gap-2">
              {found.map((e, i) => (
                <Item key={i} asChild variant="outline" className="cursor-pointer">
                  <label>
                    <Checkbox
                      aria-label={`${e.title} 넣기`}
                      checked={!off.includes(i)}
                      onCheckedChange={() =>
                        setOff((list) =>
                          list.includes(i) ? list.filter((x) => x !== i) : [...list, i],
                        )
                      }
                    />
                    <ItemContent className="min-w-0">
                      <ItemTitle className="w-full">
                        <span className="truncate">{e.title}</span>
                        {clashes([e], table.entries) && <ClashBadge />}
                      </ItemTitle>
                      <ItemDescription>
                        {slotText(e)}
                        {e.note && ` · ${e.note}`}
                      </ItemDescription>
                    </ItemContent>
                  </label>
                </Item>
              ))}
            </ItemGroup>
            <Button disabled={add.isPending || picked.length === 0} onClick={() => add.mutate()}>
              {add.isPending && <Spinner />}
              {picked.length}칸 넣기
            </Button>
          </div>
        ))}
    </Shell>
  );
}

// ---------------------------------------------------------------------------------------------
// 자동으로 짜기
// ---------------------------------------------------------------------------------------------

/** 레퍼런스들에서 다닐 것을 고르면, 겹치지 않게 반을 골라 시안들을 보여 준다 */
export function ProposeDialog({ table, onClose }: { table: Timetable; onClose: () => void }) {
  const navigate = useNavigate();
  const { putTimetable, refresh } = useTimetableCache();
  const refs = useRefs();
  const choices = useMemo(
    () => timetableChoices((refs.data ?? []).filter((r) => r.status === "ready")),
    [refs.data],
  );
  const [keys, setKeys] = useState<string[]>([]);
  const [proposals, setProposals] = useState<TimetableProposal[] | null>(null);

  const apply = useMutation({
    mutationFn: async ({ proposal, asNew }: { proposal: TimetableProposal; asNew: boolean }) => {
      let target = asNew
        ? await api.timetables.create({
            title: `${table.title} · ${proposal.label}`.slice(0, TIMETABLE_TITLE_MAX),
            copyFrom: table.id,
          })
        : table;
      // 프로그램마다 따로 넣는다 (프로그램이 한 묶음이 된다: 묶음째 지울 수 있다)
      for (const pick of proposal.picks)
        target = await api.timetables.addEntries(target.id, {
          entries: programEntries(pick.program),
          source: "auto",
          refId: pick.refId,
        });
      return { target, asNew };
    },
    onSuccess: ({ target, asNew }) => {
      putTimetable(target);
      onClose();
      if (asNew) navigate(tablePath(target.id));
    },
    // 넣다가 끊겼으면 들어간 데까지를 다시 받아 보여 준다
    onError: refresh,
  });

  function toggle(key: string) {
    setKeys((list) => (list.includes(key) ? list.filter((k) => k !== key) : [...list, key]));
    setProposals(null);
  }

  function propose() {
    setProposals(
      proposeTimetables(
        table.entries,
        choices.filter((c) => keys.includes(c.key)),
      ),
    );
  }

  return (
    <Shell
      title="자동으로 짜기"
      description="다닐 것을 고르면, 지금 시간표와 겹치지 않게 반을 하나씩 골라 시안을 만듭니다."
      wide
      busy={apply.isPending}
      onClose={onClose}
    >
      {refs.isPending ? (
        <ListSkeleton />
      ) : choices.length === 0 ? (
        <Notice action={<ToTimetables />}>
          시안을 짜려면 프로그램의 시간이 있는 레퍼런스가 있어야 합니다. 시간표 화면에서 안내문을
          찍어 두세요.
        </Notice>
      ) : (
        <div className="flex flex-col gap-4">
          <ItemGroup aria-label="다닐 것" className="max-h-64 gap-2 overflow-y-auto">
            {choices.map((c) => (
              <Item key={c.key} asChild variant="outline" className="cursor-pointer">
                <label>
                  <Checkbox
                    aria-label={`${c.label} 고르기`}
                    checked={keys.includes(c.key)}
                    onCheckedChange={() => toggle(c.key)}
                  />
                  <ItemContent className="min-w-0">
                    <ItemTitle>
                      <span className="truncate">{c.label}</span>
                    </ItemTitle>
                    <ItemDescription className="line-clamp-1 text-xs">
                      {c.refTitle} ·{" "}
                      {c.options.length > 1
                        ? `반 ${c.options.length}개 가운데 하나`
                        : slotsText(c.options[0]!.slots)}
                    </ItemDescription>
                  </ItemContent>
                </label>
              </Item>
            ))}
          </ItemGroup>
          <Button disabled={keys.length === 0 || apply.isPending} onClick={propose}>
            <Wand2 />
            시안 만들기
          </Button>
          {proposals &&
            (proposals.length === 0 ? (
              <Notice>시안을 만들지 못했습니다.</Notice>
            ) : (
              <ol className="flex flex-col gap-4">
                {proposals.map((p, i) => {
                  const blocks: GridBlock[] = [
                    ...table.entries,
                    ...p.picks.flatMap((pick, n) =>
                      pick.program.slots.map((s, k) => ({
                        ...s,
                        id: `new-${n}-${k}`,
                        title: pick.program.name,
                        fresh: true,
                      })),
                    ),
                  ];
                  return (
                    <li key={i}>
                      <Panel
                        spacing="sm"
                        title={`시안 ${i + 1} · ${p.label}`}
                        className="flex flex-col gap-3"
                      >
                        <div className="flex flex-wrap gap-1.5">
                          {p.overlaps > 0 && (
                            <Badge variant="destructive-light">겹치는 곳 {p.overlaps}곳</Badge>
                          )}
                          <Badge variant="outline">기다리는 시간 {durationText(p.idle)}</Badge>
                          <Badge variant="outline">가장 늦게 {clockText(p.latest)}</Badge>
                          <Badge variant="outline">주 {p.days}일</Badge>
                        </div>
                        <ul className="flex flex-col gap-1 text-sm">
                          {p.picks.map((pick) => (
                            <li key={pick.choiceKey} className="flex flex-wrap gap-x-2">
                              <span className="font-medium">{pick.program.name}</span>
                              <span className="text-muted-foreground">
                                {slotsText(pick.program.slots)}
                              </span>
                            </li>
                          ))}
                        </ul>
                        <TimetableGrid blocks={blocks} compact />
                        <div className="flex flex-wrap gap-2">
                          <Button
                            size="sm"
                            disabled={apply.isPending}
                            onClick={() => apply.mutate({ proposal: p, asNew: true })}
                          >
                            {apply.isPending &&
                              apply.variables.proposal === p &&
                              apply.variables.asNew && <Spinner />}
                            새 시간표로 만들기
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={apply.isPending}
                            onClick={() => apply.mutate({ proposal: p, asNew: false })}
                          >
                            이 시간표에 넣기
                          </Button>
                        </div>
                      </Panel>
                    </li>
                  );
                })}
              </ol>
            ))}
          {apply.error && <Failure>{errorMessage(apply.error)}</Failure>}
        </div>
      )}
    </Shell>
  );
}
