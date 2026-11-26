import { PageHeader } from "@/components/PageHeader";
import { Panel } from "@/components/Panel";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Camera, ChevronDown, CircleAlert, ImagePlus } from "lucide-react";
import {
  STUDY_IMAGES_MAX,
  STUDY_PASSAGES_MAX,
  STUDY_UPLOAD_MAX_BYTES,
  type StudySessionSummary,
} from "@famtable/shared";
import { api, errorMessage } from "@/lib/api";
import { deleteDraft, useDrafts, useDraftSync, type Draft } from "@/lib/drafts";
import { photoToJpegBase64 } from "@/lib/image";
import { useAuth } from "@/app/auth";
import { Alert, AlertDescription } from "@/components/reui/alert";
import { Badge } from "@/components/reui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { ItemDescription, ItemTitle } from "@/components/ui/item";
import { Spinner } from "@/components/ui/spinner";
import { PhotoGrid, usePhotoSources, usePhotoTray } from "./PhotoTray";
import { AiOffAlert, CountLine, studyTime } from "./parts";
import { DraftBadge, DraftThumb, RecordList, type RecordRow } from "./RecordList";
import { useAiStatus } from "@/hooks/use-status";

/** 채점한 기록 한 줄 */
function sessionRow(session: StudySessionSummary): RecordRow {
  const total = Object.values(session.counts).reduce((a, b) => a + b, 0);
  const title =
    session.status === "grading"
      ? "채점하는 중"
      : session.status === "failed"
        ? "채점하지 못했습니다"
        : session.title || "문제집";
  return {
    id: session.id,
    name: `${title} (${studyTime(session.createdAt)})`,
    date: session.createdAt,
    to: `/study/grade/${session.id}`,
    thumb: <img src={api.study.imageUrl(session.id)} alt="" loading="lazy" />,
    count: session.imageCount > 1 ? `${session.imageCount}장` : undefined,
    body: (
      <>
        <ItemTitle>
          <span className="truncate">{title}</span>
          {session.status === "done" && session.subject && (
            <span className="text-muted-foreground shrink-0 font-normal">{session.subject}</span>
          )}
        </ItemTitle>
        {session.status === "grading" ? (
          <ItemDescription className="flex items-center gap-1.5">
            <Spinner className="size-3.5" />
            {session.imageCount > 1
              ? `${session.imageCount}장 가운데 ${session.pagesDone}장 채점함`
              : "1~2분 걸릴 수 있습니다"}
          </ItemDescription>
        ) : session.status === "done" ? (
          total > 0 ? (
            <CountLine counts={session.counts} />
          ) : (
            <ItemDescription>문제를 찾지 못했습니다</ItemDescription>
          )
        ) : (
          <ItemDescription className="text-destructive line-clamp-1">
            {session.error}
          </ItemDescription>
        )}
        <ItemDescription className="text-xs">{studyTime(session.createdAt)}</ItemDescription>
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
    thumb: <DraftThumb file={draft.photos[0] ?? draft.passages[0]} />,
    count:
      draft.photos.length + draft.passages.length > 1
        ? `${draft.photos.length + draft.passages.length}장`
        : undefined,
    body: (
      <>
        <ItemTitle>
          <DraftBadge />
          <span className="truncate">채점 전</span>
        </ItemTitle>
        <ItemDescription>
          문제 {draft.photos.length}장
          {draft.passages.length > 0 && ` · 지문 ${draft.passages.length}장`}
        </ItemDescription>
        <ItemDescription className="text-xs">{studyTime(draft.updatedAt)}</ItemDescription>
      </>
    ),
  };
}

/** 문제집 채점: 문제집 사진을 모아 한 번에 채점을 시작하고, 지난 기록을 본다 */
export function StudyPage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const qc = useQueryClient();
  /** 채점할 사진들 (올릴 순서대로). 찍거나 고를 때마다 뒤에 붙는다 */
  const tray = usePhotoTray(STUDY_IMAGES_MAX);
  const sources = usePhotoSources(tray);
  const { photos, full } = tray;
  /**
   * 지문 사진들: 문제가 가리키는 글이나 자료를 따로 찍은 것. 채점하지 않고, 채점할 때 참고하라고 함께 보낸다.
   */
  const passageTray = usePhotoTray(STUDY_PASSAGES_MAX);
  const passageSources = usePhotoSources(passageTray);
  const passages = passageTray.photos;
  // 모으는 사진은 바뀔 때마다 이 기기에 임시 저장한다: 다른 메뉴로 가도 목록에 남아, 눌러서 이어 할 수 있다
  const userId = user?.id ?? "";
  const drafts = useDrafts("grade", userId);
  const draft = useDraftSync("grade", userId, photos, passages);
  /** 임시 저장해 둔 것을 이어서 한다: 그 사진들을 다시 올려놓는다 (지금 모으던 것은 임시 저장에 남는다) */
  function openDraft(d: Draft) {
    draft.adopt(d);
    tray.replace(d.photos);
    passageTray.replace(d.passages);
    setError(null);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }
  /** "사진 고르기"(휴대폰에 있는 사진을 골라 넣기)를 펼쳐 두었는가. 가끔 쓰는 것이라 평소에는 접어 둔다 */
  const [pickOpen, setPickOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ai = useAiStatus();
  const list = useQuery({
    queryKey: ["study", "sessions"],
    queryFn: api.study.sessions,
    // 채점이 끝나면 서버가 알려 주지만(실시간 연결), 연결이 끊겨 있을 때를 대비해 가끔 다시 묻는다
    refetchInterval: (q) => (q.state.data?.some((s) => s.status === "grading") ? 5000 : false),
  });
  const aiOff = ai.data?.enabled === false;
  /** 올리는 중이거나 채점할 수 없을 때 */
  const disabled = busy || aiOff;
  async function grade() {
    setBusy(true);
    setError(null);
    try {
      // 한 장씩 줄인다 (한꺼번에 하면 휴대폰의 메모리가 모자랄 수 있다)
      const images: string[] = [];
      const many = photos.length + passages.length > 1;
      for (const p of photos) images.push(await photoToJpegBase64(p.file, many));
      const passageImages: string[] = [];
      for (const p of passages) passageImages.push(await photoToJpegBase64(p.file, many));
      const bytes = [...images, ...passageImages].reduce((sum, i) => sum + (i.length * 3) / 4, 0);
      if (bytes > STUDY_UPLOAD_MAX_BYTES)
        throw new Error("사진들이 너무 큽니다. 장 수를 줄여 나눠 올려 주세요");
      const session = await api.study.create(images, passageImages);
      tray.clear();
      passageTray.clear();
      qc.setQueryData(["study", "session", session.id], session);
      void qc.invalidateQueries({ queryKey: ["study", "sessions"] });
      navigate(`/study/grade/${session.id}`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  /** 목록에서 고른 것들을 지운다: 임시 저장은 이 기기에서, 채점한 기록은 서버에서 */
  async function removeRecords(ids: string[]) {
    const draftIds = new Set((drafts.data ?? []).map((d) => d.id));
    try {
      for (const id of ids) {
        if (draftIds.has(id)) await deleteDraft(id);
        else await api.study.remove(id);
      }
    } finally {
      // 몇 개만 지우고 멈췄어도 지운 것은 목록에서 빠지게 한다
      void qc.invalidateQueries({ queryKey: ["drafts"] });
      void qc.invalidateQueries({ queryKey: ["study", "sessions"] });
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader back={{ to: "/study", label: "학습" }} title="문제집 채점" />

      <Panel as="section" className="flex flex-col gap-3">
        {/* 숨은 입력 칸과 (열려 있으면) 카메라: 문제 사진의 것과 지문 사진의 것 */}
        {sources.element}
        {passageSources.element}

        {/* 모은 사진들: ReUI 의 file-upload 예제 "Preview Cards"(c-file-upload-9)의 카드 격자 */}
        <PhotoGrid tray={tray} disabled={disabled} label="문제 사진" />
        <PhotoGrid tray={passageTray} disabled={disabled} label="지문 사진" />

        {photos.length > 0 && (
          <Button size="lg" disabled={disabled} onClick={grade}>
            {busy && <Spinner />}
            {busy
              ? "사진을 올리는 중"
              : photos.length > 1
                ? `${photos.length}장 함께 채점하기`
                : "채점하기"}
          </Button>
        )}

        {/*
          사진을 들이는 곳: 예제의 점선 올리기 칸 자리에 찍기 단추를 둔다 (이 화면은 카메라로 찍는 것이 먼저다).
          지문은 문제가 가리키는 글이나 자료로, 채점하지 않고 참고만 한다
        */}
        <div className="border-muted-foreground/25 relative rounded-lg border border-dashed p-6 text-center">
          <div className="flex flex-col items-center gap-4">
            <div className="bg-muted flex h-12 w-12 items-center justify-center rounded-full">
              <Camera className="text-muted-foreground h-5 w-5" />
            </div>
            <div className="flex flex-wrap justify-center gap-2">
              <Button
                variant={photos.length > 0 ? "outline" : "default"}
                disabled={disabled || full}
                onClick={sources.openCamera}
              >
                <Camera />
                {photos.length > 0 ? "문제 사진 더 찍기" : "문제 사진 찍기"}
              </Button>
              <Button
                variant="outline"
                disabled={disabled || passageTray.full}
                onClick={passageSources.openCamera}
              >
                <Camera />
                {passages.length > 0 ? "지문 사진 더 찍기" : "지문 사진 찍기"}
              </Button>
            </div>
            {/* 안내하는 글은 두지 않고, 모은 사진의 수와 올릴 수 있는 수만 보여 준다 */}
            {!aiOff && (
              <div className="flex flex-wrap justify-center gap-1.5">
                <Badge variant={full ? "warning-light" : "outline"}>
                  문제 {photos.length} / {STUDY_IMAGES_MAX}장
                </Badge>
                <Badge variant={passageTray.full ? "warning-light" : "outline"}>
                  지문 {passages.length} / {STUDY_PASSAGES_MAX}장
                </Badge>
              </div>
            )}
          </div>
        </div>

        {aiOff && <AiOffAlert>AI 가 꺼져 있어 채점할 수 없습니다.</AiOffAlert>}

        {/* 휴대폰에 있는 사진을 골라 넣기: 가끔 쓰는 것이라 접어 두고, 펼치면 단추가 나온다 */}
        <Collapsible open={pickOpen} onOpenChange={setPickOpen} className="flex flex-col gap-3">
          <CollapsibleTrigger asChild>
            <Button variant="ghost" size="sm" className="group/pick self-start">
              <ChevronDown className="transition-transform group-data-[state=open]/pick:rotate-180" />
              사진 고르기
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent className="flex flex-wrap gap-2">
            <Button variant="outline" disabled={disabled || full} onClick={sources.pick}>
              <ImagePlus />
              문제 사진 고르기
            </Button>
            <Button
              variant="outline"
              disabled={disabled || passageTray.full}
              onClick={passageSources.pick}
            >
              <ImagePlus />
              지문 사진 고르기
            </Button>
          </CollapsibleContent>
        </Collapsible>

        {(error ?? tray.notice ?? passageTray.notice ?? draft.error) && (
          <Alert variant="destructive">
            <CircleAlert />
            <AlertDescription>
              {error ?? tray.notice ?? passageTray.notice ?? draft.error}
            </AlertDescription>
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
          ...(list.data ?? []).map(sessionRow),
        ]}
        pending={list.isPending}
        error={list.isError ? errorMessage(list.error) : null}
        empty="아직 채점한 문제집이 없습니다."
        onDelete={removeRecords}
      />
    </div>
  );
}
