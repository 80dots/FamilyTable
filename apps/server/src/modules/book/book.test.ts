import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";
import type { Book, BookLayout, BookLine, BookSummary, BookWord, BookWordNote } from "@famtable/shared";
import { startTestApp, type TestApp } from "../../testing.js";

/**
 * 책 번역: 면을 올려 번역하고 낱말을 설명한다. 실제 Claude 는 부르지 않고 답을 흉내 낸 함수로 바꿔 끼워,
 * 그 답을 서버가 어떻게 다루는지와 남의 책이 새지 않는지를 본다.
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

/** "Once when I was six, I saw a picture. It was big." 를 두 줄에 놓은 낱말들 */
const WORDS: BookWord[] = [
  ["Once", 1000, 1000, 1800, 1300, 0],
  ["when", 1900, 1000, 2700, 1300, 0],
  ["I", 2800, 1000, 2900, 1300, 0],
  ["was", 3000, 1000, 3600, 1300, 0],
  ["six,", 3700, 1000, 4300, 1300, 0],
  ["I", 1000, 1500, 1100, 1800, 1],
  ["saw", 1200, 1500, 1800, 1800, 1],
  ["a", 1900, 1500, 2000, 1800, 1],
  ["picture.", 2100, 1500, 3400, 1800, 1],
  ["It", 3500, 1500, 3800, 1800, 1],
  ["was", 3900, 1500, 4500, 1800, 1],
  ["big.", 4600, 1500, 5200, 1800, 1],
  // 쪽 번호: 어느 문장에도 들지 않는다
  ["12", 5000, 9500, 5200, 9700, 2],
];

const page = (words: BookWord[] = WORDS, image: Buffer = jpeg, more: object = {}) => ({
  image: image.toString("base64"),
  width: 1200,
  height: 1600,
  words,
  ...more,
});

const upload = (cookie: string, ...pages: ReturnType<typeof page>[]) =>
  call<Book & { error?: string }>(cookie, "POST", "/api/books", { pages: pages.length > 0 ? pages : [page()] });

const translated = {
  title: "어린 왕자",
  language: "영어",
  sentences: [
    { from: 0, to: 8, original: "Once when I was six, I saw a picture.", ko: "여섯 살 때 나는 그림 하나를 보았습니다." },
    { from: 9, to: 11, original: "It was big.", ko: "그것은 컸습니다." },
  ],
};

const note = {
  word: "saw",
  base: "see",
  pos: "동사",
  meaning: "보았다",
  explanation: "see 의 지난 일을 나타내는 모양이에요.",
};

/** 번역을 청하면 translated 를, 낱말을 물으면 note 를 준다 */
const answer = async (req: FakeReq) => (req.prompt.includes("누른 낱말") ? note : translated);

before(async () => {
  t = await startTestApp();
  ({ dad, mom } = await t.signUpFamily());
  ({ setAiFakeForTests: setFake } = await import("../../core/ai/index.js"));
  ({ bookIdle: idle, recoverBooks: recover } = await import("./service.js"));
  ({ run: sql } = await import("../../db/index.js"));
});

after(async () => {
  setFake(null);
  await t.close();
});

test("AI 가 꺼져 있으면 번역을 시작하지 않는다", async () => {
  const res = await upload(dad);
  assert.equal(res.status, 400);
  assert.match(res.body.error ?? "", /AI/);
});

