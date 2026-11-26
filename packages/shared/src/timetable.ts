import { z } from "zod";

/**
 * 시간표: 자녀의 학교·학원 시간표를 만든다. 한 주(월~일)의 표이고, 여러 벌(판)을 만들어 견줄 수 있다.
 *  - 시간표(Timetable): 요일과 시각이 있는 칸(Entry)들의 모음
 *  - 레퍼런스(TimetableRef): 학원 안내문 같은 것을 찍은 사진과, AI 가 거기서 읽어 낸 프로그램들의 목록.
 *    프로그램을 골라 시간표에 넣는다. 두고두고 다시 쓴다
 *  - 학교 시간표: 나이스(NEIS) 교육정보 개방 포털에서 가져온다 (교시 → 시각은 학교마다 달라 화면에서 정한다)
 *
 * 여기에는 주고받는 꼴과, **겹치는 시간·길게 비는 시간을 찾는 규칙**, **레퍼런스들로 시안을 짜는 규칙**이 있다
 * (화면이 쓰고, 서버 테스트로 확인한다).
 */

/** 요일: 0 = 월 … 6 = 일 */
export const TIMETABLE_DAY_NAMES = ["월", "화", "수", "목", "금", "토", "일"] as const;
export const TIMETABLE_TITLE_MAX = 40;
export const TIMETABLE_NOTE_MAX = 100;
/** 가족이 만들 수 있는 시간표의 수 */
export const TIMETABLES_MAX = 50;
/** 시간표 하나의 칸의 수 */
export const TIMETABLE_ENTRIES_MAX = 200;
/** 한 번에 넣는 칸의 수 */
export const TIMETABLE_ADD_MAX = 60;
/** 같은 날의 앞뒤 칸 사이가 이만큼(분) 넘게 비면 "길게 비는 시간"으로 알린다 */
export const TIMETABLE_GAP_MINUTES = 120;
/** 레퍼런스 하나에 올리는 사진의 수 */
export const TIMETABLE_REF_PAGES_MAX = 5;
/** 레퍼런스 하나의 프로그램의 수, 프로그램 하나의 시간의 수 */
export const TIMETABLE_PROGRAMS_MAX = 80;
export const TIMETABLE_PROGRAM_SLOTS_MAX = 14;
export const TIMETABLE_ASSIST_TEXT_MAX = 500;

/** 한 주 안의 한 시간: 요일과, 자정부터 센 분 (start < end) */
export interface TimetableSlot {
  day: number;
  start: number;
  end: number;
}

/**
 * 칸이 어디서 왔는가.
 * manual: 손으로 / reference: 레퍼런스의 프로그램 / school: 학교 시간표(NEIS) / voice: 말로 / auto: 자동으로 짠 시안
 */
export const TIMETABLE_SOURCES = ["manual", "reference", "school", "voice", "auto"] as const;
export type TimetableSource = (typeof TIMETABLE_SOURCES)[number];

export interface TimetableEntry extends TimetableSlot {
  id: string;
  title: string;
  note: string;
  source: TimetableSource;
  /** 한 번에 함께 넣은 칸들의 묶음 (프로그램 하나, 학교 시간표 한 번). 묶음째 지울 수 있다 */
  group: string;
  /** 레퍼런스에서 왔으면 그 레퍼런스 */
  refId: string | null;
}

export interface Timetable {
  id: string;
  title: string;
  entries: TimetableEntry[];
  /** 만든 사람의 이름 */
  ownerName: string;
  createdAt: string;
  updatedAt: string;
}

const minute = z
  .number()
  .int()
  .min(0)
  .max(24 * 60);
const slotShape = { day: z.number().int().min(0).max(6), start: minute, end: minute };
const ordered = (s: { start: number; end: number }) => s.end > s.start;
const ORDER_MESSAGE = "끝나는 시각이 시작하는 시각보다 늦어야 합니다";

export const timetableSlotSchema = z.object(slotShape).refine(ordered, ORDER_MESSAGE);

