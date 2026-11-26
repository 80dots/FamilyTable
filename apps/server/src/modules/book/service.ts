import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import {
  BOOK_PAGES_MAX,
  STUDY_IMAGE_MAX_BYTES,
  STUDY_UPLOAD_MAX_BYTES,
  type Book,
  type BookPage,
  type BookPageStatus,
  type BookLayout,
  type BookLine,
  type BookSentence,
  type BookStatus,
  type BookSummary,
  type BookWord,
  type BookWordNote,
  type ExplainBookWord,
  type User,
} from "@famtable/shared";
import { config } from "../../config.js";
import { backgroundTasks } from "../../core/background.js";
import { aiEnabled, aiWarm, describeAiError } from "../../core/ai/index.js";
import { publish } from "../../core/events.js";
import { newId } from "../../core/id.js";
import { decodeImage, type ImageType } from "../../core/image.js";
import { all, nowIso, one, run, transaction } from "../../db/index.js";
import { studyAgeOf } from "../study/learner.js";
import { EXPLAIN_WARM_SYSTEM, explainWord, translatePage } from "./translate.js";

/**
 * 책 번역: 책의 면들을 찍어 올리면 AI 가 한 면씩 문장 단위로 한국어로 옮긴다. 낱말을 누르면 설명한다.
 * 화면은 번역을 소리로 읽어 주며(Fish Audio), 읽는 문장을 사진 위에 표시한다.
 *
 * 규칙은 이 파일 한 곳에 둔다:
 *  - 책은 올린 사람만 본다 (남의 것은 "없음"으로 답한다)
 *  - 번역은 오래 걸린다. 요청은 바로 돌려주고 뒤에서 올린 순서대로 한 면씩 번역한 다음 book.changed 로 본인에게 알린다
 *  - 한 면이 실패해도 나머지는 번역한다. 어느 면이든 그 면만 다시 번역할 수 있다
 *  - 사진 위의 자리는 화면이 올린 낱말들(글자 인식)로 안다. 서버는 그것을 받아 두고 AI 에게 번호로 가리키게 한다
 *  - 사진 파일은 data/books/<책 id>.<면 번호> 에 둔다 (DB 에는 넣지 않는다)
 */

/** 사용자가 고칠 수 있는 잘못. message 는 그대로 보여 준다 */
export class BookError extends Error {
  constructor(
    public status: 400 | 404 | 409,
    message: string,
  ) {
    super(message);
  }
}

const NOT_FOUND = "책을 찾을 수 없습니다";
const NO_PAGE = "그 면을 찾을 수 없습니다";
/** 목록에 보여 주는 수 */
const LIST_MAX = 100;
/** 문장을 모르는 낱말을 설명할 때 함께 보내는 앞뒤 낱말의 수 (한쪽에) */
const AROUND_WORDS = 12;

// ---------------------------------------------------------------------------------------------
// 사진 파일
// ---------------------------------------------------------------------------------------------

function imageDir(): string {
  return path.join(config.dataDir, "books");
}

/** page 번째(1부터) 면의 사진 파일. id 는 서버가 만든 UUID 뿐이지만 경로에 쓰기 전에 모양을 확인한다 */
function imageFile(bookId: string, page: number): string {
  if (!/^[0-9a-f-]{36}$/.test(bookId) || !Number.isInteger(page) || page < 1 || page > BOOK_PAGES_MAX)
    throw new BookError(404, NO_PAGE);
  return path.join(imageDir(), `${bookId}.${page}`);
}

function removeImages(bookId: string) {
  for (let page = 1; page <= BOOK_PAGES_MAX; page++) fs.rmSync(imageFile(bookId, page), { force: true });
}

// ---------------------------------------------------------------------------------------------
// 읽기
// ---------------------------------------------------------------------------------------------

interface BookRow {
  id: string;
  owner_id: string;
  title: string;
  language: string;
  status: BookStatus;
  error: string;
  created_at: string;
  updated_at: string;
}

interface PageRow {
  book_id: string;
  page: number;
  image_type: ImageType;
  width: number;
  height: number;
  status: BookPageStatus;
  error: string;
  angle: number;
  lines: string;
  words: string;
  sentences: string;
}

const BOOK_COLUMNS = "id, owner_id, title, language, status, error, created_at, updated_at";
const PAGE_COLUMNS = "book_id, page, image_type, width, height, status, error, angle, lines, words, sentences";

