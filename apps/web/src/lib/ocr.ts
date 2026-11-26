import {
  BOOK_ANGLE_MAX,
  BOOK_COORD_HIGH,
  BOOK_COORD_LOW,
  BOOK_COORD_MAX,
  BOOK_WORD_TEXT_MAX,
  BOOK_WORDS_MAX,
  type BookLayout,
  type BookLine,
  type BookWord,
} from "@famtable/shared";
import { selectText, type OcrLine } from "@/lib/ocrText";
import { estimateSkew, SKEW_SIDE } from "@/lib/skew";

/**
 * 사진 속 글자 찾기 (OCR). 책 번역에서, 사진의 어디에 어느 낱말이 있는지를 알아내는 데 쓴다
 * (읽어 주는 문장을 사진 위에 표시하고, 누른 자리의 낱말을 알기 위해서다).
 *
 * 기기에서 돈다 (tesseract.js, WebAssembly). 서버(NAS)는 느려서 맡기지 않는다.
 * 엔진과 글자 자료는 처음 쓸 때 앱의 서버에서 받는다 (15MB 가운데 기기에 맞는 7MB 남짓, 그 뒤로는 기기에 남는다).
 * 영어 자료만 실었다: 라틴 글자(영어와, 그와 비슷한 글자를 쓰는 말)의 자리를 찾는다.
 * 글자를 찾지 못해도 번역은 된다 (AI 가 사진을 직접 읽는다). 사진 위의 표시와 낱말 누르기만 안 된다.
 *
 * 책이 기울게 찍혀도 맞게 하려고:
 *  1. 책이 얼마나 기울었는지 그림에서 직접 잰다 (lib/skew.ts. 인식기에게 묻지 않는다: 그림이 많은 사진에서 틀린다)
 *  2. 그만큼 되돌려 **바로 세운 그림**에서 글자를 읽는다 (기운 채로 읽으면 글자를 거의 못 읽는다)
 *  3. 바로 세웠는데도 글줄들이 한쪽으로 기울어 있으면(잰 각이 조금 틀렸으면) 그만큼 더 돌려 한 번 더 읽는다
 * 인식기가 내준 것 가운데 무엇이 글이고 무엇이 그림의 무늬인지는 lib/ocrText.ts 가 가린다.
 * 낱말과 글줄의 자리는 바로 세운 그림에서의 것으로 돌려주고, 기운 각을 함께 준다.
 * 보여 주는 쪽이 그 각만큼 돌려 사진 위에 겹친다 (shared 의 BookLayout).
 */

type Tesseract = typeof import("tesseract.js");
type OcrWorker = Awaited<ReturnType<Tesseract["createWorker"]>>;

interface OcrBlock {
  paragraphs: { lines: OcrLine[] }[];
}

/** 바로 세운 뒤에도 글줄들이 이보다 더 기울어 있으면(1.5도) 잰 각이 틀린 것으로 보고 고쳐서 다시 읽는다 */
const RETRY_ANGLE = (1.5 * Math.PI) / 180;
/**
 * 인식기에 넘기는 값: 글자와 종이를 가르는 밝기의 기준을 그림 전체에 하나로 잡지 않고 **곳곳마다 따로** 잡게 한다 (Sauvola 방식).
 * 사진은 밝기가 고르지 않다 (그늘, 책이 휜 곳, 책 밖의 책상). 기준을 하나로 잡으면(처음 값) 진짜 책 사진에서
 * 또렷한 글줄도 통째로 못 읽거나 믿음이 0 으로 나왔다. 같은 사진을 이 방식으로 읽으니 본문의 낱말이 거의 모두 90 넘게 읽혔다
 */
const TESSERACT_PARAMS = { thresholding_method: "2" };

let worker: Promise<OcrWorker> | null = null;
/** 한 번에 한 장씩 한다 (작업자가 하나다) */
let queue: Promise<unknown> = Promise.resolve();

