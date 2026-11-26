import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import {
  READING_LANGS,
  READING_PAGES_MAX,
  READING_SENTENCES_MAX,
  STUDY_IMAGE_MAX_BYTES,
  type Reading,
  type ReadingLang,
  type ReadingSentence,
  READING_MODES,
  type ReadingMode,
  type ReadingResult,
  type ReadingStatus,
  type ReadingSummary,
  type User,
} from "@famtable/shared";
import { config } from "../../config.js";
import { backgroundTasks } from "../../core/background.js";
import { aiEnabled, describeAiError, type AiImage } from "../../core/ai/index.js";
import { publish } from "../../core/events.js";
import { FishError, fishEnabled, fishStt, fishTts } from "../../core/fish.js";
import { newId } from "../../core/id.js";
import { decodeImage, type ImageType } from "../../core/image.js";
import { all, nowIso, one, run } from "../../db/index.js";
import { extractPage } from "./extract.js";

/**
 * 책읽기: 읽을 책의 면들을 올리면, 뒤에서 한 면씩 글을 읽어 문장으로 옮기고(영어 책이면 번역도),
 * 문장마다 읽어 주는 소리를 미리 만들어 둔다. 준비가 끝나면 화면이 그 문장들로 읽기를 시킨다.
 *
 * 규칙:
 *  - 책은 올린 사람만 본다 (남의 것은 "없음"으로 답한다)
 *  - 준비는 오래 걸린다 (면마다 AI 에 묻고, 문장마다 소리를 만든다). 요청은 바로 돌려주고 뒤에서 처리한 다음
 *    reading.changed 로 본인에게 알린다
 *  - 파일은 data/reading 에 둔다: 사진은 <id>.<면 번호>, 문장의 소리는 <id>.a<문장 번호>.mp3, 번역의 소리는 <id>.k<문장 번호>.mp3.
 *    소리를 책마다 따로 두는 까닭: 읽어 주기의 공용 캐시(core/fish)는 오래 쓰지 않은 것부터 지운다
 *  - 소리(Fish Audio)가 꺼져 있거나 만들지 못해도 글은 준비된다. 그때는 소리가 없는 문장으로 남는다
 */

export class ReadingError extends Error {
  constructor(
    public status: 400 | 404 | 409,
    message: string,
  ) {
    super(message);
  }
}

const NOT_FOUND = "책을 찾을 수 없습니다";
const LIST_MAX = 100;
/** 이만큼 잇달아 소리를 만들지 못하면 그만둔다 (키가 틀렸거나 잔액이 없을 때 문장마다 헛되이 묻지 않게) */
const AUDIO_FAILS_MAX = 3;

interface PageState {
  status: "pending" | "done" | "failed";
  error: string;
}

interface Row {
  id: string;
  owner_id: string;
  title: string;
  lang: ReadingLang;
  status: ReadingStatus;
  error: string;
  image_types: string;
  pages: string;
  sentences: string;
  /** 모드마다의 결과 (JSON) */
  results: string;
  created_at: string;
  updated_at: string;
}

const COLUMNS =
  "id, owner_id, title, lang, status, error, image_types, pages, sentences, results, created_at, updated_at";

function dir(): string {
  return path.join(config.dataDir, "reading");
}

/** 파일의 자리. id 는 서버가 만든 UUID 뿐이지만 경로에 쓰기 전에 모양을 확인한다 */
function fileOf(id: string, suffix: string): string {
  if (!/^[0-9a-f-]{36}$/.test(id)) throw new ReadingError(404, NOT_FOUND);
  return path.join(dir(), `${id}.${suffix}`);
}
const imageFile = (id: string, index: number) => fileOf(id, String(index));
const audioFile = (id: string, index: number, ko: boolean) =>
  fileOf(id, `${ko ? "k" : "a"}${index}.mp3`);

function parse<T>(json: string, fallback: T): T {
  try {
    return JSON.parse(json) as T;
  } catch {
    return fallback;
  }
}
const typesOf = (row: Row) => parse<ImageType[]>(row.image_types, []);
const pagesOf = (row: Row) => parse<PageState[]>(row.pages, []);
const sentencesOf = (row: Row) => parse<ReadingSentence[]>(row.sentences, []);

