import { Panel } from "@/components/Panel";
import { useCallback, useMemo, useRef, useState, type CSSProperties, type MouseEvent } from "react";
import { ko } from "date-fns/locale";
import {
  clockText,
  durationText,
  TIMETABLE_DAY_NAMES,
  type TimetableIssues,
  type TimetableSlot,
  type TimetableSource,
} from "@famtable/shared";
import { cn } from "@/lib/utils";
import {
  EventCalendar,
  type EventCalendarRenderEventProps,
} from "@/components/reui/event-calendar/event-calendar";
import { EventCalendarContent } from "@/components/reui/event-calendar/event-calendar-content";
import { EventCalendarWeekView } from "@/components/reui/event-calendar/event-calendar-time-grid";
import type {
  CalendarEvent,
  EventCalendarOccurrence,
  EventCalendarProposedUpdate,
  EventCalendarSlotInfo,
} from "@/components/reui/event-calendar/event-calendar-types";
import { hueOf } from "./parts";

/**
 * 한 주의 시간표를 ReUI 의 Event Calendar(주간 시간 격자)로 그린다.
 *  - 시간표에는 날짜가 없다: 정해 둔 한 주(REF_MONDAY 부터)에 얹어 보이고, 머리에는 요일만 보인다 (달력의 머리줄은 쓰지 않는다)
 *  - 겹치는 칸들은 달력이 나란히 놓고, 여기서 빨간 테를 두른다. 길게 비는 시간은 요일 칸의 바탕에 점선 상자로 보인다
 *  - 칸을 누르면 고치는 창이 열리고(onSelect), 빈 곳을 누르면 그 시간에 새로 넣는 창이 열린다(onCreate).
 *    끌어서 옮기거나 위아래 끝을 끌어 길이를 바꿀 수 있다 (onMove 를 줬을 때)
 *  - 표는 정해 준 시간 단위(unit, 분)마다 줄을 그어 나눈다. 누르거나 끌 때도 그 단위에 붙는다.
 *    이 단위는 보이는 것을 나누는 기준일 뿐이다: 칸의 시각은 창에서 1분 단위로 적을 수 있다
 * 색은 이름에서 정한다 (같은 이름은 같은 색). 학교 수업은 과목이 많아 한 가지 옅은 색으로 둔다.
 */

export interface GridBlock extends TimetableSlot {
  id: string;
  title: string;
  note?: string;
  source?: TimetableSource;
  /** 시안에서 새로 들어갈 칸: 굵은 테로 도드라지게 보인다 */
  fresh?: boolean;
}

/** 시간표를 얹는 한 주의 월요일 (어느 주든 상관없다. 2024-01-01 은 월요일이다) */
const REF_MONDAY = new Date(2024, 0, 1);
const DAY_MS = 86_400_000;
/** 한 시간의 높이 (rem). 표를 잘게 나눌수록 한 줄이 읽히게 키운다: 한 줄은 ROW_REM_MIN 보다 낮아지지 않는다 */
const HOUR_REM = 3.25;
const HOUR_REM_COMPACT = 1.5;
const ROW_REM_MIN = 0.8;
/** 칸이 없을 때 보이는 시간 */
const DEFAULT_FROM = 9 * 60;
const DEFAULT_TO = 18 * 60;
/** 빈 곳을 눌러 넣을 때의 길이 */
const NEW_MINUTES = 60;

interface BlockData {
  clash: boolean;
  fresh: boolean;
}

/** 그 요일의 그 시각을 정해 둔 주의 날짜로 (24:00 은 다음 날 0시가 된다) */
const at = (day: number, minutes: number) => new Date(2024, 0, 1 + day, 0, minutes);

/** 그 날짜가 정해 둔 주의 몇 번째 요일인가 (월 = 0) */
const dayOf = (date: Date) =>
  Math.round(
    (new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime() -
      REF_MONDAY.getTime()) /
      DAY_MS,
  );

/** 달력의 시작과 끝을 시간표의 자리로. 한 주의 표 밖이거나 이틀에 걸치면 null */
function slotOf(start: Date, end: Date): TimetableSlot | null {
  const day = dayOf(start);
  const from = start.getHours() * 60 + start.getMinutes();
  // 끝이 다음 날 0시면 그날의 24:00 이다
  const to = from + Math.round((end.getTime() - start.getTime()) / 60_000);
  if (day < 0 || day > 6 || to <= from || to > 1440) return null;
  return { day, start: from, end: to };
}

