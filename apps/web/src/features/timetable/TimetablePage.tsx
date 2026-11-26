import { PageHeader } from "@/components/PageHeader";
import { Alert, AlertDescription, AlertTitle } from "@/components/reui/alert";
import { EmptyState, ErrorState, ListSkeleton } from "@/components/States";
import { useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  AlertTriangle,
  CircleCheck,
  Copy,
  Hourglass,
  Images,
  Mic,
  Pencil,
  Plus,
  School,
  Trash2,
  Wand2,
} from "lucide-react";
import {
  clockText,
  durationText,
  TIMETABLE_DAY_NAMES,
  TIMETABLE_GAP_MINUTES,
  TIMETABLE_TITLE_MAX,
  timetableIssues,
  type Timetable,
  type TimetableEntry,
} from "@famtable/shared";
import { api, errorMessage } from "@/lib/api";
import {
  NumberField,
  NumberFieldDecrement,
  NumberFieldGroup,
  NumberFieldIncrement,
  NumberFieldInput,
  NumberFieldScrubArea,
} from "@/components/reui/number-field";
import { Button } from "@/components/ui/button";
import { ConfirmDialog, TitleDialog } from "./Dialogs";
import { ProposeDialog, RefPickDialog, SchoolDialog, VoiceDialog } from "./AddDialogs";
import { EntryDialog, type EntryPreset } from "./EntryDialog";
import { TimetableGrid } from "./LazyGrid";
import {
  TIMETABLE_PATH,
  tablePath,
  timetableKeys,
  UNIT_MAX,
  UNIT_MIN,
  UNIT_STEP,
  useTimetableCache,
  useTimetableUnit,
} from "./parts";

type Open =
  | { kind: "entry"; entry: TimetableEntry | null; preset?: EntryPreset }
  | { kind: "ref" | "school" | "voice" | "propose" | "rename" | "copy" | "delete" }
  | null;