const finished = (p: { status: BookPageStatus }) => p.status === "done" || p.status === "failed";

/** 내 책 한 줄. 없거나 남의 것이면 404 */
function ownBook(user: User, bookId: string): BookRow {
  const row = one<BookRow>(
    `SELECT ${BOOK_COLUMNS} FROM books WHERE id = ? AND owner_id = ? AND deleted_at IS NULL`,
    bookId,
    user.id,
  );
  if (!row) throw new BookError(404, NOT_FOUND);
  return row;
}

/** 지우지 않은 책 한 줄 (주인을 가리지 않는다: 뒤에서 번역할 때 쓴다) */
function liveBook(bookId: string): BookRow | undefined {
  return one<BookRow>(`SELECT ${BOOK_COLUMNS} FROM books WHERE id = ? AND deleted_at IS NULL`, bookId);
}

function pagesOf(bookId: string): PageRow[] {
  return all<PageRow>(`SELECT ${PAGE_COLUMNS} FROM book_pages WHERE book_id = ? ORDER BY page`, bookId);
}

function pageOf(bookId: string, page: number): PageRow {
  const row = Number.isInteger(page)
    ? one<PageRow>(`SELECT ${PAGE_COLUMNS} FROM book_pages WHERE book_id = ? AND page = ?`, bookId, page)
    : undefined;
  if (!row) throw new BookError(404, NO_PAGE);
  return row;
}

function parse<T>(json: string): T[] {
  try {
    const list: unknown = JSON.parse(json);
    return Array.isArray(list) ? (list as T[]) : [];
  } catch {
    return [];
  }
}

const wordsOf = (row: PageRow) => parse<BookWord>(row.words);
const sentencesOf = (row: PageRow) => parse<BookSentence>(row.sentences);