export const timetableEntryInputSchema = z
  .object({
    ...slotShape,
    title: z.string().trim().min(1).max(TIMETABLE_TITLE_MAX),
    note: z.string().trim().max(TIMETABLE_NOTE_MAX).default(""),
  })
  .refine(ordered, ORDER_MESSAGE);
export type TimetableEntryInput = z.input<typeof timetableEntryInputSchema>;

export const createTimetableSchema = z.object({
  title: z.string().trim().min(1).max(TIMETABLE_TITLE_MAX),
  /** 이 시간표의 칸들을 베껴서 만든다 (다른 판을 만들 때) */
  copyFrom: z.string().max(64).optional(),
});
export type CreateTimetable = z.input<typeof createTimetableSchema>;

export const patchTimetableSchema = z.object({
  title: z.string().trim().min(1).max(TIMETABLE_TITLE_MAX),
});

export const addTimetableEntriesSchema = z.object({
  entries: z.array(timetableEntryInputSchema).min(1).max(TIMETABLE_ADD_MAX),
  source: z.enum(TIMETABLE_SOURCES).default("manual"),
  refId: z.string().max(64).nullable().default(null),
  /** 넣기 전에 앞서 가져온 학교 시간표의 칸들을 지운다 (학교 시간표를 다시 가져올 때) */
  replaceSchool: z.boolean().default(false),
  /** 칸마다 따로 묶는다 (말로 넣은 것처럼 서로 상관없는 칸들). 아니면 한 묶음 */
  separate: z.boolean().default(false),
});
export type AddTimetableEntries = z.input<typeof addTimetableEntriesSchema>;

// ---------------------------------------------------------------------------------------------
// 레퍼런스
// ---------------------------------------------------------------------------------------------

/** preparing: AI 가 사진을 읽는 중 / ready: 프로그램 목록이 있다 / failed: 읽지 못했다 */
export const TIMETABLE_REF_STATUSES = ["preparing", "ready", "failed"] as const;
export type TimetableRefStatus = (typeof TIMETABLE_REF_STATUSES)[number];

/** 사진에서 읽어 낸 프로그램 하나 (예: "축구A": 월·수 16:00~16:50) */
export interface TimetableProgram {
  name: string;
  /** 종목: 같은 것의 다른 반들을 묶는 이름 (예: "축구A", "축구B" → "축구"). 시안을 짤 때 종목마다 하나를 고른다 */
  group: string;
  /** 대상, 장소, 수강료 같은 덧붙은 말 */
  note: string;
  slots: TimetableSlot[];
}

export interface TimetableRef {
  id: string;
  title: string;
  status: TimetableRefStatus;
  error: string;
  /** 사진의 수 */
  pageCount: number;
  programs: TimetableProgram[];
  ownerName: string;
  createdAt: string;
  updatedAt: string;
}

export const createTimetableRefSchema = z.object({
  /** 안내문의 사진들 (base64) */
  images: z.array(z.string().min(100).max(6_000_000)).min(1).max(TIMETABLE_REF_PAGES_MAX),
});

export const timetableProgramSchema = z.object({
  name: z.string().trim().min(1).max(TIMETABLE_TITLE_MAX),
  group: z.string().trim().max(TIMETABLE_TITLE_MAX).default(""),
  note: z.string().trim().max(TIMETABLE_NOTE_MAX).default(""),
  slots: z.array(timetableSlotSchema).max(TIMETABLE_PROGRAM_SLOTS_MAX),
});

/** 레퍼런스를 고친다: 이름, 프로그램 목록 (AI 가 잘못 읽은 것을 바로잡는다) */
export const patchTimetableRefSchema = z.object({
  title: z.string().trim().min(1).max(TIMETABLE_TITLE_MAX).optional(),
  programs: z.array(timetableProgramSchema).max(TIMETABLE_PROGRAMS_MAX).optional(),
});
export type PatchTimetableRef = z.input<typeof patchTimetableRefSchema>;

// ---------------------------------------------------------------------------------------------
// 말로 넣기
// ---------------------------------------------------------------------------------------------