/** 겹치는 시간과 길게 비는 시간을 글로 알린다 (ReUI 의 Alert) */
function Issues({ table }: { table: Timetable }) {
  const issues = useMemo(() => timetableIssues(table.entries), [table.entries]);
  const titleOf = (id: string) => table.entries.find((e) => e.id === id)?.title ?? "";
  if (table.entries.length === 0) return null;
  if (issues.overlaps.length === 0 && issues.gaps.length === 0)
    return (
      <Alert variant="success" role="status">
        <CircleCheck />
        <AlertDescription>겹치는 시간도, 길게 비는 시간도 없습니다.</AlertDescription>
      </Alert>
    );
  return (
    <section aria-label="살펴볼 곳" className="flex flex-col gap-2">
      {issues.overlaps.length > 0 && (
        <Alert variant="destructive" role="status">
          <AlertTriangle />
          <AlertTitle>겹치는 시간 {issues.overlaps.length}곳</AlertTitle>
          <AlertDescription>
            <ul className="flex flex-col gap-0.5">
              {issues.overlaps.map((o, i) => (
                <li key={i}>
                  <span className="font-medium tabular-nums">
                    {TIMETABLE_DAY_NAMES[o.day]} {clockText(o.start)}~{clockText(o.end)}
                  </span>{" "}
                  {titleOf(o.a)} · {titleOf(o.b)}
                </li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}
      {issues.gaps.length > 0 && (
        <Alert variant="warning" role="status">
          <Hourglass />
          <AlertTitle>
            길게 비는 시간 {issues.gaps.length}곳 ({durationText(TIMETABLE_GAP_MINUTES)} 넘게)
          </AlertTitle>
          <AlertDescription>
            <ul className="flex flex-col gap-0.5">
              {issues.gaps.map((g, i) => (
                <li key={i}>
                  <span className="font-medium tabular-nums">
                    {TIMETABLE_DAY_NAMES[g.day]} {clockText(g.start)}~{clockText(g.end)}
                  </span>{" "}
                  {durationText(g.end - g.start)}
                </li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}
    </section>
  );
}

/** 시간표 하나: 한 주의 표, 살펴볼 곳, 칸을 넣는 여러 방법 */
export function TimetablePage() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const { putTimetable, refresh } = useTimetableCache();
  const q = useQuery({
    queryKey: timetableKeys.detail(id),
    queryFn: () => api.timetables.get(id),
  });
  const [open, setOpen] = useState<Open>(null);
  const close = () => setOpen(null);
  /** 표를 나누는 시간 단위 (분). 표의 오른쪽 위에서 바꾼다 */
  const [unit, setUnit] = useTimetableUnit();
  const table = q.data;
  const issues = useMemo(() => timetableIssues(table?.entries ?? []), [table?.entries]);

  // 학원 정보에서 학원을 골라 넘어왔으면: 그 이름을 채운 "직접 넣기" 창을 연다 (새로 고쳐도 다시 열리지 않게 표시를 지운다)
  const handed = (location.state as { preset?: EntryPreset } | null)?.preset;
  const loaded = table !== undefined;
  useEffect(() => {
    if (!handed || !loaded) return;
    setOpen({ kind: "entry", entry: null, preset: handed });
    void navigate(location.pathname, { replace: true, state: null });
  }, [handed, loaded, location.pathname, navigate]);

  const adders = [
    { kind: "entry", label: "직접 넣기", icon: Plus },
    { kind: "ref", label: "레퍼런스에서", icon: Images },
    { kind: "school", label: "학교 시간표", icon: School },
    { kind: "voice", label: "말로 넣기", icon: Mic },
    { kind: "propose", label: "자동으로 짜기", icon: Wand2 },
  ] as const;

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        back={{ to: TIMETABLE_PATH, label: "시간표" }}
        title={table && table.title}
        actions={
          table && (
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
                aria-label="베껴서 다른 판 만들기"
                onClick={() => setOpen({ kind: "copy" })}
              >
                <Copy />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                aria-label="이 시간표 지우기"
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
      ) : q.isError || !table ? (
        <ErrorState message={errorMessage(q.error)} onRetry={() => void q.refetch()} />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
            {adders.map((a) => (
              <Button
                key={a.kind}
                variant="outline"
                className="last:col-span-2 sm:last:col-span-1"
                onClick={() =>
                  setOpen(a.kind === "entry" ? { kind: "entry", entry: null } : { kind: a.kind })
                }
              >
                <a.icon />
                {a.label}
              </Button>
            ))}
          </div>

          <Issues table={table} />

          {table.entries.length === 0 && (
            <EmptyState
              title={"아직 칸이 없습니다."}
              description={"위의 단추로 넣거나, 표의 빈 곳을 눌러 그 시간에 넣어 보세요."}
            />
          )}
          {/*
            표를 나누는 시간 단위: 표의 오른쪽 위에 둔다. ReUI 의 Number Field (예제 "Small Size", c-number-field-2).
            시각을 적는 단위가 아니라 표에 줄을 긋는 간격이다 (시각은 창에서 1분 단위로 적는다)
          */}
          <div className="-mb-2 flex justify-end">
            <NumberField
              size="sm"
              className="w-auto flex-row items-center gap-2"
              value={unit}
              min={UNIT_MIN}
              max={UNIT_MAX}
              step={UNIT_STEP}
              format={{ style: "unit", unit: "minute" }}
              onValueChange={(next) => {
                if (next !== null) setUnit(next);
              }}
            >
              <NumberFieldScrubArea label="시간 단위" />
              <NumberFieldGroup className="w-28">
                <NumberFieldDecrement aria-label="시간 단위 줄이기" />
                <NumberFieldInput />
                <NumberFieldIncrement aria-label="시간 단위 늘리기" />
              </NumberFieldGroup>
            </NumberField>
          </div>
          <TimetableGrid
            unit={unit}
            blocks={table.entries}
            issues={issues}
            onMove={async (entryId, slot) => {
              const entry = table.entries.find((e) => e.id === entryId);
              if (!entry) throw new Error("그 칸을 찾을 수 없습니다");
              putTimetable(
                await api.timetables.updateEntry(table.id, entryId, {
                  ...slot,
                  title: entry.title,
                  note: entry.note,
                }),
              );
            }}
            onSelect={(block) => {
              const entry = table.entries.find((e) => e.id === block.id);
              if (entry) setOpen({ kind: "entry", entry });
            }}
            // 표의 빈 곳을 누르면 그 요일의 그 시각을 채운 "직접 넣기" 창이 열린다
            onCreate={(slot) => setOpen({ kind: "entry", entry: null, preset: { slot } })}
          />

          {open?.kind === "entry" && (
            <EntryDialog table={table} entry={open.entry} preset={open.preset} onClose={close} />
          )}
          {open?.kind === "ref" && <RefPickDialog table={table} onClose={close} />}
          {open?.kind === "school" && <SchoolDialog table={table} onClose={close} />}
          {open?.kind === "voice" && <VoiceDialog table={table} onClose={close} />}
          {open?.kind === "propose" && <ProposeDialog table={table} onClose={close} />}
          {open?.kind === "rename" && (
            <TitleDialog
              title="이름 바꾸기"
              description="이 시간표의 이름을 바꿉니다."
              label="시간표의 이름"
              initial={table.title}
              action="저장"
              onSubmit={async (title) => putTimetable(await api.timetables.rename(table.id, title))}
              onClose={close}
            />
          )}
          {open?.kind === "copy" && (
            <TitleDialog
              title="다른 판 만들기"
              label="새 시간표의 이름"
              description="이 시간표의 칸들을 그대로 베낀 새 시간표를 만듭니다. 이것저것 바꿔 견주어 볼 수 있습니다."
              initial={`${table.title} 2`.slice(0, TIMETABLE_TITLE_MAX)}
              action="만들기"
              onSubmit={async (title) => {
                const copy = await api.timetables.create({ title, copyFrom: table.id });
                putTimetable(copy);
                navigate(tablePath(copy.id));
              }}
              onClose={close}
            />
          )}
          {open?.kind === "delete" && (
            <ConfirmDialog
              title="시간표 지우기"
              description={`"${table.title}" 을 지웁니다. 되돌릴 수 없습니다. 레퍼런스는 그대로 남습니다.`}
              action="지우기"
              onConfirm={async () => {
                await api.timetables.remove(table.id);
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
