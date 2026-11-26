import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";
import type { StudySession, StudySessionSummary } from "@famtable/shared";
import { startTestApp, type TestApp } from "../../testing.js";

/**
 * 학습: 사진 채점과 문제별 질문. 실제 Claude 는 부르지 않고 답을 흉내 낸 함수로 바꿔 끼워,
 * 그 답을 서버가 어떻게 다루는지와 남의 기록이 새지 않는지를 본다.
 */

type FakeReq = { system: string; prompt: string; images?: { mediaType: string; data: string }[] };

let t: TestApp;
let dad = "";
let mom = "";
let setFake: (fn: ((req: FakeReq) => Promise<unknown>) | null) => void;
let idle: () => Promise<void>;
let recover: () => void;
let sql: (query: string, ...params: (string | number)[]) => unknown;

const call: TestApp["call"] = (...args) => t.call(...args);

/** JPEG 의 첫 바이트들로 시작하는 가짜 사진 */
const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300, 7)]);
/** PNG 의 첫 바이트들로 시작하는 가짜 사진 */
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(300, 9)]);
const upload = (cookie: string, ...photos: Buffer[]) =>
  call<StudySession & { error?: string }>(cookie, "POST", "/api/study/sessions", {
    images: (photos.length > 0 ? photos : [jpeg]).map((p) => p.toString("base64")),
  });

const graded = {
  title: "분수의 덧셈",
  subject: "수학",
  comment: "잘했어요.",
  problems: [
    {
      label: "1",
      question: "2분의 1 더하기 3분의 1",
      studentAnswer: "6분의 5",
      correctAnswer: "6분의 5",
      verdict: "correct",
      explanation: "분모를 6으로 맞춥니다.",
    },
    {
      label: "",
      question: "4분의 1 더하기 4분의 1",
      studentAnswer: "8분의 2",
      correctAnswer: "2분의 1",
      verdict: "wrong",
      explanation: "분모는 그대로 두고 분자만 더합니다.",
    },
    {
      label: "3",
      question: "x".repeat(2000),
      studentAnswer: "",
      correctAnswer: "7",
      // 정해 둔 것이 아닌 판정
      verdict: "maybe",
      explanation: "모르겠어요.",
    },
  ],
};

before(async () => {
  t = await startTestApp();
  ({ dad, mom } = await t.signUpFamily());
  ({ setAiFakeForTests: setFake } = await import("../../core/ai/index.js"));
  ({ studyIdle: idle, recoverStudy: recover } = await import("./service.js"));
  ({ run: sql } = await import("../../db/index.js"));
});

after(async () => {
  setFake(null);
  await t.close();
});

test("AI 가 꺼져 있으면 채점을 시작하지 않는다", async () => {
  const res = await upload(dad);
  assert.equal(res.status, 400);
  assert.match(res.body.error ?? "", /AI/);
});

test("사진을 올리면 바로 '채점 중'으로 돌아오고, 뒤에서 채점해 결과를 적는다", async () => {
  let seen: FakeReq | null = null;
  setFake(async (req) => {
    seen = req;
    return graded;
  });
  const created = await upload(dad);
  assert.equal(created.status, 200);
  assert.equal(created.body.status, "grading");
  assert.deepEqual(created.body.problems, []);

  await idle();
  // AI 는 올린 사진을 그대로 받는다
  assert.equal(seen!.images?.[0]?.mediaType, "image/jpeg");
  assert.equal(seen!.images?.[0]?.data, jpeg.toString("base64"));

  const done = await call<StudySession>(dad, "GET", `/api/study/sessions/${created.body.id}`);
  assert.equal(done.body.status, "done");
  assert.equal(done.body.title, "분수의 덧셈");
  assert.equal(done.body.problems.length, 3);
  assert.equal(done.body.imageCount, 1);
  assert.deepEqual(done.body.pages, [{ status: "done", error: "" }]);
  assert.equal(done.body.pagesDone, 1);
  // 한 장이면 그 면에 대한 말이 곧 전체에 대한 말이다
  assert.equal(done.body.comment, "잘했어요.");
  // 사진이 한 장이면 문제는 모두 첫 사진의 것이다 (AI 가 번호를 적지 않아도)
  assert.deepEqual(done.body.problems.map((p) => p.page), [1, 1, 1]);
  assert.deepEqual(done.body.counts, { correct: 1, wrong: 1, blank: 0, unsure: 1 });
  // 번호가 없으면 순서로 붙이고, 모르는 판정은 "판단하지 못함", 긴 글은 자른다
  assert.equal(done.body.problems[1]!.label, "2");
  assert.equal(done.body.problems[2]!.verdict, "unsure");
  assert.equal(done.body.problems[2]!.question.length, 600);

  const list = await call<StudySessionSummary[]>(dad, "GET", "/api/study/sessions");
  assert.equal(list.body.length, 1);
  assert.equal(list.body[0]!.counts.correct, 1);
});