test("면을 올리면 바로 '번역 중'으로 돌아오고, 뒤에서 번역해 문장을 적는다", async () => {
  let seen: FakeReq | null = null;
  setFake(async (req) => {
    seen = req;
    return translated;
  });
  const res = await upload(dad);
  assert.equal(res.status, 200);
  assert.equal(res.body.status, "translating");
  assert.equal(res.body.pageCount, 1);
  assert.deepEqual(res.body.pages[0]?.sentences, []);
  assert.equal(res.body.pages[0]?.wordCount, WORDS.length);
  await idle();

  const book = (await call<Book>(dad, "GET", `/api/books/${res.body.id}`)).body;
  assert.equal(book.status, "done");
  assert.equal(book.title, "어린 왕자");
  assert.equal(book.language, "영어");
  assert.equal(book.pagesDone, 1);
  assert.equal(book.pages[0]?.status, "done");
  assert.deepEqual(book.pages[0]?.sentences, translated.sentences);
  assert.deepEqual({ w: book.pages[0]?.width, h: book.pages[0]?.height }, { w: 1200, h: 1600 });

  // AI 에는 사진과, 번호를 붙인 낱말들을 사진의 줄마다 한 줄씩 보낸다
  const req = seen as FakeReq | null;
  assert.equal(req?.images?.length, 1);
  assert.equal(req?.images?.[0]?.data, jpeg.toString("base64"));
  assert.match(req?.prompt ?? "", /0:Once 1:when 2:I 3:was 4:six,\n5:I 6:saw/);
  assert.match(req?.prompt ?? "", /\n12:12/);

  const list = (await call<BookSummary[]>(dad, "GET", "/api/books")).body;
  assert.equal(list[0]?.id, book.id);
  assert.equal(list[0]?.status, "done");

  // 기운 각과 글줄을 올리지 않았으면(예전 화면) 0 과 빈 목록이다
  const layout = await call<BookLayout>(dad, "GET", `/api/books/${book.id}/pages/1/layout`);
  assert.deepEqual(layout.body, { angle: 0, lines: [], words: WORDS });
});

test("기울게 찍힌 면: 기운 각과 글줄, 바로 세운 틀에서의 자리(사진 밖으로 조금 나간 것도)를 받아 둔다", async () => {
  setFake(answer);
  const tilted: BookWord[] = [
    ["Once", -300, 1000, 500, 1300, 0],
    ["more", 9800, 1000, 10400, 1300, 0],
  ];
  const lines: BookLine[] = [[-300, 1250, 10400, 1262, 220, 60]];
  const res = await upload(dad, page(tilted, jpeg, { angle: 0.105, lines }));
  assert.equal(res.status, 200);
  await idle();
  const layout = await call<BookLayout>(dad, "GET", `/api/books/${res.body.id}/pages/1/layout`);
  assert.deepEqual(layout.body, { angle: 0.105, lines, words: tilted });
  // 터무니없는 각과 자리는 받지 않는다
  assert.equal((await upload(dad, page(WORDS, jpeg, { angle: 1.2 }))).status, 400);
  assert.equal((await upload(dad, page(WORDS, jpeg, { lines: [[0, 0, 20000, 0, 10, 10]] }))).status, 400);
  assert.equal((await upload(dad, page([["far", -6000, 0, 10, 10, 0]]))).status, 400);
});

test("남의 책은 볼 수도, 건드릴 수도 없다", async () => {
  setFake(answer);
  const id = (await upload(dad)).body.id;
  await idle();
  for (const [method, url, body] of [
    ["GET", `/api/books/${id}`],
    ["GET", `/api/books/${id}/pages/1/layout`],
    ["GET", `/api/books/${id}/pages/1/image`],
    ["POST", `/api/books/${id}/pages/1/translate`],
    ["POST", `/api/books/${id}/pages/1/explain`, { index: 6 }],
    ["DELETE", `/api/books/${id}`],
  ] as const) {
    assert.equal((await call(mom, method, url, body)).status, 404, `${method} ${url}`);
    assert.equal((await call("", method, url, body)).status, 401, `${method} ${url}`);
  }
  assert.equal((await call<BookSummary[]>(mom, "GET", "/api/books")).body.length, 0);
  // 주인은 사진을 받는다
  const image = await t.app.inject({ method: "GET", url: `/api/books/${id}/pages/1/image`, headers: { cookie: dad } });
  assert.equal(image.statusCode, 200);
  assert.equal(image.headers["content-type"], "image/jpeg");
  assert.ok(image.rawPayload.equals(jpeg));
});