export const timetableAssistSchema = z.object({
  text: z.string().trim().min(1).max(TIMETABLE_ASSIST_TEXT_MAX),
});
/** 말(글)에서 찾은, 시간표에 넣을 칸들. 넣을지는 화면에서 정한다 */
export interface TimetableAssistResult {
  entries: { day: number; start: number; end: number; title: string; note: string }[];
}

// ---------------------------------------------------------------------------------------------
// 학교 시간표 (NEIS)
// ---------------------------------------------------------------------------------------------

/** 관리자 화면에 보여 주는 NEIS 설정. 인증키는 내주지 않고 있는지만 알린다 */
export interface NeisSettingsView {
  apiKeySet: boolean;
}
export const neisSettingsPatchSchema = z.object({ apiKey: z.string().max(200) });
export type NeisSettingsPatch = z.infer<typeof neisSettingsPatchSchema>;
export interface NeisTestResult {
  ok: boolean;
  message: string;
}

export interface NeisSchool {
  /** 시도교육청 코드 */
  office: string;
  /** 학교 코드 */
  code: string;
  name: string;
  /** 초등학교, 중학교, 고등학교, 특수학교 … */
  kind: string;
  address: string;
}

/** 한 주의 수업 하나: 요일(0 = 월), 교시(1부터), 과목 */
export interface NeisLesson {
  day: number;
  period: number;
  subject: string;
}

export interface NeisTimetable {
  /** 가져온 주의 월요일과 금요일 (YYYY-MM-DD) */
  from: string;
  to: string;
  lessons: NeisLesson[];
}

/** 시도교육청 (나이스의 코드). 학원은 교육청마다 따로 등록되어 있어, 찾을 때 고른다 */
export const NEIS_OFFICES = [
  { code: "B10", name: "서울" },
  { code: "C10", name: "부산" },
  { code: "D10", name: "대구" },
  { code: "E10", name: "인천" },
  { code: "F10", name: "광주" },
  { code: "G10", name: "대전" },
  { code: "H10", name: "울산" },
  { code: "I10", name: "세종" },
  { code: "J10", name: "경기" },
  { code: "K10", name: "강원" },
  { code: "M10", name: "충북" },
  { code: "N10", name: "충남" },
  { code: "P10", name: "전북" },
  { code: "Q10", name: "전남" },
  { code: "R10", name: "경북" },
  { code: "S10", name: "경남" },
  { code: "T10", name: "제주" },
] as const;

/** 학원이 공개한 수강료 한 가지: 과정의 이름과 한 사람의 수강료(원) */
export interface NeisAcademyFee {
  name: string;
  fee: number;
}

/** 나이스에 등록된 학원이나 교습소 (문을 연 곳만). 수업하는 요일과 시각은 나이스에 없다 */
export interface NeisAcademy {
  /** 시도교육청 코드 */
  office: string;
  /** 학원 지정 번호 */
  id: string;
  name: string;
  /** "학원" 또는 "교습소" */
  kind: string;
  /** 행정구역: "강남구" */
  zone: string;
  /** 분야: "입시.검정 및 보습", "예능(대)" … */
  realm: string;
  /** 교습 과정: "수학", "피아노, 바이올린" … */
  courses: string;
  address: string;
  /** 전화번호. 등록하지 않았으면 빈 글 */
  phone: string;
  /** 공개한 수강료 (공개하지 않았으면 빈 목록) */
  fees: NeisAcademyFee[];
}

/** 교시를 시각으로 바꾸는 규칙 (학교마다 달라 화면에서 고친다). 모두 분 */
export interface SchoolPeriodRule {
  /** 1교시가 시작하는 시각 */
  first: number;
  /** 수업 한 시간의 길이 */
  lesson: number;
  /** 쉬는 시간 */
  rest: number;
  /** 몇 교시 뒤가 점심인가 */
  lunchAfter: number;
  /** 점심시간의 길이 */
  lunch: number;
}

