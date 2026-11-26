/**
 * 글자 인식기(tesseract)가 내준 것 가운데 **글**을 고른다 (lib/ocr.ts 가 쓴다. 화면과 상관없는 계산만 있다).
 *
 * 인식기는 그림의 무늬나 종이의 결도 글자로 읽어 내놓는다. 그런 잡티가 남으면 읽는 문장의 표시가 그림 위에까지
 * 그어지고, 거꾸로 진짜 낱말을 버리면 문장의 일부에 표시가 빠진다.
 *
 * 낱말마다의 믿음(confidence)만으로는 가릴 수 없다: 진짜 책 사진에서 재 보니 또렷이 찍힌 "He" 가 0 으로,
 * 그림을 읽은 "id" 가 90 으로 나오기도 했다. 그래서 **글줄 단위로** 고른다:
 *  1. 믿을 만한 낱말(닻)이 둘 넘게 든 줄은 글줄이다. 그런 줄들의 줄 높이가 이 면의 글자 크기다
 *  2. 닻이 하나뿐인 줄은 글자 크기가 그와 비슷할 때만 글줄로 본다 (그림 속에서 우연히 읽힌 낱말을 걸러낸다)
 *  3. 글줄 안에서는 닻에 **띄어쓰기만큼의 틈으로 이어진** 낱말을 믿음과 상관없이 남긴다
 *     (흐리게 찍혀 틀리게 읽힌 낱말도 자리는 맞다). 멀리 떨어진 것, 크기가 딴판인 것은 잡티로 본다
 */

export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}
export interface OcrWord {
  text: string;
  /** 인식기의 믿음 (0~100) */
  confidence: number;
  bbox: Box;
}
/** 인식기가 내주는 글줄 (쓰는 것만) */
export interface OcrLine {
  bbox: Box;
  /** 글자들이 앉은 선의 두 끝 */
  baseline: Box;
  rowAttributes?: { rowHeight: number; descenders: number; ascenders: number };
  words: OcrWord[];
}

/** 닻으로 보는 믿음: 이만큼 믿을 수 있고 글자가 둘은 되는 낱말 */
const ANCHOR_CONFIDENCE = 70;
/** 닻이 하나뿐인 줄이 글줄이려면: 줄 높이가 이 면의 글자 크기의 몇 배 안쪽이어야 하는가 */
const ONE_ANCHOR_SIZE = [0.55, 1.8] as const;
/** 글자 크기를 모를 때(닻이 둘 넘는 줄이 없을 때) 닻 하나로 글줄을 삼으려면 이만큼은 믿을 수 있어야 한다 */
const LONE_ANCHOR_CONFIDENCE = 85;
/** 줄에 저 혼자 있는 한 글자(쪽 번호, 장 번호)를 남기려면 이만큼은 믿을 수 있어야 한다 */
const LONE_MARK_CONFIDENCE = 90;
/** 낱말 사이의 틈이 줄 높이의 이 배를 넘으면 이어진 것이 아니다 (띄어쓰기는 줄 높이의 0.3배쯤이다) */
const WORD_GAP = 1.2;
/** 낱말의 높이가 줄 높이의 이 범위 밖이면 그 줄의 글자가 아니다 ("a" 는 0.45배쯤, 얼룩은 훨씬 작다) */
const WORD_SIZE = [0.3, 1.8] as const;
/** 줄 하나에 남을 수 있는 기울기의 한도 (8도). 넘으면 인식기가 준 기준선을 믿지 않는다 */
const LINE_SLOPE_MAX = Math.tan((8 * Math.PI) / 180);

const alnumCount = (text: string) => (text.match(/[\p{L}\p{N}]/gu) ?? []).length;
const isAnchor = (w: OcrWord) => w.confidence >= ANCHOR_CONFIDENCE && alnumCount(w.text) >= 2;
const heightOf = (b: Box) => b.y1 - b.y0;

