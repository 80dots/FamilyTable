import { useCallback, useEffect, useRef, useState } from "react";

/**
 * 마이크로 말을 녹음한다 (받아 적기에 쓴다).
 * 마이크는 https 로 접속했을 때만 쓸 수 있다 (내부망의 http 주소에서는 브라우저가 내주지 않는다).
 */

/** 한 번에 녹음하는 최대 시간. 지나면 스스로 멈춘다 */
const MAX_MS = 45_000;
/** 크롬·안드로이드는 WebM, 사파리는 MP4 로 녹음한다 */
const TYPES = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"];

export function recorderSupported(): boolean {
  return typeof MediaRecorder !== "undefined" && !!navigator.mediaDevices?.getUserMedia;
}

export function useRecorder(onDone: (recording: Blob) => void) {
  const [recording, setRecording] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const timerRef = useRef<number | undefined>(undefined);
  const doneRef = useRef(onDone);
  doneRef.current = onDone;

  const stop = useCallback(() => {
    window.clearTimeout(timerRef.current);
    const r = recorderRef.current;
    if (r && r.state !== "inactive") r.stop();
  }, []);

  const start = useCallback(async () => {
    setError(null);
    if (!recorderSupported()) {
      setError("이 브라우저에서는 마이크를 쓸 수 없습니다 (https 주소로 접속해야 합니다)");
      return;
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      setError("마이크를 쓸 수 없습니다. 브라우저에서 마이크 권한을 허용해 주세요");
      return;
    }
    const mimeType = TYPES.find((t) => MediaRecorder.isTypeSupported(t));
    const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
    const chunks: Blob[] = [];
    recorder.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.push(e.data);
    };
    recorder.onstop = () => {
      // 마이크를 놓아준다 (브라우저의 녹음 표시가 꺼진다)
      stream.getTracks().forEach((t) => t.stop());
      recorderRef.current = null;
      setRecording(false);
      const blob = new Blob(chunks, { type: recorder.mimeType || mimeType || "audio/webm" });
      if (blob.size > 0) doneRef.current(blob);
    };
    recorderRef.current = recorder;
    recorder.start();
    setRecording(true);
    timerRef.current = window.setTimeout(stop, MAX_MS);
  }, [stop]);

  // 화면을 떠나면 녹음을 버리고 마이크를 놓는다
  useEffect(
    () => () => {
      window.clearTimeout(timerRef.current);
      const r = recorderRef.current;
      if (r && r.state !== "inactive") {
        r.onstop = null;
        r.stream.getTracks().forEach((t) => t.stop());
        r.stop();
      }
    },
    [],
  );

  return { recording, error, start, stop };
}
