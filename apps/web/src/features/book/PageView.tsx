import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { Minus, Plus } from "lucide-react";
import { BOOK_COORD_MAX, type BookLayout, type BookWord } from "@famtable/shared";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";

/**
 * 책의 한 면: 사진 위에 지금 읽는 문장을 형광펜처럼 표시하고, 누른 자리의 낱말을 알려 준다.
 *
 * 책이 기울게 찍혔어도 글줄을 따라 긋는다. 낱말과 글줄의 자리는 "바로 세운 틀"에서의 것이라(shared 의 BookLayout),
 * 그 틀에서 줄마다 기준선을 따라 띠를 만들고, 표시하는 겹 전체를 책이 기운 각만큼 돌려 사진에 겹친다.
 * 누른 자리는 거꾸로 돌려 그 틀에서의 자리로 바꾼 뒤 낱말을 찾는다.
 *
 * 앱 전체에서 두 손가락 확대를 막아 두었으므로, 여기서는 단추와 두 손가락으로 사진만 따로 키운다
 * (키우면 이 칸 안에서 밀어 본다). 읽는 문장이 칸 밖에 있으면 따라가며 민다.
 */

/** 사진 위의 한 점 (사진의 px) */
type Point = [x: number, y: number];

/** 한 줄에서 낱말 사이의 틈이 줄 높이의 이 배를 넘으면 이어진 글이 아니다 (띄어쓰기는 0.3배쯤이다) */
const RUN_GAP = 2;

/**
 * 낱말 from~to 가 차지하는 자리: 줄마다 띠 하나(네 꼭짓점). 바로 세운 틀에서의 것이고, 단위는 사진의 px 다.
 * 글줄의 기준선을 알면 그 선을 따라 (줄에 남은 기울기대로) 글자의 맨 위에서 맨 아래까지를 덮고,
 * 모르면(앞서 올린 책) 낱말들의 네모를 합친 것으로 대신한다.
 *
 * 한 줄 안에서 낱말들이 크게 떨어져 있으면 띠를 나눈다. 그 가운데 저 혼자 멀리 떨어진 낱말 하나는
 * 그림의 무늬를 글자로 읽은 것이 범위에 끼어든 것으로 보고 긋지 않는다 (글에서 멀리 그림 위까지 띠가 뻗지 않게)
 */
export function sentenceBands(
  layout: BookLayout,
  from: number,
  to: number,
  width: number,
  height: number,
): Point[][] {
  const sx = width / BOOK_COORD_MAX;
  const sy = height / BOOK_COORD_MAX;
  /** 줄마다: 그 줄에 놓인 이 문장의 낱말들 */
  const byLine = new Map<number, BookWord[]>();
  for (let i = Math.max(0, from); i <= to && i < layout.words.length; i++) {
    const word = layout.words[i]!;
    const list = byLine.get(word[5]);
    if (list) list.push(word);
    else byLine.set(word[5], [word]);
  }
  const bands: Point[][] = [];
  for (const [index, words] of byLine) {
    const line = layout.lines[index];
    const known = line !== undefined && line[2] > line[0];
    /** 이 줄의 높이 (px) */
    const row = known ? (line[4] + line[5]) * sy : Math.max(...words.map((w) => w[4] - w[2])) * sy;
    // 왼쪽부터 보며, 틈이 크면 끊는다
    words.sort((p, q) => p[1] - q[1]);
    const runs: BookWord[][] = [];
    for (const word of words) {
      const run = runs[runs.length - 1];
      const last = run?.[run.length - 1];
      if (run && last && (word[1] - last[3]) * sx <= row * RUN_GAP) run.push(word);
      else runs.push([word]);
    }
    // 여럿으로 끊겼으면, 저 혼자 떨어진 낱말 하나짜리는 뺀다 (모두 하나짜리면 그대로 둔다)
    const solid = runs.filter((run) => run.length >= 2);
    for (const run of solid.length > 0 ? solid : runs) {
      const xa = Math.min(...run.map((w) => w[1])) * sx;
      const xb = Math.max(...run.map((w) => w[3])) * sx;
      if (known) {
        const [bx0, by0, bx1, by1, up, down] = line;
        const slope = ((by1 - by0) * sy) / ((bx1 - bx0) * sx);
        /** 기준선이 x 에서 지나는 높이 */
        const at = (x: number) => by0 * sy + (x - bx0 * sx) * slope;
        bands.push([
          [xa, at(xa) - up * sy],
          [xb, at(xb) - up * sy],
          [xb, at(xb) + down * sy],
          [xa, at(xa) + down * sy],
        ]);
      } else {
        const y0 = Math.min(...run.map((w) => w[2])) * sy;
        const y1 = Math.max(...run.map((w) => w[4])) * sy;
        bands.push([
          [xa, y0],
          [xb, y0],
          [xb, y1],
          [xa, y1],
        ]);
      }
    }
  }
  return bands;
}