const boxOf = (words: OcrWord[]): Box => ({
  x0: Math.min(...words.map((w) => w.bbox.x0)),
  y0: Math.min(...words.map((w) => w.bbox.y0)),
  x1: Math.max(...words.map((w) => w.bbox.x1)),
  y1: Math.max(...words.map((w) => w.bbox.y1)),
});

/** 글줄 하나의 모양 (인식한 그림의 px): 기준선의 두 끝과, 그 위로의 높이·아래로의 깊이 */
export interface LineShape {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  up: number;
  down: number;
  /** 인식기가 준 기준선을 썼는가 (못 믿어서 낱말들의 네모로 어림했으면 false) */
  measured: boolean;
}

/**
 * 글줄의 모양을 정한다. words 는 그 줄에서 남긴 낱말들.
 * 인식기가 준 기준선과 줄의 높이를 쓰되, 낱말들과 맞지 않으면(그림의 무늬가 같은 줄로 묶여 틀어졌으면) 낱말들의 네모에서 어림한다
 */
export function lineShape(line: Pick<OcrLine, "baseline" | "rowAttributes">, words: OcrWord[]): LineShape {
  const box = boxOf(words);
  const height = heightOf(box);
  const b = line.baseline;
  const slope = b.x1 > b.x0 ? (b.y1 - b.y0) / (b.x1 - b.x0) : NaN;
  const at = (x: number) => b.y0 + (x - b.x0) * slope;
  // 기준선은 글자들이 앉은 선이다: 낱말마다 그 네모의 아래쪽을 지나야 한다
  const sitting = words.filter((w) => {
    const y = at((w.bbox.x0 + w.bbox.x1) / 2);
    const h = heightOf(w.bbox);
    return y >= w.bbox.y0 + h * 0.35 && y <= w.bbox.y1 + h * 0.2;
  }).length;
  if (!Number.isFinite(slope) || Math.abs(slope) > LINE_SLOPE_MAX || sitting < words.length * 0.6) {
    // 믿을 수 없다: 낱말들의 네모에서 어림한다 (글자의 꼬리가 높이의 다섯에 하나쯤이다)
    const y = box.y1 - height * 0.22;
    return { x0: box.x0, y0: y, x1: box.x1, y1: y, up: height * 0.78, down: height * 0.22, measured: false };
  }
  const tallest = Math.max(...words.map((w) => heightOf(w.bbox)));
  const mid = at((box.x0 + box.x1) / 2);
  // rowHeight 는 글자의 맨 위(b, d 의 머리)에서 맨 아래(g, y 의 꼬리)까지, descenders 는 기준선 아래의 깊이다
  const r = line.rowAttributes;
  const trusted =
    r !== undefined &&
    r.rowHeight > 0 &&
    r.descenders >= 0 &&
    r.descenders < r.rowHeight * 0.5 &&
    r.rowHeight >= tallest * 0.7 &&
    r.rowHeight <= tallest * 2.4;
  const up = trusted ? r.rowHeight - r.descenders : Math.max(1, mid - box.y0);
  const down = trusted ? r.descenders : Math.max(1, box.y1 - mid);
  return { x0: box.x0, y0: at(box.x0), x1: box.x1, y1: at(box.x1), up, down, measured: true };
}

/** 글로 고른 줄 하나: 남긴 낱말들(왼쪽부터)과 줄의 모양 */
export interface TextLine {
  words: OcrWord[];
  shape: LineShape;
}

/** 두 네모 사이의 가로 틈 (겹치면 0) */
const gapBetween = (a: Box, b: Box) => Math.max(0, Math.max(a.x0, b.x0) - Math.min(a.x1, b.x1));

