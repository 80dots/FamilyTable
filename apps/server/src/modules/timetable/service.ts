import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import type { z } from "zod";
import {
  STUDY_IMAGE_MAX_BYTES,
  TIMETABLES_MAX,
  TIMETABLE_ENTRIES_MAX,
  TIMETABLE_REF_PAGES_MAX,
  TIMETABLE_SOURCES,
  type addTimetableEntriesSchema,
  type patchTimetableRefSchema,
  type Timetable,
  type TimetableEntry,
  type timetableEntryInputSchema,
  type TimetableProgram,
  type TimetableRef,
  type TimetableRefStatus,
  type TimetableSource,
  type User,
} from "@famtable/shared";
import { config } from "../../config.js";
import { aiEnabled, describeAiError, type AiImage } from "../../core/ai/index.js";
import { publish } from "../../core/events.js";
import { newId } from "../../core/id.js";
import { backgroundTasks } from "../../core/background.js";
import { decodeImage, type ImageType } from "../../core/image.js";
import { all, nowIso, one, run } from "../../db/index.js";
import { extractPrograms } from "./extract.js";

/**
 * 시간표와 그 레퍼런스.
 *
 * 규칙:
 *  - **가족이 함께 본다**: 로그인한 구성원은 누구나 모든 시간표와 레퍼런스를 보고 고친다 (자녀의 시간표를 부모가 만들고 아이가 본다).
 *    바뀌면 timetable.changed 로 모두에게 알린다
 *  - 시간표의 칸들은 시간표의 줄 안에 JSON 으로 둔다 (많아야 200칸. 한 번에 읽고 한 번에 쓴다)
 *  - 레퍼런스의 사진은 data/timetable 에 <id>.<번호> 로 둔다. 사진을 읽는 것은 오래 걸리므로 요청은 바로 돌려주고 뒤에서 한다
 */

export class TimetableError extends Error {
  constructor(
    public status: 400 | 404 | 409,
    message: string,
  ) {
    super(message);
  }
}

const NOT_FOUND = "시간표를 찾을 수 없습니다";
const REF_NOT_FOUND = "레퍼런스를 찾을 수 없습니다";
const REFS_MAX = 100;

type EntryInput = z.output<typeof timetableEntryInputSchema>;
type AddInput = z.output<typeof addTimetableEntriesSchema>;
type RefPatch = z.output<typeof patchTimetableRefSchema>;

function parse<T>(json: string, fallback: T): T {
  try {
    return JSON.parse(json) as T;
  } catch {
    return fallback;
  }
}

function changed() {
  publish({ type: "timetable.changed" });
}

// ---------------------------------------------------------------------------------------------
// 시간표
// ---------------------------------------------------------------------------------------------

interface Row {
  id: string;
  title: string;
  entries: string;
  owner_name: string | null;
  created_at: string;
  updated_at: string;
}

const SELECT = `SELECT t.id, t.title, t.entries, u.name AS owner_name, t.created_at, t.updated_at
  FROM timetables t LEFT JOIN users u ON u.id = t.owner_id WHERE t.deleted_at IS NULL`;

const isSource = (v: unknown): v is TimetableSource =>
  (TIMETABLE_SOURCES as readonly unknown[]).includes(v);

function entriesOf(row: Pick<Row, "entries">): TimetableEntry[] {
  return parse<Partial<TimetableEntry>[]>(row.entries, [])
    .filter(
      (e): e is TimetableEntry =>
        typeof e.id === "string" &&
        Number.isInteger(e.day) &&
        Number.isInteger(e.start) &&
        Number.isInteger(e.end) &&
        typeof e.title === "string",
    )
    .map((e) => ({
      id: e.id,
      day: e.day,
      start: e.start,
      end: e.end,
      title: e.title,
      note: typeof e.note === "string" ? e.note : "",
      source: isSource(e.source) ? e.source : "manual",
      group: typeof e.group === "string" ? e.group : e.id,
      refId: typeof e.refId === "string" ? e.refId : null,
    }));
}

const sorted = (entries: TimetableEntry[]) =>
  [...entries].sort((a, b) => a.day - b.day || a.start - b.start || a.end - b.end);

