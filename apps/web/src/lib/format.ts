/** 금액·날짜 표기와 "2026-11" 같은 달 글자 다루기. 날짜는 모두 이 기기의 시간대로 본다 */

export function won(amount: number): string {
  return `${amount.toLocaleString("ko-KR")}원`;
}

/** 두 자리로: 7 → "07" */
export const pad = (n: number) => String(n).padStart(2, "0");

/** 그 시각이 이 기기의 시간으로 며칠인가: "2026-11-18" */
export function dayString(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** 오늘 "2026-11-18" */
export function todayString(): string {
  return dayString(new Date());
}

/** "2026-11-25" → "26.11.25" (좁은 칸) */
export function shortDay(date: string): string {
  return `${date.slice(2, 4)}.${Number(date.slice(5, 7))}.${Number(date.slice(8, 10))}`;
}

/** "2026-11-25" (또는 그날의 ISO 시각) → "2026.11.25" */
export function dotDay(date: string): string {
  return date.slice(0, 10).replaceAll("-", ".");
}

/** 이번 달 "2026-11" */
export function currentYearMonth(): string {
  return todayString().slice(0, 7);
}

export function isYearMonth(value: string | null): value is string {
  return !!value && /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
}

/** 달을 앞뒤로 옮긴다: shiftMonth("2026-01", -1) → "2025-12" */
export function shiftMonth(yearMonth: string, delta: number): string {
  const [y, m] = yearMonth.split("-").map(Number) as [number, number];
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
}

/** "2026-11" → "2026년 11월" */
export function monthLabel(yearMonth: string): string {
  const [y, m] = yearMonth.split("-");
  return `${y}년 ${Number(m)}월`;
}

/** 그 달의 첫날과 마지막 날 (날짜 입력의 범위) */
export function monthBounds(yearMonth: string): { min: string; max: string } {
  const [y, m] = yearMonth.split("-").map(Number) as [number, number];
  const last = new Date(y, m, 0).getDate();
  return { min: `${yearMonth}-01`, max: `${yearMonth}-${pad(last)}` };
}

const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"];

/** "2026-11-18" → "18일 (수)" */
export function dayLabel(date: string): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return `${d}일 (${WEEKDAYS[new Date(y, m - 1, d).getDay()]})`;
}
