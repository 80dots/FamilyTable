import { randomBytes } from "node:crypto";

/**
 * 새 줄의 id (UUIDv7: 앞 48비트가 만든 시각이라 만든 순서대로 정렬된다).
 * 서버가 아닌 곳(오프라인 클라이언트)에서 만든 id 와도 겹치지 않아, 나중에 동기화를 붙일 수 있다.
 */
export function newId(): string {
  const b = randomBytes(16);
  b.writeUIntBE(Date.now(), 0, 6);
  b[6] = (b[6]! & 0x0f) | 0x70; // 버전 7
  b[8] = (b[8]! & 0x3f) | 0x80; // RFC 4122 변형
  const h = b.toString("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
