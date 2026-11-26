import { PageHeader } from "@/components/PageHeader";
import { Panel } from "@/components/Panel";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { BookCheck, CircleAlert } from "lucide-react";
import { READING_PAGES_MAX, STUDY_UPLOAD_MAX_BYTES, type ReadingSummary } from "@famtable/shared";
import { api, errorMessage } from "@/lib/api";
import { deleteDraft, useDrafts, useDraftSync, type Draft } from "@/lib/drafts";
import { photoToJpegBase64 } from "@/lib/image";
import { useAuth } from "@/app/auth";
import { Alert, AlertDescription } from "@/components/reui/alert";
import { Button } from "@/components/ui/button";
import { ItemDescription, ItemTitle } from "@/components/ui/item";
import { Spinner } from "@/components/ui/spinner";
import { PhotoTray, usePhotoTray } from "@/features/study/PhotoTray";
import { AiOffAlert, studyTime } from "@/features/study/parts";
import { DraftBadge, DraftThumb, RecordList, type RecordRow } from "@/features/study/RecordList";
import { useAiStatus } from "@/hooks/use-status";

/** 책읽기의 조회 열쇠 */
export const readingKeys = {
  all: ["reading"] as const,
  list: ["reading", "list"] as const,
  detail: (id: string) => ["reading", "detail", id] as const,
};

/** 준비한 책 한 줄 */
function readingRow(book: ReadingSummary): RecordRow {
  const title =
    book.title ||
    (book.status === "failed"
      ? "준비하지 못했습니다"
      : book.status === "preparing"
        ? "준비하는 중"
        : "책");
  return {
    id: book.id,
    name: `${title} (${studyTime(book.createdAt)})`,
    date: book.createdAt,
    to: `/study/reading/${book.id}`,
    thumb: <img src={api.readings.imageUrl(book.id)} alt="" loading="lazy" />,
    count: book.pageCount > 1 ? `${book.pageCount}면` : undefined,
    body: (
      <>
        <ItemTitle>
          <span className="truncate">{title}</span>
        </ItemTitle>
        {book.status === "preparing" ? (
          <ItemDescription className="flex items-center gap-1.5">
            <Spinner className="size-3.5" />
            {book.pagesDone < book.pageCount
              ? `글을 읽는 중 ${book.pagesDone} / ${book.pageCount}면`
              : `소리를 만드는 중 ${book.audioDone} / ${book.audioTotal}`}
          </ItemDescription>
        ) : book.status === "failed" ? (
          <ItemDescription className="text-destructive line-clamp-1">{book.error}</ItemDescription>
        ) : (
          <ItemDescription>문장 {book.sentenceCount}개</ItemDescription>
        )}
        <ItemDescription className="text-xs">{studyTime(book.createdAt)}</ItemDescription>
      </>
    ),
  };
}

/** 임시 저장해 둔 것 한 줄: 누르면 그 사진들을 다시 올려놓고 이어서 한다 */
function draftRow(draft: Draft, onOpen: () => void): RecordRow {
  return {
    id: draft.id,
    name: `임시 저장 (${studyTime(draft.updatedAt)})`,
    date: draft.updatedAt,
    onOpen,
    thumb: <DraftThumb file={draft.photos[0]} />,
    count: draft.photos.length > 1 ? `${draft.photos.length}장` : undefined,
    body: (
      <>
        <ItemTitle>
          <DraftBadge />
          <span className="truncate">준비 전</span>
        </ItemTitle>
        <ItemDescription>{draft.photos.length}장</ItemDescription>
        <ItemDescription className="text-xs">{studyTime(draft.updatedAt)}</ItemDescription>
      </>
    ),
  };
}

/** 책읽기: 읽을 책의 면들을 찍어 모아 준비를 시작하고, 기록을 본다 */
export function ReadingsPage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const tray = usePhotoTray(READING_PAGES_MAX);
  const { photos } = tray;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ai = useAiStatus();
  const list = useQuery({
    queryKey: readingKeys.list,
    queryFn: api.readings.list,
    // 준비가 나아가면 서버가 알려 주지만(실시간 연결), 연결이 끊겨 있을 때를 대비해 가끔 다시 묻는다
    refetchInterval: (q) => (q.state.data?.some((b) => b.status === "preparing") ? 6000 : false),
  });
  const aiOff = ai.data?.enabled === false;
  // 모으는 사진은 바뀔 때마다 이 기기에 임시 저장한다
  const userId = user?.id ?? "";
  const drafts = useDrafts("reading", userId);
  const draft = useDraftSync("reading", userId, photos);

  function openDraft(d: Draft) {
    draft.adopt(d);
    tray.replace(d.photos);
    setError(null);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function prepare() {
    setBusy(true);
    setError(null);
    try {
      // 한 장씩 줄인다 (한꺼번에 하면 휴대폰의 메모리가 모자랄 수 있다)
      const images: string[] = [];
      for (const p of photos) images.push(await photoToJpegBase64(p.file, photos.length > 1));
      const bytes = images.reduce((sum, i) => sum + (i.length * 3) / 4, 0);
      if (bytes > STUDY_UPLOAD_MAX_BYTES)
        throw new Error("사진들이 너무 큽니다. 장 수를 줄여 나눠 올려 주세요");
      const book = await api.readings.create(images);
      tray.clear();
      qc.setQueryData(readingKeys.detail(book.id), book);
      void qc.invalidateQueries({ queryKey: readingKeys.list });
      navigate(`/study/reading/${book.id}`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function removeRecords(ids: string[]) {
    const draftIds = new Set((drafts.data ?? []).map((d) => d.id));
    try {
      for (const id of ids) {
        if (draftIds.has(id)) await deleteDraft(id);
        else await api.readings.remove(id);
      }
    } finally {
      void qc.invalidateQueries({ queryKey: ["drafts"] });
      void qc.invalidateQueries({ queryKey: readingKeys.list });
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader back={{ to: "/study", label: "학습" }} title="책읽기" />

      <Panel as="section" className="flex flex-col gap-3">
        <PhotoTray tray={tray} disabled={busy || aiOff} label="읽을 책의 사진" shootLabel="책 찍기">
          {photos.length > 0 && (
            <Button size="lg" disabled={busy || aiOff} onClick={() => void prepare()}>
              {busy ? <Spinner /> : <BookCheck />}
              {busy ? "사진을 올리는 중" : "준비"}
            </Button>
          )}
        </PhotoTray>

        {aiOff && <AiOffAlert>AI 가 꺼져 있어 책을 준비할 수 없습니다.</AiOffAlert>}
        {(error ?? tray.notice ?? draft.error) && (
          <Alert variant="destructive">
            <CircleAlert />
            <AlertDescription>{error ?? tray.notice ?? draft.error}</AlertDescription>
          </Alert>
        )}
      </Panel>

      <RecordList
        title="기록"
        rows={[
          ...(drafts.data ?? [])
            .filter((d) => d.id !== draft.active)
            .map((d) => draftRow(d, () => openDraft(d))),
          ...(list.data ?? []).map(readingRow),
        ]}
        pending={list.isPending}
        error={list.isError ? errorMessage(list.error) : null}
        empty="아직 준비한 책이 없습니다."
        onDelete={removeRecords}
      />
    </div>
  );
}