test("받을 수 없는 것은 아무것도 적지 않고 돌려보낸다", async () => {
  setFake(answer);
  const dir = path.join(t.dataDir, "books");
  const count = () => (fs.existsSync(dir) ? fs.readdirSync(dir).length : 0);
  const files = count();
  const before = (await call<BookSummary[]>(dad, "GET", "/api/books")).body.length;
  // 사진이 아닌 것
  const notImage = await upload(dad, page(), page(WORDS, Buffer.alloc(400, 1)));
  assert.equal(notImage.status, 400);
  assert.match(notImage.body.error ?? "", /사진 파일이 아닙니다/);
  // 면이 너무 많다
  assert.equal((await upload(dad, ...Array.from({ length: 21 }, () => page([])))).status, 400);
  // 자리가 범위를 벗어난 낱말
  assert.equal((await upload(dad, page([["bad", 0, 0, 15001, 10, 0]]))).status, 400);
  // 면이 없다
  assert.equal((await call(dad, "POST", "/api/books", { pages: [] })).status, 400);
  assert.equal((await call<BookSummary[]>(dad, "GET", "/api/books")).body.length, before);
  assert.equal(count(), files);
});

test("여러 면은 차례로 번역하고, 한 면이 실패해도 나머지는 번역한다. 실패한 면만 다시 번역할 수 있다", async () => {
  const prompts: string[] = [];
  let failSecond = true;
  let release: () => void = () => {};
  let gate: Promise<void> = Promise.resolve();
  setFake(async (req) => {
    await gate;
    prompts.push(req.prompt);
    if (failSecond && req.prompt.includes("2번째 면")) throw new Error("boom");
    return { ...translated, title: req.prompt.includes("1번째 면") ? "첫 면" : "다른 면" };
  });
  const res = await upload(dad, page(), page(), page([]));
  assert.equal(res.body.pageCount, 3);
  await idle();
  let book = (await call<Book>(dad, "GET", `/api/books/${res.body.id}`)).body;
  assert.deepEqual(
    book.pages.map((p) => p.status),
    ["done", "failed", "done"],
  );
  assert.equal(book.status, "done");
  assert.equal(book.title, "첫 면");
  assert.ok(book.pages[1]?.error);
  assert.equal(prompts.length, 3);
  assert.match(prompts[0] ?? "", /3장 가운데 1번째 면/);
  // 앞 면이 번역됐으면 그 마지막 문장을 알려 준다. 앞 면이 실패했으면 알려 주지 않는다
  assert.match(prompts[1] ?? "", /앞 면의 마지막 문장:\n<<<It was big\.>>>/);
  assert.doesNotMatch(prompts[2] ?? "", /앞 면의 마지막 문장/);
  // 낱말을 찾지 못한 면: 번역은 하고, 문장의 자리는 버린다
  assert.match(prompts[2] ?? "", /낱말을 찾지 못했습니다/);
  assert.deepEqual(
    book.pages[2]?.sentences.map((s) => [s.from, s.to]),
    [
      [-1, -1],
      [-1, -1],
    ],
  );

  failSecond = false;
  gate = new Promise<void>((resolve) => (release = resolve));
  const again = await call<Book>(dad, "POST", `/api/books/${book.id}/pages/2/translate`);
  assert.equal(again.status, 200);
  assert.equal(again.body.status, "translating");
  assert.equal(again.body.pages[1]?.status, "translating");
  assert.deepEqual(again.body.pages[1]?.sentences, []);
  // 번역하는 중에는 다시 청하지 못한다
  assert.equal((await call(dad, "POST", `/api/books/${book.id}/pages/1/translate`)).status, 409);
  release();
  await idle();
  book = (await call<Book>(dad, "GET", `/api/books/${book.id}`)).body;
  assert.deepEqual(
    book.pages.map((p) => p.status),
    ["done", "done", "done"],
  );
  assert.equal(book.title, "첫 면");
  assert.equal((await call(dad, "POST", `/api/books/${book.id}/pages/9/translate`)).status, 404);
});

test("모든 면이 실패하면 책이 실패로 남는다", async () => {
  setFake(async () => {
    throw new Error("boom");
  });
  const res = await upload(dad);
  await idle();
  const book = (await call<Book>(dad, "GET", `/api/books/${res.body.id}`)).body;
  assert.equal(book.status, "failed");
  assert.ok(book.error);
});