function getWorker(): Promise<OcrWorker> {
  if (!worker) {
    const base = new URL(`${__OCR_PATH__}/`, location.origin).href;
    const created = (async () => {
      const mod = await import("tesseract.js");
      const { createWorker } = (mod as { default?: Tesseract }).default ?? mod;
      // 1: LSTM 방식만 (그 엔진과 자료만 실었다)
      return createWorker("eng", 1, {
        workerPath: `${base}worker.min.js`,
        corePath: base.replace(/\/$/, ""),
        langPath: base.replace(/\/$/, ""),
        // 작업자를 우리 서버의 주소에서 바로 띄운다 (blob: 주소를 거치지 않는다)
        workerBlobURL: false,
      });
    })();
    worker = created;
    // 띄우지 못했으면 다음에 다시 해 본다
    created.catch(() => {
      if (worker === created) worker = null;
    });
  }
  return worker;
}

/** 글자 인식을 미리 준비해 둔다 (첫 사진을 넣기 전에 엔진을 받아 둔다) */
export function warmOcr(): void {
  void getWorker().catch(() => {});
}

/** 다 썼다: 작업자를 내려 메모리를 돌려준다 */
export function releaseOcr(): void {
  const w = worker;
  worker = null;
  // 하던 일이 끝난 뒤에 내린다
  queue = queue.then(
    () => w?.then((x) => x.terminate()).catch(() => {}),
    () => {},
  );
}

/** 그림에서 책이 기운 각을 잰다 (라디안, 시계 방향이 +). 재지 못하면 0 */
function skewOfCanvas(image: HTMLCanvasElement): number {
  try {
    const scale = Math.min(1, SKEW_SIDE / Math.max(image.width, image.height));
    const small = document.createElement("canvas");
    small.width = Math.max(1, Math.round(image.width * scale));
    small.height = Math.max(1, Math.round(image.height * scale));
    const ctx = small.getContext("2d", { willReadFrequently: true });
    if (!ctx) return 0;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(image, 0, 0, small.width, small.height);
    const { data } = ctx.getImageData(0, 0, small.width, small.height);
    const gray = new Uint8Array(small.width * small.height);
    for (let i = 0; i < gray.length; i++)
      gray[i] = Math.round(0.299 * data[i * 4]! + 0.587 * data[i * 4 + 1]! + 0.114 * data[i * 4 + 2]!);
    const angle = estimateSkew(gray, small.width, small.height).angle;
    return Math.abs(angle) > BOOK_ANGLE_MAX ? 0 : angle;
  } catch {
    return 0;
  }
}

/**
 * 그림을 그 가운데를 축으로 radians 만큼(시계 방향이 +) 돌려 새 캔버스에 그린다.
 * 귀퉁이가 잘리지 않게 캔버스를 그만큼 키우고, 빈 곳은 희게 둔다
 */
function rotated(image: HTMLCanvasElement, radians: number): HTMLCanvasElement {
  const cos = Math.abs(Math.cos(radians));
  const sin = Math.abs(Math.sin(radians));
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(image.width * cos + image.height * sin);
  canvas.height = Math.ceil(image.width * sin + image.height * cos);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("사진을 돌리지 못했습니다");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate(radians);
  ctx.drawImage(image, -image.width / 2, -image.height / 2);
  return canvas;
}

const clamp = (v: number) => Math.max(BOOK_COORD_LOW, Math.min(BOOK_COORD_HIGH, Math.round(v)));

interface Reading {
  layout: BookLayout;
  /** 바로 세운 그림에서 글줄들에 남은 기울기 (라디안, 긴 줄들의 가운데 값). 잴 줄이 없으면 0 */
  residual: number;
}

