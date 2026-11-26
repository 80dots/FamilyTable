/** 받는 사진의 종류 */
export type ImageType = "image/jpeg" | "image/png" | "image/webp";

/** 파일의 첫 바이트들로 사진의 종류를 안다 (보낸 쪽이 적은 종류는 믿지 않는다). 사진이 아니면 null */
export function sniffImage(data: Buffer): ImageType | null {
  if (data.length > 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return "image/jpeg";
  if (data.length > 8 && data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])))
    return "image/png";
  if (data.length > 12 && data.toString("latin1", 0, 4) === "RIFF" && data.toString("latin1", 8, 12) === "WEBP")
    return "image/webp";
  return null;
}

/**
 * 화면이 보낸 사진(base64, "data:…," 머리는 있어도 없어도)을 바이트로 바꾸고 크기와 종류를 확인한다.
 * 맞지 않으면 fail(까닭) 이 만든 오류를 던진다 (모듈마다 제 오류 · 상태 코드로)
 */
export function decodeImage(
  base64: string,
  maxBytes: number,
  fail: (message: string) => Error,
  notImage = "사진 파일이 아닙니다 (JPEG, PNG, WebP 만 받습니다)",
): { data: Buffer; type: ImageType } {
  const data = Buffer.from(base64.replace(/^data:[^,]*,/, ""), "base64");
  if (data.length > maxBytes) throw fail("사진이 너무 큽니다");
  const type = sniffImage(data);
  if (!type) throw fail(notImage);
  return { data, type };
}