test("AI 의 답을 다듬는다: 믿을 수 없는 자리는 버리고, 번역이 없는 문장은 뺀다", async () => {
  setFake(async () => ({
    title: "x".repeat(100),
    language: "영어",
    sentences: [
      { from: 0, to: 8, original: "ok", ko: "좋아요." },
      { from: 5, to: 99, original: "밖으로 나간 자리", ko: "밖." },
      { from: 7, to: 3, original: "뒤집힌 자리", ko: "뒤집힘." },
      { from: 1.5, to: 2, original: "정수가 아닌 자리", ko: "소수." },
      { from: 0, to: 1, original: "번역이 없다", ko: "  " },
    ],
  }));
  const res = await upload(dad);
  await idle();
  const book = (await call<Book>(dad, "GET", `/api/books/${res.body.id}`)).body;
  assert.equal(book.title.length, 40);
  assert.deepEqual(
    book.pages[0]?.sentences.map((s) => [s.from, s.to, s.ko]),
    [
      [0, 8, "좋아요."],
      [-1, -1, "밖."],
      [-1, -1, "뒤집힘."],
      [-1, -1, "소수."],
    ],
  );
});

test("AI 가 문장의 범위에서 빠뜨린 낱말은, 같은 줄에 붙어 있으면 그 문장에 메운다", async () => {
  // 한 줄: "It was a big red door. He(틀리게 읽힘) saw it"  +  멀리 떨어진 잡티 "zz"
  const words: BookWord[] = [
    ["It", 1000, 1000, 1300, 1300, 0],
    ["was", 1400, 1000, 1900, 1300, 0],
    ["a", 2000, 1000, 2100, 1300, 0],
    ["big", 2200, 1000, 2700, 1300, 0],
    ["red", 2800, 1000, 3300, 1300, 0],
    ["door.", 3400, 1000, 4100, 1300, 0],
    ["1e", 4300, 1000, 4600, 1300, 0],
    ["saw", 4700, 1000, 5200, 1300, 0],
    ["it", 5300, 1000, 5500, 1300, 0],
    ["zz", 8000, 1000, 8300, 1300, 0],
    // 다음 줄
    ["again", 1000, 1500, 1800, 1800, 1],
    ["today.", 1900, 1500, 2700, 1800, 1],
    ["12", 5000, 9500, 5200, 9700, 2],
  ];
  setFake(async () => ({
    title: "문",
    language: "영어",
    sentences: [
      // "a" 와 "door." 를 빠뜨렸다: 가운데는 범위에 들어 있고, 끝의 "door." 는 메운다
      { from: 0, to: 4, original: "It was a big red door.", ko: "크고 빨간 문이었습니다." },
      // 틀리게 읽힌 "1e" 를 건너뛰고 "saw" 부터 가리켰고, 다음 줄의 "today." 를 빠뜨렸다
      { from: 7, to: 10, original: "He saw it again today.", ko: "그는 오늘 그것을 다시 보았습니다." },
    ],
  }));
  const res = await upload(dad, page(words));
  await idle();
  const book = (await call<Book>(dad, "GET", `/api/books/${res.body.id}`)).body;
  assert.deepEqual(
    book.pages[0]?.sentences.map((s) => [s.from, s.to]),
    [
      // 마침표로 끝난 "door." 에서 멈춘다 (다음 문장의 "1e" 를 가져가지 않는다)
      [0, 5],
      // 앞으로 "1e" 까지, 뒤로 같은 줄의 "today." 까지. 멀리 떨어진 "zz" 는 범위 안에 있지만 그것은 AI 가 가리킨 것이다
      [6, 11],
    ],
  );
});

