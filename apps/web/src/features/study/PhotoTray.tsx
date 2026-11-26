import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type ReactElement,
  type ReactNode,
} from "react";
import { Camera, ImagePlus, X } from "lucide-react";
import { Badge } from "@/components/reui/badge";
import { Button } from "@/components/ui/button";
import { CameraCapture, inAppCameraSupported } from "./CameraCapture";

/**
 * 올리려고 사진을 모으는 곳: 찍거나(화면 안의 카메라로 이어서) 골라서 한 장씩 뒤에 붙이고, 빼기도 한다.
 * 문제집 채점과 책 번역이 함께 쓴다.
 *
 * 조각으로 되어 있다: 모은 사진들(usePhotoTray), 사진을 들이는 길(usePhotoSources: 카메라와 사진 고르기),
 * 모은 사진의 목록(PhotoGrid), 그리고 이것들에 단추를 붙여 한 덩어리로 만든 것(PhotoTray).
 * 문제집 채점은 사진 모으는 곳이 둘(문제, 지문)이고 단추를 따로 놓아서 조각을 쓴다.
 */

/** 모아 둔 사진 한 장 */
export interface TrayPhoto {
  key: number;
  file: File;
  /** 미리 보기용 주소 (쓰고 나면 놓아준다) */
  url: string;
}

let photoKey = 0;

export interface PhotoTrayState {
  /** 모은 사진들 (올릴 순서대로) */
  photos: TrayPhoto[];
  max: number;
  full: boolean;
  /** 다 넣지 못했을 때의 안내 */
  notice: string | null;
  add(files: File[]): void;
  remove(photo: TrayPhoto): void;
  /** 다 올렸다: 모두 비운다 */
  clear(): void;
  /** 모은 것을 이 사진들로 통째로 바꾼다 (임시 저장해 둔 것을 이어 할 때) */
  replace(files: File[]): void;
}

