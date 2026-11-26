import { createHash } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import type { FishBalance, FishSettingsView, FishTestResult } from "@famtable/shared";
import { config } from "../config.js";
import { getSettings } from "./settings.js";

/**
 * Fish Audio: 글을 읽어 주고(TTS) 말을 받아 적는다(STT). 관리자가 설정 → Fish Audio 에 넣은 API 키로 요청한다.
 *  TTS: POST /v1/tts  (model 머리글로 모델을, reference_id 로 목소리를 고른다) → MP3
 *  STT: POST /v1/asr  (multipart 의 audio 에 녹음을 넣는다) → { text }
 * 읽어 준 소리는 data/tts-cache 에 두고, 같은 글·목소리·모델이면 다시 요청하지 않는다 (요금과 시간을 아낀다).
 */

/** 음성 기능을 쓸 수 없거나 요청이 실패했다. message 는 그대로 사용자에게 보여 준다 */
export class FishError extends Error {}

const TTS_TIMEOUT_MS = 60_000;
const STT_TIMEOUT_MS = 60_000;
const CHECK_TIMEOUT_MS = 20_000;
/** 받아 적기 모델: WebM(크롬·안드로이드의 녹음)과 MP4(사파리의 녹음)를 모두 읽는다 */
const STT_MODEL = "transcribe-1-pro";
/** 읽어 준 소리를 이만큼까지 남겨 둔다 (한 문장이 파일 하나). 넘으면 오래 쓰지 않은 것부터 지운다 */
const CACHE_MAX_FILES = 1500;

/** 테스트에서 실제 Fish Audio 대신 쓸 fetch */
let fetchImpl: typeof fetch = (...args) => fetch(...args);
export function setFishFetchForTests(fn: typeof fetch | null) {
  fetchImpl = fn ?? ((...args) => fetch(...args));
}

export function fishEnabled(): boolean {
  return getSettings().fishApiKey.length > 0;
}

export function fishSettingsView(): FishSettingsView {
  const s = getSettings();
  return {
    apiKeySet: s.fishApiKey.length > 0,
    ttsModel: s.fishTtsModel,
    voiceId: s.fishVoiceId,
    enabled: fishEnabled(),
  };
}

function requireKey(): string {
  const key = getSettings().fishApiKey;
  if (!key) throw new FishError("음성 기능이 꺼져 있습니다. 관리자가 설정 → Fish Audio 에서 켤 수 있습니다");
  return key;
}