test("낱말을 누르면 설명한다: 문장과 자리를 함께 묻고, 한 번 만든 설명은 다시 묻지 않는다", async () => {
  const asked: string[] = [];
  setFake(async (req) => {
    if (!req.prompt.includes("누른 낱말")) return translated;
    asked.push(req.prompt);
    return note;
  });
  const id = (await upload(dad)).body.id;
  await idle();
  const explain = (body: unknown, cookie = dad) =>
    call<BookWordNote & { error?: string }>(cookie, "POST", `/api/books/${id}/pages/1/explain`, body);

  // 사진에서 누른 낱말 (6번: saw)
  const first = await explain({ index: 6 });
  assert.equal(first.status, 200);
  assert.deepEqual(first.body, note);
  assert.equal(asked.length, 1);
  assert.match(asked[0] ?? "", /누른 낱말: <<<saw>>>/);
  assert.match(asked[0] ?? "", /문장: <<<Once when I was six, I saw a picture\.>>>/);
  assert.match(asked[0] ?? "", /문장에서의 자리: 7번째 낱말쯤/);
  // 다시 누르면 적어 둔 것을 준다
  assert.deepEqual((await explain({ index: 6 })).body, note);
  assert.equal(asked.length, 1);
  // 문장의 글에서 같은 낱말을 눌러도 (대소문자, 문장 부호가 달라도) 같은 설명이다
  assert.deepEqual((await explain({ sentence: 0, word: "Saw," })).body, note);
  assert.equal(asked.length, 1);
  // 같은 낱말이라도 다른 문장이면 다시 묻는다 (was: 3번은 첫 문장, 10번은 둘째 문장)
  await explain({ index: 3 });
  await explain({ index: 10 });
  assert.equal(asked.length, 3);
  assert.match(asked[2] ?? "", /문장: <<<It was big\.>>>/);

  // 어느 문장에도 들지 않은 낱말은 앞뒤 낱말을 함께 보낸다
  await explain({ index: 12 });
  assert.match(asked[3] ?? "", /주변 낱말[^\n]*<<<[^\n]*big\. 12>>>/);
  assert.doesNotMatch(asked[3] ?? "", /문장:/);

  // 없는 낱말, 없는 문장, 낱말이 아닌 것, 가리키지 않은 것
  assert.equal((await explain({ index: 500 })).status, 404);
  assert.equal((await explain({ sentence: 7, word: "saw" })).status, 404);
  assert.equal((await explain({ sentence: 0, word: "..." })).status, 400);
  assert.equal((await explain({})).status, 400);
  assert.equal((await explain({ sentence: 0 })).status, 400);
  assert.equal(asked.length, 4);

  // 그 면을 다시 번역하면 적어 둔 설명을 지운다 (문장이 달라질 수 있다)
  await call(dad, "POST", `/api/books/${id}/pages/1/translate`);
  await idle();
  await explain({ index: 6 });
  assert.equal(asked.length, 5);
});

test("설명을 만들지 못하면 까닭을 알려 주고, 적어 두지 않는다", async () => {
  let fail = true;
  let empty = false;
  setFake(async (req) => {
    if (!req.prompt.includes("누른 낱말")) return translated;
    if (fail) throw new Error("boom");
    return empty ? { ...note, meaning: "", explanation: " " } : note;
  });
  const id = (await upload(dad)).body.id;
  await idle();
  const explain = () =>
    call<BookWordNote & { error?: string }>(dad, "POST", `/api/books/${id}/pages/1/explain`, { index: 6 });
  const failed = await explain();
  assert.equal(failed.status, 400);
  assert.ok(failed.body.error);
  fail = false;
  empty = true;
  assert.equal((await explain()).status, 400);
  empty = false;
  assert.deepEqual((await explain()).body, note);
});

test("책을 지우면 목록에서 사라지고 사진 파일도 없어진다", async () => {
  setFake(answer);
  const id = (await upload(dad, page(), page())).body.id;
  await idle();
  const file = (n: number) => path.join(t.dataDir, "books", `${id}.${n}`);
  assert.ok(fs.existsSync(file(1)) && fs.existsSync(file(2)));
  assert.equal((await call(dad, "DELETE", `/api/books/${id}`)).status, 200);
  assert.ok(!fs.existsSync(file(1)) && !fs.existsSync(file(2)));
  assert.equal((await call(dad, "GET", `/api/books/${id}`)).status, 404);
  assert.ok(!(await call<BookSummary[]>(dad, "GET", "/api/books")).body.some((b) => b.id === id));
});

