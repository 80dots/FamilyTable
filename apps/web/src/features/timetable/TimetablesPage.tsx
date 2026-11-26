import { PageHeader } from "@/components/PageHeader";
import { Badge } from "@/components/reui/badge";
import { EmptyState, ErrorState, ListSkeleton } from "@/components/States";
import { Panel } from "@/components/Panel";
import { Fragment, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight, Plus, ScanText } from "lucide-react";
import {
  STUDY_UPLOAD_MAX_BYTES,
  TIMETABLE_REF_PAGES_MAX,
  timetableIssues,
  type Timetable,
  type TimetableRef,
} from "@famtable/shared";
import { api, errorMessage } from "@/lib/api";
import { photoToJpegBase64 } from "@/lib/image";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemSeparator,
  ItemTitle,
} from "@/components/ui/item";
import { Spinner } from "@/components/ui/spinner";
import { PhotoTray, usePhotoTray } from "@/features/study/PhotoTray";
import { AiOffAlert, studyTime } from "@/features/study/parts";
import { TitleDialog } from "./Dialogs";
import { Failure, refPath, tablePath, timetableKeys, useTimetableCache } from "./parts";
import { useAiStatus } from "@/hooks/use-status";

/**
 * 목록의 줄은 shadcn 의 Item 이다 (ReUI 의 item 예제 "Navigation Links", c-item-4 의 구성:
 * 줄 전체가 링크이고 오른쪽 끝에 화살표, 줄 사이는 ItemSeparator)
 */

/** 시간표 한 줄: 이름, 칸의 수, 겹치는 곳과 길게 비는 곳의 수 */
function TableRow({ table }: { table: Timetable }) {
  const issues = timetableIssues(table.entries);
  return (
    <Item asChild>
      <Link to={tablePath(table.id)}>
        <ItemContent className="min-w-0">
          <ItemTitle>
            <span className="truncate">{table.title}</span>
          </ItemTitle>
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge variant="outline">{table.entries.length}칸</Badge>
            {issues.overlaps.length > 0 && (
              <Badge variant="destructive-light">겹침 {issues.overlaps.length}</Badge>
            )}
            {issues.gaps.length > 0 && (
              <Badge variant="warning-light">빈 시간 {issues.gaps.length}</Badge>
            )}
          </div>
          <ItemDescription className="text-xs">
            {table.ownerName && `${table.ownerName} · `}
            {studyTime(table.updatedAt)}
          </ItemDescription>
        </ItemContent>
        <ItemActions>
          <ChevronRight className="text-muted-foreground size-4" />
        </ItemActions>
      </Link>
    </Item>
  );
}

/** 레퍼런스 한 줄: 첫 사진, 이름, 읽은 상태 */
function RefRow({ item }: { item: TimetableRef }) {
  const title =
    item.title ||
    (item.status === "preparing"
      ? "읽는 중"
      : item.status === "failed"
        ? "읽지 못했습니다"
        : "안내문");
  return (
    <Item asChild>
      <Link to={refPath(item.id)}>
        <ItemMedia variant="image">
          <img src={api.timetableRefs.imageUrl(item.id)} alt="" loading="lazy" />
        </ItemMedia>
        <ItemContent className="min-w-0">
          <ItemTitle>
            <span className="truncate">{title}</span>
          </ItemTitle>
          {item.status === "preparing" ? (
            <ItemDescription className="flex items-center gap-1.5">
              <Spinner className="size-3.5" />
              사진에서 시간표를 읽는 중
            </ItemDescription>
          ) : item.status === "failed" ? (
            <ItemDescription className="text-destructive line-clamp-1">
              {item.error}
            </ItemDescription>
          ) : (
            <ItemDescription>프로그램 {item.programs.length}개</ItemDescription>
          )}
          <ItemDescription className="text-xs">{studyTime(item.createdAt)}</ItemDescription>
        </ItemContent>
        <ItemActions>
          <ChevronRight className="text-muted-foreground size-4" />
        </ItemActions>
      </Link>
    </Item>
  );
}

