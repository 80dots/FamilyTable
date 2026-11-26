import { STUDY_IMAGE_MAX_BYTES } from "@famtable/shared";

/**
 * 찍은 사진을 올리기 좋게 줄인다: 긴 변을 maxSide 안쪽으로 맞춘 JPEG 으로 바꿔 base64 로 돌려준다.
 * 휴대폰 사진은 10MB 가 넘기도 하는데, 글씨를 읽는 데에는 긴 변 2000px 이면 충분하다.
 */

async function load(file: Blob): Promise<{ source: CanvasImageSource; width: number; height: number; close(): void }> {
  // 사진에 적힌 방향(세로로 찍은 사진)을 따라 돌려서 읽는다
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
      return { source: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() };
    } catch {
      /* 아래 방법으로 다시 읽는다 */
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return { source: img, width: img.naturalWidth, height: img.naturalHeight, close: () => {} };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** 파일(Blob)을 base64 글자로 ("data:…," 머리는 뗀다) */
export function toBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ""));
    reader.onerror = () => reject(new Error("사진을 읽지 못했습니다"));
    reader.readAsDataURL(blob);
  });
}

/** 한 장만 올릴 때와, 여러 장을 함께 올릴 때(compact: 합친 크기를 줄이려고 조금 더 작게)의 [긴 변, 품질] */
const SIZES = {
  single: [
    [2000, 0.85],
    [1600, 0.8],
    [1200, 0.75],
  ],
  compact: [
    [1600, 0.8],
    [1300, 0.75],
    [1000, 0.7],
  ],
} as const;

/** 여러 장을 함께 올릴 때의 [긴 변, 품질] (책 번역이 쓴다) */
export const COMPACT_SIZES = SIZES.compact;

export async function photoToJpegBase64(file: Blob, compact = false): Promise<string> {
  return (await shrinkPhoto(file, compact ? SIZES.compact : SIZES.single, STUDY_IMAGE_MAX_BYTES)).base64;
}

type Loaded = Awaited<ReturnType<typeof load>>;

/** 읽은 사진을 긴 변이 maxSide 안쪽이 되게 캔버스에 그린다 (투명한 그림은 흰 바탕에) */
function draw(image: Loaded, maxSide: number): HTMLCanvasElement {
  const scale = Math.min(1, maxSide / Math.max(image.width, image.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(image.width * scale));
  canvas.height = Math.max(1, Math.round(image.height * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("사진을 줄이지 못했습니다");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image.source, 0, 0, canvas.width, canvas.height);
  return canvas;
}

/**
 * 사진을 긴 변이 maxSide 안쪽인 캔버스로 읽는다 (사진에 적힌 방향대로 돌려서).
 * 글자 인식처럼 그림 자체가 필요할 때 쓴다. 올릴 때 줄이는 것(shrinkPhoto)과 방향이 같아, 자리의 비율이 서로 맞는다
 */
export async function photoCanvas(file: Blob, maxSide: number): Promise<HTMLCanvasElement> {
  let image;
  try {
    image = await load(file);
  } catch {
    throw new Error("사진을 읽지 못했습니다. 다른 사진으로 해 보세요");
  }
  try {
    return draw(image, maxSide);
  } finally {
    image.close();
  }
}

export interface ShrunkPhoto {
  base64: string;
  width: number;
  height: number;
}

/**
 * 사진을 JPEG 으로 줄인다. sizes 의 [긴 변, 품질]을 앞에서부터 해 보고, maxBytes 안쪽으로 들어오는 첫 것을 쓴다.
 * 줄인 뒤의 크기(가로·세로)도 함께 돌려준다
 */
export async function shrinkPhoto(
  file: Blob,
  sizes: readonly (readonly [number, number])[],
  maxBytes: number,
): Promise<ShrunkPhoto> {
  let image;
  try {
    image = await load(file);
  } catch {
    throw new Error("사진을 읽지 못했습니다. 다른 사진으로 해 보세요");
  }
  try {
    // 그래도 크면 더 줄여서 다시 만든다
    for (const [maxSide, quality] of sizes) {
      const canvas = draw(image, maxSide);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
      if (blob && blob.size <= maxBytes)
        return { base64: await toBase64(blob), width: canvas.width, height: canvas.height };
    }
    throw new Error("사진이 너무 큽니다");
  } finally {
    image.close();
  }
}
