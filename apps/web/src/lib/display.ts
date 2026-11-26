import { useSyncExternalStore } from "react";

/**
 * 화면 크기 설정 (이 기기에 저장. 계정을 바꿔 로그인해도 기기의 설정이 그대로 쓰인다).
 *  - UI 스케일: 화면의 모든 것(글자, 단추, 간격)을 함께 키우거나 줄인다. --ui-scale 을 바꾸고,
 *    index.css 가 <html> 의 글자 크기(rem 의 기준)에 이것을 곱한다.
 *  - 글자 크기: 글자만 키우거나 줄인다. --font-scale 을 바꾸고, index.css 의 글자 크기들이 이것을 곱한다.
 * 그래서 화면의 크기는 px 로 적지 않고 rem(Tailwind 의 기본 단위)으로 적어야 함께 바뀐다.
 *
 * 기준이 되는 크기(100%)는 어느 기기에서나 같게 보이도록 맞춘다:
 *  - 휴대폰에서는 화면의 폭에 비례한다 (index.css 의 html). 폭이 다른 휴대폰, 시스템의 글자·화면 크기를 키워
 *    브라우저가 페이지를 통째로 확대하는 휴대폰에서도 한 줄에 같은 만큼의 글자가 들어간다
 *  - 브라우저가 글자만 따로 키우는 기기(브라우저의 "글자 크기" 설정 등)에서는 그 배율을 재서 그만큼 되돌린다 (아래의 textInflation)
 *
 * 첫 화면이 깜빡이지 않도록 index.html 의 인라인 스크립트가 같은 규칙으로 먼저 적용하므로,
 * 저장 키와 규칙을 바꾸면 그쪽도 함께 바꿔야 한다.
 */
export interface Display {
  /** UI 스케일 (%) */
  ui: number;
  /** 글자 크기 (%) */
  font: number;
}

export const UI_SCALES = [90, 100, 110, 125] as const;
export const FONT_SCALES = [90, 100, 115, 130] as const;

const KEY = "famtable.display";
/** 브라우저가 글자만 따로 키우는 배율을 재 둔 것 (다음에 열 때 index.html 이 먼저 적용한다) */
const INFLATION_KEY = "famtable.textInflation";
const DEFAULT: Display = { ui: 100, font: 100 };
const listeners = new Set<() => void>();
let current: Display = read();
/** 브라우저가 글자만 따로 키우는 배율. 키우지 않으면 1 */
let inflation = readInflation();

/** 고를 수 있는 값이 아니면 100 으로 */
function pick(list: readonly number[], value: unknown): number {
  return typeof value === "number" && list.includes(value) ? value : 100;
}

function read(): Display {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<Display> | null;
    if (saved) return { ui: pick(UI_SCALES, saved.ui), font: pick(FONT_SCALES, saved.font) };
  } catch {
    /* 저장소를 못 쓰거나 저장된 것이 깨졌으면 기본값 */
  }
  return DEFAULT;
}

function readInflation(): number {
  try {
    const saved = Number.parseFloat(localStorage.getItem(INFLATION_KEY) ?? "1");
    if (saved >= 0.4 && saved <= 3) return saved;
  } catch {
    /* 저장소를 못 쓰면 재서 쓴다 */
  }
  return 1;
}

/**
 * 브라우저가 글자만 따로 키우거나 줄이는 배율을 잰다 (키우지 않으면 1).
 *
 * 화면에 그린 글자의 폭을, 그런 배율이 걸리지 않는 캔버스에서 잰 같은 글자의 폭과 견준다.
 * 페이지를 통째로 확대하는 것은 둘에 똑같이 걸리므로 여기서는 1 로 나온다 (그쪽은 화면 폭에 비례하는 기준이 맡는다).
 */
export function measureTextInflation(): number {
  try {
    const sample = "mmmmmmmmmm";
    const font = "100px monospace";
    const ctx = document.createElement("canvas").getContext("2d");
    if (!ctx || !document.body) return 1;
    ctx.font = font;
    const expected = ctx.measureText(sample).width;
    const probe = document.createElement("span");
    probe.textContent = sample;
    probe.style.cssText = `position:absolute;left:-9999px;top:0;visibility:hidden;white-space:nowrap;letter-spacing:0;font:${font};`;
    document.body.appendChild(probe);
    const actual = probe.getBoundingClientRect().width;
    probe.remove();
    if (!(expected > 0) || !(actual > 0)) return 1;
    const ratio = actual / expected;
    // 5% 안쪽의 차이는 재는 방법의 오차로 본다
    if (Math.abs(ratio - 1) < 0.05) return 1;
    return Math.min(3, Math.max(0.4, Math.round(ratio * 100) / 100));
  } catch {
    return 1;
  }
}

function apply() {
  const root = document.documentElement;
  if (current.ui === 100) root.style.removeProperty("--ui-scale");
  else root.style.setProperty("--ui-scale", String(current.ui / 100));
  // 브라우저가 글자를 키우는 만큼 미리 줄여 두면, 키운 뒤에 정한 크기가 된다
  const font = current.font / 100 / inflation;
  if (font === 1) root.style.removeProperty("--font-scale");
  else root.style.setProperty("--font-scale", String(font));
}

/** 브라우저가 글자를 키우는 배율을 다시 재고, 달라졌으면 적용한다 */
function syncInflation() {
  // 재는 동안에는 우리가 줄여 둔 것이 끼어들지 않는다 (재는 글자는 크기를 px 로 못박아 둔다)
  const measured = measureTextInflation();
  if (measured === inflation) return;
  inflation = measured;
  try {
    if (measured === 1) localStorage.removeItem(INFLATION_KEY);
    else localStorage.setItem(INFLATION_KEY, String(measured));
  } catch {
    /* 저장하지 못해도 이번 실행에는 적용한다 */
  }
  apply();
}

export function setDisplay(patch: Partial<Display>) {
  current = { ...current, ...patch };
  try {
    if (current.ui === 100 && current.font === 100) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, JSON.stringify(current));
  } catch {
    /* 저장하지 못해도 이번 실행에는 적용한다 */
  }
  apply();
  listeners.forEach((fn) => fn());
}

/** 앱 시작 시 한 번 호출 */
export function initDisplay() {
  apply();
  syncInflation();
  // 앱을 잠시 떠나 기기의 글자 크기 설정을 바꾸고 돌아왔을 수 있다
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") syncInflation();
  });
  // 다른 탭에서 바꾼 설정도 반영
  window.addEventListener("storage", (e) => {
    if (e.key !== KEY) return;
    current = read();
    apply();
    listeners.forEach((fn) => fn());
  });
}

export function useDisplay(): Display {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => current,
  );
}