/** 학교 종류에 흔한 규칙: 초등 40분, 중학교 45분, 고등학교 50분 수업. 9시 시작, 쉬는 시간 10분, 4교시 뒤 점심 */
export function schoolPeriodRule(kind: string): SchoolPeriodRule {
  const lesson = kind.includes("초등") ? 40 : kind.includes("중학") ? 45 : 50;
  return { first: 9 * 60, lesson, rest: 10, lunchAfter: 4, lunch: lesson === 40 ? 50 : 60 };
}

/** period 교시(1부터)의 시작과 끝 */
export function periodSlot(rule: SchoolPeriodRule, period: number): { start: number; end: number } {
  const before = period - 1;
  const start =
    rule.first +
    before * (rule.lesson + rule.rest) +
    (period > rule.lunchAfter ? rule.lunch - rule.rest : 0);
  return { start, end: start + rule.lesson };
}

// ---------------------------------------------------------------------------------------------
// 시각을 글로
// ---------------------------------------------------------------------------------------------

/** 분 → "16:30" */
export function clockText(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/** "16:30", "4:30", "1630" → 분. 읽지 못하면 null */
export function parseClock(text: string): number | null {
  const m = /^\s*(\d{1,2})\s*[:시.]?\s*(\d{2})?\s*분?\s*$/.exec(text);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2] ?? 0);
  if (h > 24 || min > 59 || (h === 24 && min > 0)) return null;
  return h * 60 + min;
}

/** 분 → "1시간 30분" */
export function durationText(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return [h ? `${h}시간` : "", m || !h ? `${m}분` : ""].filter(Boolean).join(" ");
}

// ---------------------------------------------------------------------------------------------
// 겹치는 시간, 길게 비는 시간
// ---------------------------------------------------------------------------------------------

export const slotsOverlap = (a: TimetableSlot, b: TimetableSlot) =>
  a.day === b.day && a.start < b.end && b.start < a.end;

export interface TimetableOverlap extends TimetableSlot {
  /** 겹친 두 칸의 id */
  a: string;
  b: string;
}

export interface TimetableIssues {
  /** 겹치는 시간: 같은 날에 시간이 겹치는 두 칸마다 하나 */
  overlaps: TimetableOverlap[];
  /** 길게 비는 시간: 같은 날의 앞 칸이 끝나고 다음 칸이 시작하기까지가 gapMinutes 넘게 빈 곳 */
  gaps: TimetableSlot[];
}

/** 시간표의 문제들을 찾는다. 요일 순, 시각 순으로 준다 */
export function timetableIssues(
  entries: readonly (TimetableSlot & { id: string })[],
  gapMinutes = TIMETABLE_GAP_MINUTES,
): TimetableIssues {
  const overlaps: TimetableOverlap[] = [];
  const gaps: TimetableSlot[] = [];
  for (let day = 0; day < 7; day++) {
    const list = entries
      .filter((e) => e.day === day)
      .sort((x, y) => x.start - y.start || x.end - y.end);
    for (let i = 0; i < list.length; i++)
      for (let j = i + 1; j < list.length && list[j]!.start < list[i]!.end; j++)
        overlaps.push({
          day,
          start: list[j]!.start,
          end: Math.min(list[i]!.end, list[j]!.end),
          a: list[i]!.id,
          b: list[j]!.id,
        });
    // 지금까지의 칸들이 끝나는 가장 늦은 시각에서 다음 칸까지
    let busyUntil = -1;
    for (const e of list) {
      if (busyUntil >= 0 && e.start - busyUntil >= gapMinutes)
        gaps.push({ day, start: busyUntil, end: e.start });
      busyUntil = Math.max(busyUntil, e.end);
    }
  }
  return { overlaps, gaps };
}

// ---------------------------------------------------------------------------------------------
// 레퍼런스들로 시안 짜기
// ---------------------------------------------------------------------------------------------

/** 고를 것 하나: 한 레퍼런스의 한 종목. 그 종목의 프로그램(반)들 가운데 하나를 고른다 */
export interface TimetableChoice {
  /** 레퍼런스 id 와 종목 이름으로 만든 이름표 */
  key: string;
  refId: string;
  refTitle: string;
  /** 종목 이름 (프로그램에 종목이 없으면 프로그램의 이름) */
  label: string;
  options: TimetableProgram[];
}