test("남의 기록은 보이지 않는다 (목록, 내용, 사진, 질문, 지우기)", async () => {
  const mine = (await call<StudySessionSummary[]>(dad, "GET", "/api/study/sessions")).body[0]!;
  const session = (await call<StudySession>(dad, "GET", `/api/study/sessions/${mine.id}`)).body;
  assert.deepEqual((await call(mom, "GET", "/api/study/sessions")).body, []);
  assert.equal((await call(mom, "GET", `/api/study/sessions/${mine.id}`)).status, 404);
  assert.equal((await call(mom, "GET", `/api/study/sessions/${mine.id}/images/0`)).status, 404);
  assert.equal((await call(mom, "POST", `/api/study/sessions/${mine.id}/regrade`)).status, 404);
  assert.equal((await call(mom, "DELETE", `/api/study/sessions/${mine.id}`)).status, 404);
  assert.equal(
    (await call(mom, "POST", `/api/study/problems/${session.problems[0]!.id}/ask`, { text: "왜요?" })).status,
    404,
  );
  assert.equal((await call("", "GET", "/api/study/sessions")).status, 401);
});

test("올린 사진을 본인에게 그대로 내준다", async () => {
  const mine = (await call<StudySessionSummary[]>(dad, "GET", "/api/study/sessions")).body[0]!;
  const res = await t.app.inject({
    method: "GET",
    url: `/api/study/sessions/${mine.id}/images/0`,
    headers: { cookie: dad },
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers["content-type"], "image/jpeg");
  assert.ok(res.rawPayload.equals(jpeg));
  // 없는 번호
  assert.equal((await call(dad, "GET", `/api/study/sessions/${mine.id}/images/1`)).status, 404);
  assert.equal((await call(dad, "GET", `/api/study/sessions/${mine.id}/images/x`)).status, 404);
});

test("사진을 여러 장 올리면 한 장씩 차례로 채점하고, 바로 앞 사진을 참고로 함께 보낸다", async () => {
  const calls: FakeReq[] = [];
  let seen: FakeReq | null = null;
  setFake(async (req) => {
    calls.push(req);
    // 사진이 없는 요청은 전체에 대한 말을 만드는 것이다
    if (!req.images?.length) return { comment: "전체에 대한 말" };
    return { ...graded, title: `제목 ${calls.length}`, problems: graded.problems.slice(0, 2) };
  });
  const created = await upload(dad, jpeg, png);
  assert.equal(created.status, 200);
  assert.equal(created.body.imageCount, 2);
  assert.deepEqual(created.body.pages.map((p) => p.status), ["grading", "pending"]);
  await idle();

  assert.equal(calls.length, 3);
  // 첫 사진은 혼자 보낸다
  assert.deepEqual(calls[0]!.images?.map((i) => i.mediaType), ["image/jpeg"]);
  assert.match(calls[0]!.prompt, /2장 가운데 1번째/);
  // 둘째 사진은 앞 사진을 참고로 앞에 붙여 보내고, 앞에서 채점한 문제를 알려 준다
  assert.deepEqual(calls[1]!.images?.map((i) => i.mediaType), ["image/jpeg", "image/png"]);
  assert.equal(calls[1]!.images?.[1]?.data, png.toString("base64"));
  assert.match(calls[1]!.prompt, /2장 가운데 2번째/);
  assert.match(calls[1]!.prompt, /앞 면에서 이미 채점한 문제: 1, 2/);
  // 끝나면 면마다의 말을 모아 전체에 대한 말을 만든다
  assert.match(calls[2]!.prompt, /맞음 2, 틀림 2/);
  assert.match(calls[2]!.prompt, /잘했어요/);

  const done = (await call<StudySession>(dad, "GET", `/api/study/sessions/${created.body.id}`)).body;
  assert.equal(done.status, "done");
  assert.deepEqual(done.problems.map((p) => p.page), [1, 1, 2, 2]);
  assert.deepEqual(done.pages, [
    { status: "done", error: "" },
    { status: "done", error: "" },
  ]);
  assert.equal(done.pagesDone, 2);
  assert.equal(done.comment, "전체에 대한 말");
  // 제목은 첫 사진의 것
  assert.equal(done.title, "제목 1");

  const second = await t.app.inject({
    method: "GET",
    url: `/api/study/sessions/${created.body.id}/images/1`,
    headers: { cookie: dad },
  });
  assert.equal(second.headers["content-type"], "image/png");
  assert.ok(second.rawPayload.equals(png));
  assert.equal((await call(dad, "GET", `/api/study/sessions/${created.body.id}/images/2`)).status, 404);

  // 질문에는 그 문제의 사진과 바로 앞 사진을 보내고, 문제가 어느 사진에 있는지 알려 준다
  setFake(async (req) => {
    seen = req;
    return { answer: "답" };
  });
  await call(dad, "POST", `/api/study/problems/${done.problems[3]!.id}/ask`, { text: "왜요?" });
  await idle();
  assert.deepEqual(seen!.images?.map((i) => i.mediaType), ["image/jpeg", "image/png"]);
  assert.match(seen!.prompt, /문제가 있는 사진: 둘째/);
  // 첫 사진의 문제에는 그 사진만 보낸다
  await call(dad, "POST", `/api/study/problems/${done.problems[0]!.id}/ask`, { text: "왜요?" });
  await idle();
  assert.deepEqual(seen!.images?.map((i) => i.mediaType), ["image/jpeg"]);
  assert.doesNotMatch(seen!.prompt, /문제가 있는 사진/);

  // 지우면 사진 파일이 모두 없어진다
  const files = () => fs.readdirSync(path.join(t.dataDir, "study")).filter((f) => f.startsWith(created.body.id));
  assert.equal(files().length, 2);
  await call(dad, "DELETE", `/api/study/sessions/${created.body.id}`);
  assert.equal(files().length, 0);
});

test("한 장이 끝날 때마다 결과가 보이고, 한 장이 실패해도 나머지는 채점한다. 실패한 사진만 다시 채점할 수 있다", async () => {
  // 둘째 사진을 채점할 때 문을 열어 줄 때까지 기다렸다가 실패한다
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  let reached: () => void = () => {};
  const atSecond = new Promise<void>((resolve) => (reached = resolve));
  setFake(async (req) => {
    if (!req.images?.length) return { comment: "전체에 대한 말" };
    if (/3장 가운데 2번째/.test(req.prompt)) {
      reached();
      await gate;
      throw new Error("boom");
    }
    return { ...graded, problems: graded.problems.slice(0, 2) };
  });
  const created = await upload(dad, jpeg, png, jpeg);
  const url = `/api/study/sessions/${created.body.id}`;
  await atSecond;

  // 둘째 사진을 채점하는 동안: 첫 사진의 문제는 이미 보인다
  const during = (await call<StudySession>(dad, "GET", url)).body;
  assert.equal(during.status, "grading");
  assert.deepEqual(during.pages.map((p) => p.status), ["done", "grading", "pending"]);
  assert.equal(during.pagesDone, 1);
  assert.deepEqual(during.problems.map((p) => p.page), [1, 1]);
  assert.equal(during.comment, "");
  // 채점하는 중에는 다시 채점을 시작하지 못한다
  assert.equal((await call(dad, "POST", `${url}/pages/1/regrade`)).status, 409);
  assert.equal((await call(dad, "POST", `${url}/regrade`)).status, 409);

  release();
  await idle();
  const partial = (await call<StudySession>(dad, "GET", url)).body;
  // 한 장이라도 채점했으면 기록은 "끝"이다
  assert.equal(partial.status, "done");
  assert.deepEqual(partial.pages.map((p) => p.status), ["done", "failed", "done"]);
  assert.ok(partial.pages[1]!.error.length > 0);
  assert.equal(partial.pagesDone, 3);
  assert.deepEqual(partial.problems.map((p) => p.page), [1, 1, 3, 3]);

  // 첫 사진의 문제에 물어 둔다 (다른 사진을 다시 채점해도 남아야 한다)
  setFake(async (req) => (req.images?.length ? (req.prompt.includes("학생의 질문") ? { answer: "답" } : graded) : { comment: "새 말" }));
  await call(dad, "POST", `/api/study/problems/${partial.problems[0]!.id}/ask`, { text: "왜요?" });
  await idle();

  // 남의 기록, 없는 사진
  assert.equal((await call(mom, "POST", `${url}/pages/2/regrade`)).status, 404);
  assert.equal((await call(dad, "POST", `${url}/pages/4/regrade`)).status, 404);
  assert.equal((await call(dad, "POST", `${url}/pages/0/regrade`)).status, 404);

  const again = await call<StudySession>(dad, "POST", `${url}/pages/2/regrade`);
  assert.equal(again.body.status, "grading");
  assert.deepEqual(again.body.pages.map((p) => p.status), ["done", "grading", "done"]);
  await idle();
  const done = (await call<StudySession>(dad, "GET", url)).body;
  assert.equal(done.status, "done");
  assert.deepEqual(done.pages.map((p) => p.status), ["done", "done", "done"]);
  assert.deepEqual(done.problems.map((p) => p.page), [1, 1, 2, 2, 2, 3, 3]);
  assert.equal(done.comment, "새 말");
  // 다른 사진의 문제와 주고받은 말은 그대로다
  assert.equal(done.problems[0]!.id, partial.problems[0]!.id);
  assert.equal(done.problems[0]!.messages.length, 2);
  await call(dad, "DELETE", url);
});

test("사진은 한 번에 20장까지, 하나라도 사진이 아니면 아무것도 받지 않는다", async () => {
  setFake(async (req) => (req.images?.length ? graded : { comment: "전체에 대한 말" }));
  const before = (await call<StudySessionSummary[]>(dad, "GET", "/api/study/sessions")).body.length;
  assert.equal((await upload(dad, ...Array<Buffer>(21).fill(jpeg))).status, 400);
  assert.equal((await call(dad, "POST", "/api/study/sessions", { images: [] })).status, 400);
  assert.equal((await upload(dad, jpeg, Buffer.alloc(300, 65))).status, 400);
  assert.equal((await call<StudySessionSummary[]>(dad, "GET", "/api/study/sessions")).body.length, before);
  // 20장은 받는다
  const many = await upload(dad, ...Array<Buffer>(20).fill(jpeg));
  assert.equal(many.body.imageCount, 20);
  await idle();
  const done = (await call<StudySession>(dad, "GET", `/api/study/sessions/${many.body.id}`)).body;
  assert.equal(done.pagesDone, 20);
  assert.equal(done.problems.length, 60);
  assert.equal(done.problems.at(-1)!.page, 20);
  await call(dad, "DELETE", `/api/study/sessions/${many.body.id}`);
});

test("사진이 아닌 것은 받지 않는다", async () => {
  const res = await upload(dad, Buffer.alloc(300, 65));
  assert.equal(res.status, 400);
  assert.match(res.body.error ?? "", /사진/);
});

test("문제에 대해 물으면 '답하는 중'으로 돌아오고, 뒤에서 답을 적는다. 다음 질문에는 앞의 말을 함께 보낸다", async () => {
  const mine = (await call<StudySessionSummary[]>(dad, "GET", "/api/study/sessions")).body[0]!;
  const problem = (await call<StudySession>(dad, "GET", `/api/study/sessions/${mine.id}`)).body.problems[1]!;
  const prompts: string[] = [];
  setFake(async (req) => {
    prompts.push(req.prompt);
    assert.equal(req.images?.length, 1);
    // 사진이 한 장이면 어느 사진인지는 적지 않는다
    assert.doesNotMatch(req.prompt, /문제가 있는 사진/);
    return { answer: `답 ${prompts.length}` };
  });

  const asked = await call<StudySession>(dad, "POST", `/api/study/problems/${problem.id}/ask`, {
    text: "왜 분모는 안 더해요?",
  });
  assert.equal(asked.status, 200);
  const pending = asked.body.problems[1]!.messages;
  assert.deepEqual(
    pending.map((m) => [m.role, m.status, m.text]),
    [
      ["user", "done", "왜 분모는 안 더해요?"],
      ["assistant", "pending", ""],
    ],
  );
  // 답하는 중에는 또 묻지 못한다
  assert.equal((await call(dad, "POST", `/api/study/problems/${problem.id}/ask`, { text: "또요" })).status, 409);

  await idle();
  assert.match(prompts[0]!, /왜 분모는 안 더해요\?/);
  assert.match(prompts[0]!, /정답: 2분의 1/);

  await call(dad, "POST", `/api/study/problems/${problem.id}/ask`, { text: "그럼 분자는요?" });
  await idle();
  assert.match(prompts[1]!, /학생: 왜 분모는 안 더해요\?/);
  assert.match(prompts[1]!, /선생님: 답 1/);

  const after = (await call<StudySession>(dad, "GET", `/api/study/sessions/${mine.id}`)).body;
  assert.deepEqual(
    after.problems[1]!.messages.map((m) => [m.role, m.status, m.text]),
    [
      ["user", "done", "왜 분모는 안 더해요?"],
      ["assistant", "done", "답 1"],
      ["user", "done", "그럼 분자는요?"],
      ["assistant", "done", "답 2"],
    ],
  );
  assert.equal((await call(dad, "POST", `/api/study/problems/${problem.id}/ask`, { text: "" })).status, 400);
});

test("채점에 실패하면 이유를 적어 두고, 다시 채점할 수 있다", async () => {
  setFake(async () => {
    throw new Error("boom");
  });
  const created = await upload(dad);
  await idle();
  const failed = (await call<StudySession>(dad, "GET", `/api/study/sessions/${created.body.id}`)).body;
  assert.equal(failed.status, "failed");
  assert.ok(failed.error.length > 0);
  assert.deepEqual(failed.pages.map((p) => p.status), ["failed"]);

  setFake(async () => graded);
  const again = await call<StudySession>(dad, "POST", `/api/study/sessions/${created.body.id}/regrade`);
  assert.equal(again.body.status, "grading");
  await idle();
  const done = (await call<StudySession>(dad, "GET", `/api/study/sessions/${created.body.id}`)).body;
  assert.equal(done.status, "done");
  assert.equal(done.error, "");
  assert.equal(done.problems.length, 3);
});

test("지우면 기록이 사라지고 사진 파일도 없어진다", async () => {
  setFake(async () => graded);
  const created = await upload(dad);
  await idle();
  const file = path.join(t.dataDir, "study", created.body.id);
  assert.ok(fs.existsSync(file));
  assert.equal((await call(dad, "DELETE", `/api/study/sessions/${created.body.id}`)).status, 200);
  assert.ok(!fs.existsSync(file));
  assert.equal((await call(dad, "GET", `/api/study/sessions/${created.body.id}`)).status, 404);
});

test("서버가 다시 켜지면 채점 중이던 기록을 이어서 채점한다 (끝난 사진은 그대로 둔다)", async () => {
  const prompts: string[] = [];
  setFake(async (req) => {
    if (!req.images?.length) return { comment: "전체에 대한 말" };
    prompts.push(req.prompt);
    return { ...graded, problems: graded.problems.slice(0, 1) };
  });
  const created = await upload(dad, jpeg, png, jpeg);
  const url = `/api/study/sessions/${created.body.id}`;
  await idle();
  const before = (await call<StudySession>(dad, "GET", url)).body;
  assert.deepEqual(before.problems.map((p) => p.page), [1, 2, 3]);

  // 둘째 사진을 채점하다가 서버가 꺼진 것처럼 만든다: 첫 사진은 끝, 둘째는 채점 중, 셋째는 기다리는 중
  sql("DELETE FROM study_problems WHERE session_id = ? AND page >= 2", created.body.id);
  sql(
    "UPDATE study_sessions SET status = 'grading', comment = '', pages = ? WHERE id = ?",
    JSON.stringify([
      { status: "done", error: "", comment: "잘했어요." },
      { status: "grading", error: "", comment: "" },
      { status: "pending", error: "", comment: "" },
    ]),
    created.body.id,
  );
  prompts.length = 0;
  recover();
  // 같은 기록을 두 번 돌리지 않는다
  recover();
  await idle();

  assert.deepEqual(
    prompts.map((p) => /가운데 ([0-9]+)번째/.exec(p)?.[1]),
    ["2", "3"],
  );
  const done = (await call<StudySession>(dad, "GET", url)).body;
  assert.equal(done.status, "done");
  assert.deepEqual(done.problems.map((p) => p.page), [1, 2, 3]);
  // 끝나 있던 첫 사진의 문제는 그대로다
  assert.equal(done.problems[0]!.id, before.problems[0]!.id);
  await call(dad, "DELETE", url);
});

test("사진마다의 상태를 적기 전에 만든 기록도 그대로 보인다", async () => {
  setFake(async () => graded);
  const created = await upload(dad);
  await idle();
  sql("UPDATE study_sessions SET pages = '[]' WHERE id = ?", created.body.id);
  const old = (await call<StudySession>(dad, "GET", `/api/study/sessions/${created.body.id}`)).body;
  assert.deepEqual(old.pages, [{ status: "done", error: "" }]);
  assert.equal(old.pagesDone, 1);
  assert.equal(old.problems.length, 3);
});

test("학습 연령: 구성원마다 정하고, 정했으면 채점·총평·질문의 답을 청할 때 그 나이를 알린다", async () => {
  type Profile = { age: number | null };
  const profile = (cookie: string) => call<Profile>(cookie, "GET", "/api/study/profile");
  const setAge = (cookie: string, body: unknown) => call<Profile>(cookie, "PUT", "/api/study/profile", body);
  assert.deepEqual((await profile(mom)).body, { age: null });
  assert.equal((await profile("")).status, 401);
  for (const bad of [{ age: 4 }, { age: 20 }, { age: 9.5 }, { age: "9" }, {}])
    assert.equal((await setAge(mom, bad)).status, 400, JSON.stringify(bad));

  const calls: FakeReq[] = [];
  setFake(async (req) => {
    calls.push(req);
    return req.prompt.includes("학생의 질문") ? { answer: "답" } : req.images?.length ? graded : { comment: "총평" };
  });
  // 정하기 전에는 나이를 알리지 않는다 (지시문에는 늘 같은 규칙이 들어 있다)
  await upload(mom);
  await idle();
  assert.equal(calls.length, 1);
  assert.ok(!calls[0]!.prompt.includes("학습자의 나이"));
  assert.ok(calls[0]!.system.includes("학습자의 나이"));

  // 정하면 채점, 여러 면의 총평, 질문의 답 모두에 알린다
  assert.deepEqual((await setAge(mom, { age: 9 })).body, { age: 9 });
  assert.deepEqual((await profile(mom)).body, { age: 9 });
  // 다른 구성원의 것은 그대로다
  assert.deepEqual((await profile(dad)).body, { age: null });
  calls.length = 0;
  const session = (await upload(mom, jpeg, png)).body;
  await idle();
  assert.equal(calls.length, 3);
  for (const c of calls) {
    assert.ok(c.prompt.includes("학습자의 나이: 만 9세 (초등학교 3학년쯤)"), c.prompt);
    assert.ok(c.system.includes("학습자의 나이"));
  }
  const problem = (await call<StudySession>(mom, "GET", `/api/study/sessions/${session.id}`)).body.problems[0]!;
  await call(mom, "POST", `/api/study/problems/${problem.id}/ask`, { text: "왜 그래요?" });
  await idle();
  assert.equal(calls.length, 4);
  assert.ok(calls[3]!.prompt.includes("학습자의 나이: 만 9세 (초등학교 3학년쯤)"));
  assert.ok(calls[3]!.prompt.includes("왜 그래요?"));

  // 성인, 그리고 다시 정하지 않음으로
  await setAge(mom, { age: 19 });
  calls.length = 0;
  await upload(mom);
  await idle();
  assert.ok(calls[0]!.prompt.includes("학습자의 나이: 성인"));
  assert.deepEqual((await setAge(mom, { age: null })).body, { age: null });
  calls.length = 0;
  await upload(mom);
  await idle();
  assert.ok(!calls[0]!.prompt.includes("학습자의 나이"));
});

test("문제마다 사진에서의 자리를 받아 적는다: 사진 밖은 끌어들이고, 네모가 아니거나 너무 작으면 버린다", async () => {
  const boxes: unknown[] = [
    [60, 120, 940, 330],
    // 사진 밖으로 나간 것, 소수
    [-30, 400.4, 1200, 700.6],
    // 너무 작은 것, 뒤집힌 것, 수가 모자란 것, 없는 것
    [100, 100, 110, 400],
    [500, 500, 100, 100],
    [1, 2, 3],
    undefined,
  ];
  let seen: FakeReq | null = null;
  setFake(async (req) => {
    if (!req.images?.length) return { comment: "총평" };
    seen = req;
    return {
      ...graded,
      problems: boxes.map((box, i) => ({ ...graded.problems[0]!, label: String(i + 1), ...(box ? { box } : {}) })),
    };
  });
  const created = await upload(mom);
  await idle();
  // 자리를 어떻게 적을지 지시문에 알린다
  assert.match(seen!.system, /box 는 채점할 면의 사진에서 그 문제가 차지하는 네모/);
  const done = await call<StudySession>(mom, "GET", `/api/study/sessions/${created.body.id}`);
  assert.deepEqual(
    done.body.problems.map((p) => p.box),
    [[60, 120, 940, 330], [0, 400, 1000, 701], null, null, null, null],
  );
  // 물어도 자리는 그대로다
  await call(mom, "POST", `/api/study/problems/${done.body.problems[0]!.id}/ask`, { text: "왜요?" });
  await idle();
  const after = await call<StudySession>(mom, "GET", `/api/study/sessions/${created.body.id}`);
  assert.deepEqual(after.body.problems[0]!.box, [60, 120, 940, 330]);
});

test("지문 사진: 채점하지 않고, 문제 사진을 채점하거나 물을 때마다 앞에 붙여 보낸다", async () => {
  const b64 = (b: Buffer) => b.toString("base64");
  const passage1 = Buffer.concat([jpeg, Buffer.from("passage-1")]);
  const passage2 = Buffer.concat([png, Buffer.from("passage-2")]);
  const page2 = Buffer.concat([jpeg, Buffer.from("page-2")]);
  const calls: FakeReq[] = [];
  let n = 0;
  setFake(async (req) => {
    calls.push(req);
    if (req.prompt.includes("학생의 질문")) return { answer: "답" };
    if (!req.images?.length) return { comment: "총평" };
    n++;
    // 면마다 다루는 내용이 다르다
    return { ...graded, title: n === 1 ? "분수의 덧셈" : "소수의 곱셈", problems: [{ ...graded.problems[0]!, label: String(n) }] };
  });
  const post = (cookie: string, body: unknown) =>
    call<StudySession & { error?: string }>(cookie, "POST", "/api/study/sessions", body);

  // 지문은 5장까지
  const many = await post(mom, { images: [b64(jpeg)], passages: Array.from({ length: 6 }, () => b64(passage1)) });
  assert.equal(many.status, 400);
  // 지문만 올릴 수는 없다
  assert.equal((await post(mom, { images: [], passages: [b64(passage1)] })).status, 400);
  // 사진이 아닌 지문
  assert.equal((await post(mom, { images: [b64(jpeg)], passages: [b64(Buffer.alloc(300, 1))] })).status, 400);

  const created = await post(mom, { images: [b64(jpeg), b64(page2)], passages: [b64(passage1), b64(passage2)] });
  assert.equal(created.status, 200);
  assert.equal(created.body.imageCount, 2);
  assert.equal(created.body.passageCount, 2);
  assert.deepEqual(created.body.topics, []);
  await idle();
  const id = created.body.id;

  // 첫 면: 지문 둘, 채점할 면
  assert.deepEqual(calls[0]!.images!.map((i) => i.data), [b64(passage1), b64(passage2), b64(jpeg)]);
  assert.match(calls[0]!.prompt, /사진의 순서: 지문 사진 2장, 그리고 마지막 사진이 채점할 면입니다/);
  // 둘째 면: 지문 둘, 바로 앞 면, 채점할 면
  assert.deepEqual(calls[1]!.images!.map((i) => i.data), [b64(passage1), b64(passage2), b64(jpeg), b64(page2)]);
  assert.match(calls[1]!.prompt, /사진의 순서: 지문 사진 2장, 바로 앞 면\(참고용\) 1장, 그리고 마지막 사진이 채점할 면입니다/);
  assert.match(calls[0]!.system, /지문 사진: 문제가 가리키는 글이나 자료/);

  const done = (await call<StudySession>(mom, "GET", `/api/study/sessions/${id}`)).body;
  // 지문은 면으로 세지 않는다
  assert.equal(done.pages.length, 2);
  assert.equal(done.problems.length, 2);
  // 기록이 다루는 내용들: 면마다의 이름을 겹치지 않게
  assert.deepEqual(done.topics, ["분수의 덧셈", "소수의 곱셈"]);

  // 지문 사진을 내준다 (본인에게만)
  const photo = await t.app.inject({ method: "GET", url: `/api/study/sessions/${id}/passages/1`, headers: { cookie: mom } });
  assert.equal(photo.statusCode, 200);
  assert.equal(photo.headers["content-type"], "image/png");
  assert.ok(photo.rawPayload.equals(passage2));
  assert.equal((await call(dad, "GET", `/api/study/sessions/${id}/passages/0`)).status, 404);
  assert.equal((await call(mom, "GET", `/api/study/sessions/${id}/passages/2`)).status, 404);
  assert.equal((await call(mom, "GET", `/api/study/sessions/${id}/passages/x`)).status, 404);

  // 물을 때도 지문을 함께 보낸다
  calls.length = 0;
  await call(mom, "POST", `/api/study/problems/${done.problems[1]!.id}/ask`, { text: "왜요?" });
  await idle();
  assert.deepEqual(calls[0]!.images!.map((i) => i.data), [b64(passage1), b64(passage2), b64(jpeg), b64(page2)]);
  assert.match(calls[0]!.prompt, /사진의 순서: 지문 사진 2장, 바로 앞 면\(참고용\) 1장, 그리고 마지막 사진이 문제가 있는 면입니다/);

  // 다시 채점해도 지문은 그대로 쓴다
  calls.length = 0;
  await call(mom, "POST", `/api/study/sessions/${id}/pages/2/regrade`);
  await idle();
  assert.equal(calls[0]!.images!.length, 4);
  assert.deepEqual((await call<StudySession>(mom, "GET", `/api/study/sessions/${id}`)).body.topics.length, 2);

  // 기록을 지우면 지문 사진도 지운다
  const dir = path.join(t.dataDir, "study");
  assert.ok(fs.existsSync(path.join(dir, `${id}.p0`)) && fs.existsSync(path.join(dir, `${id}.p1`)));
  await call(mom, "DELETE", `/api/study/sessions/${id}`);
  assert.ok(!fs.existsSync(path.join(dir, `${id}.p0`)) && !fs.existsSync(path.join(dir, `${id}.p1`)));
});

test("지문 없이 올린 기록은 앞서와 같고, 한 면짜리 기록의 주제는 그 면의 이름이다", async () => {
  let seen: FakeReq | null = null;
  setFake(async (req) => {
    seen = req;
    return graded;
  });
  const created = await upload(mom);
  await idle();
  assert.equal(seen!.images!.length, 1);
  assert.doesNotMatch(seen!.prompt, /지문/);
  const done = (await call<StudySession>(mom, "GET", `/api/study/sessions/${created.body.id}`)).body;
  assert.equal(done.passageCount, 0);
  assert.deepEqual(done.topics, ["분수의 덧셈"]);
});