/** Fish Audio 에 요청한다. 연결 실패와 시간 초과는 FishError 로 바꾼다 */
async function request(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  try {
    return await fetchImpl(`${config.fishApiBase}${url}`, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    if (err instanceof Error && err.name === "TimeoutError")
      throw new FishError("Fish Audio 가 제때 답하지 않았습니다. 다시 시도하세요");
    throw new FishError("Fish Audio 에 연결할 수 없습니다");
  }
}

/** 실패한 응답을 사용자에게 보여 줄 말로 바꾼다 */
async function failure(res: Response): Promise<FishError> {
  let detail = "";
  try {
    const body = (await res.json()) as { message?: unknown };
    if (typeof body.message === "string") detail = body.message.slice(0, 200);
  } catch {
    /* 본문이 JSON 이 아니다 */
  }
  if (res.status === 401) return new FishError("Fish Audio API 키가 올바르지 않습니다");
  if (res.status === 402) return new FishError("Fish Audio 잔액이 모자랍니다");
  if (res.status === 429) return new FishError("Fish Audio 사용 한도를 넘었습니다. 잠시 뒤 다시 시도하세요");
  if (res.status === 404) return new FishError("Fish Audio 에서 그 목소리를 찾지 못했습니다. 목소리 id 를 확인하세요");
  return new FishError(`Fish Audio 오류 (${res.status})${detail ? `: ${detail}` : ""}`);
}

// ---------------------------------------------------------------------------------------------
// 읽어 주기 (TTS)
// ---------------------------------------------------------------------------------------------

function cacheDir(): string {
  return path.join(config.dataDir, "tts-cache");
}

/** 오래 쓰지 않은 소리 파일을 지운다 (가끔 한 번) */
async function pruneCache(): Promise<void> {
  try {
    const dir = cacheDir();
    const names = (await fsp.readdir(dir)).filter((n) => n.endsWith(".mp3"));
    if (names.length <= CACHE_MAX_FILES) return;
    const files = await Promise.all(
      names.map(async (name) => ({ name, at: (await fsp.stat(path.join(dir, name))).mtimeMs })),
    );
    files.sort((a, b) => a.at - b.at);
    for (const f of files.slice(0, files.length - CACHE_MAX_FILES))
      await fsp.rm(path.join(dir, f.name), { force: true });
  } catch {
    /* 정리는 못 해도 된다 */
  }
}

/**
 * 글을 읽은 소리(MP3)를 돌려준다. 같은 글을 같은 목소리로 읽은 적이 있으면 두었던 것을 준다.
 * language 는 글의 언어 ("ko", "en"). null 이면 Fish Audio 가 알아서 고르게 한다
 */
export async function fishTts(text: string, language: string | null = "ko"): Promise<Buffer> {
  const key = requireKey();
  const s = getSettings();
  // 한국어로 읽은 것은 앞서 두었던 것과 같은 이름이 되게 한다
  const hash = createHash("sha256")
    .update(JSON.stringify(language === "ko" ? [s.fishTtsModel, s.fishVoiceId, text] : [s.fishTtsModel, s.fishVoiceId, text, language]))
    .digest("hex");
  const file = path.join(cacheDir(), `${hash}.mp3`);
  try {
    const cached = await fsp.readFile(file);
    // 쓴 시각을 고쳐 둔다 (오래 쓰지 않은 것부터 지우므로)
    const now = new Date();
    void fsp.utimes(file, now, now).catch(() => {});
    return cached;
  } catch {
    /* 아직 읽은 적이 없다 */
  }
  const res = await request(
    "/v1/tts",
    {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", model: s.fishTtsModel },
      body: JSON.stringify({
        text,
        ...(s.fishVoiceId ? { reference_id: s.fishVoiceId } : {}),
        format: "mp3",
        mp3_bitrate: 64,
        ...(language ? { language } : {}),
        normalize: true,
      }),
    },
    TTS_TIMEOUT_MS,
  );
  if (!res.ok) throw await failure(res);
  const audio = Buffer.from(await res.arrayBuffer());
  if (audio.length === 0) throw new FishError("Fish Audio 가 빈 소리를 돌려줬습니다");
  try {
    fs.mkdirSync(cacheDir(), { recursive: true });
    await fsp.writeFile(file, audio);
    void pruneCache();
  } catch {
    /* 두지 못해도 이번 소리는 돌려준다 */
  }
  return audio;
}

// ---------------------------------------------------------------------------------------------
// 받아 적기 (STT)
// ---------------------------------------------------------------------------------------------

/**
 * 녹음을 글로 받아 적는다. contentType 은 녹음의 종류 (audio/webm, audio/mp4, audio/wav …),
 * language 는 말의 언어 ("ko", "en"). null 이면 Fish Audio 가 알아서 고르게 한다
 */
export async function fishStt(audio: Buffer, contentType: string, language: string | null = "ko"): Promise<string> {
  const key = requireKey();
  const type = contentType.split(";")[0]!.trim() || "application/octet-stream";
  const ext = type.includes("mp4") ? "m4a" : type.includes("ogg") ? "ogg" : type.includes("wav") ? "wav" : "webm";
  const form = new FormData();
  form.append("audio", new Blob([new Uint8Array(audio)], { type }), `speech.${ext}`);
  if (language) form.append("language", language);
  // 글만 필요하다: 시각, 말한 사람 표시, [웃음] 같은 표시는 받지 않는다
  form.append("ignore_timestamps", "true");
  form.append("tag_audio_events", "false");
  form.append("diarize", "false");
  const res = await request(
    "/v1/asr",
    { method: "POST", headers: { Authorization: `Bearer ${key}`, model: STT_MODEL }, body: form },
    STT_TIMEOUT_MS,
  );
  if (!res.ok) throw await failure(res);
  const body = (await res.json()) as { text?: unknown };
  return typeof body.text === "string" ? body.text.trim() : "";
}

// ---------------------------------------------------------------------------------------------
// 설정 확인
// ---------------------------------------------------------------------------------------------

/**
 * 남은 충전금을 Fish Audio 에 묻는다 (GET /wallet/self/api-credit → { credit: "12.5", … }). 요금이 들지 않는다.
 * 키가 틀렸거나 읽을 수 없는 답이면 FishError
 */
export async function fishBalance(): Promise<FishBalance> {
  const key = requireKey();
  const res = await request("/wallet/self/api-credit", { headers: { Authorization: `Bearer ${key}` } }, CHECK_TIMEOUT_MS);
  if (!res.ok) throw await failure(res);
  let raw: unknown;
  try {
    raw = ((await res.json()) as { credit?: unknown }).credit;
  } catch {
    /* 아래에서 알린다 */
  }
  // 금액은 글자("12.5")로 온다
  const credit = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : NaN;
  if (!Number.isFinite(credit)) throw new FishError("Fish Audio 가 알려 준 충전금을 읽지 못했습니다");
  return { credit, checkedAt: new Date().toISOString() };
}

/** 키가 맞는지(충전금 조회), 목소리 id 가 있는 것인지 확인한다. 요금이 들지 않는다 */
export async function fishTest(): Promise<FishTestResult> {
  try {
    const key = requireKey();
    const headers = { Authorization: `Bearer ${key}` };
    const { credit } = await fishBalance();
    const parts = [`키가 맞습니다`, `남은 충전금 $${credit.toFixed(2)}`];
    const voiceId = getSettings().fishVoiceId;
    if (voiceId) {
      const voice = await request(`/model/${encodeURIComponent(voiceId)}`, { headers }, CHECK_TIMEOUT_MS);
      if (!voice.ok) throw await failure(voice);
      const title = ((await voice.json()) as { title?: unknown }).title;
      parts.push(`목소리 "${typeof title === "string" ? title.slice(0, 60) : voiceId}"`);
    } else {
      parts.push("기본 목소리");
    }
    return { ok: true, message: parts.join(" · ") };
  } catch (err) {
    return { ok: false, message: err instanceof FishError ? err.message : "확인하지 못했습니다" };
  }
}