/** 점을 사진의 가운데를 축으로 radians 만큼(시계 방향이 +) 돌린다 */
export function rotatePoint([x, y]: Point, radians: number, width: number, height: number): Point {
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const dx = x - width / 2;
  const dy = y - height / 2;
  return [width / 2 + dx * cos - dy * sin, height / 2 + dx * sin + dy * cos];
}

/**
 * (x, y) 자리의 낱말 (순번). 없으면 -1. 자리는 바로 세운 틀에서의 것 (BOOK_COORD_MAX 눈금).
 * 손가락으로 누르므로 낱말의 둘레를 조금 넉넉히 잡고, 여럿이 걸리면 가장 가까운 것을 고른다.
 * aspect 는 사진의 세로/가로 (가로와 세로의 눈금이 서로 달라, 둘레를 같은 길이로 잡으려면 필요하다)
 */
export function hitWord(words: BookWord[], x: number, y: number, aspect: number): number {
  let best = -1;
  let bestDistance = Infinity;
  words.forEach(([, x0, y0, x1, y1], i) => {
    const padY = (y1 - y0) * 0.4;
    const padX = (y1 - y0) * aspect * 0.3;
    if (x < x0 - padX || x > x1 + padX || y < y0 - padY || y > y1 + padY) return;
    const dx = x < x0 ? x0 - x : x > x1 ? x - x1 : 0;
    const dy = y < y0 ? y0 - y : y > y1 ? y - y1 : 0;
    // 세로로 벗어난 것(다른 줄)을 가로로 벗어난 것(옆 낱말)보다 멀게 친다
    const distance = dx + dy * 3;
    if (distance < bestDistance) {
      best = i;
      bestDistance = distance;
    }
  });
  return best;
}

const MIN_ZOOM = 1;
const MAX_ZOOM = 4;
/** 단추로 바꾸는 크기 */
const STEPS = [1, 1.5, 2, 3, 4];

/** 띠를 가로로 dx, 세로로 dy 만큼씩 넓힌다 (꼭짓점은 왼쪽 위, 오른쪽 위, 오른쪽 아래, 왼쪽 아래 순서) */
const grow = (band: Point[], dx: number, dy: number): Point[] =>
  band.map(([x, y], i) => [x + (i === 1 || i === 2 ? dx : -dx), y + (i >= 2 ? dy : -dy)]);

const pointsOf = (band: Point[]) =>
  band.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
/** 띠의 두께 (왼쪽 변의 길이). 모서리를 얼마나 둥글릴지 정하는 데 쓴다 */
const thickness = (band: Point[]) => Math.abs(band[3]![1] - band[0]![1]);

