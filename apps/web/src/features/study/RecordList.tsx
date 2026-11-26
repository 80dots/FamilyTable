import { EmptyState, ErrorState, ListSkeleton } from "@/components/States";
import { Panel } from "@/components/Panel";
import { Fragment, useEffect, useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { CalendarDays, CircleAlert, Trash2 } from "lucide-react";
import { errorMessage } from "@/lib/api";
import { dayString, todayString } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Alert, AlertDescription } from "@/components/reui/alert";
import { Badge } from "@/components/reui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemGroup,
  ItemMedia,
  ItemSeparator,
} from "@/components/ui/item";
import { Spinner } from "@/components/ui/spinner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { DayPicker } from "@/components/DayPicker";

/**
 * 기록의 목록. 문제집 채점과 책 번역, 책읽기가 함께 쓴다. 줄의 그림과 글은 쓰는 쪽이 준다.
 * 줄은 shadcn 의 Item 이다 (ReUI 의 item 예제 "Navigation Links"(c-item-4)와 "File Rows"(c-item-6)의 구성:
 * 줄 전체가 링크이고, 앞에 그림, 가운데에 이름과 설명, 오른쪽에 배지. 줄 사이는 ItemSeparator).
 *  - 날짜 고르기: 달력 단추로 날짜를 고르면 그날의 기록만 보이고, 목록의 이름 뒤에 그 날짜를 적는다 ("기록 (8월 11일)").
 *    "전체 기간 보기"로 되돌린다 ("기록 (전체)")
 *  - 지우기: 목록 위의 휴지통 단추를 누르면 줄마다 고르는 칸이 생겨, 골라서(하나든 여럿이든) 지운다
 */

export interface RecordRow {
  id: string;
  /** 지울 때 무엇인지 알려 줄 이름 (화면 낭독기에도 쓴다) */
  name: string;
  /** 이 기록의 시각 (ISO). 날짜로 가려 볼 때 쓴다 */
  date: string;
  /** 누르면 갈 곳. 없으면 onOpen 을 부른다 (임시 저장을 이어 할 때) */
  to?: string;
  onOpen?: () => void;
  /** 줄 앞의 작은 그림 (img 하나). 크기와 모서리는 ItemMedia 가 정한다 */
  thumb: ReactNode;
  /** 줄의 글: ItemTitle 과 ItemDescription 들 */
  body: ReactNode;
  /** 줄의 오른쪽에 배지로 적을 것: "3장" */
  count?: string;
}

/** 임시 저장한 것임을 알리는 표시 */
export function DraftBadge() {
  return <Badge variant="secondary">임시 저장</Badge>;
}

/** 시각(ISO)이 이 기기의 시간으로 며칠인가: "2026-11-23" */
function dayOf(iso: string): string {
  return dayString(new Date(iso));
}

/** 날짜("2026-08-11")를 목록의 이름 뒤에 적는 글로: "8월 11일" (올해가 아니면 해도 적는다) */
function dayLabel(day: string): string {
  const [year, month, date] = day.split("-").map(Number);
  const text = `${month}월 ${date}일`;
  return year === new Date().getFullYear() ? text : `${year}년 ${text}`;
}