function toTimetable(row: Row): Timetable {
  return {
    id: row.id,
    title: row.title,
    entries: sorted(entriesOf(row)),
    ownerName: row.owner_name ?? "",
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function find(id: string): Row {
  const row = one<Row>(`${SELECT} AND t.id = ?`, id);
  if (!row) throw new TimetableError(404, NOT_FOUND);
  return row;
}

function saveEntries(id: string, entries: TimetableEntry[]): Timetable {
  run(
    "UPDATE timetables SET entries = ?, updated_at = ? WHERE id = ?",
    JSON.stringify(sorted(entries)),
    nowIso(),
    id,
  );
  changed();
  return toTimetable(find(id));
}

export function listTimetables(): Timetable[] {
  return all<Row>(`${SELECT} ORDER BY t.created_at DESC LIMIT ${TIMETABLES_MAX}`).map(toTimetable);
}

export function getTimetable(id: string): Timetable {
  return toTimetable(find(id));
}

/** 새 시간표를 만든다. copyFrom 을 주면 그 시간표의 칸들을 베낀다 (다른 판을 만들 때) */
export function createTimetable(user: User, title: string, copyFrom?: string): Timetable {
  const count = one<{ n: number }>(
    "SELECT COUNT(*) AS n FROM timetables WHERE deleted_at IS NULL",
  )!.n;
  if (count >= TIMETABLES_MAX)
    throw new TimetableError(400, `시간표는 ${TIMETABLES_MAX}개까지 만들 수 있습니다`);
  // 베낀 칸들은 새 id 를 받는다 (묶음은 그대로 둔다: 묶음째 지우기가 새 판에서도 된다)
  const entries = copyFrom ? entriesOf(find(copyFrom)).map((e) => ({ ...e, id: newId() })) : [];
  const id = newId();
  run(
    "INSERT INTO timetables (id, owner_id, title, entries) VALUES (?, ?, ?, ?)",
    id,
    user.id,
    title,
    JSON.stringify(entries),
  );
  changed();
  return getTimetable(id);
}

export function renameTimetable(id: string, title: string): Timetable {
  find(id);
  run("UPDATE timetables SET title = ?, updated_at = ? WHERE id = ?", title, nowIso(), id);
  changed();
  return getTimetable(id);
}

export function deleteTimetable(id: string): void {
  find(id);
  run("UPDATE timetables SET deleted_at = ? WHERE id = ?", nowIso(), id);
  changed();
}

/** 칸들을 넣는다. 한 번에 넣은 칸들은 한 묶음이 된다 (separate 면 칸마다 따로) */
export function addEntries(id: string, input: AddInput): Timetable {
  const row = find(id);
  let entries = entriesOf(row);
  if (input.replaceSchool) entries = entries.filter((e) => e.source !== "school");
  if (entries.length + input.entries.length > TIMETABLE_ENTRIES_MAX)
    throw new TimetableError(
      400,
      `시간표 하나에는 ${TIMETABLE_ENTRIES_MAX}칸까지 넣을 수 있습니다`,
    );
  const group = newId();
  for (const e of input.entries) {
    const entryId = newId();
    entries.push({
      id: entryId,
      day: e.day,
      start: e.start,
      end: e.end,
      title: e.title,
      note: e.note,
      source: input.source,
      group: input.separate ? entryId : group,
      refId: input.refId,
    });
  }
  return saveEntries(id, entries);
}

export function updateEntry(id: string, entryId: string, input: EntryInput): Timetable {
  const entries = entriesOf(find(id));
  const entry = entries.find((e) => e.id === entryId);
  if (!entry) throw new TimetableError(404, "그 칸을 찾을 수 없습니다");
  Object.assign(entry, {
    day: input.day,
    start: input.start,
    end: input.end,
    title: input.title,
    note: input.note,
  });
  return saveEntries(id, entries);
}

/** 칸 하나를 지운다. wholeGroup 이면 그 칸과 함께 넣은 칸들을 모두 지운다 */
export function deleteEntry(id: string, entryId: string, wholeGroup: boolean): Timetable {
  const entries = entriesOf(find(id));
  const entry = entries.find((e) => e.id === entryId);
  if (!entry) throw new TimetableError(404, "그 칸을 찾을 수 없습니다");
  return saveEntries(
    id,
    entries.filter((e) => (wholeGroup ? e.group !== entry.group : e.id !== entryId)),
  );
}

// ---------------------------------------------------------------------------------------------
// 레퍼런스
// ---------------------------------------------------------------------------------------------

interface RefRow {
  id: string;
  title: string;
  status: TimetableRefStatus;
  error: string;
  image_types: string;
  programs: string;
  owner_name: string | null;
  created_at: string;
  updated_at: string;
}

const REF_SELECT = `SELECT r.id, r.title, r.status, r.error, r.image_types, r.programs, u.name AS owner_name,
  r.created_at, r.updated_at
  FROM timetable_refs r LEFT JOIN users u ON u.id = r.owner_id WHERE r.deleted_at IS NULL`;

function dir(): string {
  return path.join(config.dataDir, "timetable");
}

/** 사진의 자리. id 는 서버가 만든 UUID 뿐이지만 경로에 쓰기 전에 모양을 확인한다 */
function imageFile(id: string, index: number): string {
  if (!/^[0-9a-f-]{36}$/.test(id)) throw new TimetableError(404, REF_NOT_FOUND);
  return path.join(dir(), `${id}.${index}`);
}

const typesOf = (row: RefRow) => parse<ImageType[]>(row.image_types, []);

function toRef(row: RefRow): TimetableRef {
  return {
    id: row.id,
    title: row.title,
    status: row.status,
    error: row.error,
    pageCount: typesOf(row).length,
    programs: parse<TimetableProgram[]>(row.programs, []),
    ownerName: row.owner_name ?? "",
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const liveRef = (id: string) => one<RefRow>(`${REF_SELECT} AND r.id = ?`, id);

function findRef(id: string): RefRow {
  const row = liveRef(id);
  if (!row) throw new TimetableError(404, REF_NOT_FOUND);
  return row;
}

export function listRefs(): TimetableRef[] {
  return all<RefRow>(`${REF_SELECT} ORDER BY r.created_at DESC LIMIT ${REFS_MAX}`).map(toRef);
}

export function getRef(id: string): TimetableRef {
  return toRef(findRef(id));
}

/** index 번째(0부터) 사진 */
export function getRefImage(id: string, index: number): { file: string; type: ImageType } {
  const row = findRef(id);
  const type = Number.isInteger(index) ? typesOf(row)[index] : undefined;
  if (!type) throw new TimetableError(404, "사진을 찾을 수 없습니다");
  const file = imageFile(row.id, index);
  if (!fs.existsSync(file)) throw new TimetableError(404, "사진이 남아 있지 않습니다");
  return { file, type };
}

function saveRef(
  id: string,
  patch: Partial<Record<"title" | "status" | "error" | "programs", string>>,
) {
  const keys = Object.keys(patch) as (keyof typeof patch)[];
  run(
    `UPDATE timetable_refs SET ${keys.map((k) => `${k} = ?`).join(", ")}, updated_at = ? WHERE id = ?`,
    ...keys.map((k) => patch[k]!),
    nowIso(),
    id,
  );
}

const reading = new Set<string>();
const background = backgroundTasks();
const inBackground = background.run;
/** 뒤에서 하는 일이 모두 끝날 때까지 기다린다 (테스트) */
export const timetableIdle = background.idle;

/** 뒤에서 사진들을 읽어 프로그램 목록을 만든다. 예외를 밖으로 내지 않는다 */
async function readRef(id: string): Promise<void> {
  if (reading.has(id)) return;
  reading.add(id);
  try {
    const row = liveRef(id);
    if (!row) return;
    try {
      const images: AiImage[] = await Promise.all(
        typesOf(row).map(async (type, index) => ({
          mediaType: type,
          data: (await fsp.readFile(imageFile(id, index))).toString("base64"),
        })),
      );
      const extracted = await extractPrograms(images);
      const after = liveRef(id);
      if (!after) return;
      if (extracted.programs.length === 0)
        saveRef(id, { status: "failed", error: "사진에서 시간표를 찾지 못했습니다" });
      else
        saveRef(id, {
          status: "ready",
          error: "",
          programs: JSON.stringify(extracted.programs),
          // 이름을 이미 붙여 두었으면(다시 읽기) 그대로 둔다
          ...(after.title ? {} : { title: extracted.title || "시간표 안내문" }),
        });
    } catch (err) {
      if (liveRef(id)) saveRef(id, { status: "failed", error: describeAiError(err).slice(0, 400) });
    }
    changed();
  } finally {
    reading.delete(id);
  }
}

function requireAi() {
  if (!aiEnabled())
    throw new TimetableError(
      400,
      "AI 가 꺼져 있어 사진을 읽을 수 없습니다. 관리자가 설정 → AI 에서 켤 수 있습니다",
    );
}

/** 안내문의 사진들을 올려 읽기를 시작한다. 바로 "읽는 중"인 레퍼런스를 돌려준다 */
export function createRef(user: User, imagesBase64: string[]): TimetableRef {
  requireAi();
  if (imagesBase64.length === 0 || imagesBase64.length > TIMETABLE_REF_PAGES_MAX)
    throw new TimetableError(
      400,
      `사진은 한 번에 ${TIMETABLE_REF_PAGES_MAX}장까지 올릴 수 있습니다`,
    );
  const photos = imagesBase64.map((base64) => {
    const { data, type } = decodeImage(base64, STUDY_IMAGE_MAX_BYTES, (m) => new TimetableError(400, m));
    return { data, type };
  });
  const id = newId();
  fs.mkdirSync(dir(), { recursive: true });
  photos.forEach((p, i) => fs.writeFileSync(imageFile(id, i), p.data));
  run(
    "INSERT INTO timetable_refs (id, owner_id, image_types) VALUES (?, ?, ?)",
    id,
    user.id,
    JSON.stringify(photos.map((p) => p.type)),
  );
  changed();
  inBackground(readRef(id));
  return getRef(id);
}

/** 사진을 다시 읽는다 (프로그램 목록을 새로 만든다) */
export function retryRef(id: string): TimetableRef {
  requireAi();
  const row = findRef(id);
  if (row.status === "preparing") throw new TimetableError(409, "이미 읽는 중입니다");
  saveRef(id, { status: "preparing", error: "" });
  changed();
  inBackground(readRef(id));
  return getRef(id);
}

/** 이름이나 프로그램 목록을 고친다 (AI 가 잘못 읽은 것을 바로잡는다) */
export function patchRef(id: string, patch: RefPatch): TimetableRef {
  const row = findRef(id);
  if (patch.programs && row.status === "preparing")
    throw new TimetableError(409, "사진을 읽는 중에는 고칠 수 없습니다");
  const next: Parameters<typeof saveRef>[1] = {};
  if (patch.title !== undefined) next.title = patch.title;
  if (patch.programs) {
    next.programs = JSON.stringify(patch.programs.map((p) => ({ ...p, group: p.group || p.name })));
    // 읽지 못했던 것에 손으로 프로그램을 적었으면 쓸 수 있는 것이 된다
    if (patch.programs.length > 0) Object.assign(next, { status: "ready", error: "" });
  }
  if (Object.keys(next).length > 0) {
    saveRef(id, next);
    changed();
  }
  return getRef(id);
}

export function deleteRef(id: string): void {
  const row = findRef(id);
  run("UPDATE timetable_refs SET deleted_at = ? WHERE id = ?", nowIso(), id);
  typesOf(row).forEach((_, i) => fs.rmSync(imageFile(id, i), { force: true }));
  changed();
}

/** 서버가 꺼지며 읽다 만 레퍼런스를 이어서 읽는다 (AI 가 꺼져 있으면 실패로 적는다) */
export function recoverTimetableRefs(): void {
  const rows = all<{ id: string }>(
    "SELECT id FROM timetable_refs WHERE status = 'preparing' AND deleted_at IS NULL",
  );
  for (const row of rows) {
    if (aiEnabled()) inBackground(readRef(row.id));
    else saveRef(row.id, { status: "failed", error: "서버가 다시 켜져 읽기가 끊겼습니다" });
  }
}
