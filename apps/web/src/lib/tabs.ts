import { useMemo, useSyncExternalStore } from "react";
import { menuOf, MENUS, type MenuItem } from "@/app/menu";

/**
 * 휴대폰의 아래 탭에 넣을 메뉴와 그 순서 (이 기기에 저장. 다른 화면 설정처럼 계정이 아니라 기기에 딸린다).
 * 맨 오른쪽의 "더보기"는 늘 있고, 여기에 넣지 않은 메뉴와 설정은 그 안에 나온다.
 */

/** 탭에 넣을 수 있는 메뉴의 수 ("더보기"까지 다섯 칸) */
export const TABS_MAX = 4;
export const DEFAULT_TABS: readonly string[] = ["home", "chat", "ledger", "study"];

const KEY = "famtable.tabs";
const listeners = new Set<() => void>();
let current: readonly string[] = read();

/** 아는 메뉴만, 겹치지 않게, 넣을 수 있는 수까지 */
function clean(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const out: string[] = [];
  for (const id of value)
    if (typeof id === "string" && menuOf(id) && !out.includes(id) && out.length < TABS_MAX)
      out.push(id);
  return out;
}

function read(): readonly string[] {
  try {
    return clean(JSON.parse(localStorage.getItem(KEY) ?? "null")) ?? DEFAULT_TABS;
  } catch {
    /* 저장소를 못 쓰거나 저장된 것이 깨졌으면 기본값 */
    return DEFAULT_TABS;
  }
}

export function setTabs(ids: readonly string[]) {
  current = clean(ids) ?? DEFAULT_TABS;
  try {
    if (current.join() === DEFAULT_TABS.join()) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, JSON.stringify(current));
  } catch {
    /* 저장하지 못해도 이번 실행에는 적용한다 */
  }
  listeners.forEach((fn) => fn());
}

// 다른 탭(창)에서 바꾼 것도 반영
if (typeof window !== "undefined")
  window.addEventListener("storage", (e) => {
    if (e.key !== KEY) return;
    current = read();
    listeners.forEach((fn) => fn());
  });

/** 탭에 넣은 메뉴들 (순서대로)과, 넣지 않은 나머지 */
export function useTabs(): { tabs: MenuItem[]; rest: MenuItem[]; isDefault: boolean } {
  const ids = useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => current,
  );
  return useMemo(
    () => ({
      tabs: ids.map(menuOf).filter((m): m is MenuItem => m !== undefined),
      rest: MENUS.filter((m) => !ids.includes(m.id)),
      isDefault: ids.join() === DEFAULT_TABS.join(),
    }),
    [ids],
  );
}