export function RecordList({
  title,
  rows: allRows,
  pending,
  error,
  empty,
  onDelete,
}: {
  /** 목록의 이름: "기록" */
  title: string;
  rows: RecordRow[];
  pending: boolean;
  /** 불러오지 못한 까닭 */
  error: string | null;
  /** 기록이 없을 때의 글 */
  empty: string;
  /** 이 기록들을 지운다 (지우지 못하면 던진다) */
  onDelete: (ids: string[]) => Promise<void>;
}) {
  /** 고른 날짜 ("2026-11-23"). 고르지 않았으면 모든 날짜의 기록을 보인다 */
  const [day, setDay] = useState<string | null>(null);
  /** 여럿을 골라 지우는 중인가 */
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  /** 지워도 되는지 묻고 있는 기록들 */
  const [asking, setAsking] = useState<string[] | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  /** 달력을 열어 두었는가 */
  const [picking, setPicking] = useState(false);
  /** 기록이 있는 날짜들 (달력에 점으로 표시한다) */
  const days = useMemo(() => new Set(allRows.map((r) => dayOf(r.date))), [allRows]);
  const rows = useMemo(
    () => (day ? allRows.filter((r) => dayOf(r.date) === day) : allRows),
    [allRows, day],
  );

  // 고른 것 가운데 보이지 않게 된 것(지웠거나, 날짜를 바꿨거나)은 뺀다
  const ids = useMemo(() => new Set(rows.map((r) => r.id)), [rows]);
  useEffect(() => {
    setSelected((prev) => {
      const next = new Set([...prev].filter((id) => ids.has(id)));
      return next.size === prev.size ? prev : next;
    });
    if (ids.size === 0) setSelecting(false);
  }, [ids]);

  function stopSelecting() {
    setSelecting(false);
    setSelected(new Set());
  }

  function toggle(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  async function remove() {
    if (!asking) return;
    setDeleting(true);
    setFailure(null);
    try {
      await onDelete(asking);
      setAsking(null);
      stopSelecting();
    } catch (err) {
      setFailure(errorMessage(err));
    } finally {
      setDeleting(false);
    }
  }

  const all = rows.length > 0 && selected.size === rows.length;
  const askingOne = asking?.length === 1 ? allRows.find((r) => r.id === asking[0]) : undefined;

  return (
    <section className="flex flex-col gap-3">
      <div className="flex min-h-8 flex-wrap items-center gap-x-2 gap-y-1.5">
        {selecting ? (
          <>
            {/* 지우는 중에는 목록의 이름 대신: 모두 고르는 칸(줄마다의 칸과 같은 자리에 놓인다)과 고른 수 */}
            <label className="flex flex-1 cursor-pointer items-center gap-2.5 pl-[calc(1rem+1px)] text-sm font-medium">
              <Checkbox
                aria-label="모두 선택"
                checked={all}
                onCheckedChange={() =>
                  setSelected(all ? new Set() : new Set(rows.map((r) => r.id)))
                }
              />
              {selected.size}개 선택
            </label>
            <Button
              variant="destructive"
              size="sm"
              disabled={selected.size === 0}
              onClick={() => setAsking([...selected])}
            >
              <Trash2 />
              지우기
            </Button>
            <Button variant="outline" size="sm" onClick={stopSelecting}>
              취소
            </Button>
          </>
        ) : (
          <>
            {/* 목록의 이름 뒤에 지금 보고 있는 기간을 적는다: "기록 (전체)", "기록 (8월 11일)" */}
            <h2 className="text-muted-foreground text-sm font-medium">
              {title} ({day ? dayLabel(day) : "전체"})
            </h2>
            {day && (
              <Button variant="ghost" size="sm" onClick={() => setDay(null)}>
                전체 기간 보기
              </Button>
            )}
            <span className="flex-1" />
            {allRows.length > 0 && (
              <Button
                variant="ghost"
                size="icon"
                className="text-muted-foreground"
                aria-label="날짜를 골라 그날의 기록만 보기"
                onClick={() => setPicking(true)}
              >
                <CalendarDays />
              </Button>
            )}
            {rows.length > 0 && (
              <Button
                variant="ghost"
                size="icon"
                className="text-muted-foreground"
                aria-label="여럿을 골라 지우기"
                onClick={() => setSelecting(true)}
              >
                <Trash2 />
              </Button>
            )}
          </>
        )}
      </div>

      {/* 날짜 고르기: 달력에서 날짜를 누르면 그날의 기록만 본다 */}
      <DayPicker
        open={picking}
        onOpenChange={setPicking}
        title="날짜 고르기"
        value={day}
        marked={days}
        max={todayString()}
        onPick={setDay}
      />

      {pending ? (
        <ListSkeleton />
      ) : error ? (
        <ErrorState message={error} />
      ) : rows.length === 0 ? (
        <EmptyState title={day && allRows.length > 0 ? "이 날짜의 기록이 없습니다." : empty} />
      ) : (
        <Panel flush className="p-1">
          <ItemGroup className="gap-0">
            {rows.map((row, i) => {
              const inner = (
                <>
                  <ItemMedia variant="image">{row.thumb}</ItemMedia>
                  <ItemContent className="min-w-0">{row.body}</ItemContent>
                  {row.count && (
                    <ItemActions>
                      <Badge variant="outline">{row.count}</Badge>
                    </ItemActions>
                  )}
                </>
              );
              return (
                <Fragment key={row.id}>
                  {i > 0 && <ItemSeparator className="my-1" />}
                  {selecting ? (
                    // 고르는 중: 줄을 누르면 고르거나 푼다 (그 기록으로 가지 않는다)
                    <Item
                      asChild
                      className={cn("cursor-pointer", selected.has(row.id) && "bg-muted")}
                    >
                      <label>
                        <Checkbox
                          aria-label={`${row.name} 선택`}
                          checked={selected.has(row.id)}
                          onCheckedChange={() => toggle(row.id)}
                        />
                        {inner}
                      </label>
                    </Item>
                  ) : // 평소: 줄을 누르면 그 기록으로 간다 (임시 저장은 이어서 한다). 지우기는 목록 위의 휴지통 단추로 한다
                  row.to ? (
                    <Item asChild>
                      <Link to={row.to}>{inner}</Link>
                    </Item>
                  ) : (
                    <Item asChild className="hover:bg-muted cursor-pointer text-left">
                      <button type="button" onClick={row.onOpen}>
                        {inner}
                      </button>
                    </Item>
                  )}
                </Fragment>
              );
            })}
          </ItemGroup>
        </Panel>
      )}

      <AlertDialog
        open={asking !== null}
        onOpenChange={(open) => {
          if (!open && !deleting) {
            setAsking(null);
            setFailure(null);
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {asking && asking.length > 1
                ? `기록 ${asking.length}개를 지울까요?`
                : "이 기록을 지울까요?"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {askingOne ? `${askingOne.name}. ` : ""}사진도 함께 지워지고, 되돌릴 수 없습니다.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {failure && (
            <Alert variant="destructive">
              <CircleAlert />
              <AlertDescription>{failure}</AlertDescription>
            </Alert>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>취소</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={deleting}
              onClick={(e) => {
                // 끝난 뒤에 닫는다
                e.preventDefault();
                void remove();
              }}
            >
              {deleting && <Spinner />}
              지우기
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

/** 임시 저장한 것의 줄에 보일 작은 사진: 첫 사진을 쓴다 (화면에서 사라질 때 주소를 놓아준다) */
export function DraftThumb({ file }: { file: File | undefined }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!file) return;
    const made = URL.createObjectURL(file);
    setUrl(made);
    return () => URL.revokeObjectURL(made);
  }, [file]);
  return url ? <img src={url} alt="" /> : <span className="bg-muted block size-full" />;
}
