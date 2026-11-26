import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import {
  countStudyVerdicts,
  STUDY_IMAGE_MAX_BYTES,
  STUDY_IMAGE_TYPES,
  STUDY_IMAGES_MAX,
  STUDY_PASSAGES_MAX,
  STUDY_UPLOAD_MAX_BYTES,
  type StudyBox,
  type StudyImageType,
  type StudyMessage,
  type StudyPage,
  type StudyPageStatus,
  type StudyProblem,
  type StudySession,
  type StudySessionSummary,
  type StudyStatus,
  type StudyVerdict,
  type User,
} from "@famtable/shared";
import { config } from "../../config.js";
import { backgroundTasks } from "../../core/background.js";
import { aiEnabled, describeAiError, type AiImage } from "../../core/ai/index.js";
import { publish } from "../../core/events.js";
import { newId } from "../../core/id.js";
import { decodeImage } from "../../core/image.js";
import { all, nowIso, one, run, transaction } from "../../db/index.js";
import { answerQuestion, gradePage, summarize, toBox, type Graded } from "./grade.js";
import { studyAgeOf } from "./learner.js";

/**
 * 학습: 문제집 사진을 올리면 AI 가 채점하고 문제마다 설명한다. 문제에 대해 더 물어볼 수 있다.
 * 사진은 한 번에 여러 장을 올릴 수 있고(이어지는 면들), 올린 순서대로 **한 장씩 차례로** 채점한다.
 * 끝난 사진의 문제부터 바로 볼 수 있고, 한 장이 실패해도 나머지는 남는다. 실패한 사진만 다시 채점할 수 있다.
 *
 * 규칙은 이 파일 한 곳에 둔다:
 *  - 기록은 올린 사람만 본다 (남의 것은 "없음"으로 답한다)
 *  - 채점과 답하기는 오래 걸린다 (NAS 에서는 1분이 넘기도 한다). 요청은 바로 돌려주고 뒤에서 처리한 다음
 *    study.changed 로 본인에게 알린다. 역방향 프록시가 60초 넘는 요청을 끊기 때문이기도 하다
 *  - 사진 파일은 data/study 에 둔다 (DB 에는 넣지 않는다): 첫 장은 <기록 id>, 그 뒤는 <기록 id>.<번호>
 *  - 지문 사진(문제가 가리키는 글이나 자료를 따로 찍은 것)은 채점하지 않는다. 문제 사진을 채점하거나 질문에 답할 때마다
 *    참고하라고 함께 보낸다. 파일은 <기록 id>.p<번호>
 */

/** 사용자가 고칠 수 있는 잘못. message 는 그대로 보여 준다 */
export class StudyError extends Error {
  constructor(
    public status: 400 | 404 | 409,
    message: string,
  ) {
    super(message);
  }
}

const NOT_FOUND = "학습 기록을 찾을 수 없습니다";
/** 목록에 보여 주는 수 */
const LIST_MAX = 100;
/** 문제 하나에 쌓아 두는 말의 수 (질문과 답을 합쳐서). 넘으면 더 묻지 못한다 */
const MESSAGES_MAX = 40;
/** AI 에 함께 보내는, 앞서 주고받은 말의 수 */
const HISTORY_MAX = 8;

// ---------------------------------------------------------------------------------------------
// 사진 파일
// ---------------------------------------------------------------------------------------------

function imageDir(): string {
  return path.join(config.dataDir, "study");
}

/**
 * index 번째(0부터) 사진의 파일. 첫 장은 <id>, 그 뒤는 <id>.<번호>
 * (한 장만 받던 때의 기록이 그대로 맞는다). id 는 서버가 만든 UUID 뿐이지만 경로에 쓰기 전에 모양을 확인한다
 */
function imageFile(sessionId: string, index = 0): string {
  if (!/^[0-9a-f-]{36}$/.test(sessionId) || !Number.isInteger(index) || index < 0 || index >= STUDY_IMAGES_MAX)
    throw new StudyError(404, NOT_FOUND);
  return path.join(imageDir(), index === 0 ? sessionId : `${sessionId}.${index}`);
}