test("번역하는 동안 책을 지우면 결과를 버린다", async () => {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  setFake(async () => {
    await gate;
    return translated;
  });
  const id = (await upload(dad, page(), page())).body.id;
  assert.equal((await call(dad, "DELETE", `/api/books/${id}`)).status, 200);
  release();
  await idle();
  assert.equal((await call(dad, "GET", `/api/books/${id}`)).status, 404);
});

test("서버가 꺼지며 끊긴 번역은 다시 켤 때 이어서 한다", async () => {
  let calls = 0;
  setFake(async () => {
    calls++;
    return translated;
  });
  const id = (await upload(dad, page(), page(), page())).body.id;
  await idle();
  assert.equal(calls, 3);
  // 둘째 면을 번역하다가 꺼진 것처럼 꾸민다
  sql("UPDATE books SET status = 'translating' WHERE id = ?", id);
  sql("UPDATE book_pages SET status = 'translating', sentences = '[]' WHERE book_id = ? AND page = 2", id);
  sql("UPDATE book_pages SET status = 'pending', sentences = '[]' WHERE book_id = ? AND page = 3", id);
  recover();
  await idle();
  // 끝난 첫 면은 그대로 두고 나머지 둘만 다시 한다
  assert.equal(calls, 5);
  const book = (await call<Book>(dad, "GET", `/api/books/${id}`)).body;
  assert.equal(book.status, "done");
  assert.deepEqual(
    book.pages.map((p) => [p.status, p.sentences.length]),
    [
      ["done", 2],
      ["done", 2],
      ["done", 2],
    ],
  );
});

test("학습 연령을 정했으면 번역과 낱말 설명을 청할 때 그 나이를 알리고, 나이를 바꾸면 낱말 설명을 새로 묻는다", async () => {
  const setAge = (age: number | null) => call(mom, "PUT", "/api/study/profile", { age });
  const translations: FakeReq[] = [];
  const explanations: FakeReq[] = [];
  setFake(async (req) => {
    if (req.prompt.includes("누른 낱말")) {
      explanations.push(req);
      return note;
    }
    translations.push(req);
    return translated;
  });
  // 정하지 않았으면 알리지 않는다
  const plain = (await upload(mom)).body.id;
  await idle();
  await call(mom, "POST", `/api/books/${plain}/pages/1/explain`, { index: 6 });
  assert.ok(!translations[0]!.prompt.includes("학습자의 나이"));
  assert.ok(!explanations[0]!.prompt.includes("학습자의 나이"));
  assert.ok(translations[0]!.system.includes("학습자의 나이"));
  assert.ok(explanations[0]!.system.includes("학습자의 나이"));

  await setAge(7);
  const id = (await upload(mom)).body.id;
  await idle();
  assert.ok(translations[1]!.prompt.includes("학습자의 나이: 만 7세 (초등학교 1학년쯤)"), translations[1]!.prompt);
  const explain = () => call<BookWordNote>(mom, "POST", `/api/books/${id}/pages/1/explain`, { index: 6 });
  assert.deepEqual((await explain()).body, note);
  assert.equal(explanations.length, 2);
  assert.ok(explanations[1]!.prompt.includes("학습자의 나이: 만 7세 (초등학교 1학년쯤)"));
  // 같은 나이로는 적어 둔 것을 준다
  await explain();
  assert.equal(explanations.length, 2);
  // 나이를 바꾸면 그 나이에 맞춰 새로 묻는다
  await setAge(12);
  await explain();
  assert.equal(explanations.length, 3);
  assert.ok(explanations[2]!.prompt.includes("학습자의 나이: 만 12세 (초등학교 6학년쯤)"));
  // 되돌리면 앞서 그 나이로 적어 둔 것을 준다
  await setAge(7);
  await explain();
  assert.equal(explanations.length, 3);
  await setAge(null);
});