export function usePhotoTray(max: number): PhotoTrayState {
  const [photos, setPhotos] = useState<TrayPhoto[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const ref = useRef(photos);
  ref.current = photos;
  // 화면을 떠날 때 미리 보기 주소를 놓아준다
  useEffect(() => () => ref.current.forEach((p) => URL.revokeObjectURL(p.url)), []);

  const add = useCallback(
    (files: File[]) => {
      if (files.length === 0) return;
      const room = Math.max(0, max - ref.current.length);
      setNotice(
        files.length > room ? `한 번에 ${max}장까지 올립니다. 앞의 ${room}장만 넣었습니다` : null,
      );
      const added = files
        .slice(0, room)
        .map((file) => ({ key: ++photoKey, file, url: URL.createObjectURL(file) }));
      // 이어서 바로 또 불려도(카메라로 빠르게 찍을 때) 남은 자리를 바르게 센다
      ref.current = [...ref.current, ...added];
      setPhotos(ref.current);
    },
    [max],
  );
  const remove = useCallback((photo: TrayPhoto) => {
    URL.revokeObjectURL(photo.url);
    ref.current = ref.current.filter((p) => p !== photo);
    setPhotos(ref.current);
    setNotice(null);
  }, []);
  const clear = useCallback(() => {
    ref.current.forEach((p) => URL.revokeObjectURL(p.url));
    ref.current = [];
    setPhotos([]);
    setNotice(null);
  }, []);
  const replace = useCallback(
    (files: File[]) => {
      ref.current.forEach((p) => URL.revokeObjectURL(p.url));
      ref.current = files
        .slice(0, max)
        .map((file) => ({ key: ++photoKey, file, url: URL.createObjectURL(file) }));
      setPhotos(ref.current);
      setNotice(null);
    },
    [max],
  );
  return { photos, max, full: photos.length >= max, notice, add, remove, clear, replace };
}

/** 사진을 들이는 길: 카메라로 찍기와, 휴대폰에 있는 사진 고르기 */
export interface PhotoSources {
  /** 찍기: 화면 안의 카메라를 쓸 수 있으면 그것으로(이어서 찍기), 아니면 휴대폰의 카메라 앱으로(한 장씩) */
  openCamera(): void;
  /** 휴대폰에 있는 사진을 고른다 */
  pick(): void;
  /** 화면 어딘가에 한 번 그려 두어야 하는 것 (숨은 입력 칸과, 열려 있을 때의 카메라) */
  element: ReactElement;
}

/**
 * 사진을 들이는 길을 마련한다. 찍기·고르기 단추를 어디에 어떻게 놓을지는 쓰는 쪽이 정한다
 * (한 덩어리로 된 것이 필요하면 아래의 PhotoTray 를 쓴다)
 */
export function usePhotoSources(tray: PhotoTrayState): PhotoSources {
  const { photos, max } = tray;
  const cameraRef = useRef<HTMLInputElement>(null);
  const pickRef = useRef<HTMLInputElement>(null);
  /** 화면 안의 카메라를 열어 두었는가 (이어서 여러 장 찍기) */
  const [camera, setCamera] = useState(false);
  const closeCamera = useCallback(() => setCamera(false), []);

  function onPicked(e: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    // 같은 사진을 다시 골라도 반응하게 비워 둔다
    e.target.value = "";
    tray.add(files);
  }

  /** 화면 안의 카메라로 한 장 찍었다 → 바로 뒤에 붙인다 */
  function onShot(file: File) {
    tray.add([file]);
    // 마지막 장을 찍었으면 카메라를 닫는다
    if (photos.length + 1 >= max) setCamera(false);
  }

  const element = (
    <>
      {/* capture 가 있으면 휴대폰의 카메라 앱이 열린다 (한 번에 한 장). 화면 안의 카메라를 못 쓸 때만 쓴다 */}
      <input
        ref={cameraRef}
        type="file"
        accept="image/*"
        capture="environment"
        hidden
        onChange={onPicked}
      />
      <input ref={pickRef} type="file" accept="image/*" multiple hidden onChange={onPicked} />
      {camera && (
        <CameraCapture
          shots={photos}
          room={max - photos.length}
          onShot={onShot}
          onClose={closeCamera}
          onFallback={() => {
            setCamera(false);
            cameraRef.current?.click();
          }}
        />
      )}
    </>
  );
  return {
    openCamera() {
      if (inAppCameraSupported()) setCamera(true);
      else cameraRef.current?.click();
    },
    pick: () => pickRef.current?.click(),
    element,
  };
}

/** 파일의 크기를 읽기 좋게: "1.2 MB" */
function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * 모은 사진들: 미리 보기 카드로 늘어놓고, 하나씩 뺄 수 있다. 사진이 없으면 아무것도 그리지 않는다.
 * ReUI 의 file-upload 예제 "Preview Cards"(c-file-upload-9)의 구성이다: 머리줄(이름과 장 수),
 * 정사각형 미리 보기와 그 아래의 이름·크기, 귀퉁이의 둥근 빼기 단추.
 * 예제와 다른 곳: 휴대폰에서는 한 줄에 셋씩 놓고(예제는 하나씩), 빼기 단추가 늘 보인다(예제는 마우스를 올릴 때만),
 * 한 번에 모두 빼는 단추는 두지 않는다 (잘못 눌러 찍어 둔 것을 잃지 않게).
 */
export function PhotoGrid({
  tray,
  disabled,
  label,
  badge,
}: {
  tray: PhotoTrayState;
  /** 올리는 중이거나 쓸 수 없을 때 */
  disabled: boolean;
  /** 목록의 이름: "채점할 사진" */
  label: string;
  /** 사진마다 귀퉁이에 덧붙일 것 (글자를 찾는 중 표시 등) */
  badge?: (photo: TrayPhoto) => ReactNode;
}) {
  const { photos } = tray;
  if (photos.length === 0) return null;
  return (
    <div className="space-y-4">
      <h3 className="text-sm font-medium">
        {label} ({photos.length})
      </h3>
      <ul aria-label={label} className="grid grid-cols-3 gap-4 sm:grid-cols-4 lg:grid-cols-6">
        {photos.map((p, i) => (
          <li key={p.key} className="group/item relative">
            <Button
              variant="outline"
              size="icon"
              aria-label={`${label} ${i + 1}번째 빼기`}
              disabled={disabled}
              onClick={() => tray.remove(p)}
              className="absolute -end-2 -top-2 z-10 size-6 rounded-full dark:bg-zinc-800 hover:dark:bg-zinc-700"
            >
              <X className="size-3.5" />
            </Button>
            <div className="bg-card relative overflow-hidden rounded-lg border transition-colors">
              <div className="bg-muted border-border relative aspect-square border-b">
                <img src={p.url} alt={`${i + 1}번째 사진`} className="h-full w-full object-cover" />
                {badge?.(p)}
              </div>
              <div className="p-3">
                <div className="space-y-1">
                  <p className="truncate text-sm font-medium">{i + 1}번째</p>
                  <span className="text-muted-foreground text-xs">{formatBytes(p.file.size)}</span>
                </div>
              </div>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** 사진 모으기를 한 덩어리로: 모은 사진들, (올리기 단추), 찍기와 고르기 단추, 장 수. 책 번역·책읽기·시간표가 쓴다 */
export function PhotoTray({
  tray,
  disabled,
  label,
  shootLabel,
  badge,
  children,
}: {
  tray: PhotoTrayState;
  /** 올리는 중이거나 쓸 수 없을 때 */
  disabled: boolean;
  /** 모은 사진 목록의 이름: "번역할 사진" */
  label: string;
  /** 처음 찍기 단추의 글: "책 찍기" */
  shootLabel: string;
  /** 사진마다 귀퉁이에 덧붙일 것 (글자를 찾는 중 표시 등) */
  badge?: (photo: TrayPhoto) => ReactNode;
  /** 사진들과 찍기 단추 사이에 놓을 것 (올리기 단추) */
  children?: ReactNode;
}) {
  const { photos, full } = tray;
  const sources = usePhotoSources(tray);
  return (
    <>
      {sources.element}
      <PhotoGrid tray={tray} disabled={disabled} label={label} badge={badge} />

      {children}

      {/*
        사진을 들이는 곳: 예제(c-file-upload-9)의 점선 올리기 칸 자리에 찍기와 고르기 단추를 두고,
        모은 사진의 수와 한 번에 올릴 수 있는 수를 배지로 보인다 (안내하는 글은 두지 않는다)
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
              {photos.length > 0 ? "더 찍기" : shootLabel}
            </Button>
            <Button variant="outline" disabled={disabled || full} onClick={sources.pick}>
              <ImagePlus />
              {photos.length > 0 ? "사진 더 고르기" : "사진 고르기"}
            </Button>
          </div>
          <Badge
            variant={full ? "warning-light" : "outline"}
            aria-label={`사진 ${photos.length}장, 한 번에 ${tray.max}장까지`}
          >
            {photos.length} / {tray.max}장
          </Badge>
        </div>
      </div>
    </>
  );
}
