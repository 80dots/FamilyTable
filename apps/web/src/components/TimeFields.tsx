import { useId } from "react";
import { clockText, durationText, parseClock } from "@famtable/shared";
import { TimePicker, type TimePickerI18nOverrides } from "@/components/reui/time-picker";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";

/**
 * 시각을 고르는 칸. ReUI 의 Time Picker 를 쓴다 (브라우저마다 모양이 다른 시간 입력 대신).
 * 값은 "HH:mm" 꼴의 글자다 (24시간제. 비어 있으면 null).
 *  - TimeRangeFields: 시작과 끝이 이어진 두 칸. ReUI 의 예제 "Start & End"(c-time-picker-8)의 구성이다
 *  - TimeField: 이름표가 붙은 한 칸. ReUI 의 예제 "Popover"(c-time-picker-2)의 구성이다
 */

/** 고를 수 있는 분의 간격: 1분 (시간표의 "시간 단위"는 표를 나누는 기준일 뿐, 시각을 적는 단위가 아니다) */
export const TIME_STEP = 1;
/** 끝이 하루를 넘지 않게: 끝은 23:59 까지, 시작은 그보다 한 칸 앞까지 */
const LATEST_END = 23 * 60 + 59;
const LATEST_START = clockText(LATEST_END - TIME_STEP);

export const TIME_I18N: TimePickerI18nOverrides = {
  labels: {
    placeholder: "시각 고르기",
    hour: "시",
    minute: "분",
    now: "지금",
    clear: "지우기",
    confirm: "확인",
    panelLabel: "시각 고르기",
    openPicker: "시각 고르기 열기",
  },
};

const toMinutes = (value: string) => parseClock(value) ?? 0;

/**
 * 시작을 옮겼을 때의 끝: 같은 만큼 따라가 길이를 지킨다 (끝이 시작보다 이르면 시작의 다음 칸으로 민다).
 * 시작이나 끝이 비어 있으면 끝을 그대로 둔다
 */
export function shiftEnd(
  prevStart: string | null,
  nextStart: string | null,
  end: string | null,
): string | null {
  if (!nextStart || !end) return end;
  const shift = prevStart ? toMinutes(nextStart) - toMinutes(prevStart) : 0;
  const shifted = Math.max(toMinutes(end) + shift, toMinutes(nextStart) + TIME_STEP);
  return clockText(Math.min(shifted, LATEST_END));
}

/** 끝으로 고를 수 있는 가장 이른 시각: 시작의 다음 칸 */
export const earliestEnd = (start: string | null) =>
  start ? clockText(Math.min(toMinutes(start) + TIME_STEP, LATEST_END)) : undefined;

/** 시작 칸에 줄 속성 (시작의 한계) */
export const START_MAX = LATEST_START;

export function TimeRangeFields({
  start,
  end,
  onChange,
}: {
  start: string | null;
  end: string | null;
  onChange: (next: { start: string | null; end: string | null }) => void;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-3">
      <FieldGroup className="grid grid-cols-2">
        <Field>
          <FieldLabel id={`${id}-start-label`} htmlFor={`${id}-start`}>
            시작
          </FieldLabel>
          <TimePicker
            id={`${id}-start`}
            minuteStep={TIME_STEP}
            max={START_MAX}
            value={start}
            onValueChange={(next) => onChange({ start: next, end: shiftEnd(start, next, end) })}
            aria-labelledby={`${id}-start-label`}
            i18n={TIME_I18N}
          />
        </Field>
        <Field>
          <FieldLabel id={`${id}-end-label`} htmlFor={`${id}-end`}>
            끝
          </FieldLabel>
          {/* 시작을 따라가는 min 이 그보다 이른 시각을 모두 막는다: 길이가 0 이나 음수가 되지 않는다 */}
          <TimePicker
            id={`${id}-end`}
            minuteStep={TIME_STEP}
            min={earliestEnd(start)}
            value={end}
            onValueChange={(next) => onChange({ start, end: next })}
            aria-labelledby={`${id}-end-label`}
            i18n={TIME_I18N}
          />
        </Field>
      </FieldGroup>
      <p role="status" className="text-muted-foreground text-sm">
        {start && end && toMinutes(end) > toMinutes(start)
          ? `길이: ${durationText(toMinutes(end) - toMinutes(start))}`
          : "시작과 끝을 골라 주세요"}
      </p>
    </div>
  );
}

export function TimeField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string | null;
  onChange: (next: string | null) => void;
}) {
  const id = useId();
  return (
    <Field>
      <FieldLabel id={`${id}-label`} htmlFor={id}>
        {label}
      </FieldLabel>
      {/* 자식이 없으면 Time Picker 가 제 단추와 뜨는 창을 그린다 */}
      <TimePicker
        id={id}
        minuteStep={TIME_STEP}
        value={value}
        onValueChange={onChange}
        aria-labelledby={`${id}-label`}
        i18n={TIME_I18N}
      />
    </Field>
  );
}
