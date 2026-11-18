import { useSyncExternalStore } from "react";

/**
 * 화면 테마 (이 기기에 저장). "system" 은 기기의 다크 모드 설정을 따른다.
 * 실제 적용은 <html> 의 .dark 클래스로 한다. 첫 화면이 깜빡이지 않도록 index.html 의 인라인 스크립트가
 * 같은 규칙으로 먼저 적용하므로, 저장 키와 규칙을 바꾸면 그쪽도 함께 바꿔야 한다.
 */
export type Theme = "system" | "light" | "dark";

const KEY = "famtable.theme";
/** 브라우저 주소창·상태 표시줄 색 (화면 바탕색과 같게) */
const BAR = { light: "#ffffff", dark: "#0a0a0a" };
const listeners = new Set<() => void>();
const media = window.matchMedia("(prefers-color-scheme: dark)");

export function getTheme(): Theme {
  try {
    const v = localStorage.getItem(KEY);
    if (v === "light" || v === "dark") return v;
  } catch {
    /* 저장소를 못 쓰면 시스템 설정을 따른다 */
  }
  return "system";
}

function apply() {
  const theme = getTheme();
  const dark = theme === "dark" || (theme === "system" && media.matches);
  document.documentElement.classList.toggle("dark", dark);
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (meta) meta.content = dark ? BAR.dark : BAR.light;
}

export function setTheme(theme: Theme) {
  try {
    if (theme === "system") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, theme);
  } catch {
    /* 저장하지 못해도 이번 실행에는 적용한다 */
  }
  apply();
  listeners.forEach((fn) => fn());
}

/** 앱 시작 시 한 번 호출: 테마를 적용하고 기기 설정 변경을 따라간다 */
export function initTheme() {
  apply();
  media.addEventListener("change", apply);
  // 다른 탭에서 바꾼 설정도 반영
  window.addEventListener("storage", (e) => {
    if (e.key !== KEY) return;
    apply();
    listeners.forEach((fn) => fn());
  });
}

export function useTheme(): Theme {
  return useSyncExternalStore((fn) => {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }, getTheme);
}
