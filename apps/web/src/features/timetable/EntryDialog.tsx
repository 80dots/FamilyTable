import { TimeRangeFields } from "@/components/TimeFields";
import { useState, type FormEvent } from "react";
import { useMutation } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import {
  clockText,
  parseClock,
  TIMETABLE_NOTE_MAX,
  TIMETABLE_TITLE_MAX,
  type Timetable,
  type TimetableEntry,
  type TimetableSlot,
} from "@famtable/shared";
import { api, errorMessage } from "@/lib/api";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { DayToggle, Failure, useTimetableCache } from "./parts";

/** 새로 넣을 때 미리 채워 둘 것: 표의 빈 곳을 눌렀을 때의 자리, 학원 정보에서 고른 학원의 이름과 메모 */
export interface EntryPreset {
  title?: string;
  note?: string;
  slot?: TimetableSlot;
}

/**
 * 칸을 손으로 넣거나 고친다.
 *  - 넣을 때는 요일을 여럿 고를 수 있다 (같은 시간에 월·수·금 → 세 칸이 한 묶음으로 들어간다)
 *  - 고칠 때는 그 칸 하나를 고치거나 지운다. 함께 넣은 칸이 더 있으면 묶음째 지울 수도 있다
 */
export function EntryDialog({
  table,
  entry,
  preset,
  onClose,
}: {
  table: Timetable;
  /** 고칠 칸. 없으면 새로 넣는다 */
  entry: TimetableEntry | null;
  preset?: EntryPreset;
  onClose: () => void;
}) {
  const { putTimetable } = useTimetableCache();
  const [title, setTitle] = useState(entry?.title ?? preset?.title ?? "");
  const [days, setDays] = useState<number[]>(
    entry ? [entry.day] : preset?.slot ? [preset.slot.day] : [],
  );
  const [start, setStart] = useState<string | null>(
    clockText(entry?.start ?? preset?.slot?.start ?? 15 * 60),
  );
  const [end, setEnd] = useState<string | null>(
    clockText(entry?.end ?? preset?.slot?.end ?? 16 * 60),
  );
  const [note, setNote] = useState(entry?.note ?? preset?.note ?? "");
  const [problem, setProblem] = useState<string | null>(null);
  const siblings = entry ? table.entries.filter((e) => e.group === entry.group).length : 0;

  const done = (next: Timetable) => {
    putTimetable(next);
    onClose();
  };
  const save = useMutation({
    mutationFn: (slot: { start: number; end: number }) =>
      entry
        ? api.timetables.updateEntry(table.id, entry.id, {
            day: days[0]!,
            ...slot,
            title,
            note,
          })
        : api.timetables.addEntries(table.id, {
            entries: days.map((day) => ({ day, ...slot, title, note })),
            source: "manual",
          }),
    onSuccess: done,
  });
  const remove = useMutation({
    mutationFn: (group: boolean) => api.timetables.removeEntry(table.id, entry!.id, group),
    onSuccess: done,
  });
  const busy = save.isPending || remove.isPending;
  const error =
    problem ?? (save.error || remove.error ? errorMessage(save.error ?? remove.error) : null);

  function submit(e: FormEvent) {
    e.preventDefault();
    const from = parseClock(start ?? "");
    const to = parseClock(end ?? "");
    if (!title.trim()) return setProblem("무엇을 하는지 적어 주세요");
    if (days.length === 0) return setProblem("요일을 골라 주세요");
    if (from === null || to === null) return setProblem("시각을 확인해 주세요");
    if (to <= from) return setProblem("끝나는 시각이 시작하는 시각보다 늦어야 합니다");
    setProblem(null);
    save.mutate({ start: from, end: to });
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{entry ? "칸 고치기" : "직접 넣기"}</DialogTitle>
          <DialogDescription>
            {entry
              ? "이름과 요일, 시각을 고칩니다."
              : "요일을 여럿 고르면 같은 시간으로 한 번에 들어갑니다."}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit}>
          <FieldGroup className="gap-4">
            <Field>
              <FieldLabel htmlFor="tt-title">이름</FieldLabel>
              <Input
                id="tt-title"
                autoComplete="off"
                // 이름이 채워져 왔으면(학원 정보에서) 자판을 띄우지 않는다
                autoFocus={!entry && !preset?.title}
                maxLength={TIMETABLE_TITLE_MAX}
                placeholder="피아노"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
            </Field>
            <Field>
              <FieldLabel>요일</FieldLabel>
              <DayToggle value={days} onChange={setDays} multiple={!entry} />
            </Field>
            <TimeRangeFields
              start={start}
              end={end}
              onChange={(next) => {
                setStart(next.start);
                setEnd(next.end);
              }}
            />
            <Field>
              <FieldLabel htmlFor="tt-note">메모</FieldLabel>
              <Input
                id="tt-note"
                autoComplete="off"
                maxLength={TIMETABLE_NOTE_MAX}
                placeholder="장소, 준비물 (없어도 됩니다)"
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
            </Field>
            {error && <Failure>{error}</Failure>}
            <div className="flex flex-wrap gap-2">
              <Button type="submit" className="flex-1" disabled={busy}>
                {save.isPending && <Spinner />}
                {entry ? "저장" : "넣기"}
              </Button>
              {entry && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => remove.mutate(false)}
                >
                  <Trash2 />이 칸 지우기
                </Button>
              )}
            </div>
            {entry && siblings > 1 && (
              <Button
                type="button"
                variant="ghost"
                className="text-destructive"
                disabled={busy}
                onClick={() => remove.mutate(true)}
              >
                함께 넣은 {siblings}칸 모두 지우기
              </Button>
            )}
          </FieldGroup>
        </form>
      </DialogContent>
    </Dialog>
  );
}