/** 닻(seeds)에 띄어쓰기만큼의 틈으로 이어진, 그 줄의 글자만 한 낱말들을 모은다 */
function chain(candidates: OcrWord[], seeds: OcrWord[], shape: LineShape): OcrWord[] {
  const row = shape.up + shape.down;
  const slope = shape.x1 > shape.x0 ? (shape.y1 - shape.y0) / (shape.x1 - shape.x0) : 0;
  const fits = (w: OcrWord) => {
    const h = heightOf(w.bbox);
    if (h < row * WORD_SIZE[0] || h > row * WORD_SIZE[1]) return false;
    // 그 줄의 띠(기준선의 위아래) 안에 가운데가 놓여야 한다
    const cx = (w.bbox.x0 + w.bbox.x1) / 2;
    const base = shape.y0 + (cx - shape.x0) * slope;
    const cy = (w.bbox.y0 + w.bbox.y1) / 2;
    return cy >= base - shape.up * 1.25 && cy <= base + shape.down * 1.5;
  };
  const kept = new Set<OcrWord>(seeds);
  const rest = candidates.filter((w) => !kept.has(w) && fits(w));
  // 닻에서 바깥으로 한 낱말씩 넓혀 간다
  for (let grew = true; grew; ) {
    grew = false;
    for (const w of rest) {
      if (kept.has(w)) continue;
      for (const k of kept) {
        if (gapBetween(w.bbox, k.bbox) <= row * WORD_GAP) {
          kept.add(w);
          grew = true;
          break;
        }
      }
    }
  }
  return candidates.filter((w) => kept.has(w));
}

/** 인식기가 내준 줄들에서 글을 고른다 (읽는 순서 그대로). 줄마다 남긴 낱말과 줄의 모양을 돌려준다 */
export function selectText(lines: OcrLine[]): TextLine[] {
  // 줄마다: 글자나 숫자가 든 것들(왼쪽부터)과, 그 가운데 닻
  const rows = lines.map((line) => {
    const candidates = line.words
      .filter((w) => alnumCount(w.text) >= 1 && w.bbox.x1 > w.bbox.x0 && w.bbox.y1 > w.bbox.y0)
      .sort((a, b) => a.bbox.x0 - b.bbox.x0);
    const anchors = candidates.filter(isAnchor);
    return { line, candidates, anchors, shape: anchors.length > 0 ? lineShape(line, anchors) : null };
  });
  // 이 면의 글자 크기: 닻이 둘 넘는 줄들의 줄 높이의 가운데 값
  const heights = rows
    .filter((r) => r.anchors.length >= 2)
    .map((r) => r.shape!.up + r.shape!.down)
    .sort((a, b) => a - b);
  const usual = heights[Math.floor(heights.length / 2)] ?? 0;

  const out: TextLine[] = [];
  for (const r of rows) {
    let seeds: OcrWord[] | null = null;
    if (r.anchors.length >= 2) seeds = r.anchors;
    else if (r.anchors.length === 1) {
      const anchor = r.anchors[0]!;
      const row = r.shape!.up + r.shape!.down;
      // 글자가 셋은 되거나 아주 또렷해야 하고, 인식기가 준 기준선 위에 앉아 있어야 한다 (그림 속의 두 글자짜리를 걸러낸다)
      const solid = (alnumCount(anchor.text) >= 3 || anchor.confidence >= LONE_ANCHOR_CONFIDENCE) && r.shape!.measured;
      const sized = usual > 0 && row >= usual * ONE_ANCHOR_SIZE[0] && row <= usual * ONE_ANCHOR_SIZE[1];
      const sure = usual === 0 && anchor.confidence >= LONE_ANCHOR_CONFIDENCE && alnumCount(anchor.text) >= 3;
      if (solid && (sized || sure)) seeds = r.anchors;
    } else if (r.candidates.length === 1 && usual > 0) {
      // 줄에 저 혼자 있는 한 글자: 또렷하고 글자만 한 것(쪽 번호, 장 번호)만 남긴다
      const only = r.candidates[0]!;
      const h = heightOf(only.bbox);
      if (only.confidence >= LONE_MARK_CONFIDENCE && h >= usual * 0.3 && h <= usual * 1.8) {
        out.push({ words: [only], shape: lineShape(r.line, [only]) });
      }
      continue;
    }
    if (!seeds) continue;
    const words = chain(r.candidates, seeds, r.shape!);
    out.push({ words, shape: lineShape(r.line, words) });
  }
  return out;
}