export function TimetableGrid({
  blocks,
  issues,
  onSelect,
  onMove,
  onCreate,
  unit = 60,
  compact = false,
}: {
  blocks: GridBlock[];
  /** 겹치는 시간과 길게 비는 시간 (없으면 표시하지 않는다) */
  issues?: TimetableIssues;
  onSelect?: (block: GridBlock) => void;
  /** 칸을 끌어 옮기거나 길이를 바꿨다. 저장하지 못하면(거절되면) 칸이 제자리로 돌아간다 */
  onMove?: (id: string, slot: TimetableSlot) => Promise<unknown>;
  /** 빈 곳을 눌렀다: 그 요일의 그 시각부터 한 시간 */
  onCreate?: (slot: TimetableSlot) => void;
  /** 표를 나누는 시간 단위 (분, 5~60). 이 간격으로 줄을 긋고, 누르거나 끌 때 이 단위에 붙는다 */
  unit?: number;
  /** 작게 그린다 (시안을 미리 볼 때): 칸 안의 글을 줄이고 누르거나 끌 수 없다. 한 시간마다만 줄을 긋는다 */
  compact?: boolean;
}) {
  const editable = !compact && !!onMove;
  const step = compact ? 60 : unit;
  const hourRem = compact ? HOUR_REM_COMPACT : Math.max(HOUR_REM, (60 / step) * ROW_REM_MIN);
  /** 끌어 옮겨 저장하는 동안의 자리 (저장이 끝나면 서버가 준 것으로 바뀌고, 거절되면 제자리로 돌아간다) */
  const [moving, setMoving] = useState<Record<string, TimetableSlot>>({});
  const shown = useMemo(
    () => blocks.map((b) => (moving[b.id] ? { ...b, ...moving[b.id] } : b)),
    [blocks, moving],
  );

  const { hidden, from, to } = useMemo(() => {
    const last = Math.max(4, ...shown.map((b) => b.day));
    const starts = shown.map((b) => b.start);
    const ends = shown.map((b) => b.end);
    // 끌어 옮기거나 눌러 넣을 자리가 있게, 고칠 수 있는 표는 위아래로 한 시간씩 더 보인다
    const room = editable ? 60 : 0;
    return {
      // 월~금은 늘 보이고, 토·일은 칸이 있을 때만 (달력의 요일 번호: 일 = 0, 토 = 6)
      hidden: [...(last < 5 ? [6] : []), ...(last < 6 ? [0] : [])],
      from: Math.max(0, Math.floor(Math.min(DEFAULT_FROM, ...starts) / 60) * 60 - room),
      to: Math.min(1440, Math.ceil(Math.max(DEFAULT_TO, ...ends) / 60) * 60 + room),
    };
  }, [shown, editable]);

  const events = useMemo((): CalendarEvent<BlockData>[] => {
    const clashing = new Set(issues?.overlaps.flatMap((o) => [o.a, o.b]) ?? []);
    return shown.map((b) => ({
      id: b.id,
      title: b.title,
      start: at(b.day, b.start),
      end: at(b.day, b.end),
      // 달력이 이 색을 바탕에 옅게, 글자에 짙게 섞어 쓴다 (밝은 화면과 어두운 화면에서 모두 읽힌다)
      color:
        b.source === "school" ? "var(--muted-foreground)" : `oklch(0.66 0.17 ${hueOf(b.title)})`,
      data: { clash: clashing.has(b.id), fresh: b.fresh === true },
    }));
  }, [shown, issues]);

  // 달력에는 바뀌지 않는 함수를 준다 (그릴 때마다 새 함수를 주면 표를 다시 짠다)
  const latest = useRef({ blocks, onSelect, onMove, onCreate, step });
  latest.current = { blocks, onSelect, onMove, onCreate, step };

  const click = useCallback((occurrence: EventCalendarOccurrence<BlockData>) => {
    const block = latest.current.blocks.find((b) => b.id === occurrence.eventId);
    if (block) latest.current.onSelect?.(block);
  }, []);

  const moved = useCallback((update: EventCalendarProposedUpdate<BlockData>) => {
    const slot = slotOf(update.start, update.end);
    const move = latest.current.onMove;
    if (!slot || !move) return false;
    const id = update.event.id;
    const settle = () =>
      setMoving((m) => {
        const next = { ...m };
        delete next[id];
        return next;
      });
    setMoving((m) => ({ ...m, [id]: slot }));
    move(id, slot).then(settle, settle);
    return true;
  }, []);

  /** 빈 곳을 눌렀다: 누른 자리가 든 줄(시간 단위)의 시작부터 넣는다 */
  const create = useCallback((slot: EventCalendarSlotInfo, e: MouseEvent) => {
    if (slot.allDay) return;
    const day = dayOf(slot.date);
    // 달력은 가까운 줄로 반올림해 준다. 누른 줄의 시작이 되게, 누른 높이에서 다시 센다
    const column = e.currentTarget as HTMLElement;
    const rect = column.getBoundingClientRect();
    const first = Number(column.dataset.ecBoundsStart);
    const last = Number(column.dataset.ecBoundsEnd);
    const unitNow = latest.current.step;
    const start =
      rect.height > 0 && Number.isFinite(first) && Number.isFinite(last)
        ? Math.floor((first + ((e.clientY - rect.top) / rect.height) * (last - first)) / unitNow) *
          unitNow
        : slot.date.getHours() * 60 + slot.date.getMinutes();
    if (day < 0 || day > 6 || start < 0 || start >= 1440) return;
    latest.current.onCreate?.({ day, start, end: Math.min(1440, start + NEW_MINUTES) });
  }, []);

  /** 칸 안의 글: 이름, (길면) 시작하는 시각. 겹치는 칸과 시안의 새 칸에는 테를 두른다 */
  const chip = useCallback(
    ({ occurrence, segment }: EventCalendarRenderEventProps<BlockData>) => {
      const data = occurrence.event.data;
      const minutes = (segment.endMin ?? 0) - (segment.startMin ?? 0);
      return (
        <>
          {(data?.clash || data?.fresh) && (
            <span
              aria-hidden
              className={cn(
                "pointer-events-none absolute inset-0 rounded-[inherit] ring-2 ring-inset",
                data.clash ? "ring-destructive" : "ring-primary",
              )}
            />
          )}
          <span className={cn("block font-semibold break-all", compact && "text-2xs leading-none")}>
            {occurrence.event.title}
          </span>
          {!compact && minutes >= 50 && (
            <span className="block tabular-nums opacity-75">
              {clockText(segment.startMin ?? 0)}
            </span>
          )}
          {data?.clash && <span className="sr-only"> (겹침)</span>}
        </>
      );
    },
    [compact],
  );

  /**
   * 요일 칸의 바탕: 길게 비는 시간은 점선 상자로 보인다.
   * 한 시간보다 잘게 나눴을 때는 한 시간마다의 줄을 짙게 덧그린다 (단위마다의 줄은 옅게 둔다)
   */
  const gaps = issues?.gaps;
  const background = useCallback(
    ({
      day,
      boundsStartMin,
      boundsEndMin,
    }: {
      day: Date;
      boundsStartMin: number;
      boundsEndMin: number;
    }) => {
      const index = dayOf(day);
      const hours: number[] = [];
      if (step < 60)
        for (let h = Math.floor(boundsStartMin / 60) + 1; h * 60 < boundsEndMin; h++) hours.push(h);
      return (
        <>
          {hours.map((h) => (
            <div
              key={`h${h}`}
              className="border-border absolute inset-x-0 border-t"
              style={{ top: `calc(var(--ec-hour-height) * ${(h * 60 - boundsStartMin) / 60})` }}
            />
          ))}
          {(gaps ?? [])
            .filter((g) => g.day === index)
            .map((g) => (
              <div
                key={g.start}
                className="border-warning/50 bg-warning/10 text-warning-foreground dark:text-warning text-2xs absolute inset-x-0.5 flex items-start justify-center rounded-md border border-dashed p-1 text-center leading-tight"
                style={{
                  top: `calc(var(--ec-hour-height) * ${(g.start - boundsStartMin) / 60})`,
                  height: `calc(var(--ec-hour-height) * ${(g.end - g.start) / 60})`,
                }}
              >
                {!compact && `${durationText(g.end - g.start)} 빔`}
              </div>
            ))}
        </>
      );
    },
    [gaps, compact, step],
  );

  return (
    <Panel flush>
      <EventCalendar<BlockData>
        events={events}
        view="week"
        views={["week"]}
        date={REF_MONDAY}
        locale={ko}
        weekStartsOn={1}
        // 숨길 요일을 "주말"로 알려 주고 주말을 끈다 (칸이 없는 토·일만 숨는다)
        weekendDays={hidden}
        viewSettings={{ weekends: false, nowIndicator: false }}
        dayStartHour={from / 60}
        dayEndHour={to / 60}
        slotDuration={NEW_MINUTES}
        snapDuration={step}
        interval={step}
        // 표의 높이를 정해 두지 않고 화면과 함께 민다
        scrollMode="page"
        scrollbars="native"
        nowIndicator={false}
        enableShortcuts={false}
        compactEventMinutes={compact ? 24 * 60 : 30}
        interactions={{ drag: editable, resize: editable, selectSlot: false }}
        onEventClick={compact ? undefined : click}
        onEventUpdate={moved}
        onSlotClick={!compact && onCreate ? create : undefined}
        renderEvent={chip}
        renderDayColumnBackground={background}
        renderDayHeader={({ day }) => TIMETABLE_DAY_NAMES[dayOf(day)] ?? ""}
        renderTimeGutterSlot={({ hour, minute }) => {
          // 맨 위의 눈금은 적지 않는다 (요일의 머리와 겹친다)
          if (hour * 60 + minute <= from) return null;
          if (minute === 0)
            return compact ? (
              String(hour)
            ) : (
              <span className={cn(step < 60 && "text-foreground font-medium")}>{hour}시</span>
            );
          // 시간 사이의 줄에는 분만 작게 적는다 (5분 단위일 때는 10분마다)
          return step >= 10 || minute % 10 === 0 ? (
            <span className="text-[0.625rem]">{minute}</span>
          ) : (
            // 빈 글을 준다: null 을 주면 달력이 제 글("8:05 오전")을 적는다
            ""
          );
        }}
        classNames={{
          // 휴대폰에서 다섯 요일이 들어가게 시각의 칸을 좁힌다
          timeGrid: cn(
            "text-xs",
            compact
              ? "[--ec-gutter-width:1.5rem] [--ec-event-min-h:0.5rem] [--ec-event-gutter:0px]"
              : "[--ec-gutter-width:2.5rem] [--ec-event-gutter:0.25rem]",
          ),
          timeGridHeader: cn("text-center", compact && "text-2xs"),
          timeGutterLabel: compact ? "text-[0.625rem]/none" : "text-xs",
          timedChip: cn("px-1", compact && "px-0.5 py-0"),
          // 일정 위에 손가락을 대고 밀어도 화면이 밀린다 (2026-11-25, 사용자가 정함).
          // 달력 부품은 일정에 touch-action: none 을 걸어 두는데(touch-none), 시간표는 일정이 화면을 채워 밀 곳이 없었다.
          // 옮기려면 전처럼 0.25초 누르고 있다가 끈다: 그때부터는 화면이 밀리지 않는다 (event-calendar-dnd 의 touchDragLock).
          // 길게 눌렀을 때 글자를 고르거나 메뉴를 띄우지 않게 한다
          event: "touch-manipulation [-webkit-touch-callout:none]",
          // 단위마다의 줄은 옅게 (한 시간마다의 줄은 바탕에서 짙게 덧그린다)
          dayColumn:
            step < 60
              ? "[--ec-slot-line-color:color-mix(in_oklab,var(--color-border)_45%,transparent)]"
              : undefined,
        }}
        className={cn(
          !compact && onCreate && "[&_[data-slot=event-calendar-day-column]]:cursor-pointer",
        )}
      >
        <EventCalendarContent>
          <EventCalendarWeekView
            showAllDay={false}
            style={{ "--ec-hour-height": `${hourRem}rem` } as CSSProperties}
          />
        </EventCalendarContent>
      </EventCalendar>
    </Panel>
  );
}
