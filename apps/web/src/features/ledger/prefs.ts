import { useCallback, useEffect, useState } from "react";
import type { CSSProperties } from "react";
import type { LedgerCategory } from "@famtable/shared";

/**
 * 가계부 화면의 보는 방식. 이 기기에 적어 둔다 (화면의 크기에 따라 알맞은 값이 달라서, 기기마다 따로 둔다).
 *  - 표의 열 너비 (표의 이름마다. 달이 바뀌어 복제된 표도 이름이 같아 그대로 따른다)
 * (표를 한 줄에 몇 개씩 놓을지(1열·2열)는 2026-11-24 에 뺐다: 어느 화면에서나 표를 하나씩 본다)
 */

const WIDTHS_KEY = "famtable.ledgerWidths";
/** 너비를 적어 두는 표의 수. 넘으면 오래된 것부터 버린다 */
const WIDTHS_MAX_TABLES = 200;

/** 열의 id → 너비(px). 구성원이 손댄 열만 들어 있다 */
export type ColumnWidths = Record<string, number>;

function readAllWidths(): Record<string, ColumnWidths> {
  try {
    const all: unknown = JSON.parse(localStorage.getItem(WIDTHS_KEY) ?? "{}");
    if (all && typeof all === "object" && !Array.isArray(all))
      return all as Record<string, ColumnWidths>;
  } catch {
    /* 아래의 빈 값으로 */
  }
  return {};
}

function readWidths(tableName: string): ColumnWidths {
  const saved = readAllWidths()[tableName];
  const out: ColumnWidths = {};
  if (saved && typeof saved === "object")
    for (const [id, px] of Object.entries(saved))
      if (typeof px === "number" && Number.isFinite(px) && px > 0) out[id] = px;
  return out;
}

/** 그 이름의 표에서 구성원이 정한 열 너비와, 그것을 바꾸는 함수 (빈 값이면 처음 너비로 돌아간다) */
export function useColumnWidths(tableName: string): [ColumnWidths, (next: ColumnWidths) => void] {
  const [widths, setWidths] = useState(() => readWidths(tableName));
  const change = useCallback(
    (next: ColumnWidths) => {
      setWidths(next);
      try {
        const { [tableName]: _old, ...rest } = readAllWidths();
        const names = Object.keys(rest);
        // 방금 바꾼 표를 맨 뒤에 둔다 (오래 손대지 않은 것부터 버리게)
        const kept = Object.fromEntries(
          names.slice(Math.max(0, names.length - WIDTHS_MAX_TABLES + 1)).map((n) => [n, rest[n]]),
        );
        if (Object.keys(next).length > 0) kept[tableName] = next;
        localStorage.setItem(WIDTHS_KEY, JSON.stringify(kept));
      } catch {
        /* 적어 두지 못해도 이번에는 그 너비로 보인다 */
      }
    },
    [tableName],
  );
  return [widths, change];
}

/** 분류의 색으로 칸을 옅게 칠하는 모양. 색을 정하지 않은 분류는 칠하지 않는다 */
export function categoryTint(category: LedgerCategory | undefined): CSSProperties | undefined {
  return category?.color
    ? { backgroundColor: `color-mix(in oklab, ${category.color} 24%, transparent)` }
    : undefined;
}

/** 휴대폰 크기의 화면인가 (768px 보다 좁다: 화면의 틀이 아래 탭으로 바뀌는 너비와 같다). 너비가 바뀌면 따라 바뀐다 */
const PHONE_QUERY = "(max-width: 767.98px)";
export function useIsPhone(): boolean {
  const [phone, setPhone] = useState(() => window.matchMedia(PHONE_QUERY).matches);
  useEffect(() => {
    const query = window.matchMedia(PHONE_QUERY);
    const changed = () => setPhone(query.matches);
    query.addEventListener("change", changed);
    changed();
    return () => query.removeEventListener("change", changed);
  }, []);
  return phone;
}
