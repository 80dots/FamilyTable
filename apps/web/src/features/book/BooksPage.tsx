import { PageHeader } from "@/components/PageHeader";
import { Panel } from "@/components/Panel";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleAlert, Info, Languages } from "lucide-react";
import {
  BOOK_PAGES_MAX,
  STUDY_IMAGE_MAX_BYTES,
  STUDY_UPLOAD_MAX_BYTES,
  type BookLayout,
  type BookSummary,
  type CreateBook,
} from "@famtable/shared";
import { api, errorMessage } from "@/lib/api";
import { deleteDraft, useDrafts, useDraftSync, type Draft } from "@/lib/drafts";
import { COMPACT_SIZES, photoCanvas, shrinkPhoto } from "@/lib/image";
import { recognizePage, releaseOcr, warmOcr } from "@/lib/ocr";
import { unlockSpeech } from "@/lib/speech";
import { useAuth } from "@/app/auth";
import { Alert, AlertDescription } from "@/components/reui/alert";
import { Badge } from "@/components/reui/badge";
import { Button } from "@/components/ui/button";
import { ItemDescription, ItemTitle } from "@/components/ui/item";
import { Spinner } from "@/components/ui/spinner";
import { PhotoTray, usePhotoTray, type TrayPhoto } from "@/features/study/PhotoTray";
import { AiOffAlert, studyTime } from "@/features/study/parts";
import { DraftBadge, DraftThumb, RecordList, type RecordRow } from "@/features/study/RecordList";
import { bookKeys } from "./keys";
import { useAiStatus, useVoiceStatus } from "@/hooks/use-status";

/** 글자를 찾을 때 쓰는 그림의 긴 변 (px). 올리는 사진(1600)보다 크게 해서 작은 글자도 읽는다 */
const OCR_SIDE = 2200;

