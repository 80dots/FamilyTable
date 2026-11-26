import { LEDGER_FILL_IMAGE_MAX_BYTES, LEDGER_FILL_IMAGES_MAX } from "@famtable/shared";
import { photoCanvas, toBase64 } from "@/lib/image";

/**
 * 표에 가져오기의 이미지를 올리기 좋게 다듬는다 (JPEG, base64).
 *
 * 카드·은행 앱의 내역을 길게 이어 찍은 화면은 세로가 가로의 몇 배다. 통째로 줄이면 글자가 뭉개지므로
 * 가로를 글자가 읽히는 너비로 맞추고, 세로로 여러 조각으로 자른다 (조각끼리 조금 겹친다: 잘린 줄이 어느 한쪽에는 온전히 보이게.
 * 겹친 줄을 한 번만 적는 것은 읽는 쪽(AI)이 한다).
 */

/** 보통 사진의 긴 변 */
const PHOTO_SIDE = 1600;
/** 긴 화면: 가로를 이 너비로 맞추고, 이 높이의 조각으로 자른다 */
const LONG_WIDTH = 1100;
const PIECE_HEIGHT = 1600;
const PIECE_OVERLAP = 140;
/** 이 비율을 넘게 길면 자른다 (세로 ÷ 가로) */
const LONG_RATIO = 2.2;
/** 읽어 들이는 원본의 긴 변 (휴대폰의 캔버스 한도를 넘지 않게) */
const SOURCE_SIDE = 9000;

/** 캔버스의 한 부분을 JPEG 으로. 너무 크면 품질을 낮춰 다시 만든다 */
async function encode(
  source: HTMLCanvasElement,
  top: number,
  height: number,
  width: number,
  scale: number,
): Promise<string> {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = Math.max(1, Math.round(height * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("사진을 줄이지 못했습니다");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(source, 0, top, source.width, height, 0, 0, canvas.width, canvas.height);
  for (const quality of [0.85, 0.7, 0.55]) {
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
    if (blob && blob.size <= LEDGER_FILL_IMAGE_MAX_BYTES) return toBase64(blob);
  }
  throw new Error("사진이 너무 큽니다");
}

/** 사진 하나를 올릴 조각들로 (보통은 하나, 긴 화면은 여럿) */
async function pieces(file: Blob): Promise<string[]> {
  const source = await photoCanvas(file, SOURCE_SIDE);
  if (source.height <= source.width * LONG_RATIO) {
    const scale = Math.min(1, PHOTO_SIDE / Math.max(source.width, source.height));
    return [await encode(source, 0, source.height, Math.max(1, Math.round(source.width * scale)), scale)];
  }
  const scale = Math.min(1, LONG_WIDTH / source.width);
  const width = Math.max(1, Math.round(source.width * scale));
  // 원본에서의 조각 높이와 겹치는 높이
  const step = (PIECE_HEIGHT - PIECE_OVERLAP) / scale;
  const tall = PIECE_HEIGHT / scale;
  const out: string[] = [];
  for (let top = 0; top < source.height; top += step) {
    const height = Math.min(tall, source.height - top);
    out.push(await encode(source, Math.round(top), Math.round(height), width, scale));
    if (top + height >= source.height) break;
  }
  return out;
}

/** 고른 이미지들을 올릴 것으로 바꾼다. 조각이 너무 많으면(긴 화면이 여럿) 나눠서 가져오라고 알린다 */
export async function prepareFillImages(files: Blob[]): Promise<string[]> {
  const out: string[] = [];
  for (const file of files) {
    out.push(...(await pieces(file)));
    if (out.length > LEDGER_FILL_IMAGES_MAX)
      throw new Error(
        `한 번에 읽을 수 있는 양을 넘었습니다. 이미지를 줄여 ${LEDGER_FILL_IMAGES_MAX}장 안쪽으로 나눠 가져오세요 (길게 이어 찍은 화면은 여러 장으로 칩니다)`,
      );
  }
  return out;
}
