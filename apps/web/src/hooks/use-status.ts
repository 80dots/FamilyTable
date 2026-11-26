import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";

/** AI 가 켜져 있는지 (설정 → AI). 여러 화면이 같은 열쇠로 나눠 쓴다: 설정을 바꾸면 이 열쇠를 다시 받는다 */
export const AI_STATUS_KEY = ["ai", "status"] as const;
/** 목소리(Fish Audio)를 쓸 수 있는지 (설정 → 목소리) */
export const VOICE_STATUS_KEY = ["voice", "status"] as const;

/** AI 의 상태. staleTime 은 화면마다 달리 줄 수 있다 (주지 않으면 앱의 기본) */
export function useAiStatus(staleTime?: number) {
  return useQuery({ queryKey: AI_STATUS_KEY, queryFn: api.ai.status, ...(staleTime !== undefined ? { staleTime } : {}) });
}

/** 목소리의 상태 */
export function useVoiceStatus() {
  return useQuery({ queryKey: VOICE_STATUS_KEY, queryFn: api.voice.status });
}