/** 시간표: 만든 시간표들과, 안내문을 찍어 둔 레퍼런스들 */
export function TimetablesPage() {
  const navigate = useNavigate();
  const { putTimetable, putRef } = useTimetableCache();
  const tables = useQuery({ queryKey: timetableKeys.list, queryFn: api.timetables.list });
  const refs = useQuery({
    queryKey: timetableKeys.refs,
    queryFn: api.timetableRefs.list,
    // 다 읽으면 서버가 알려 주지만(실시간 연결), 연결이 끊겨 있을 때를 대비해 가끔 다시 묻는다
    refetchInterval: (q) => (q.state.data?.some((r) => r.status === "preparing") ? 6000 : false),
  });
  const ai = useAiStatus();
  const aiOff = ai.data?.enabled === false;
  const tray = usePhotoTray(TIMETABLE_REF_PAGES_MAX);
  const { photos } = tray;
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function read() {
    setBusy(true);
    setError(null);
    try {
      const images: string[] = [];
      for (const p of photos) images.push(await photoToJpegBase64(p.file, photos.length > 1));
      const bytes = images.reduce((sum, i) => sum + (i.length * 3) / 4, 0);
      if (bytes > STUDY_UPLOAD_MAX_BYTES)
        throw new Error("사진들이 너무 큽니다. 장 수를 줄여 나눠 올려 주세요");
      const created = await api.timetableRefs.create(images);
      tray.clear();
      putRef(created);
      navigate(refPath(created.id));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-8">
      <PageHeader back={{ to: "/study", label: "학습" }} title="시간표" />

      <section className="flex flex-col gap-3">
        <div className="flex items-center gap-2">
          <h2 className="text-muted-foreground flex-1 text-sm font-medium">시간표</h2>
          <Button size="sm" onClick={() => setCreating(true)}>
            <Plus />새 시간표
          </Button>
        </div>
        {tables.isPending ? (
          <ListSkeleton />
        ) : tables.isError ? (
          <ErrorState message={errorMessage(tables.error)} onRetry={() => void tables.refetch()} />
        ) : tables.data.length === 0 ? (
          <EmptyState
            title={"아직 시간표가 없습니다."}
            description={'"새 시간표"로 만들어 보세요.'}
          />
        ) : (
          <Panel flush className="p-1">
            <ItemGroup aria-label="시간표" className="gap-0">
              {tables.data.map((t, i) => (
                <Fragment key={t.id}>
                  {i > 0 && <ItemSeparator className="my-1" />}
                  <TableRow table={t} />
                </Fragment>
              ))}
            </ItemGroup>
          </Panel>
        )}
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-muted-foreground text-sm font-medium">레퍼런스</h2>
        <Panel className="flex flex-col gap-3">
          <PhotoTray
            tray={tray}
            disabled={busy || aiOff}
            label="안내문의 사진"
            shootLabel="안내문 찍기"
          >
            {photos.length > 0 && (
              <Button size="lg" disabled={busy || aiOff} onClick={() => void read()}>
                {busy ? <Spinner /> : <ScanText />}
                {busy ? "사진을 올리는 중" : "시간표 읽기"}
              </Button>
            )}
          </PhotoTray>
          {aiOff && <AiOffAlert>AI 가 꺼져 있어 사진을 읽을 수 없습니다.</AiOffAlert>}
          {(error ?? tray.notice) && <Failure>{error ?? tray.notice}</Failure>}
        </Panel>
        {refs.isPending ? (
          <ListSkeleton />
        ) : refs.isError ? (
          <ErrorState message={errorMessage(refs.error)} onRetry={() => void refs.refetch()} />
        ) : (
          refs.data.length > 0 && (
            <Panel flush className="p-1">
              <ItemGroup aria-label="레퍼런스" className="gap-0">
                {refs.data.map((r, i) => (
                  <Fragment key={r.id}>
                    {i > 0 && <ItemSeparator className="my-1" />}
                    <RefRow item={r} />
                  </Fragment>
                ))}
              </ItemGroup>
            </Panel>
          )
        )}
      </section>

      {creating && (
        <TitleDialog
          title="새 시간표"
          description="이름을 붙여 빈 시간표를 만듭니다. 여러 벌을 만들어 견줄 수 있습니다."
          label="시간표의 이름"
          initial=""
          action="만들기"
          onSubmit={async (title) => {
            const created = await api.timetables.create({ title });
            putTimetable(created);
            navigate(tablePath(created.id));
          }}
          onClose={() => setCreating(false)}
        />
      )}
    </div>
  );
}