/** index 번째(0부터) 사진을 AI 에 보낼 모양으로 읽는다. 없는 번호면 null */
async function loadAiImage(sessionId: string, types: StudyImageType[], index: number): Promise<AiImage | null> {
  const mediaType = types[index];
  if (!mediaType) return null;
  return { mediaType, data: (await fsp.readFile(imageFile(sessionId, index))).toString("base64") };
}

/** index 번째(0부터) 지문 사진의 파일 */
function passageFile(sessionId: string, index: number): string {
  if (!/^[0-9a-f-]{36}$/.test(sessionId) || !Number.isInteger(index) || index < 0 || index >= STUDY_PASSAGES_MAX)
    throw new StudyError(404, NOT_FOUND);
  return path.join(imageDir(), `${sessionId}.p${index}`);
}

/** 지문 사진들을 AI 에 보낼 모양으로 읽는다 (파일이 없어진 것은 건너뛴다) */
async function loadPassages(row: SessionRow): Promise<AiImage[]> {
  const out: AiImage[] = [];
  for (const [index, mediaType] of passageTypesOf(row).entries()) {
    try {
      out.push({ mediaType, data: (await fsp.readFile(passageFile(row.id, index))).toString("base64") });
    } catch {
      /* 지문 없이 채점한다 */
    }
  }
  return out;
}

function removeImages(sessionId: string) {
  for (let i = 0; i < STUDY_IMAGES_MAX; i++) fs.rmSync(imageFile(sessionId, i), { force: true });
  for (let i = 0; i < STUDY_PASSAGES_MAX; i++) fs.rmSync(passageFile(sessionId, i), { force: true });
}

// ---------------------------------------------------------------------------------------------
// 읽기
// ---------------------------------------------------------------------------------------------

interface SessionRow {
  id: string;
  owner_id: string;
  title: string;
  subject: string;
  comment: string;
  status: StudyStatus;
  error: string;
  image_type: StudyImageType;
  /** 사진들의 종류 (JSON 배열) */
  image_types: string;
  /** 사진마다의 채점 상태 (JSON 배열, PageState) */
  pages: string;
  /** 지문 사진들의 종류 (JSON 배열) */
  passage_types: string;
  created_at: string;
  updated_at: string;
}

interface ProblemRow {
  id: string;
  session_id: string;
  page: number;
  label: string;
  question: string;
  student_answer: string;
  correct_answer: string;
  verdict: StudyVerdict;
  explanation: string;
  /** 사진에서의 자리 (JSON). 모르면 null */
  box: string | null;
}

interface MessageRow {
  id: string;
  problem_id: string;
  role: "user" | "assistant";
  text: string;
  status: StudyMessage["status"];
  created_at: string;
}

const SESSION_COLUMNS =
  "id, owner_id, title, subject, comment, status, error, image_type, image_types, pages, passage_types, created_at, updated_at";
const PROBLEM_COLUMNS =
  "id, session_id, page, label, question, student_answer, correct_answer, verdict, explanation, box";

/** 적어 둔 자리를 읽는다. 없거나 읽지 못하면 null */
function boxOf(json: string | null): StudyBox | null {
  if (!json) return null;
  try {
    return toBox(JSON.parse(json));
  } catch {
    return null;
  }
}

/** 기록의 사진 종류들 (올린 순서대로). 읽지 못하면 첫 장만 있는 것으로 본다 */
function typesOf(row: SessionRow): StudyImageType[] {
  try {
    const list: unknown = JSON.parse(row.image_types);
    if (Array.isArray(list) && list.length > 0) {
      const types = list.filter((t): t is StudyImageType => (STUDY_IMAGE_TYPES as readonly unknown[]).includes(t));
      if (types.length === list.length) return types.slice(0, STUDY_IMAGES_MAX);
    }
  } catch {
    /* 아래로 */
  }
  return [row.image_type];
}