function summaryOf(row: Row): ReadingSummary {
  const pages = pagesOf(row);
  const sentences = sentencesOf(row);
  const withKo = sentences.filter((s) => s.ko).length;
  return {
    id: row.id,
    title: row.title,
    lang: (READING_LANGS as readonly string[]).includes(row.lang) ? row.lang : "other",
    status: row.status,
    error: row.error,
    pageCount: typesOf(row).length,
    pagesDone: pages.filter((p) => p.status !== "pending").length,
    sentenceCount: sentences.length,
    audioTotal: sentences.length + withKo,
    audioDone: sentences.filter((s) => s.audio).length + sentences.filter((s) => s.koAudio).length,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function own(user: User, id: string): Row {
  const row = one<Row>(
    `SELECT ${COLUMNS} FROM readings WHERE id = ? AND owner_id = ? AND deleted_at IS NULL`,
    id,
    user.id,
  );
  if (!row) throw new ReadingError(404, NOT_FOUND);
  return row;
}

const live = (id: string) =>
  one<Row>(`SELECT ${COLUMNS} FROM readings WHERE id = ? AND deleted_at IS NULL`, id);

export function listReadings(user: User): ReadingSummary[] {
  return all<Row>(
    `SELECT ${COLUMNS} FROM readings WHERE owner_id = ? AND deleted_at IS NULL ORDER BY created_at DESC LIMIT ${LIST_MAX}`,
    user.id,
  ).map(summaryOf);
}

export function getReading(user: User, id: string): Reading {
  const row = own(user, id);
  return { ...summaryOf(row), sentences: sentencesOf(row), results: resultsOf(row) };
}

/** index 번째(0부터) 사진 */
export function getReadingImage(
  user: User,
  id: string,
  index: number,
): { file: string; type: ImageType } {
  const row = own(user, id);
  const type = Number.isInteger(index) ? typesOf(row)[index] : undefined;
  if (!type) throw new ReadingError(404, "사진을 찾을 수 없습니다");
  const file = imageFile(row.id, index);
  if (!fs.existsSync(file)) throw new ReadingError(404, "사진이 남아 있지 않습니다");
  return { file, type };
}

/** index 번째(0부터) 문장을 읽어 주는 소리 (ko 면 번역을 읽어 주는 소리) */
export function getReadingAudio(user: User, id: string, index: number, ko: boolean): string {
  const row = own(user, id);
  const sentence = Number.isInteger(index) ? sentencesOf(row)[index] : undefined;
  const file =
    sentence && (ko ? sentence.koAudio : sentence.audio) ? audioFile(row.id, index, ko) : null;
  if (!file || !fs.existsSync(file)) throw new ReadingError(404, "소리를 찾을 수 없습니다");
  return file;
}

// ---------------------------------------------------------------------------------------------
// 준비
// ---------------------------------------------------------------------------------------------

function changed(ownerId: string, id: string) {
  publish({ type: "reading.changed", readingId: id }, [ownerId]);
}

function save(
  id: string,
  patch: Partial<Record<"title" | "lang" | "status" | "error" | "pages" | "sentences", string>>,
) {
  const keys = Object.keys(patch) as (keyof typeof patch)[];
  run(
    `UPDATE readings SET ${keys.map((k) => `${k} = ?`).join(", ")}, updated_at = ? WHERE id = ?`,
    ...keys.map((k) => patch[k]!),
    nowIso(),
    id,
  );
}

/** Fish Audio 에 알려 줄 언어. 한국어도 영어도 아니면 알려 주지 않는다 */
const voiceLang = (lang: ReadingLang) => (lang === "other" ? null : lang);

const preparing = new Set<string>();

/**
 * 뒤에서 준비한다: ① 글을 읽지 않은 면을 앞에서부터 한 면씩 읽어 문장으로 옮기고 ② 소리가 없는 문장의 소리를 만든다.
 * 중간에 끊겨도(서버가 꺼져도) 다시 부르면 남은 것만 한다. 예외를 밖으로 내지 않는다
 */
async function prepare(ownerId: string, id: string): Promise<void> {
  if (preparing.has(id)) return;
  preparing.add(id);
  try {
    // ① 글
    for (;;) {
      const row = live(id);
      if (!row) return;
      const pages = pagesOf(row);
      const index = pages.findIndex((p) => p.status === "pending");
      if (index < 0) break;
      const sentences = sentencesOf(row);
      let state: PageState;
      const patch: Parameters<typeof save>[1] = {};
      try {
        const type = typesOf(row)[index];
        if (!type) throw new Error("사진이 남아 있지 않습니다");
        const image: AiImage = {
          mediaType: type,
          data: (await fsp.readFile(imageFile(id, index))).toString("base64"),
        };
        const extracted = await extractPage(image, {
          page: index + 1,
          total: pages.length,
          previous: sentences.at(-1)?.text ?? "",
        });
        if (!live(id)) return;
        // 제목과 언어는 글이 있는 첫 면의 것을 쓴다
        if (extracted.sentences.length > 0 && sentences.length === 0) {
          patch.title = extracted.title;
          patch.lang = extracted.lang;
        }
        const lang = patch.lang ?? row.lang;
        for (const s of extracted.sentences)
          if (sentences.length < READING_SENTENCES_MAX)
            sentences.push({
              page: index + 1,
              text: s.text,
              ko: lang === "en" ? s.ko : "",
              audio: false,
              koAudio: false,
            });
        patch.sentences = JSON.stringify(sentences);
        state = { status: "done", error: "" };
      } catch (err) {
        state = { status: "failed", error: describeAiError(err).slice(0, 400) };
      }
      const after = live(id);
      if (!after) return;
      const next = pagesOf(after);
      next[index] = state;
      save(id, { ...patch, pages: JSON.stringify(next) });
      changed(ownerId, id);
    }

    const row = live(id);
    if (!row) return;
    const sentences = sentencesOf(row);
    if (sentences.length === 0) {
      save(id, {
        status: "failed",
        error: pagesOf(row).find((p) => p.error)?.error ?? "사진에서 읽을 글을 찾지 못했습니다",
      });
      return;
    }

    // ② 소리
    let note = "";
    if (fishEnabled()) {
      const lang = voiceLang(row.lang);
      let fails = 0;
      let dirty = 0;
      const make = async (
        text: string,
        language: string | null,
        file: string,
      ): Promise<boolean> => {
        try {
          await fsp.writeFile(file, await fishTts(text, language));
          fails = 0;
          return true;
        } catch (err) {
          fails++;
          note = err instanceof FishError ? err.message : "소리를 만들지 못했습니다";
          return false;
        }
      };
      for (const [i, s] of sentences.entries()) {
        if (fails >= AUDIO_FAILS_MAX) break;
        if (!s.audio && (await make(s.text, lang, audioFile(id, i, false)))) {
          s.audio = true;
          dirty++;
        }
        if (
          s.ko &&
          !s.koAudio &&
          fails < AUDIO_FAILS_MAX &&
          (await make(s.ko, "ko", audioFile(id, i, true)))
        ) {
          s.koAudio = true;
          dirty++;
        }
        // 소리 다섯 개마다 진행을 적고 알린다. 그 사이에 지웠으면 그만둔다
        if (dirty >= 5) {
          if (!live(id)) return;
          dirty = 0;
          save(id, { sentences: JSON.stringify(sentences) });
          changed(ownerId, id);
        }
      }
    } else {
      note = "음성 기능이 꺼져 있어 읽어 주는 소리를 만들지 못했습니다";
    }
    if (!live(id)) return;
    const missing = sentences.some((s) => !s.audio || (s.ko && !s.koAudio));
    save(id, { sentences: JSON.stringify(sentences), status: "ready", error: missing ? note : "" });
  } catch (err) {
    run(
      "UPDATE readings SET status = 'failed', error = ?, updated_at = ? WHERE id = ? AND status = 'preparing'",
      describeAiError(err).slice(0, 400),
      nowIso(),
      id,
    );
  } finally {
    preparing.delete(id);
    changed(ownerId, id);
  }
}

const background = backgroundTasks();
const inBackground = background.run;
export const readingIdle = background.idle;

function requireAi() {
  if (!aiEnabled())
    throw new ReadingError(
      400,
      "AI 가 꺼져 있어 책을 준비할 수 없습니다. 관리자가 설정 → AI 에서 켤 수 있습니다",
    );
}

/** 책의 면들을 올려 준비를 시작한다. 바로 "준비 중"인 책을 돌려준다 */
export function createReading(user: User, imagesBase64: string[]): Reading {
  requireAi();
  if (imagesBase64.length === 0 || imagesBase64.length > READING_PAGES_MAX)
    throw new ReadingError(400, `사진은 한 번에 ${READING_PAGES_MAX}장까지 올릴 수 있습니다`);
  const photos = imagesBase64.map((base64) => {
    const { data, type } = decodeImage(base64, STUDY_IMAGE_MAX_BYTES, (m) => new ReadingError(400, m));
    return { data, type };
  });
  const id = newId();
  fs.mkdirSync(dir(), { recursive: true });
  photos.forEach((p, i) => fs.writeFileSync(imageFile(id, i), p.data));
  run(
    "INSERT INTO readings (id, owner_id, image_types, pages) VALUES (?, ?, ?, ?)",
    id,
    user.id,
    JSON.stringify(photos.map((p) => p.type)),
    JSON.stringify(photos.map((): PageState => ({ status: "pending", error: "" }))),
  );
  inBackground(prepare(user.id, id));
  return getReading(user, id);
}

/** 다시 준비한다: 글을 읽지 못한 면을 다시 읽고, 만들지 못한 소리를 다시 만든다 (이미 된 것은 그대로 둔다) */
export function retryReading(user: User, id: string): Reading {
  requireAi();
  const row = own(user, id);
  if (row.status === "preparing") throw new ReadingError(409, "이미 준비하는 중입니다");
  const pages = pagesOf(row).map((p): PageState =>
    p.status === "failed" ? { status: "pending", error: "" } : p,
  );
  save(id, { status: "preparing", error: "", pages: JSON.stringify(pages) });
  inBackground(prepare(user.id, row.id));
  return getReading(user, row.id);
}

/** 적어 둔 결과들 (아는 모드의 것만) */
function resultsOf(row: Row): Reading["results"] {
  const raw = parse<Record<string, Partial<ReadingResult>>>(row.results, {});
  const out: Reading["results"] = {};
  for (const mode of READING_MODES) {
    const r = raw?.[mode];
    if (r && typeof r.at === "string")
      out[mode] = { score: typeof r.score === "number" ? r.score : null, at: r.at };
  }
  return out;
}

/** 그 모드로 끝까지 읽은 결과를 적는다 (앞의 것을 덮어쓴다). 일반 읽기는 점수, 따라 읽기는 null */
export function saveReadingResult(
  user: User,
  id: string,
  mode: string,
  score: number | null,
): Reading {
  const row = own(user, id);
  if (!(READING_MODES as readonly string[]).includes(mode))
    throw new ReadingError(404, "그런 읽기 모드는 없습니다");
  if (row.status !== "ready") throw new ReadingError(409, "아직 준비되지 않은 책입니다");
  const results = resultsOf(row);
  results[mode as ReadingMode] = { score: mode === "free" ? (score ?? 0) : null, at: nowIso() };
  run(
    "UPDATE readings SET results = ?, updated_at = ? WHERE id = ?",
    JSON.stringify(results),
    nowIso(),
    row.id,
  );
  changed(user.id, row.id);
  return getReading(user, row.id);
}

export function deleteReading(user: User, id: string): void {
  const row = own(user, id);
  run(
    "UPDATE readings SET deleted_at = ?, updated_at = ? WHERE id = ?",
    nowIso(),
    nowIso(),
    row.id,
  );
  // 사진과 소리는 자리를 차지하므로 바로 지운다
  try {
    for (const name of fs.readdirSync(dir()))
      if (name.startsWith(`${row.id}.`)) fs.rmSync(path.join(dir(), name), { force: true });
  } catch {
    /* 폴더가 없으면 지울 것도 없다 */
  }
  changed(user.id, row.id);
}

/** 소리 내어 읽은 녹음을 그 책의 언어로 받아 적는다 (제대로 읽었는지는 화면이 견준다) */
export async function hearReading(
  user: User,
  id: string,
  audio: Buffer,
  contentType: string,
): Promise<string> {
  const row = own(user, id);
  if (!fishEnabled())
    throw new ReadingError(
      400,
      "음성 기능이 꺼져 있습니다. 관리자가 설정 → Fish Audio 에서 켤 수 있습니다",
    );
  return fishStt(audio, contentType, voiceLang(row.lang));
}

/** 서버를 켤 때: 준비하다 끊긴 책을 이어서 준비한다 */
export function recoverReadings(): void {
  const rows = all<{ id: string; owner_id: string }>(
    "SELECT id, owner_id FROM readings WHERE status = 'preparing' AND deleted_at IS NULL",
  );
  for (const row of rows) inBackground(prepare(row.owner_id, row.id));
}
