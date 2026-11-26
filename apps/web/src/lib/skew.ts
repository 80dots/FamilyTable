/**
 * 찍힌 글이 얼마나 기울었는지 잰다 (책 번역의 글자 인식에 앞서, lib/ocr.ts 가 쓴다).
 *
 * 글자 인식기(tesseract)에게 글줄의 모양을 물어 재는 방법은 깨끗한 면에서는 맞지만,
 * 그림이 많은 진짜 책 사진에서는 글줄을 엉뚱하게 잡아 17도 기운 것을 1도로 재기도 했다.
 * 그래서 인식기에 기대지 않고 그림의 점들로 직접 잰다 (문서 처리에서 쓰는 "투영" 방법):
 *  1. 둘레보다 뚜렷이 어두운 점(잉크)을 고른다. 그늘이 져 있어도 고르게, 그 둘레의 밝기와 견준다
 *  2. 이어진 잉크 덩어리 가운데 글자만 한 것만 남긴다 (긴 선, 큰 그림, 얼룩 같은 점은 버린다)
 *  3. 덩어리들의 가운데 점을 여러 각으로 눕혀 보며 가로줄마다 몇 개씩 놓이는지 센다.
 *     글줄과 나란한 각에서는 점들이 몇몇 줄에 몰리고(뾰족하고) 그 밖의 각에서는 고루 퍼진다. 가장 뾰족한 각이 글이 기운 각이다
 * 그림만 있거나 글이 너무 적어 뚜렷한 각이 없으면 0 을 돌려준다.
 */

/** 재는 각의 범위 (라디안, 40도). 이보다 크게 기운 것은 재지 못한다 */
export const SKEW_MAX = (40 * Math.PI) / 180;
/** 재기에 앞서 그림을 줄이는 크기 (긴 변, px). 글자가 몇 px 은 되어야 덩어리로 잡힌다 */
export const SKEW_SIDE = 800;

const DEG = Math.PI / 180;

/** 둘레보다 뚜렷이 어두운 점을 고른다 (1: 잉크). 둘레의 밝기는 한 변이 2r+1 인 네모의 평균이다 */
function inkMask(gray: Uint8Array | Uint8ClampedArray, width: number, height: number): Uint8Array {
  const r = Math.max(6, Math.round(Math.max(width, height) / 50));
  // 합 그림: (0,0)~(x,y) 의 합. 어느 네모의 합이든 네 번의 덧셈으로 얻는다
  const sum = new Float64Array((width + 1) * (height + 1));
  for (let y = 0; y < height; y++) {
    let row = 0;
    for (let x = 0; x < width; x++) {
      row += gray[y * width + x]!;
      sum[(y + 1) * (width + 1) + x + 1] = sum[y * (width + 1) + x + 1]! + row;
    }
  }
  const mask = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - r);
    const y1 = Math.min(height, y + r + 1);
    for (let x = 0; x < width; x++) {
      const x0 = Math.max(0, x - r);
      const x1 = Math.min(width, x + r + 1);
      const total =
        sum[y1 * (width + 1) + x1]! - sum[y0 * (width + 1) + x1]! - sum[y1 * (width + 1) + x0]! + sum[y0 * (width + 1) + x0]!;
      const mean = total / ((x1 - x0) * (y1 - y0));
      // 둘레보다 15% 넘게, 그리고 적어도 18 만큼 어두운 점 (종이의 결이나 사진의 잡티는 넘기지 못한다)
      if (gray[y * width + x]! < Math.min(mean * 0.85, mean - 18)) mask[y * width + x] = 1;
    }
  }
  return mask;
}

/** 이어진 잉크 덩어리 가운데 글자(나 낱말)만 한 것들의 가운데 점. [x, y, x, y, …] */
function blobCenters(mask: Uint8Array, width: number, height: number): number[] {
  const seen = new Uint8Array(width * height);
  const stack = new Int32Array(width * height);
  const side = Math.max(width, height);
  /** 글자로 보는 크기: 점보다는 크고, 낱말 하나보다 훨씬 크지는 않다 */
  const minSide = 2;
  const maxSide = Math.round(side / 10);
  const centers: number[] = [];
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || seen[start]) continue;
    let top = 0;
    stack[top++] = start;
    seen[start] = 1;
    let count = 0;
    let x0 = width;
    let y0 = height;
    let x1 = 0;
    let y1 = 0;
    while (top > 0) {
      const p = stack[--top]!;
      const x = p % width;
      const y = (p - x) / width;
      count++;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      // 여덟 방향의 이웃
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= width) continue;
          const q = ny * width + nx;
          if (mask[q] && !seen[q]) {
            seen[q] = 1;
            stack[top++] = q;
          }
        }
      }
    }
    const w = x1 - x0 + 1;
    const h = y1 - y0 + 1;
    // 너무 작은 것(잡티), 너무 큰 것(그림, 그늘의 가장자리), 가늘고 긴 것(선)은 글자가 아니다
    if (count < 4 || Math.max(w, h) < minSide + 1 || Math.max(w, h) > maxSide || Math.min(w, h) * 12 < Math.max(w, h)) continue;
    centers.push((x0 + x1) / 2, (y0 + y1) / 2);
  }
  return centers;
}