export function PageView({
  src,
  alt,
  width,
  height,
  layout,
  reading,
  selected,
  onWord,
  className,
}: {
  src: string;
  alt: string;
  /** 사진의 크기 (px). 사진이 오기 전에도 자리를 잡아 두는 데 쓴다 */
  width: number;
  height: number;
  /** 이 사진에서 글이 놓인 모양. 낱말이 없으면(아직 받지 못했거나 찾지 못했으면) 눌러도 반응하지 않는다 */
  layout: BookLayout;
  /** 지금 읽는(또는 고른) 문장: 첫 낱말과 마지막 낱말의 순번. 없으면 null */
  reading: { from: number; to: number } | null;
  /** 고른 낱말의 순번. 없으면 -1 */
  selected: number;
  /** 사진을 눌렀다: 그 자리의 낱말의 순번 (낱말이 없는 곳이면 -1) */
  onWord: (index: number) => void;
  className?: string;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(1);
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  /** 크기를 바꿀 때 제자리에 둘 점: 사진에서의 비율(fx, fy)과, 칸 안에서의 자리(px, py) */
  const anchor = useRef<{ fx: number; fy: number; px: number; py: number } | null>(null);
  const { angle, words } = layout;

  // 읽는 문장과 고른 낱말이 차지하는 띠 (바로 세운 틀, 사진의 px)
  const from = reading?.from ?? -1;
  const to = reading?.to ?? -1;
  const bands = useMemo(
    () => (from >= 0 ? sentenceBands(layout, from, to, width, height) : []),
    [layout, from, to, width, height],
  );
  const picked = useMemo(
    () =>
      selected >= 0 && selected < words.length
        ? sentenceBands(layout, selected, selected, width, height)
        : [],
    [layout, words.length, selected, width, height],
  );

  // 크기가 바뀐 뒤: 잡아 둔 점이 칸의 같은 자리에 오게 민다
  useLayoutEffect(() => {
    const s = scroller.current;
    const a = anchor.current;
    if (!s || !a) return;
    s.scrollLeft = a.fx * s.scrollWidth - a.px;
    s.scrollTop = a.fy * s.scrollHeight - a.py;
  }, [zoom]);

  /** 칸 안의 (px, py) 자리를 붙잡고 크기를 바꾼다 */
  function zoomTo(next: number, px: number, py: number) {
    const s = scroller.current;
    if (!s) return;
    anchor.current = {
      fx: (s.scrollLeft + px) / s.scrollWidth,
      fy: (s.scrollTop + py) / s.scrollHeight,
      px,
      py,
    };
    setZoom(Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, next)));
  }

  /** 단추: 칸의 가운데를 붙잡고 한 단계 키우거나 줄인다 */
  function step(direction: 1 | -1) {
    const s = scroller.current;
    if (!s) return;
    const next =
      direction > 0
        ? STEPS.find((z) => z > zoom + 0.01)
        : [...STEPS].reverse().find((z) => z < zoom - 0.01);
    if (next !== undefined) zoomTo(next, s.clientWidth / 2, s.clientHeight / 2);
  }

  // 두 손가락으로 벌리고 오므려 키우고 줄인다 (두 손가락의 가운데를 붙잡는다)
  const zoomToRef = useRef(zoomTo);
  zoomToRef.current = zoomTo;
  useEffect(() => {
    const s = scroller.current;
    if (!s) return;
    let start: { distance: number; zoom: number } | null = null;
    const distance = (t: TouchList) =>
      Math.hypot(t[0]!.clientX - t[1]!.clientX, t[0]!.clientY - t[1]!.clientY);
    const onStart = (e: TouchEvent) => {
      if (e.touches.length === 2) start = { distance: distance(e.touches), zoom: zoomRef.current };
    };
    const onMove = (e: TouchEvent) => {
      if (!start || e.touches.length !== 2 || start.distance <= 0) return;
      // 브라우저가 이 손짓으로 칸을 밀지 않게 한다
      e.preventDefault();
      const at = s.getBoundingClientRect();
      zoomToRef.current(
        (start.zoom * distance(e.touches)) / start.distance,
        (e.touches[0]!.clientX + e.touches[1]!.clientX) / 2 - at.left,
        (e.touches[0]!.clientY + e.touches[1]!.clientY) / 2 - at.top,
      );
    };
    const onEnd = (e: TouchEvent) => {
      if (e.touches.length < 2) start = null;
    };
    s.addEventListener("touchstart", onStart, { passive: true });
    s.addEventListener("touchmove", onMove, { passive: false });
    s.addEventListener("touchend", onEnd);
    s.addEventListener("touchcancel", onEnd);
    return () => {
      s.removeEventListener("touchstart", onStart);
      s.removeEventListener("touchmove", onMove);
      s.removeEventListener("touchend", onEnd);
      s.removeEventListener("touchcancel", onEnd);
    };
  }, []);

  // 읽는 문장이 칸 밖에 있으면 보이는 곳으로 민다
  useEffect(() => {
    const s = scroller.current;
    if (!s || bands.length === 0) return;
    // 띠들이 사진에서 차지하는 곳 (기운 각만큼 돌린 뒤)
    const points = bands.flat().map((p) => rotatePoint(p, angle, width, height));
    const unitX = s.scrollWidth / width;
    const unitY = s.scrollHeight / height;
    const top = Math.min(...points.map((p) => p[1])) * unitY;
    const bottom = Math.max(...points.map((p) => p[1])) * unitY;
    const left = Math.min(...points.map((p) => p[0])) * unitX;
    const right = Math.max(...points.map((p) => p[0])) * unitX;
    const marginY = s.clientHeight * 0.12;
    let nextTop = s.scrollTop;
    let nextLeft = s.scrollLeft;
    if (top < s.scrollTop + marginY || bottom > s.scrollTop + s.clientHeight - marginY)
      nextTop = Math.max(0, top - s.clientHeight * 0.3);
    // 가로는 문장의 첫머리가 보이게 한다 (문장이 칸보다 넓을 수 있다)
    if (
      left < s.scrollLeft ||
      Math.min(right, left + s.clientWidth * 0.8) > s.scrollLeft + s.clientWidth
    )
      nextLeft = Math.max(0, left - 16);
    if (nextTop !== s.scrollTop || nextLeft !== s.scrollLeft)
      s.scrollTo({ top: nextTop, left: nextLeft, behavior: "smooth" });
  }, [bands, angle, width, height]);

  function onClick(e: MouseEvent) {
    const c = canvas.current;
    if (!c || words.length === 0) return;
    const at = c.getBoundingClientRect();
    if (at.width <= 0 || at.height <= 0) return;
    // 누른 자리(사진의 px)를 거꾸로 돌려, 바로 세운 틀에서의 자리로 바꾼다
    const [x, y] = rotatePoint(
      [((e.clientX - at.left) / at.width) * width, ((e.clientY - at.top) / at.height) * height],
      -angle,
      width,
      height,
    );
    onWord(
      hitWord(words, (x / width) * BOOK_COORD_MAX, (y / height) * BOOK_COORD_MAX, height / width),
    );
  }

  /** 표시하는 겹: 바로 세운 틀에서 그린 것을 책이 기운 각만큼 돌려 사진에 겹친다 */
  const overlay = {
    viewBox: `0 0 ${width} ${height}`,
    style: { transform: `rotate(${angle}rad)` },
    "aria-hidden": true,
  } as const;
  return (
    <div
      className={cn("bg-muted relative flex min-h-0 overflow-hidden rounded-xl border", className)}
    >
      <div ref={scroller} className="min-h-0 flex-1 overflow-auto overscroll-contain">
        {/* 사진과 그 위의 표시. 사진을 누르면 그 자리의 낱말을 고른다 (자판으로는 아래 문장의 낱말을 누른다).
            돌린 겹의 귀퉁이가 밖으로 나가 칸이 넓어지지 않게, 넘치는 것은 자른다 */}
        <div
          ref={canvas}
          onClick={onClick}
          className={cn("relative overflow-hidden", words.length > 0 && "cursor-pointer")}
          style={{ width: `${zoom * 100}%`, aspectRatio: `${width} / ${height}` }}
        >
          <img
            src={src}
            alt={alt}
            draggable={false}
            className="absolute inset-0 size-full select-none"
          />
          {bands.length > 0 && (
            // 곱하기로 섞어, 형광펜처럼 글자는 그대로 보이고 종이에만 색이 든다
            <svg
              {...overlay}
              className="pointer-events-none absolute inset-0 size-full mix-blend-multiply"
            >
              {/* 선을 둥글게 둘러 모서리를 둥글리고 글자 둘레에 여유를 준다. 겹치는 곳이 짙어지지 않게 묶어서 흐리게 한다 */}
              <g
                className="fill-primary stroke-primary"
                opacity={0.45}
                strokeLinejoin="round"
                strokeWidth={thickness(bands[0]!) * 0.22}
              >
                {bands.map((band, i) => (
                  <polygon key={i} points={pointsOf(band)} />
                ))}
              </g>
            </svg>
          )}
          {picked.length > 0 && (
            <svg {...overlay} className="pointer-events-none absolute inset-0 size-full">
              {picked.map((band, i) => (
                <polygon
                  key={i}
                  // 테두리가 글자를 가리지 않게 낱말보다 조금 크게 두른다
                  points={pointsOf(grow(band, thickness(band) * 0.14, thickness(band) * 0.1))}
                  className="fill-primary/20 stroke-primary"
                  strokeLinejoin="round"
                  strokeWidth={Math.max(2, thickness(band) * 0.08)}
                />
              ))}
            </svg>
          )}
        </div>
      </div>
      {/* 사진을 작게·크게: 두 단추를 한 묶음으로 (shadcn 의 ButtonGroup) */}
      <ButtonGroup className="absolute right-2 bottom-2">
        <Button
          type="button"
          variant="secondary"
          size="icon"
          aria-label="사진 작게"
          disabled={zoom <= MIN_ZOOM + 0.01}
          onClick={() => step(-1)}
        >
          <Minus />
        </Button>
        <Button
          type="button"
          variant="secondary"
          size="icon"
          aria-label="사진 크게"
          disabled={zoom >= MAX_ZOOM - 0.01}
          onClick={() => step(1)}
        >
          <Plus />
        </Button>
      </ButtonGroup>
    </div>
  );
}
