import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { config } from "../config.js";

/**
 * 토큰·API 키처럼 DB 에 그대로 두면 안 되는 값을 암호화한다 (AES-256-GCM).
 * 키는 data/secret.key 에 둔다: DB 파일만 새어 나가서는 값을 읽을 수 없다.
 */

const PREFIX = "enc:v1:";
let key: Buffer | null = null;

/** data/secret.key 의 32바이트 키. 없으면 만든다 (패키지 계정만 읽는다) */
function getKey(): Buffer {
  if (key) return key;
  const file = path.join(config.dataDir, "secret.key");
  if (fs.existsSync(file)) {
    key = Buffer.from(fs.readFileSync(file, "utf8").trim(), "hex");
    if (key.length !== 32) throw new Error("secret.key 형식이 잘못되었습니다");
    return key;
  }
  key = randomBytes(32);
  fs.mkdirSync(config.dataDir, { recursive: true });
  fs.writeFileSync(file, key.toString("hex") + "\n", { mode: 0o600 });
  return key;
}

export function encryptSecret(plain: string): string {
  if (!plain) return "";
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", getKey(), iv);
  const ct = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return PREFIX + Buffer.concat([iv, tag, ct]).toString("base64");
}

/** 풀지 못하면(키가 바뀜, 값이 깨짐) 빈 글자: 값이 없는 것으로 다루어 다시 넣게 한다 */
export function decryptSecret(stored: string): string {
  if (!stored.startsWith(PREFIX)) return "";
  try {
    const buf = Buffer.from(stored.slice(PREFIX.length), "base64");
    const iv = buf.subarray(0, 12);
    const tag = buf.subarray(12, 28);
    const ct = buf.subarray(28);
    const decipher = createDecipheriv("aes-256-gcm", getKey(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8");
  } catch {
    return "";
  }
}