/** 점들을 angle 만큼 눕혔을 때 가로줄마다 놓이는 수가 얼마나 몰려 있는가 (클수록 글줄과 나란하다) */
function sharpness(centers: number[], angle: number, size: number): number {
  const sin = Math.sin(angle);
  const cos = Math.cos(angle);
  const rows = new Float64Array(2 * size + 3);
  for (let i = 0; i < centers.length; i += 2) {
    // 글줄을 따라가도 바뀌지 않는 값: 그 줄이 놓인 높이
    const v = -centers[i]! * sin + centers[i + 1]! * cos + size;
    // 두 줄에 나눠 싣는다 (경계에서 값이 튀지 않게)
    const lo = Math.floor(v);
    const part = v - lo;
    rows[lo]! += 1 - part;
    rows[lo + 1]! += part;
  }
  let score = 0;
  for (let i = 0; i < rows.length; i++) score += rows[i]! * rows[i]!;
  return score;
}

export interface SkewEstimate {
  /** 글이 기운 각 (라디안, 시계 방향이 +). 뚜렷하지 않으면 0 */
  angle: number;
  /** 가장 뾰족한 각이 다른 각들보다 얼마나 두드러지는가 (가운데 값의 몇 배인가). 1 에 가까우면 믿을 수 없다 */
  strength: number;
  /** 글자로 본 덩어리의 수 */
  blobs: number;
}

/**
 * 밝기 그림(한 점에 한 바이트, 0 이 검정)에서 글이 기운 각을 잰다.
 * 그림은 긴 변이 SKEW_SIDE 쯤 되게 줄인 것을 준다 (크면 오래 걸리고, 작으면 글자가 뭉개진다)
 */
export function estimateSkew(gray: Uint8Array | Uint8ClampedArray, width: number, height: number): SkewEstimate {
  const centers = blobCenters(inkMask(gray, width, height), width, height);
  const blobs = centers.length / 2;
  // 글자가 너무 적으면 재지 않는다 (몇 낱말로는 각이 정해지지 않는다)
  if (blobs < 12) return { angle: 0, strength: 0, blobs };
  // 가운데를 원점으로 (돌려도 범위가 size 를 넘지 않는다)
  for (let i = 0; i < centers.length; i += 2) {
    centers[i]! -= width / 2;
    centers[i + 1]! -= height / 2;
  }
  const size = Math.ceil(Math.hypot(width, height) / 2) + 2;
  // 0.5도씩 훑고
  const scores: number[] = [];
  let best = 0;
  let bestScore = -1;
  for (let a = -SKEW_MAX; a <= SKEW_MAX + 1e-9; a += 0.5 * DEG) {
    const s = sharpness(centers, a, size);
    scores.push(s);
    if (s > bestScore) {
      bestScore = s;
      best = a;
    }
  }
  // 가장 좋은 곳의 둘레를 0.1도씩 다시 본다
  const coarse = best;
  for (let a = coarse - 0.5 * DEG; a <= coarse + 0.5 * DEG + 1e-9; a += 0.1 * DEG) {
    const s = sharpness(centers, a, size);
    if (s > bestScore) {
      bestScore = s;
      best = a;
    }
  }
  scores.sort((x, y) => x - y);
  const median = scores[Math.floor(scores.length / 2)]!;
  const strength = median > 0 ? bestScore / median : 0;
  // 두드러지지 않으면(글줄이 없는 그림) 기울지 않은 것으로 둔다
  if (strength < 1.25) return { angle: 0, strength, blobs };
  return { angle: Math.abs(best) < 0.3 * DEG ? 0 : Math.max(-SKEW_MAX, Math.min(SKEW_MAX, best)), strength, blobs };
}