function summaryOf(row: BookRow, pages: { status: BookPageStatus }[]): BookSummary {
  return {
    id: row.id,
    title: row.title,
    language: row.language,
    status: row.status,
    error: row.error,
    pageCount: pages.length,
    pagesDone: pages.filter(finished).length,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listBooks(user: User): BookSummary[] {
  const rows = all<BookRow>(
    `SELECT ${BOOK_COLUMNS} FROM books
      WHERE owner_id = ? AND deleted_at IS NULL ORDER BY created_at DESC LIMIT ${LIST_MAX}`,
    user.id,
  );
  const pages = all<{ book_id: string; status: BookPageStatus }>(
    `SELECT p.book_id, p.status FROM book_pages p
       JOIN books b ON b.id = p.book_id
      WHERE b.owner_id = ? AND b.deleted_at IS NULL`,
    user.id,
  );
  const byBook = new Map<string, { status: BookPageStatus }[]>();
  for (const p of pages) {
    const list = byBook.get(p.book_id);
    if (list) list.push(p);
    else byBook.set(p.book_id, [p]);
  }
  return rows.map((r) => summaryOf(r, byBook.get(r.id) ?? []));
}

/** 책 한 권: 면마다의 상태와 번역한 문장들. 낱말의 자리는 크고 바뀌지 않으므로 따로 받는다 (getPageLayout) */
export function getBook(user: User, bookId: string): Book {
  const row = ownBook(user, bookId);
  const pages = pagesOf(row.id);
  return {
    ...summaryOf(row, pages),
    pages: pages.map(
      (p): BookPage => ({
        status: p.status,
        error: p.error,
        width: p.width,
        height: p.height,
        wordCount: wordsOf(p).length,
        sentences: sentencesOf(p),
      }),
    ),
  };
}

/** page 번째(1부터) 면의 사진에서 글이 놓인 모양: 기운 각, 글줄, 낱말 (내 책일 때만) */
export function getPageLayout(user: User, bookId: string, page: number): BookLayout {
  const row = pageOf(ownBook(user, bookId).id, page);
  return { angle: row.angle, lines: parse<BookLine>(row.lines), words: wordsOf(row) };
}

/** page 번째(1부터) 면의 사진 파일의 자리와 종류 (내 책일 때만) */
export function getPageImage(user: User, bookId: string, page: number): { file: string; type: ImageType } {
  const row = pageOf(ownBook(user, bookId).id, page);
  const file = imageFile(row.book_id, row.page);
  if (!fs.existsSync(file)) throw new BookError(404, "사진이 남아 있지 않습니다");
  return { file, type: row.image_type };
}

// ---------------------------------------------------------------------------------------------
// 번역
// ---------------------------------------------------------------------------------------------

function changed(ownerId: string, bookId: string) {
  // 책은 본인만 본다 → 본인에게만 알린다
  publish({ type: "book.changed", bookId }, [ownerId]);
}

function setPage(bookId: string, page: number, status: BookPageStatus, error = "") {
  run("UPDATE book_pages SET status = ?, error = ? WHERE book_id = ? AND page = ?", status, error, bookId, page);
  run("UPDATE books SET updated_at = ? WHERE id = ?", nowIso(), bookId);
}

/** 지금 뒤에서 번역하고 있는 책들 (한 책의 번역은 한 번에 하나만 돈다) */
const translating = new Set<string>();

/**
 * 뒤에서 번역한다: 끝나지 않은 면을 앞에서부터 한 장씩. 한 면이 끝날 때마다 결과를 적고 본인에게 알린다.
 * 한 면이 실패해도 다음 면으로 넘어간다. 예외를 밖으로 내지 않는다
 */
async function translateInBackground(ownerId: string, bookId: string): Promise<void> {
  if (translating.has(bookId)) return;
  translating.add(bookId);
  try {
    for (;;) {
      // 한 면을 번역하는 동안 지웠을 수 있으므로 매번 다시 읽는다
      if (!liveBook(bookId)) return;
      const pages = pagesOf(bookId);
      const row = pages.find((p) => !finished(p));
      if (!row) {
        const done = pages.some((p) => p.status === "done");
        run(
          "UPDATE books SET status = ?, error = ?, updated_at = ? WHERE id = ?",
          done ? "done" : "failed",
          done ? "" : (pages.find((p) => p.error)?.error ?? "번역하지 못했습니다"),
          nowIso(),
          bookId,
        );
        break;
      }
      setPage(bookId, row.page, "translating");
      changed(ownerId, bookId);

      try {
        const data = await fsp.readFile(imageFile(bookId, row.page));
        // 문장이 면을 넘어 이어질 때 참고하게, 앞 면의 마지막 문장을 알려 준다
        const before = pages.find((p) => p.page === row.page - 1 && p.status === "done");
        const last = before ? sentencesOf(before).at(-1) : undefined;
        const result = await translatePage(
          { mediaType: row.image_type, data: data.toString("base64") },
          {
            page: row.page,
            total: pages.length,
            words: wordsOf(row),
            ratio: row.width / row.height,
            // 번역하는 그때의 설정을 쓴다
            age: studyAgeOf(ownerId),
            previous: last ? { original: last.original, ko: last.ko } : null,
          },
        );
        // 그 사이에 지웠으면 결과를 버린다
        if (!liveBook(bookId)) return;
        transaction(() => {
          run(
            "UPDATE book_pages SET status = 'done', error = '', sentences = ? WHERE book_id = ? AND page = ?",
            JSON.stringify(result.sentences),
            bookId,
            row.page,
          );
          // 제목과 언어는 가장 먼저 번역한 면의 것을 쓴다
          run(
            "UPDATE books SET title = ?, language = ?, updated_at = ? WHERE id = ? AND title = '' AND language = ''",
            result.title,
            result.language,
            nowIso(),
            bookId,
          );
        });
      } catch (err) {
        if (!liveBook(bookId)) return;
        setPage(bookId, row.page, "failed", describeAiError(err).slice(0, 400));
      }
      changed(ownerId, bookId);
    }
  } catch (err) {
    // DB 나 파일을 다루다 생긴 뜻밖의 잘못: 책을 "번역 중"에 남겨 두지 않는다
    run(
      "UPDATE books SET status = 'failed', error = ?, updated_at = ? WHERE id = ? AND status = 'translating'",
      describeAiError(err).slice(0, 400),
      nowIso(),
      bookId,
    );
  } finally {
    translating.delete(bookId);
  }
  changed(ownerId, bookId);
}

/** 번역이 끝나기를 기다릴 수 있게, 진행 중인 뒷일을 모아 둔다 (테스트에서 쓴다) */
const background = backgroundTasks();
const inBackground = background.run;
export const bookIdle = background.idle;

function requireAi() {
  if (!aiEnabled())
    throw new BookError(400, "AI 가 꺼져 있어 번역할 수 없습니다. 관리자가 설정 → AI 에서 켤 수 있습니다");
}

/** 올린 면 하나 (createBookSchema 를 거친 것) */
export interface NewBookPage {
  image: string;
  width: number;
  height: number;
  angle: number;
  lines: BookLine[];
  words: BookWord[];
}

/** 면들을 올려 번역을 시작한다 (올린 순서대로 한 면씩 번역한다). 바로 "번역 중"인 책을 돌려준다 */
export function createBook(user: User, input: { pages: NewBookPage[] }): Book {
  requireAi();
  if (input.pages.length === 0 || input.pages.length > BOOK_PAGES_MAX)
    throw new BookError(400, `사진은 한 번에 ${BOOK_PAGES_MAX}장까지 올릴 수 있습니다`);
  // 하나라도 받을 수 없으면 아무것도 적지 않는다
  const pages = input.pages.map((p) => {
    // "data:image/jpeg;base64," 머리가 붙어 와도 받는다
    const { data, type } = decodeImage(p.image, STUDY_IMAGE_MAX_BYTES, (m) => new BookError(400, m));
    // 자리가 뒤집힌 낱말(왼쪽이 오른쪽보다 큰 것)은 버린다
    const words = p.words.filter((w) => w[1] < w[3] && w[2] < w[4]);
    return { data, type, width: p.width, height: p.height, angle: p.angle, lines: p.lines, words };
  });
  if (pages.reduce((sum, p) => sum + p.data.length, 0) > STUDY_UPLOAD_MAX_BYTES)
    throw new BookError(400, "사진들이 너무 큽니다. 장 수를 줄여 나눠 올려 주세요");
  const id = newId();
  fs.mkdirSync(imageDir(), { recursive: true });
  pages.forEach((p, i) => fs.writeFileSync(imageFile(id, i + 1), p.data));
  transaction(() => {
    run("INSERT INTO books (id, owner_id) VALUES (?, ?)", id, user.id);
    pages.forEach((p, i) =>
      run(
        "INSERT INTO book_pages (book_id, page, image_type, width, height, angle, lines, words) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        id,
        i + 1,
        p.type,
        p.width,
        p.height,
        p.angle,
        JSON.stringify(p.lines),
        JSON.stringify(p.words),
      ),
    );
  });
  inBackground(translateInBackground(user.id, id));
  return getBook(user, id);
}

/** page 번째(1부터) 면만 다시 번역한다 (실패했거나 번역이 이상할 때). 그 면의 낱말 설명도 지운다 */
export function retranslatePage(user: User, bookId: string, page: number): Book {
  requireAi();
  const book = ownBook(user, bookId);
  if (book.status === "translating") throw new BookError(409, "이미 번역하는 중입니다");
  const row = pageOf(book.id, page);
  if (!fs.existsSync(imageFile(book.id, row.page))) throw new BookError(404, "사진이 남아 있지 않습니다");
  transaction(() => {
    run(
      "UPDATE book_pages SET status = 'pending', error = '', sentences = '[]' WHERE book_id = ? AND page = ?",
      book.id,
      row.page,
    );
    run("DELETE FROM book_notes WHERE book_id = ? AND page = ?", book.id, row.page);
    run("UPDATE books SET status = 'translating', error = '', updated_at = ? WHERE id = ?", nowIso(), book.id);
  });
  inBackground(translateInBackground(user.id, book.id));
  return getBook(user, book.id);
}

export function deleteBook(user: User, bookId: string): void {
  const row = ownBook(user, bookId);
  run("UPDATE books SET deleted_at = ?, updated_at = ? WHERE id = ?", nowIso(), nowIso(), row.id);
  // 사진은 자리를 차지하므로 바로 지운다
  removeImages(row.id);
  changed(user.id, row.id);
}

// ---------------------------------------------------------------------------------------------
// 낱말 설명
// ---------------------------------------------------------------------------------------------

/** 견주기 좋게: 앞뒤의 문장 부호를 떼고 소문자로 */
function bare(word: string): string {
  return word
    .normalize("NFKC")
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "")
    .toLowerCase();
}

/** 낱말을 누를 것 같다 (책을 열었다) → AI 를 미리 준비해 둔다 */
export function bookAiWarm(): void {
  aiWarm(EXPLAIN_WARM_SYSTEM);
}

/**
 * 낱말 하나를 설명한다. 사진에서 눌렀으면 index(그 면의 낱말 순번), 문장의 글에서 눌렀으면 sentence 와 word.
 * 한 번 만든 설명은 적어 두고 다시 묻지 않는다. AI 의 답을 기다렸다가 돌려준다 (수 초~수십 초)
 */
export async function explainBookWord(
  user: User,
  bookId: string,
  page: number,
  target: ExplainBookWord,
): Promise<BookWordNote> {
  const book = ownBook(user, bookId);
  const row = pageOf(book.id, page);
  const sentences = sentencesOf(row);
  let word: string;
  let sentenceIndex: number;
  let position: number | null = null;
  let around = "";
  if (target.index !== undefined) {
    const words = wordsOf(row);
    const hit = words[target.index];
    if (!hit) throw new BookError(404, "그 낱말을 찾을 수 없습니다");
    word = hit[0];
    sentenceIndex = sentences.findIndex((s) => s.from >= 0 && s.from <= target.index! && target.index! <= s.to);
    if (sentenceIndex >= 0) position = target.index - sentences[sentenceIndex]!.from + 1;
    else
      around = words
        .slice(Math.max(0, target.index - AROUND_WORDS), target.index + AROUND_WORDS + 1)
        .map((w) => w[0])
        .join(" ");
  } else {
    sentenceIndex = target.sentence!;
    if (!sentences[sentenceIndex]) throw new BookError(404, "그 문장을 찾을 수 없습니다");
    word = target.word!;
  }
  const key = bare(word);
  if (!key) throw new BookError(400, "설명할 낱말이 아닙니다");
  const sentence = sentenceIndex >= 0 ? sentences[sentenceIndex]! : null;
  // 같은 문장의 같은 낱말은 한 번만 묻는다. 문장 밖의 낱말은 자리로 가린다
  // 설명은 학습 연령에 맞춰 쓰므로, 나이를 바꾸면 새로 묻는다 (나이를 정하지 않았으면 앞에 아무것도 붙지 않는다)
  const age = studyAgeOf(user.id);
  const noteKey = `${age === null ? "" : `a${age}|`}${sentence ? `s${sentenceIndex}:${key}` : `w${target.index}`}`;
  const had = one<{ note: string }>(
    "SELECT note FROM book_notes WHERE book_id = ? AND page = ? AND key = ?",
    book.id,
    row.page,
    noteKey,
  );
  if (had) {
    try {
      return JSON.parse(had.note) as BookWordNote;
    } catch {
      /* 다시 만든다 */
    }
  }
  if (!aiEnabled())
    throw new BookError(400, "AI 가 꺼져 있어 설명할 수 없습니다. 관리자가 설정 → AI 에서 켤 수 있습니다");
  let note: BookWordNote;
  try {
    note = await explainWord({
      word,
      sentence: sentence ? { original: sentence.original, ko: sentence.ko } : null,
      position,
      around,
      age,
    });
  } catch (err) {
    throw new BookError(400, describeAiError(err));
  }
  if (!note.meaning && !note.explanation) throw new BookError(400, "설명을 만들지 못했습니다. 다시 눌러 보세요");
  // 기다리는 동안 책을 지웠거나 그 면을 다시 번역했으면(문장이 달라졌을 수 있다) 적어 두지 않는다
  const now = liveBook(book.id) ? one<PageRow>(`SELECT ${PAGE_COLUMNS} FROM book_pages WHERE book_id = ? AND page = ?`, book.id, row.page) : undefined;
  if (now && now.sentences === row.sentences)
    run(
      "INSERT OR REPLACE INTO book_notes (book_id, page, key, note) VALUES (?, ?, ?, ?)",
      book.id,
      row.page,
      noteKey,
      JSON.stringify(note),
    );
  return note;
}

// ---------------------------------------------------------------------------------------------
// 서버를 켤 때
// ---------------------------------------------------------------------------------------------

/**
 * 서버가 꺼지며 끊긴 번역을 이어서 한다. 서버를 켤 때 한 번 부른다.
 * 끝난 면은 그대로 두고, 번역하던 면과 기다리던 면부터 다시 한다 (새 버전을 설치할 때마다 서버가 다시 켜진다)
 */
export function recoverBooks(): void {
  run(
    `UPDATE book_pages SET status = 'pending'
      WHERE status = 'translating' AND book_id IN (SELECT id FROM books WHERE status = 'translating')`,
  );
  const rows = all<{ id: string; owner_id: string }>(
    "SELECT id, owner_id FROM books WHERE status = 'translating' AND deleted_at IS NULL",
  );
  for (const row of rows) inBackground(translateInBackground(row.owner_id, row.id));
}