/** 그림을 angle 만큼 기운 것으로 보고, 바로 세워 글자를 읽는다 */
async function read(w: OcrWorker, image: HTMLCanvasElement, angle: number): Promise<Reading> {
  const upright = angle === 0 ? image : rotated(image, -angle);
  const { data } = await w.recognize(upright, TESSERACT_PARAMS as never, { text: false, blocks: true });
  // 바로 세운 캔버스에서의 자리 → 사진의 가운데를 맞춘 틀에서의 자리 (돌리며 캔버스가 커진 만큼을 뺀다)
  const offsetX = (upright.width - image.width) / 2;
  const offsetY = (upright.height - image.height) / 2;
  const sx = BOOK_COORD_MAX / image.width;
  const sy = BOOK_COORD_MAX / image.height;
  const nx = (x: number) => clamp((x - offsetX) * sx);
  const ny = (y: number) => clamp((y - offsetY) * sy);
  const size = (v: number) => Math.max(1, Math.min(BOOK_COORD_MAX, Math.round(v * sy)));
  const words: BookWord[] = [];
  const lines: BookLine[] = [];
  const slopes: number[] = [];
  const found = selectText(((data.blocks as OcrBlock[] | null) ?? []).flatMap((b) => b.paragraphs.flatMap((p) => p.lines)));
  outer: for (const { words: kept, shape } of found) {
    const before = words.length;
    for (const word of kept) {
      const x0 = nx(word.bbox.x0);
      const y0 = ny(word.bbox.y0);
      const x1 = nx(word.bbox.x1);
      const y1 = ny(word.bbox.y1);
      if (x1 <= x0 || y1 <= y0) continue;
      if (words.length >= BOOK_WORDS_MAX) break outer;
      words.push([word.text.trim().slice(0, BOOK_WORD_TEXT_MAX), x0, y0, x1, y1, lines.length]);
    }
    if (words.length === before) continue;
    lines.push([nx(shape.x0), ny(shape.y0), nx(shape.x1), ny(shape.y1), size(shape.up), size(shape.down)]);
    // 남은 기울기는 넉넉히 긴 줄에서만 잰다
    if (shape.measured && kept.length >= 3 && shape.x1 - shape.x0 >= image.width * 0.1)
      slopes.push(Math.atan2(shape.y1 - shape.y0, shape.x1 - shape.x0));
  }
  slopes.sort((a, b) => a - b);
  return { layout: { angle, lines, words }, residual: slopes[Math.floor(slopes.length / 2)] ?? 0 };
}

/**
 * 그림(사진을 그린 캔버스)에서 글이 놓인 모양을 찾는다: 책이 기운 각, 글줄, 읽는 순서대로의 낱말.
 * 자리는 바로 세운 틀에서의 것이고, 그림의 가로·세로를 BOOK_COORD_MAX 로 본 값이다 (shared 의 BookLayout).
 * 글자를 찾지 못하면 낱말이 빈 배열, 엔진을 띄우지 못하면 예외
 */
export function recognizePage(image: HTMLCanvasElement): Promise<BookLayout> {
  const job = queue.then(async (): Promise<BookLayout> => {
    const w = await getWorker();
    let angle = skewOfCanvas(image);
    let reading = await read(w, image, angle);
    // 바로 세웠는데도 글줄들이 기울어 있다: 잰 각이 틀렸다 → 남은 만큼 더 돌려 한 번 더 읽는다
    if (Math.abs(reading.residual) > RETRY_ANGLE && Math.abs(angle + reading.residual) <= BOOK_ANGLE_MAX) {
      angle += reading.residual;
      reading = await read(w, image, angle);
    }
    // 기울었다고 보고 읽었는데 아무것도 못 읽었으면, 돌리지 않고도 읽어 본다
    if (angle !== 0 && reading.layout.words.length === 0) {
      const plain = await read(w, image, 0);
      if (plain.layout.words.length > 0) return plain.layout;
    }
    return reading.layout;
  });
  // 한 장이 실패해도 다음 장은 한다
  queue = job.catch(() => {});
  return job;
}