/** 번역한 책 한 줄 */
function bookRow(book: BookSummary): RecordRow {
  const title = book.title || (book.status === "failed" ? "번역하지 못했습니다" : "번역하는 중");
  return {
    id: book.id,
    name: `${title} (${studyTime(book.createdAt)})`,
    date: book.createdAt,
    to: `/study/books/${book.id}`,
    thumb: <img src={api.books.imageUrl(book.id, 1)} alt="" loading="lazy" />,
    count: book.pageCount > 1 ? `${book.pageCount}면` : undefined,
    body: (
      <>
        <ItemTitle>
          <span className="truncate">{title}</span>
          {book.language && (
            <span className="text-muted-foreground shrink-0 font-normal">{book.language}</span>
          )}
        </ItemTitle>
        {book.status === "translating" ? (
          <ItemDescription className="flex items-center gap-1.5">
            <Spinner className="size-3.5" />
            {book.pageCount > 1
              ? `${book.pageCount}면 가운데 ${book.pagesDone}면 번역함`
              : "1~2분 걸릴 수 있습니다"}
          </ItemDescription>
        ) : (
          book.status === "failed" && (
            <ItemDescription className="text-destructive line-clamp-1">
              {book.error}
            </ItemDescription>
          )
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
          <span className="truncate">번역 전</span>
        </ItemTitle>
        <ItemDescription>{draft.photos.length}장</ItemDescription>
        <ItemDescription className="text-xs">{studyTime(draft.updatedAt)}</ItemDescription>
      </>
    ),
  };
}

/** 사진 한 장에서 글자를 찾은 결과. 찾는 중이면 "busy", 찾지 못했으면(엔진을 못 띄웠거나 글자가 없으면) 0 */
type Found = "busy" | number;

/** 책 번역: 책의 면들을 찍어 모아 번역을 시작하고, 기록을 본다 */
export function BooksPage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const tray = usePhotoTray(BOOK_PAGES_MAX);
  const { photos } = tray;
  /** 올리는 중이면 무엇을 하고 있는지 */
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** 사진마다 글자를 찾는 일 (사진을 넣자마자 시작해, 번역을 누를 때 덜 기다리게 한다) */
  const jobs = useRef(new Map<number, Promise<BookLayout>>());
  const [found, setFound] = useState<Record<number, Found>>({});
  const ai = useAiStatus();
  const voice =
    useVoiceStatus().data?.enabled === true;
  const list = useQuery({
    queryKey: bookKeys.list,
    queryFn: api.books.list,
    // 번역이 끝나면 서버가 알려 주지만(실시간 연결), 연결이 끊겨 있을 때를 대비해 가끔 다시 묻는다
    refetchInterval: (q) => (q.state.data?.some((b) => b.status === "translating") ? 6000 : false),
  });
  const aiOff = ai.data?.enabled === false;
  // 모으는 사진은 바뀔 때마다 이 기기에 임시 저장한다: 다른 메뉴로 가도 목록에 남아, 눌러서 이어 할 수 있다
  const userId = user?.id ?? "";
  const drafts = useDrafts("book", userId);
  const draft = useDraftSync("book", userId, photos);
  /** 임시 저장해 둔 것을 이어서 한다: 그 사진들을 다시 올려놓는다 (글자는 다시 찾는다) */
  function openDraft(d: Draft) {
    draft.adopt(d);
    tray.replace(d.photos);
    setError(null);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }
  /** 목록에서 고른 것들을 지운다: 임시 저장은 이 기기에서, 번역한 책은 서버에서 */
  async function removeRecords(ids: string[]) {
    const draftIds = new Set((drafts.data ?? []).map((d) => d.id));
    try {
      for (const id of ids) {
        if (draftIds.has(id)) await deleteDraft(id);
        else await api.books.remove(id);
      }
    } finally {
      // 몇 개만 지우고 멈췄어도 지운 것은 목록에서 빠지게 한다
      void qc.invalidateQueries({ queryKey: ["drafts"] });
      void qc.invalidateQueries({ queryKey: bookKeys.list });
    }
  }

  // 화면을 떠나면 글자 인식 엔진을 내린다
  useEffect(() => releaseOcr, []);

  // 새로 넣은 사진마다 글자를 찾기 시작한다 (한 장씩 차례로 돈다)
  useEffect(() => {
    for (const p of photos) {
      if (jobs.current.has(p.key)) continue;
      const job = photoCanvas(p.file, OCR_SIDE).then(recognizePage);
      jobs.current.set(p.key, job);
      setFound((f) => ({ ...f, [p.key]: "busy" }));
      job.then(
        (layout) => setFound((f) => ({ ...f, [p.key]: layout.words.length })),
        () => setFound((f) => ({ ...f, [p.key]: 0 })),
      );
    }
  }, [photos]);

  async function translate() {
    setBusy("준비하는 중");
    setError(null);
    // 번역이 끝나면 스스로 읽어 줄 수 있게, 누른 지금 재생기를 열어 둔다
    if (voice) unlockSpeech();
    try {
      const pages: CreateBook["pages"] = [];
      let bytes = 0;
      for (const [i, p] of photos.entries()) {
        setBusy(
          photos.length > 1 ? `글자를 찾는 중 (${i + 1}/${photos.length})` : "글자를 찾는 중",
        );
        // 글자를 찾지 못해도 번역은 된다 (사진 위의 표시만 없다)
        const layout = await (jobs.current.get(p.key) ?? Promise.reject(new Error("no job"))).catch(
          (): BookLayout => ({ angle: 0, lines: [], words: [] }),
        );
        // 한 장씩 줄인다 (한꺼번에 하면 휴대폰의 메모리가 모자랄 수 있다)
        const shrunk = await shrinkPhoto(p.file, COMPACT_SIZES, STUDY_IMAGE_MAX_BYTES);
        bytes += (shrunk.base64.length * 3) / 4;
        pages.push({ image: shrunk.base64, width: shrunk.width, height: shrunk.height, ...layout });
      }
      if (bytes > STUDY_UPLOAD_MAX_BYTES)
        throw new Error("사진들이 너무 큽니다. 장 수를 줄여 나눠 올려 주세요");
      setBusy("사진을 올리는 중");
      const book = await api.books.create({ pages });
      tray.clear();
      jobs.current.clear();
      setFound({});
      qc.setQueryData(bookKeys.detail(book.id), book);
      void qc.invalidateQueries({ queryKey: bookKeys.list });
      // 번역이 끝나는 대로 읽어 주기 시작한다
      navigate(`/study/books/${book.id}`, { state: { autoplay: true } });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  /** 사진의 귀퉁이에: 글자를 찾는 중이거나, 찾지 못했음 */
  function badge(p: TrayPhoto) {
    const state = found[p.key];
    if (state === "busy")
      return (
        <Badge
          role="status"
          aria-label="글자를 찾는 중"
          variant="outline"
          className="bg-background absolute right-1 bottom-1"
        >
          <Spinner data-icon="inline-start" />
        </Badge>
      );
    if (state === 0)
      return (
        <Badge variant="warning-light" className="absolute inset-x-1 bottom-1 w-auto">
          글자 못 찾음
        </Badge>
      );
    return null;
  }

  const noWords = photos.some((p) => found[p.key] === 0);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader back={{ to: "/study", label: "학습" }} title="책 번역" />

      <Panel as="section" className="flex flex-col gap-3">
        <div
          // 첫 사진을 넣기 전에 글자 인식 엔진을 받아 두기 시작한다
          onPointerDownCapture={warmOcr}
          className="flex flex-col gap-3"
        >
          <PhotoTray
            tray={tray}
            disabled={busy !== null || aiOff}
            label="번역할 사진"
            shootLabel="책 찍기"
            badge={badge}
          >
            {photos.length > 0 && (
              <Button size="lg" disabled={busy !== null || aiOff} onClick={translate}>
                {busy !== null ? <Spinner /> : <Languages />}
                {busy ?? (photos.length > 1 ? `${photos.length}면 번역하기` : "번역하기")}
              </Button>
            )}
          </PhotoTray>
        </div>

        {aiOff && <AiOffAlert>AI 가 꺼져 있어 번역할 수 없습니다.</AiOffAlert>}
        {noWords && (
          <Alert>
            <Info />
            <AlertDescription>
              글자의 자리를 찾지 못한 사진이 있습니다. 번역은 되지만, 그 사진 위에는 읽는 곳이
              표시되지 않고 낱말을 누를 수 없습니다. 글자의 자리는 영어처럼 라틴 글자로 된 책에서만
              찾습니다.
            </AlertDescription>
          </Alert>
        )}
        {(error ?? tray.notice ?? draft.error) && (
          <Alert variant="destructive">
            <CircleAlert />
            <AlertDescription>{error ?? tray.notice ?? draft.error}</AlertDescription>
          </Alert>
        )}
      </Panel>

      <RecordList
        title="기록"
        // 임시 저장해 둔 것이 먼저 온다 (지금 위에서 모으고 있는 것은 뺀다)
        rows={[
          ...(drafts.data ?? [])
            .filter((d) => d.id !== draft.active)
            .map((d) => draftRow(d, () => openDraft(d))),
          ...(list.data ?? []).map(bookRow),
        ]}
        pending={list.isPending}
        error={list.isError ? errorMessage(list.error) : null}
        empty="아직 번역한 책이 없습니다."
        onDelete={removeRecords}
      />
    </div>
  );
}
