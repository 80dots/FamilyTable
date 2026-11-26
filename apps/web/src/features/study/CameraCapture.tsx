import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { Badge } from "@/components/reui/badge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

/**
 * 화면 안의 카메라: 셔터를 누를 때마다 바로 한 장씩 모은다 (찍고 확인하고를 되풀이하지 않는다).
 * 휴대폰의 카메라 앱을 여는 방식(<input capture>)은 한 장 찍을 때마다 "사진 사용"을 눌러야 해서,
 * 여러 면을 이어 찍을 때는 이쪽을 쓴다. 카메라는 https(와 localhost)에서만 열 수 있다.
 */

/** 화면 안의 카메라를 쓸 수 있는가 */
export function inAppCameraSupported(): boolean {
  return window.isSecureContext && typeof navigator.mediaDevices?.getUserMedia === "function";
}

export function CameraCapture({
  shots,
  room,
  onShot,
  onClose,
  onFallback,
}: {
  /** 지금까지 모은 사진 (작게 보여 준다) */
  shots: { key: number; url: string }[];
  /** 더 찍을 수 있는 장 수 */
  room: number;
  onShot: (file: File) => void;
  onClose: () => void;
  /** 카메라를 열지 못했을 때: 휴대폰의 카메라 앱으로 찍는다 */
  onFallback: () => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const shutterRef = useRef<HTMLButtonElement>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** 찍는 순간 화면을 잠깐 희게 한다 (찍혔다는 표시) */
  const [flash, setFlash] = useState(false);

  // 카메라를 열고, 닫을 때 끈다
  useEffect(() => {
    let stream: MediaStream | null = null;
    let cancelled = false;
    navigator.mediaDevices
      .getUserMedia({
        audio: false,
        // 뒤쪽 카메라로, 글씨가 읽히게 되도록 크게 (기기가 줄 수 있는 만큼만 준다)
        video: {
          facingMode: { ideal: "environment" },
          width: { ideal: 2560 },
          height: { ideal: 1440 },
        },
      })
      .then((s) => {
        if (cancelled) {
          s.getTracks().forEach((t) => t.stop());
          return;
        }
        stream = s;
        const video = videoRef.current;
        if (!video) return;
        video.srcObject = s;
        return video.play();
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const name = err instanceof DOMException ? err.name : "";
        setError(
          name === "NotAllowedError"
            ? "카메라를 쓸 수 없게 막혀 있습니다. 브라우저의 사이트 설정에서 카메라를 허용해 주세요."
            : name === "NotFoundError"
              ? "이 기기에서 카메라를 찾지 못했습니다."
              : "카메라를 열지 못했습니다.",
        );
      });
    return () => {
      cancelled = true;
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  // 뒤의 화면이 따라 움직이지 않게 하고, Esc 로 닫는다
  useEffect(() => {
    const before = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    shutterRef.current?.focus();
    return () => {
      document.body.style.overflow = before;
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  function shoot() {
    const video = videoRef.current;
    if (!video || !video.videoWidth || busy || room <= 0) return;
    setBusy(true);
    // 지금 보이는 장면을 그대로 한 장으로 (크기는 올릴 때 다시 줄인다)
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext("2d")?.drawImage(video, 0, 0);
    setFlash(true);
    window.setTimeout(() => setFlash(false), 120);
    navigator.vibrate?.(30);
    canvas.toBlob(
      (blob) => {
        setBusy(false);
        if (blob) onShot(new File([blob], `camera-${Date.now()}.jpg`, { type: "image/jpeg" }));
      },
      "image/jpeg",
      0.92,
    );
  }

  return createPortal(
    // 카메라 화면은 테마와 관계없이 늘 검은 바탕이다.
    // 화면 전체를 덮는 찍는 화면이라 Dialog 를 쓰지 않고 직접 덮는다 (fixed inset-0): 영상이 화면 끝까지 차야 한다.
    // 셔터 단추도 ReUI·shadcn 에 맞는 부품이 없어 직접 그린다 (크고 둥근 흰 단추)
    <div
      role="dialog"
      aria-modal="true"
      aria-label="문제집 찍기"
      className="fixed inset-0 z-50 flex flex-col bg-black text-white"
      style={{
        paddingTop: "env(safe-area-inset-top)",
        paddingBottom: "env(safe-area-inset-bottom)",
      }}
    >
      <div className="flex items-center justify-between gap-3 px-3 py-2">
        <Button
          variant="ghost"
          size="icon-lg"
          aria-label="카메라 닫기"
          onClick={onClose}
          className="rounded-full text-white hover:bg-white/15 hover:text-white"
        >
          <X />
        </Button>
        <p role="status" className="text-sm font-medium">
          {shots.length > 0 ? `${shots.length}장 찍음` : "한 면씩 이어서 찍으세요"}
          {room > 0 ? ` · ${room}장 더 찍을 수 있음` : " · 더 찍을 수 없음"}
        </p>
        <span className="size-9" />
      </div>

      <div className="relative min-h-0 flex-1">
        <video
          ref={videoRef}
          playsInline
          muted
          autoPlay
          onPlaying={() => setReady(true)}
          className="absolute inset-0 size-full object-contain"
        />
        {flash && <div className="absolute inset-0 bg-white/80" />}
        {error ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 p-6 text-center">
            <p role="alert">{error}</p>
            <Button variant="secondary" onClick={onFallback}>
              카메라 앱으로 찍기
            </Button>
          </div>
        ) : (
          !ready && (
            <div className="absolute inset-0 flex items-center justify-center">
              <Spinner className="size-7" />
            </div>
          )
        )}
      </div>

      {shots.length > 0 && (
        <ul aria-label="찍은 사진" className="flex gap-2 overflow-x-auto px-3 pt-3">
          {shots.map((s, i) => (
            <li key={s.key} className="relative shrink-0">
              <img
                src={s.url}
                alt={`${i + 1}번째 사진`}
                className="size-14 rounded-md border border-white/30 object-cover"
              />
              <Badge variant="invert" size="sm" className="absolute top-0.5 left-0.5">
                {i + 1}
              </Badge>
            </li>
          ))}
        </ul>
      )}

      <div className="grid grid-cols-3 items-center px-4 py-4">
        <span />
        <button
          ref={shutterRef}
          type="button"
          aria-label="사진 찍기"
          disabled={!ready || busy || room <= 0 || error !== null}
          onClick={shoot}
          className="size-18 justify-self-center rounded-full border-4 border-white bg-white/90 outline-none transition-transform focus-visible:ring-4 focus-visible:ring-white/60 active:scale-95 disabled:opacity-40"
        />
        <Button className="justify-self-end" size="lg" onClick={onClose}>
          {shots.length > 0 ? `완료 (${shots.length}장)` : "닫기"}
        </Button>
      </div>
    </div>,
    document.body,
  );
}
