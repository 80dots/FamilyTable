import { earliestEnd, shiftEnd, START_MAX, TIME_I18N, TIME_STEP } from "@/components/TimeFields";
import { TimePicker } from "@/components/reui/time-picker";
import { PageHeader } from "@/components/PageHeader";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { ErrorState, ListSkeleton } from "@/components/States";
import { useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Check, Pencil, Plus, RotateCw, Trash2, X } from "lucide-react";
import {
  clockText,
  parseClock,
  TIMETABLE_DAY_NAMES,
  TIMETABLE_NOTE_MAX,
  TIMETABLE_PROGRAM_SLOTS_MAX,
  TIMETABLE_PROGRAMS_MAX,
  TIMETABLE_TITLE_MAX,
  type TimetableProgram,
  type TimetableRef,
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
import { Badge } from "@/components/reui/badge";
import {
  Attachment,
  AttachmentContent,
  AttachmentGroup,
  AttachmentMedia,
  AttachmentTitle,
  AttachmentTrigger,
} from "@/components/ui/attachment";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Field, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@/components/ui/item";
import { Spinner } from "@/components/ui/spinner";
import { studyTime } from "@/features/study/parts";
import { ConfirmDialog, TitleDialog } from "./Dialogs";
import {
  ClashBadge,
  clashes,
  Failure,
  Notice,
  slotsText,
  TIMETABLE_PATH,
  tablePath,
  timetableKeys,
  useTimetableCache,
} from "./parts";

interface SlotDraft {
  day: number;
  start: string;
  end: string;
}

/** 프로그램 하나를 고치거나 새로 적는다 (AI 가 잘못 읽은 것을 바로잡는다) */
function ProgramDialog({
  item,
  index,
  onClose,
}: {
  item: TimetableRef;
  /** 고칠 프로그램의 자리. null 이면 새로 더한다 */
  index: number | null;
  onClose: () => void;
}) {
  const { putRef } = useTimetableCache();
  const program = index === null ? null : item.programs[index];
  const [name, setName] = useState(program?.name ?? "");
  const [group, setGroup] = useState(
    program && program.group !== program.name ? program.group : "",
  );
  const [note, setNote] = useState(program?.note ?? "");
  const [slots, setSlots] = useState<SlotDraft[]>(
    program?.slots.map((s) => ({
      day: s.day,
      start: clockText(s.start),
      end: clockText(s.end),
    })) ?? [{ day: 0, start: "16:00", end: "17:00" }],
  );
  const [problem, setProblem] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (programs: TimetableProgram[]) => api.timetableRefs.patch(item.id, { programs }),
    onSuccess: (next) => {
      putRef(next);
      onClose();
    },
  });
  const setSlot = (i: number, patch: Partial<SlotDraft>) =>
    setSlots((list) => list.map((s, n) => (n === i ? { ...s, ...patch } : s)));

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return setProblem("프로그램의 이름을 적어 주세요");
    const parsed = slots.map((s) => ({
      day: s.day,
      start: parseClock(s.start),
      end: parseClock(s.end),
    }));
    if (parsed.some((s) => s.start === null || s.end === null || s.end <= s.start))
      return setProblem("시각을 확인해 주세요 (끝나는 시각이 시작보다 늦어야 합니다)");
    setProblem(null);
    const next: TimetableProgram = {
      name: name.trim(),
      group: group.trim() || name.trim(),
      note: note.trim(),
      slots: parsed.map((s) => ({ day: s.day, start: s.start!, end: s.end! })),
    };
    save.mutate(
      index === null
        ? [...item.programs, next]
        : item.programs.map((p, i) => (i === index ? next : p)),
    );
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !save.isPending && onClose()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{program ? "프로그램 고치기" : "프로그램 더하기"}</DialogTitle>
          <DialogDescription>
            종목이 같은 프로그램들은 자동으로 짤 때 그 가운데 하나만 고릅니다.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit}>
          <FieldGroup className="gap-4">
            <div className="grid grid-cols-2 gap-3">
              <Field>
                <FieldLabel htmlFor="tt-p-name">이름</FieldLabel>
                <Input
                  id="tt-p-name"
                  autoComplete="off"
                  maxLength={TIMETABLE_TITLE_MAX}
                  placeholder="축구A"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="tt-p-group">종목</FieldLabel>
                <Input
                  id="tt-p-group"
                  autoComplete="off"
                  maxLength={TIMETABLE_TITLE_MAX}
                  placeholder="축구 (비우면 이름)"
                  value={group}
                  onChange={(e) => setGroup(e.target.value)}
                />
              </Field>
            </div>
            <Field>
              <FieldLabel htmlFor="tt-p-note">메모</FieldLabel>
              <Input
                id="tt-p-note"
                autoComplete="off"
                maxLength={TIMETABLE_NOTE_MAX}
                placeholder="대상, 장소, 수강료"
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
            </Field>
            <FieldSet className="gap-2">
              <FieldLegend variant="label">시간</FieldLegend>
              {slots.map((s, i) => (
                <div key={i} className="flex items-center gap-1.5">
                  <NativeSelect
                    aria-label={`${i + 1}번째 시간의 요일`}
                    className="shrink-0"
                    value={s.day}
                    onChange={(e) => setSlot(i, { day: Number(e.target.value) })}
                  >
                    {TIMETABLE_DAY_NAMES.map((d, n) => (
                      <NativeSelectOption key={n} value={n}>
                        {d}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                  {/* 시작과 끝은 이어져 있다: 시작을 옮기면 끝이 같은 만큼 따라가고, 시작보다 이른 끝은 고를 수 없다 */}
                  <span id={`tt-slot-${i}-start`} className="sr-only">
                    {i + 1}번째 시간의 시작
                  </span>
                  <TimePicker
                    minuteStep={TIME_STEP}
                    max={START_MAX}
                    value={s.start || null}
                    onValueChange={(next) =>
                      setSlot(i, {
                        start: next ?? "",
                        end: shiftEnd(s.start || null, next, s.end || null) ?? "",
                      })
                    }
                    aria-labelledby={`tt-slot-${i}-start`}
                    i18n={TIME_I18N}
                  />
                  <span id={`tt-slot-${i}-end`} className="sr-only">
                    {i + 1}번째 시간의 끝
                  </span>
                  <TimePicker
                    minuteStep={TIME_STEP}
                    min={earliestEnd(s.start || null)}
                    value={s.end || null}
                    onValueChange={(next) => setSlot(i, { end: next ?? "" })}
                    aria-labelledby={`tt-slot-${i}-end`}
                    i18n={TIME_I18N}
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="shrink-0"
                    aria-label={`${i + 1}번째 시간 빼기`}
                    onClick={() => setSlots((list) => list.filter((_, n) => n !== i))}
                  >
                    <X />
                  </Button>
                </div>
              ))}
              {slots.length < TIMETABLE_PROGRAM_SLOTS_MAX && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="self-start"
                  onClick={() =>
                    setSlots((list) => [
                      ...list,
                      {
                        ...(list.at(-1) ?? { start: "16:00", end: "17:00" }),
                        day: ((list.at(-1)?.day ?? -1) + 1) % 7,
                      },
                    ])
                  }
                >
                  <Plus />
                  시간 더하기
                </Button>
              )}
            </FieldSet>
            {(problem ?? save.error) && <Failure>{problem ?? errorMessage(save.error)}</Failure>}
            <div className="flex gap-2">
              <Button type="submit" className="flex-1" disabled={save.isPending}>
                {save.isPending && <Spinner />}
                저장
              </Button>
              {index !== null && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={save.isPending}
                  onClick={() => save.mutate(item.programs.filter((_, i) => i !== index))}
                >
                  <Trash2 />
                  지우기
                </Button>
              )}
            </div>
          </FieldGroup>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** 프로그램을 넣을 시간표를 고른다 */
function AddToTableDialog({
  item,
  program,
  onClose,
}: {
  item: TimetableRef;
  program: TimetableProgram;
  onClose: () => void;
}) {
  const { putTimetable } = useTimetableCache();
  const tables = useQuery({ queryKey: timetableKeys.list, queryFn: api.timetables.list });
  const [done, setDone] = useState<string[]>([]);
  const add = useMutation({
    mutationFn: (tableId: string) =>
      api.timetables.addEntries(tableId, {
        entries: program.slots.map((s) => ({ ...s, title: program.name, note: program.note })),
        source: "reference",
        refId: item.id,
      }),
    onSuccess: (next) => {
      putTimetable(next);
      setDone((list) => [...list, next.id]);
    },
  });
  return (
    <Dialog open onOpenChange={(open) => !open && !add.isPending && onClose()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{program.name} 넣기</DialogTitle>
          <DialogDescription>
            {slotsText(program.slots)} · 넣을 시간표를 고르세요.
          </DialogDescription>
        </DialogHeader>
        {tables.isPending ? (
          <ListSkeleton />
        ) : !tables.data || tables.data.length === 0 ? (
          <Notice
            action={
              <Button asChild variant="outline" size="xs">
                <Link to={TIMETABLE_PATH}>시간표로 가기</Link>
              </Button>
            }
          >
            아직 시간표가 없습니다. 시간표를 먼저 만들어 주세요.
          </Notice>
        ) : (
          <ItemGroup aria-label="시간표" className="gap-2">
            {tables.data.map((t) => (
              <Item key={t.id} variant="outline">
                <ItemContent className="min-w-0">
                  <ItemTitle className="w-full">
                    <span className="truncate">{t.title}</span>
                    {!done.includes(t.id) && clashes(program.slots, t.entries) && <ClashBadge />}
                  </ItemTitle>
                </ItemContent>
                <ItemActions>
                  {done.includes(t.id) ? (
                    <>
                      <Badge variant="success-light">
                        <Check />
                        넣음
                      </Badge>
                      <Button asChild size="sm" variant="ghost">
                        <Link to={tablePath(t.id)}>보기</Link>
                      </Button>
                    </>
                  ) : (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={add.isPending}
                      onClick={() => add.mutate(t.id)}
                    >
                      넣기
                    </Button>
                  )}
                </ItemActions>
              </Item>
            ))}
          </ItemGroup>
        )}
        {add.error && <Failure>{errorMessage(add.error)}</Failure>}
      </DialogContent>
    </Dialog>
  );
}

type Open =
  | { kind: "program"; index: number | null }
  | { kind: "add"; program: TimetableProgram }
  | { kind: "photo"; index: number }
  | { kind: "rename" | "delete" | "reread" }
  | null;

/** 레퍼런스 하나: 안내문의 사진과, 거기서 읽어 낸 프로그램들. 프로그램을 골라 시간표에 넣는다 */
export function TimetableRefPage() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const { putRef, refresh } = useTimetableCache();
  const q = useQuery({
    queryKey: timetableKeys.ref(id),
    queryFn: () => api.timetableRefs.get(id),
    refetchInterval: (query) => (query.state.data?.status === "preparing" ? 5000 : false),
  });
  const [open, setOpen] = useState<Open>(null);
  const close = () => setOpen(null);
  const item = q.data;
  // 종목별로 묶어 보인다 (읽은 순서를 지킨다)
  const groups: { label: string; programs: { program: TimetableProgram; index: number }[] }[] = [];
  item?.programs.forEach((program, index) => {
    const label = program.group || program.name;
    const group = groups.find((g) => g.label === label);
    if (group) group.programs.push({ program, index });
    else groups.push({ label, programs: [{ program, index }] });
  });

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        back={{ to: TIMETABLE_PATH, label: "시간표" }}
        title={item && (item.title || "안내문")}
        description={
          item && (
            <>
              레퍼런스 · {item.ownerName && `${item.ownerName} · `}
              {studyTime(item.createdAt)}
            </>
          )
        }
        actions={
          item && (
            <>
              <Button
                variant="ghost"
                size="icon"
                aria-label="이름 바꾸기"
                onClick={() => setOpen({ kind: "rename" })}
              >
                <Pencil />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                aria-label="이 레퍼런스 지우기"
                onClick={() => setOpen({ kind: "delete" })}
              >
                <Trash2 />
              </Button>
            </>
          )
        }
      />

      {q.isPending ? (
        <ListSkeleton />
      ) : q.isError || !item ? (
        <ErrorState message={errorMessage(q.error)} onRetry={() => void q.refetch()} />
      ) : (
        <>
          <AttachmentGroup role="group" aria-label="안내문의 사진">
            {Array.from({ length: item.pageCount }, (_, i) => (
              <Attachment key={i} orientation="vertical">
                <AttachmentMedia variant="image">
                  <img
                    src={api.timetableRefs.imageUrl(item.id, i)}
                    alt={`안내문의 ${i + 1}번째 사진`}
                    loading="lazy"
                    decoding="async"
                  />
                </AttachmentMedia>
                <AttachmentContent>
                  <AttachmentTitle>사진 {i + 1}</AttachmentTitle>
                </AttachmentContent>
                <AttachmentTrigger
                  type="button"
                  aria-label={`${i + 1}번째 사진 크게 보기`}
                  onClick={() => setOpen({ kind: "photo", index: i })}
                />
              </Attachment>
            ))}
          </AttachmentGroup>

          {item.status === "preparing" ? (
            // 읽는 중: ReUI 의 spinner 예제 "In Empty State"(c-spinner-5)
            <Empty role="status" className="border border-dashed">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <Spinner className="size-4" />
                </EmptyMedia>
                <EmptyTitle>사진에서 시간표를 읽는 중입니다</EmptyTitle>
                <EmptyDescription>이 화면을 떠나도 계속 읽습니다.</EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <>
              {item.status === "failed" && (
                <ErrorState
                  title="사진을 읽지 못했습니다"
                  message={<>{item.error} 다시 읽거나, 프로그램을 손으로 적을 수 있습니다.</>}
                />
              )}
              {groups.map((g) => (
                <section key={g.label} className="flex flex-col gap-2">
                  <h2 className="text-muted-foreground text-sm font-medium">{g.label}</h2>
                  <ItemGroup aria-label={g.label} className="gap-2">
                    {g.programs.map(({ program, index }) => (
                      <Item key={index} variant="outline">
                        <ItemContent className="min-w-0">
                          <ItemTitle>
                            <span className="truncate">{program.name}</span>
                          </ItemTitle>
                          <ItemDescription>{slotsText(program.slots)}</ItemDescription>
                          {program.note && (
                            <ItemDescription className="text-xs">{program.note}</ItemDescription>
                          )}
                        </ItemContent>
                        <ItemActions>
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={program.slots.length === 0}
                            onClick={() => setOpen({ kind: "add", program })}
                          >
                            시간표에 넣기
                          </Button>
                          <Button
                            size="icon-sm"
                            variant="ghost"
                            aria-label={`${program.name} 고치기`}
                            onClick={() => setOpen({ kind: "program", index })}
                          >
                            <Pencil />
                          </Button>
                        </ItemActions>
                      </Item>
                    ))}
                  </ItemGroup>
                </section>
              ))}
              <div className="flex flex-wrap gap-2">
                {item.programs.length < TIMETABLE_PROGRAMS_MAX && (
                  <Button
                    variant="outline"
                    onClick={() => setOpen({ kind: "program", index: null })}
                  >
                    <Plus />
                    프로그램 더하기
                  </Button>
                )}
                <Button variant="outline" onClick={() => setOpen({ kind: "reread" })}>
                  <RotateCw />
                  사진 다시 읽기
                </Button>
              </div>
            </>
          )}

          {open?.kind === "program" && (
            <ProgramDialog item={item} index={open.index} onClose={close} />
          )}
          {open?.kind === "add" && (
            <AddToTableDialog item={item} program={open.program} onClose={close} />
          )}
          {open?.kind === "photo" && (
            <Dialog open onOpenChange={(o) => !o && close()}>
              <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-3xl">
                <DialogHeader>
                  <DialogTitle>안내문 사진 {open.index + 1}</DialogTitle>
                  <DialogDescription>찍어 둔 안내문입니다.</DialogDescription>
                </DialogHeader>
                <img
                  src={api.timetableRefs.imageUrl(item.id, open.index)}
                  alt={`안내문의 ${open.index + 1}번째 사진`}
                  className="mx-auto max-h-[70dvh] max-w-full rounded-lg border object-contain"
                />
              </DialogContent>
            </Dialog>
          )}
          {open?.kind === "rename" && (
            <TitleDialog
              title="이름 바꾸기"
              description="이 레퍼런스의 이름을 바꿉니다."
              label="레퍼런스의 이름"
              initial={item.title}
              action="저장"
              onSubmit={async (title) => putRef(await api.timetableRefs.patch(item.id, { title }))}
              onClose={close}
            />
          )}
          {open?.kind === "reread" && (
            <ConfirmDialog
              title="사진 다시 읽기"
              description="AI 가 사진을 다시 읽어 프로그램 목록을 새로 만듭니다. 손으로 고친 것은 사라집니다."
              action="다시 읽기"
              destructive={false}
              onConfirm={async () => putRef(await api.timetableRefs.reread(item.id))}
              onClose={close}
            />
          )}
          {open?.kind === "delete" && (
            <ConfirmDialog
              title="레퍼런스 지우기"
              description="사진과 프로그램 목록을 지웁니다. 되돌릴 수 없습니다. 이미 시간표에 넣은 칸은 그대로 남습니다."
              action="지우기"
              onConfirm={async () => {
                await api.timetableRefs.remove(item.id);
                refresh();
                navigate(TIMETABLE_PATH, { replace: true });
              }}
              onClose={close}
            />
          )}
        </>
      )}
    </div>
  );
}
