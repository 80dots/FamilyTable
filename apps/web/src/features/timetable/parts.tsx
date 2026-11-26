import { useCallback, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { CircleAlert, Info, TriangleAlert } from "lucide-react";
import {
  clockText,
  slotsOverlap,
  TIMETABLE_DAY_NAMES,
  type Timetable,
  type TimetableRef,
  type TimetableSlot,
} from "@famtable/shared";
import { useAuth } from "@/app/auth";
import { Alert, AlertAction, AlertDescription } from "@/components/reui/alert";
import { Badge } from "@/components/reui/badge";
import { Button } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

/** 시간표의 주소 (학습의 하위 메뉴) */
export const TIMETABLE_PATH = "/study/timetable";
export const tablePath = (id: string) => `${TIMETABLE_PATH}/${id}`;
export const refPath = (id: string) => `${TIMETABLE_PATH}/refs/${id}`;

/**
 * 표를 나누는 시간 단위 (분): 표에 이 간격으로 줄을 긋는다. 시각을 적는 단위가 아니라 보이는 것을 나누는 기준이다.
 * 5분씩, 5분에서 60분까지. 이 기기에 적어 둔다 (시간표마다가 아니라 기기마다 하나)
 */
export const UNIT_MIN = 5;
export const UNIT_MAX = 60;
export const UNIT_STEP = 5;
export const UNIT_DEFAULT = 10;
const UNIT_KEY = "famtable.timetableUnit";

const fitUnit = (value: number) =>
  Math.min(UNIT_MAX, Math.max(UNIT_MIN, Math.round(value / UNIT_STEP) * UNIT_STEP));

function readUnit(): number {
  try {
    const saved = Number(localStorage.getItem(UNIT_KEY));
    if (Number.isFinite(saved) && saved > 0) return fitUnit(saved);
  } catch {
    /* 읽지 못하면 기본값 */
  }
  return UNIT_DEFAULT;
}

/** 표를 나누는 시간 단위와, 그것을 바꾸는 함수 (5 의 배수로 맞추고 이 기기에 적어 둔다) */
export function useTimetableUnit(): [number, (value: number) => void] {
  const [unit, setUnit] = useState(readUnit);
  const change = useCallback((value: number) => {
    const next = fitUnit(value);
    setUnit(next);
    try {
      if (next === UNIT_DEFAULT) localStorage.removeItem(UNIT_KEY);
      else localStorage.setItem(UNIT_KEY, String(next));
    } catch {
      /* 적어 두지 못해도 이번에는 그 단위로 보인다 */
    }
  }, []);
  return [unit, change];
}

/** 시간표의 조회 열쇠 (서버가 timetable.changed 를 알리면 "timetable" 아래를 모두 새로 받는다) */
export const timetableKeys = {
  all: ["timetable"] as const,
  list: ["timetable", "list"] as const,
  detail: (id: string) => ["timetable", "detail", id] as const,
  refs: ["timetable", "refs"] as const,
  ref: (id: string) => ["timetable", "ref", id] as const,
};

/** 서버가 돌려준 시간표·레퍼런스를 캐시에 넣는다 (다시 묻지 않고 바로 보인다) */
export function useTimetableCache() {
  const qc = useQueryClient();
  const putTimetable = useCallback(
    (t: Timetable) => {
      qc.setQueryData(timetableKeys.detail(t.id), t);
      qc.setQueryData<Timetable[]>(timetableKeys.list, (list) =>
        list
          ? list.some((x) => x.id === t.id)
            ? list.map((x) => (x.id === t.id ? t : x))
            : [t, ...list]
          : list,
      );
    },
    [qc],
  );
  const putRef = useCallback(
    (r: TimetableRef) => {
      qc.setQueryData(timetableKeys.ref(r.id), r);
      qc.setQueryData<TimetableRef[]>(timetableKeys.refs, (list) =>
        list
          ? list.some((x) => x.id === r.id)
            ? list.map((x) => (x.id === r.id ? r : x))
            : [r, ...list]
          : list,
      );
    },
    [qc],
  );
  const refresh = useCallback(
    () => void qc.invalidateQueries({ queryKey: timetableKeys.all }),
    [qc],
  );
  return { putTimetable, putRef, refresh };
}

/** 시간들을 글로: 시각이 같은 요일끼리 묶는다 → "월·수 16:00~16:50, 금 17:00~17:50" */
export function slotsText(slots: readonly TimetableSlot[]): string {
  if (slots.length === 0) return "시간을 알 수 없음";
  const byTime = new Map<string, number[]>();
  for (const s of [...slots].sort((a, b) => a.day - b.day || a.start - b.start)) {
    const key = `${clockText(s.start)}~${clockText(s.end)}`;
    byTime.set(key, [...(byTime.get(key) ?? []), s.day]);
  }
  return [...byTime]
    .map(([time, days]) => `${days.map((d) => TIMETABLE_DAY_NAMES[d]).join("·")} ${time}`)
    .join(", ");
}

/** 한 시간을 글로: "월 16:00~16:50" */
export const slotText = (s: TimetableSlot) =>
  `${TIMETABLE_DAY_NAMES[s.day]} ${clockText(s.start)}~${clockText(s.end)}`;

/** 이 시간들 가운데 시간표의 칸과 겹치는 것이 있는가 */
export const clashes = (slots: readonly TimetableSlot[], entries: readonly TimetableSlot[]) =>
  slots.some((s) => entries.some((e) => slotsOverlap(s, e)));

/** 이름에서 색상(0~360)을 정한다: 같은 이름의 칸은 같은 색이 된다 */
export function hueOf(title: string): number {
  let h = 0;
  for (const ch of title.replace(/[\s0-9A-Za-z]+$/, "") || title)
    h = (h * 31 + ch.codePointAt(0)!) % 360;
  // 색상환에 고르게 퍼지게 큰 걸음으로 옮긴다
  return (h * 137) % 360;
}

/**
 * 요일을 고르는 단추 줄 (shadcn 의 ToggleGroup. ReUI 의 toggle-group 예제 c-toggle-group-1 의 구성).
 * 여럿을 고를 수 있다 (multiple 이 아니면 하나만: 고른 것을 다시 눌러도 풀리지 않는다)
 */
export function DayToggle({
  value,
  onChange,
  multiple = false,
}: {
  value: number[];
  onChange: (days: number[]) => void;
  multiple?: boolean;
}) {
  const items = TIMETABLE_DAY_NAMES.map((name, day) => (
    <ToggleGroupItem
      key={day}
      value={String(day)}
      aria-label={`${name}요일`}
      className="min-w-0 flex-1"
    >
      {name}
    </ToggleGroupItem>
  ));
  return multiple ? (
    <ToggleGroup
      type="multiple"
      variant="outline"
      spacing={1}
      aria-label="요일"
      className="w-full"
      value={value.map(String)}
      onValueChange={(next) => onChange(next.map(Number).sort((a, b) => a - b))}
    >
      {items}
    </ToggleGroup>
  ) : (
    <ToggleGroup
      type="single"
      variant="outline"
      spacing={1}
      aria-label="요일"
      className="w-full"
      value={value[0] === undefined ? "" : String(value[0])}
      onValueChange={(next) => next && onChange([Number(next)])}
    >
      {items}
    </ToggleGroup>
  );
}

/** "겹침" 표시 */
export function ClashBadge() {
  return <Badge variant="destructive-light">겹침</Badge>;
}

/** 하지 못한 까닭을 알린다 (ReUI 의 Alert) */
export function Failure({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <Alert variant="destructive" className={className}>
      <CircleAlert />
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  );
}

/** 알아 둘 것을 알린다. action 은 오른쪽에 둘 단추 (다른 화면으로 가는 링크 등) */
export function Notice({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <Alert>
      <Info />
      <AlertDescription>{children}</AlertDescription>
      {action && <AlertAction>{action}</AlertAction>}
    </Alert>
  );
}

/** 나이스(NEIS)의 인증키가 없어 가져오지 못할 때의 안내 */
export function NeisOffAlert() {
  const { user } = useAuth();
  const admin = user?.role === "admin";
  return (
    <Alert variant="warning">
      <TriangleAlert />
      <AlertDescription>
        NEIS 인증키가 아직 없습니다.
        {!admin && " 관리자가 설정 → 학교 시간표 (NEIS) 에서 넣을 수 있습니다."}
      </AlertDescription>
      {admin && (
        <AlertAction>
          <Button asChild variant="outline" size="xs">
            <Link to="/settings/neis">설정에서 넣기</Link>
          </Button>
        </AlertAction>
      )}
    </Alert>
  );
}