/** 레퍼런스들의 프로그램을 종목별로 묶는다 (시간이 없는 프로그램은 뺀다) */
export function timetableChoices(
  refs: readonly Pick<TimetableRef, "id" | "title" | "programs">[],
): TimetableChoice[] {
  const out: TimetableChoice[] = [];
  for (const ref of refs) {
    const byLabel = new Map<string, TimetableChoice>();
    for (const program of ref.programs) {
      if (program.slots.length === 0) continue;
      const label = program.group || program.name;
      let choice = byLabel.get(label);
      if (!choice) {
        choice = {
          key: `${ref.id}\u0000${label}`,
          refId: ref.id,
          refTitle: ref.title,
          label,
          options: [],
        };
        byLabel.set(label, choice);
        out.push(choice);
      }
      choice.options.push(program);
    }
  }
  return out;
}

export interface TimetablePick {
  choiceKey: string;
  refId: string;
  program: TimetableProgram;
}

/** 시안 하나: 고를 것마다 고른 프로그램과, 그렇게 짰을 때의 모습 */
export interface TimetableProposal {
  /** 이 시안의 좋은 점 (예: "기다리는 시간이 적은 안") */
  label: string;
  picks: TimetablePick[];
  /** 겹치는 곳의 수 (겹치지 않게 짤 수 없을 때만 0 보다 크다) */
  overlaps: number;
  /** 고른 프로그램을 기다리는 시간의 합 (분): 그날의 앞 칸이 끝나고 고른 프로그램이 시작하기까지 */
  idle: number;
  /** 가장 늦게 끝나는 시각 (분) */
  latest: number;
  /** 고른 프로그램이 들어가는 요일의 수 */
  days: number;
  /** 고른 프로그램이 가장 몰린 날의 시간 (분) */
  busiest: number;
}

/** 살펴보는 짝의 수의 한계 (종목과 반이 아주 많을 때 오래 걸리지 않게) */
const PROPOSE_VISITS_MAX = 200_000;
const PROPOSE_KEEP_MAX = 3000;

interface Combo {
  picks: TimetableProgram[];
  overlaps: number;
}

const overlapCount = (slots: readonly TimetableSlot[], added: readonly TimetableSlot[]) => {
  let n = 0;
  for (const a of added) for (const s of slots) if (slotsOverlap(a, s)) n++;
  return n;
};

function measure(
  fixed: readonly TimetableSlot[],
  picked: readonly TimetableSlot[],
): Pick<TimetableProposal, "idle" | "latest" | "days" | "busiest"> {
  let idle = 0;
  let latest = 0;
  let days = 0;
  let busiest = 0;
  for (let day = 0; day < 7; day++) {
    const mine = picked.filter((s) => s.day === day);
    if (mine.length > 0) days++;
    busiest = Math.max(
      busiest,
      mine.reduce((sum, s) => sum + (s.end - s.start), 0),
    );
    const all = [
      ...fixed.filter((s) => s.day === day).map((s) => ({ s, picked: false })),
      ...mine.map((s) => ({ s, picked: true })),
    ].sort((x, y) => x.s.start - y.s.start);
    let busyUntil = -1;
    for (const { s, picked: isPicked } of all) {
      // 이미 있는 칸들 사이의 틈(쉬는 시간, 점심)은 어느 시안에서나 같으므로 세지 않는다
      if (isPicked && busyUntil >= 0 && s.start > busyUntil) idle += s.start - busyUntil;
      busyUntil = Math.max(busyUntil, s.end);
    }
    // 가장 늦게 끝나는 시각은 고른 프로그램이 있는 날만 본다 (이미 있는 칸은 어느 시안에서나 같다)
    if (mine.length > 0) latest = Math.max(latest, busyUntil);
  }
  return { idle, latest, days, busiest };
}