/** 지문 사진들의 종류 (올린 순서대로) */
function passageTypesOf(row: SessionRow): StudyImageType[] {
  try {
    const list: unknown = JSON.parse(row.passage_types);
    if (Array.isArray(list))
      return list
        .filter((t): t is StudyImageType => (STUDY_IMAGE_TYPES as readonly unknown[]).includes(t))
        .slice(0, STUDY_PASSAGES_MAX);
  } catch {
    /* 지문이 없는 것으로 본다 */
  }
  return [];
}

/**
 * 사진 한 장의 채점 상태. comment 는 그 면에 대한 한두 마디 (전체에 대한 말을 만들 때 쓴다),
 * title 은 그 면이 다루는 단원·내용의 이름 (기록의 "관련 강의 찾기"에 쓴다)
 */
interface PageState extends StudyPage {
  comment: string;
  title: string;
}

/** 기록의 "관련 강의 찾기"에 내놓는 주제의 수 */
const TOPICS_MAX = 5;

/**
 * 기록이 다루는 내용들: 채점한 면마다의 이름을 겹치지 않게 모은다.
 * 면마다의 이름을 적어 두지 않은 기록(앞서 채점한 것)은 기록의 제목 하나를 쓴다
 */
function topicsOf(row: SessionRow, pages: PageState[]): string[] {
  const out: string[] = [];
  for (const title of [...pages.filter((p) => p.status === "done").map((p) => p.title), row.title]) {
    const topic = title.trim();
    if (topic && !out.includes(topic) && out.length < TOPICS_MAX) out.push(topic);
  }
  return out;
}

/** 기록의 사진마다의 상태 (올린 순서대로). 적어 둔 것이 없으면(앞서 만든 기록) 기록의 상태를 모든 사진에 준다 */
function pagesOf(row: SessionRow): PageState[] {
  const count = typesOf(row).length;
  try {
    const list: unknown = JSON.parse(row.pages);
    if (Array.isArray(list) && list.length === count)
      return list.map((p: Partial<PageState>) => ({
        status: (["pending", "grading", "done", "failed"] as const).includes(p.status as StudyPageStatus)
          ? (p.status as StudyPageStatus)
          : "pending",
        error: typeof p.error === "string" ? p.error : "",
        comment: typeof p.comment === "string" ? p.comment : "",
        title: typeof p.title === "string" ? p.title : "",
      }));
  } catch {
    /* 아래로 */
  }
  const status: StudyPageStatus = row.status === "done" ? "done" : row.status === "failed" ? "failed" : "pending";
  return Array.from({ length: count }, () => ({
    status,
    error: row.status === "failed" ? row.error : "",
    comment: "",
    title: "",
  }));
}

const finished = (p: StudyPage) => p.status === "done" || p.status === "failed";

/** 내 기록 한 줄. 없거나 남의 것이면 404 */
function ownSession(user: User, sessionId: string): SessionRow {
  const row = one<SessionRow>(
    `SELECT ${SESSION_COLUMNS} FROM study_sessions WHERE id = ? AND owner_id = ? AND deleted_at IS NULL`,
    sessionId,
    user.id,
  );
  if (!row) throw new StudyError(404, NOT_FOUND);
  return row;
}

function problemsOf(sessionId: string): ProblemRow[] {
  return all<ProblemRow>(
    `SELECT ${PROBLEM_COLUMNS} FROM study_problems WHERE session_id = ? ORDER BY page, position`,
    sessionId,
  );
}

function summaryOf(row: SessionRow, verdicts: { verdict: StudyVerdict }[]): StudySessionSummary {
  return {
    id: row.id,
    title: row.title,
    subject: row.subject,
    status: row.status,
    error: row.error,
    imageCount: typesOf(row).length,
    pagesDone: pagesOf(row).filter(finished).length,
    counts: countStudyVerdicts(verdicts),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const toMessage = (m: MessageRow): StudyMessage => ({
  id: m.id,
  role: m.role,
  text: m.text,
  status: m.status,
  createdAt: m.created_at,
});

export function listSessions(user: User): StudySessionSummary[] {
  const rows = all<SessionRow>(
    `SELECT ${SESSION_COLUMNS} FROM study_sessions
      WHERE owner_id = ? AND deleted_at IS NULL ORDER BY created_at DESC LIMIT ${LIST_MAX}`,
    user.id,
  );
  // 목록에 든 기록의 문제만 읽는다 (5초마다 다시 받는 목록이라, 오래된 기록의 문제까지 읽지 않게)
  const verdicts = all<{ session_id: string; verdict: StudyVerdict }>(
    `SELECT session_id, verdict FROM study_problems
      WHERE session_id IN (SELECT id FROM study_sessions
                            WHERE owner_id = ? AND deleted_at IS NULL ORDER BY created_at DESC LIMIT ${LIST_MAX})`,
    user.id,
  );
  const bySession = new Map<string, { verdict: StudyVerdict }[]>();
  for (const v of verdicts) {
    const list = bySession.get(v.session_id);
    if (list) list.push(v);
    else bySession.set(v.session_id, [v]);
  }
  return rows.map((r) => summaryOf(r, bySession.get(r.id) ?? []));
}

export function getSession(user: User, sessionId: string): StudySession {
  const row = ownSession(user, sessionId);
  const problems = problemsOf(row.id);
  const messages = all<MessageRow>(
    `SELECT m.id, m.problem_id, m.role, m.text, m.status, m.created_at FROM study_messages m
       JOIN study_problems p ON p.id = m.problem_id
      WHERE p.session_id = ? ORDER BY m.created_at, m.id`,
    row.id,
  );
  const list: StudyProblem[] = problems.map((p) => ({
    id: p.id,
    page: p.page,
    label: p.label,
    question: p.question,
    studentAnswer: p.student_answer,
    correctAnswer: p.correct_answer,
    verdict: p.verdict,
    explanation: p.explanation,
    box: boxOf(p.box),
    messages: messages.filter((m) => m.problem_id === p.id).map(toMessage),
  }));
  const pages = pagesOf(row);
  return {
    ...summaryOf(row, problems),
    comment: row.comment,
    pages: pages.map((p) => ({ status: p.status, error: p.error })),
    passageCount: passageTypesOf(row).length,
    topics: topicsOf(row, pages),
    problems: list,
  };
}

/** index 번째(0부터) 사진 파일의 자리와 종류 (내 기록일 때만) */
export function getSessionImage(
  user: User,
  sessionId: string,
  index: number,
): { file: string; type: StudyImageType } {
  const row = ownSession(user, sessionId);
  const type = Number.isInteger(index) ? typesOf(row)[index] : undefined;
  if (!type) throw new StudyError(404, "사진을 찾을 수 없습니다");
  const file = imageFile(row.id, index);
  if (!fs.existsSync(file)) throw new StudyError(404, "사진이 남아 있지 않습니다");
  return { file, type };
}

/** index 번째(0부터) 지문 사진 파일의 자리와 종류 (내 기록일 때만) */
export function getSessionPassage(
  user: User,
  sessionId: string,
  index: number,
): { file: string; type: StudyImageType } {
  const row = ownSession(user, sessionId);
  const type = Number.isInteger(index) ? passageTypesOf(row)[index] : undefined;
  if (!type) throw new StudyError(404, "사진을 찾을 수 없습니다");
  const file = passageFile(row.id, index);
  if (!fs.existsSync(file)) throw new StudyError(404, "사진이 남아 있지 않습니다");
  return { file, type };
}

// ---------------------------------------------------------------------------------------------
// 채점
// ---------------------------------------------------------------------------------------------

function changed(ownerId: string, sessionId: string) {
  // 기록은 본인만 본다 → 본인에게만 알린다
  publish({ type: "study.changed", sessionId }, [ownerId]);
}

/** 지우지 않은 기록 한 줄 (주인을 가리지 않는다: 뒤에서 채점할 때 쓴다) */
function liveSession(sessionId: string): SessionRow | undefined {
  return one<SessionRow>(`SELECT ${SESSION_COLUMNS} FROM study_sessions WHERE id = ? AND deleted_at IS NULL`, sessionId);
}

function savePages(sessionId: string, pages: PageState[]) {
  run("UPDATE study_sessions SET pages = ?, updated_at = ? WHERE id = ?", JSON.stringify(pages), nowIso(), sessionId);
}

/** page 번째(1부터) 사진의 채점 결과를 적는다. 그 사진의 앞선 결과는 지운다 */
function savePageProblems(sessionId: string, page: number, graded: Graded) {
  transaction(() => {
    run("DELETE FROM study_problems WHERE session_id = ? AND page = ?", sessionId, page);
    graded.problems.forEach((p, i) =>
      run(
        `INSERT INTO study_problems
           (id, session_id, position, page, label, question, student_answer, correct_answer, verdict, explanation, box)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        newId(),
        sessionId,
        i,
        page,
        p.label,
        p.question,
        p.studentAnswer,
        p.correctAnswer,
        p.verdict,
        p.explanation,
        p.box ? JSON.stringify(p.box) : null,
      ),
    );
    // 제목과 과목은 가장 먼저 채점한 면의 것을 쓴다
    run(
      "UPDATE study_sessions SET title = ?, subject = ? WHERE id = ? AND title = '' AND subject = ''",
      graded.title,
      graded.subject,
      sessionId,
    );
  });
}

/** 모든 사진이 끝났다 → 기록의 상태와 전체에 대한 한두 마디를 적는다 */
async function finishSession(row: SessionRow, pages: PageState[]): Promise<void> {
  const done = pages.filter((p) => p.status === "done");
  if (done.length === 0) {
    run(
      "UPDATE study_sessions SET status = 'failed', error = ?, comment = '', updated_at = ? WHERE id = ?",
      pages.find((p) => p.error)?.error ?? "채점하지 못했습니다",
      nowIso(),
      row.id,
    );
    return;
  }
  const comments = done.map((p) => p.comment).filter(Boolean);
  let comment = comments[0] ?? "";
  // 여러 면이면 면마다의 말을 모아 전체에 대한 말을 새로 만든다. 만들지 못하면 첫 면의 말을 쓴다
  if (pages.length > 1) {
    const problems = problemsOf(row.id);
    if (problems.length > 0) {
      try {
        comment =
          (await summarize({
            age: studyAgeOf(row.owner_id),
            counts: countStudyVerdicts(problems),
            pageComments: comments,
            missed: problems
              .filter((p) => p.verdict === "wrong" || p.verdict === "blank")
              .map((p) => ({ label: p.label, question: p.question, verdict: p.verdict })),
          })) || comment;
      } catch {
        /* 첫 면의 말을 쓴다 */
      }
    }
  }
  // 그 사이에 다시 채점을 시작했으면(끝나지 않은 사진이 생겼으면) 건드리지 않는다
  const now = liveSession(row.id);
  if (!now || pagesOf(now).some((p) => !finished(p))) return;
  run(
    "UPDATE study_sessions SET status = 'done', error = '', comment = ?, updated_at = ? WHERE id = ?",
    comment,
    nowIso(),
    row.id,
  );
}

/** 지금 뒤에서 채점하고 있는 기록들 (한 기록의 채점은 한 번에 하나만 돈다) */
const grading = new Set<string>();

/**
 * 뒤에서 채점한다: 끝나지 않은 사진을 앞에서부터 한 장씩. 한 장이 끝날 때마다 결과를 적고 본인에게 알린다.
 * 한 장이 실패해도 다음 장으로 넘어간다. 예외를 밖으로 내지 않는다
 */
async function gradeInBackground(ownerId: string, sessionId: string): Promise<void> {
  if (grading.has(sessionId)) return;
  grading.add(sessionId);
  try {
    for (;;) {
      // 한 장을 채점하는 동안 지웠을 수 있으므로 매번 다시 읽는다
      const row = liveSession(sessionId);
      if (!row) return;
      const types = typesOf(row);
      const pages = pagesOf(row);
      const index = pages.findIndex((p) => !finished(p));
      if (index < 0) {
        await finishSession(row, pages);
        break;
      }
      pages[index] = { status: "grading", error: "", comment: "", title: "" };
      savePages(sessionId, pages);
      changed(ownerId, sessionId);

      let result: PageState;
      try {
        const [page, previous, passages] = await Promise.all([
          loadAiImage(sessionId, types, index),
          loadAiImage(sessionId, types, index - 1),
          loadPassages(row),
        ]);
        if (!page) throw new Error("사진이 남아 있지 않습니다");
        const previousLabels = all<{ label: string }>(
          "SELECT label FROM study_problems WHERE session_id = ? AND page = ? ORDER BY position",
          sessionId,
          index,
        ).map((p) => p.label);
        const graded = await gradePage(page, previous, passages, {
          page: index + 1,
          total: types.length,
          previousLabels,
          // 채점하는 그때의 설정을 쓴다 (채점하는 동안 바꾸면 다음 사진부터 따른다)
          age: studyAgeOf(ownerId),
        });
        // 그 사이에 지웠으면 결과를 버린다
        if (!liveSession(sessionId)) return;
        savePageProblems(sessionId, index + 1, graded);
        result = { status: "done", error: "", comment: graded.comment, title: graded.title };
      } catch (err) {
        result = { status: "failed", error: describeAiError(err).slice(0, 400), comment: "", title: "" };
      }
      const after = liveSession(sessionId);
      if (!after) return;
      const next = pagesOf(after);
      next[index] = result;
      savePages(sessionId, next);
      changed(ownerId, sessionId);
    }
  } catch (err) {
    // DB 나 파일을 다루다 생긴 뜻밖의 잘못: 기록을 "채점 중"에 남겨 두지 않는다
    run(
      "UPDATE study_sessions SET status = 'failed', error = ?, updated_at = ? WHERE id = ? AND status = 'grading'",
      describeAiError(err).slice(0, 400),
      nowIso(),
      sessionId,
    );
  } finally {
    grading.delete(sessionId);
  }
  changed(ownerId, sessionId);
}

/** 채점이 끝나기를 기다릴 수 있게, 진행 중인 뒷일을 모아 둔다 (테스트와 서버 종료 때 쓴다) */
const background = backgroundTasks();
const inBackground = background.run;
export const studyIdle = background.idle;

function requireAi() {
  if (!aiEnabled())
    throw new StudyError(400, "AI 가 꺼져 있어 채점할 수 없습니다. 관리자가 설정 → AI 에서 켤 수 있습니다");
}

const PENDING: PageState = { status: "pending", error: "", comment: "", title: "" };

/**
 * 사진들을 올려 채점을 시작한다 (문제 사진을 올린 순서대로 한 장씩 채점한다). 바로 "채점 중"인 기록을 돌려준다.
 * passagesBase64 는 지문 사진들 (채점하지 않고, 채점할 때마다 참고하게 함께 보낸다)
 */
export function createSession(user: User, imagesBase64: string[], passagesBase64: string[] = []): StudySession {
  requireAi();
  if (imagesBase64.length === 0 || imagesBase64.length > STUDY_IMAGES_MAX)
    throw new StudyError(400, `사진은 한 번에 ${STUDY_IMAGES_MAX}장까지 올릴 수 있습니다`);
  if (passagesBase64.length > STUDY_PASSAGES_MAX)
    throw new StudyError(400, `지문 사진은 ${STUDY_PASSAGES_MAX}장까지 올릴 수 있습니다`);
  // 하나라도 받을 수 없으면 아무것도 적지 않는다
  const read = (base64: string) => {
    // "data:image/jpeg;base64," 머리가 붙어 와도 받는다
    const { data, type } = decodeImage(base64, STUDY_IMAGE_MAX_BYTES, (m) => new StudyError(400, m));
    return { data, type };
  };
  const photos = imagesBase64.map(read);
  const passages = passagesBase64.map(read);
  if ([...photos, ...passages].reduce((sum, p) => sum + p.data.length, 0) > STUDY_UPLOAD_MAX_BYTES)
    throw new StudyError(400, "사진들이 너무 큽니다. 장 수를 줄여 나눠 올려 주세요");
  const id = newId();
  const types = photos.map((p) => p.type);
  fs.mkdirSync(imageDir(), { recursive: true });
  photos.forEach((p, i) => fs.writeFileSync(imageFile(id, i), p.data));
  passages.forEach((p, i) => fs.writeFileSync(passageFile(id, i), p.data));
  run(
    "INSERT INTO study_sessions (id, owner_id, image_type, image_types, pages, passage_types) VALUES (?, ?, ?, ?, ?, ?)",
    id,
    user.id,
    types[0]!,
    JSON.stringify(types),
    JSON.stringify(types.map(() => PENDING)),
    JSON.stringify(passages.map((p) => p.type)),
  );
  inBackground(gradeInBackground(user.id, id));
  return getSession(user, id);
}

/** 모든 사진을 처음부터 다시 채점한다 (실패했거나 결과가 이상할 때). 앞의 문제와 주고받은 말은 지워진다 */
export function regradeSession(user: User, sessionId: string): StudySession {
  requireAi();
  const row = ownSession(user, sessionId);
  if (row.status === "grading") throw new StudyError(409, "이미 채점하는 중입니다");
  const types = typesOf(row);
  if (!types.every((_, i) => fs.existsSync(imageFile(row.id, i))))
    throw new StudyError(404, "사진이 남아 있지 않습니다");
  transaction(() => {
    run("DELETE FROM study_problems WHERE session_id = ?", row.id);
    run(
      `UPDATE study_sessions SET status = 'grading', error = '', title = '', subject = '', comment = '', pages = ?, updated_at = ?
        WHERE id = ?`,
      JSON.stringify(types.map(() => PENDING)),
      nowIso(),
      row.id,
    );
  });
  inBackground(gradeInBackground(user.id, row.id));
  return getSession(user, row.id);
}

/** page 번째(1부터) 사진만 다시 채점한다. 그 사진의 문제와 주고받은 말은 지워지고, 다른 사진의 것은 남는다 */
export function regradePage(user: User, sessionId: string, page: number): StudySession {
  requireAi();
  const row = ownSession(user, sessionId);
  if (row.status === "grading") throw new StudyError(409, "이미 채점하는 중입니다");
  const pages = pagesOf(row);
  if (!Number.isInteger(page) || page < 1 || page > pages.length) throw new StudyError(404, "사진을 찾을 수 없습니다");
  if (!fs.existsSync(imageFile(row.id, page - 1))) throw new StudyError(404, "사진이 남아 있지 않습니다");
  pages[page - 1] = PENDING;
  transaction(() => {
    run("DELETE FROM study_problems WHERE session_id = ? AND page = ?", row.id, page);
    // 제목은 남긴다 (다른 사진의 결과가 그대로이므로). 전체에 대한 말은 끝나면 새로 만든다
    run(
      "UPDATE study_sessions SET status = 'grading', error = '', comment = '', pages = ?, updated_at = ? WHERE id = ?",
      JSON.stringify(pages),
      nowIso(),
      row.id,
    );
  });
  inBackground(gradeInBackground(user.id, row.id));
  return getSession(user, row.id);
}

export function deleteSession(user: User, sessionId: string): void {
  const row = ownSession(user, sessionId);
  run("UPDATE study_sessions SET deleted_at = ?, updated_at = ? WHERE id = ?", nowIso(), nowIso(), row.id);
  // 사진은 자리를 차지하므로 바로 지운다
  removeImages(row.id);
  changed(user.id, row.id);
}

// ---------------------------------------------------------------------------------------------
// 문제에 대해 묻기
// ---------------------------------------------------------------------------------------------

async function answerInBackground(
  ownerId: string,
  session: SessionRow,
  problem: ProblemRow,
  history: { role: "user" | "assistant"; text: string }[],
  question: string,
  answerId: string,
): Promise<void> {
  try {
    // 지문이나 보기가 앞 면에 있을 수 있어, 그 문제의 사진과 바로 앞 사진을 함께 보낸다. 따로 찍은 지문 사진도 보낸다
    const types = typesOf(session);
    const [page, previous, passages] = await Promise.all([
      loadAiImage(session.id, types, problem.page - 1),
      loadAiImage(session.id, types, problem.page - 2),
      loadPassages(session),
    ]);
    if (!page) throw new Error("사진이 남아 있지 않습니다");
    const text = await answerQuestion(page, previous, passages, {
      problem: {
        label: problem.label,
        question: problem.question,
        studentAnswer: problem.student_answer,
        correctAnswer: problem.correct_answer,
        verdict: problem.verdict,
        explanation: problem.explanation,
      },
      history,
      question,
      age: studyAgeOf(ownerId),
    });
    run("UPDATE study_messages SET text = ?, status = 'done' WHERE id = ?", text, answerId);
  } catch (err) {
    run(
      "UPDATE study_messages SET text = ?, status = 'failed' WHERE id = ?",
      describeAiError(err).slice(0, 400),
      answerId,
    );
  }
  changed(ownerId, session.id);
}

/** 문제에 대해 묻는다. 질문과 "답하는 중"인 답을 적고 바로 돌려준다 */
export function askProblem(user: User, problemId: string, question: string): StudySession {
  requireAi();
  const problem = one<ProblemRow>(`SELECT ${PROBLEM_COLUMNS} FROM study_problems WHERE id = ?`, problemId);
  if (!problem) throw new StudyError(404, "문제를 찾을 수 없습니다");
  const session = ownSession(user, problem.session_id);
  const earlier = all<MessageRow>(
    `SELECT id, problem_id, role, text, status, created_at FROM study_messages
      WHERE problem_id = ? ORDER BY created_at, id`,
    problem.id,
  );
  if (earlier.some((m) => m.status === "pending")) throw new StudyError(409, "앞의 질문에 답하는 중입니다");
  if (earlier.length >= MESSAGES_MAX) throw new StudyError(400, "이 문제에는 더 물을 수 없습니다");
  const history = earlier
    .filter((m) => m.status === "done")
    .slice(-HISTORY_MAX)
    .map((m) => ({ role: m.role, text: m.text }));
  const answerId = newId();
  // 같은 밀리초에 적혀도 질문이 답보다 앞에 오게 시각을 따로 준다
  const at = Date.now();
  transaction(() => {
    run(
      "INSERT INTO study_messages (id, problem_id, role, text, status, created_at) VALUES (?, ?, 'user', ?, 'done', ?)",
      newId(),
      problem.id,
      question,
      new Date(at).toISOString(),
    );
    run(
      "INSERT INTO study_messages (id, problem_id, role, text, status, created_at) VALUES (?, ?, 'assistant', '', 'pending', ?)",
      answerId,
      problem.id,
      new Date(at + 1).toISOString(),
    );
  });
  inBackground(answerInBackground(user.id, session, problem, history, question, answerId));
  return getSession(user, session.id);
}

// ---------------------------------------------------------------------------------------------
// 서버를 켤 때
// ---------------------------------------------------------------------------------------------

/**
 * 서버가 꺼지며 끊긴 일을 정리한다. 서버를 켤 때 한 번 부른다.
 *  - 채점 중이던 기록은 **이어서 채점한다**: 끝난 사진의 결과는 그대로 두고, 끝나지 않은 사진부터 다시 한다
 *    (20장을 채점하는 데에는 오래 걸리고, 새 버전을 설치할 때마다 서버가 다시 켜지기 때문이다)
 *  - 답하던 말은 다시 이어지지 않으므로 실패로 적는다 (그대로 두면 화면이 끝없이 기다린다)
 */
export function recoverStudy(): void {
  run(
    "UPDATE study_messages SET status = 'failed', text = ? WHERE status = 'pending'",
    "서버가 다시 시작되어 중단됐습니다. 다시 시도하세요",
  );
  const rows = all<{ id: string; owner_id: string }>(
    "SELECT id, owner_id FROM study_sessions WHERE status = 'grading' AND deleted_at IS NULL",
  );
  for (const row of rows) inBackground(gradeInBackground(row.owner_id, row.id));
}