/**
 * 고를 것마다 프로그램을 하나씩 골라 시안들을 짠다. fixed 는 시간표에 이미 있는 칸들이다 (그것과도 겹치지 않게 한다).
 * 겹치지 않는 짝이 있으면 그 가운데에서, 없으면 가장 덜 겹치는 짝 가운데에서, 좋은 점이 서로 다른 시안을 max 개까지 준다:
 * 기다리는 시간이 적은 안 / 일찍 끝나는 안 / 요일에 고르게 나눈 안 / 쉬는 날이 많은 안
 */
export function proposeTimetables(
  fixed: readonly TimetableSlot[],
  choices: readonly TimetableChoice[],
  max = 4,
): TimetableProposal[] {
  const list = choices
    .filter((c) => c.options.length > 0)
    // 고를 것이 적은 것부터 정하면 겹치는 가지를 일찍 쳐 낸다
    .map((c, index) => ({ c, index }))
    .sort((x, y) => x.c.options.length - y.c.options.length || x.index - y.index);
  if (list.length === 0) return [];

  let visits = 0;
  /** limit 까지 겹치는 짝들을 모은다 */
  const search = (limit: number): Combo[] => {
    const found: Combo[] = [];
    const picks: TimetableProgram[] = [];
    const slots: TimetableSlot[] = [...fixed];
    const walk = (i: number, overlaps: number) => {
      if (found.length >= PROPOSE_KEEP_MAX || visits++ > PROPOSE_VISITS_MAX) return;
      if (i === list.length) {
        found.push({ picks: [...picks], overlaps });
        return;
      }
      for (const option of list[i]!.c.options) {
        const next = overlaps + overlapCount(slots, option.slots);
        if (next > limit) continue;
        picks.push(option);
        slots.push(...option.slots);
        walk(i + 1, next);
        slots.length -= option.slots.length;
        picks.pop();
      }
    };
    walk(0, 0);
    return found;
  };

  // 겹치지 않는 짝을 먼저 찾고, 없으면 겹침을 하나씩 더 봐준다
  let combos: Combo[] = [];
  for (let limit = 0; limit <= 12 && combos.length === 0; limit++) {
    visits = 0;
    combos = search(limit);
  }
  if (combos.length === 0) return [];
  const least = Math.min(...combos.map((c) => c.overlaps));

  const scored = combos
    .filter((c) => c.overlaps === least)
    .map((c) => {
      const picks: TimetablePick[] = c.picks.map((program, i) => ({
        choiceKey: list[i]!.c.key,
        refId: list[i]!.c.refId,
        program,
      }));
      // 화면에는 고를 것을 준 순서대로 보인다
      const inOrder = list
        .map((x, i) => ({ index: x.index, pick: picks[i]! }))
        .sort((x, y) => x.index - y.index)
        .map((x) => x.pick);
      return {
        picks: inOrder,
        overlaps: c.overlaps,
        ...measure(
          fixed,
          c.picks.flatMap((p) => p.slots),
        ),
      };
    });

  type Scored = (typeof scored)[number];
  const criteria: { label: string; order: (p: Scored) => number[] }[] = [
    { label: "기다리는 시간이 적은 안", order: (p) => [p.idle, p.latest, p.days] },
    { label: "일찍 끝나는 안", order: (p) => [p.latest, p.idle, p.days] },
    { label: "요일에 고르게 나눈 안", order: (p) => [p.busiest, -p.days, p.idle] },
    { label: "쉬는 날이 많은 안", order: (p) => [p.days, p.idle, p.latest] },
  ];
  const compare = (a: number[], b: number[]) => {
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
    return 0;
  };
  const out: TimetableProposal[] = [];
  const used = new Set<Scored>();
  // 좋은 점마다 가장 나은 것을 하나씩 (이미 고른 시안이면 그다음으로 나은 것), 모자라면 한 바퀴 더 돈다
  for (let round = 0; out.length < max && used.size < scored.length && round < max; round++)
    for (const { label, order } of criteria) {
      if (out.length >= max) break;
      const best = scored
        .filter((p) => !used.has(p))
        .sort((x, y) => compare(order(x), order(y)))[0];
      if (!best) break;
      used.add(best);
      out.push({ label: scored.length === 1 ? "가능한 안" : label, ...best });
    }
  return out;
}
