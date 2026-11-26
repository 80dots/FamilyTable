import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";
import {
  checkReading,
  ReadingTracker,
  readingScore,
  readingTokens,
  type Reading,
  type ReadingSummary,
} from "@famtable/shared";
import { startTestApp, type TestApp } from "../../testing.js";

/**
 * 책읽기: 읽은 소리를 책의 글과 견주는 규칙(shared 의 reading.ts)과, 책을 준비하는 서버.
 * 실제 Claude 와 Fish Audio 는 부르지 않고 흉내 낸 답으로 바꿔 끼운다.
 */

type FakeReq = { system: string; prompt: string; images?: { mediaType: string; data: string }[] };
type Sent = { url: string; body: unknown };

let t: TestApp;
let dad = "";
let mom = "";
let setFake: (fn: ((req: FakeReq) => Promise<unknown>) | null) => void;
let setFetch: (fn: typeof fetch | null) => void;
let idle: () => Promise<void>;
let sent: Sent[] = [];
/** Fish Audio 가 읽어 주기에 실패하게 한다 */
let ttsFails = false;

const call: TestApp["call"] = (...args) => t.call(...args);
const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300, 7)]);
const upload = (cookie: string, pages = 1) =>
  call<Reading & { error?: string }>(cookie, "POST", "/api/readings", {
    images: Array.from({ length: pages }, (_, i) =>
      Buffer.concat([jpeg, Buffer.from(`page-${i}`)]).toString("base64"),
    ),
  });

before(async () => {
  t = await startTestApp();
  ({ dad, mom } = await t.signUpFamily());
  ({ setAiFakeForTests: setFake } = await import("../../core/ai/index.js"));
  ({ setFishFetchForTests: setFetch } = await import("../../core/fish.js"));
  ({ readingIdle: idle } = await import("./service.js"));
  setFetch(async (input, init) => {
    const url = String(input);
    const body: unknown = typeof init?.body === "string" ? JSON.parse(init.body) : init?.body;
    sent.push({ url, body });
    if (url.endsWith("/v1/tts")) {
      if (ttsFails) return new Response(JSON.stringify({ message: "no credit" }), { status: 402 });
      return new Response(Buffer.from("mp3:" + (body as { text: string }).text), { status: 200 });
    }
    if (url.endsWith("/v1/asr"))
      return new Response(JSON.stringify({ text: " he had a pan " }), { status: 200 });
    return new Response("{}", { status: 500 });
  });
});

after(async () => {
  setFake(null);
  setFetch(null);
  await t.close();
});

test("견줄 때는 문장 부호·대소문자·띄어쓰기를 보지 않는다", () => {
  assert.deepEqual(readingTokens("“Don't go!” he said.", "en"), ["dont", "go", "he", "said"]);
  assert.deepEqual(readingTokens("책을 읽었어요.", "ko"), ["책", "을", "읽", "었", "어", "요"]);
  assert.deepEqual(readingTokens("…", "en"), []);
});

test("문장 하나: 조금 어긋나게 받아 적혀도 맞게 읽은 것으로 보고, 틀린 낱말을 알려 준다", () => {
  const sentence = "Mr. Putter wanted to bake a cake for Mrs. Teaberry.";
  // 그대로 읽었다 (받아 적기는 부호를 다르게 붙인다)
  assert.equal(
    checkReading(sentence, "mr putter wanted to bake a cake for mrs teaberry", "en").ok,
    true,
  );
  // 낱말 하나가 조금 다르게 적혔다 (cake → cakes): 봐준다
  assert.equal(
    checkReading(sentence, "Mister Putter wanted to bake a cakes for Mrs Teaberry", "en").ok,
    true,
  );
  // 반쯤만 읽었다
  const half = checkReading(sentence, "Mr. Putter wanted to", "en");
  assert.equal(half.ok, false);
  assert.deepEqual(
    half.words.filter((w) => !w.ok).map((w) => w.text),
    ["bake", "a", "cake", "for", "Mrs.", "Teaberry."],
  );
  // 딴소리
  assert.equal(checkReading(sentence, "I like apples very much", "en").ok, false);
  assert.equal(checkReading(sentence, "", "en").ratio, 0);
  // 한국어: 띄어쓰기가 달라도 맞다. 낱말을 바꿔 읽으면 그 낱말을 알려 준다
  assert.equal(
    checkReading("토끼가 숲속으로 뛰어갔어요.", "토끼가 숲 속으로 뛰어 갔어요", "ko").ok,
    true,
  );
  const wrong = checkReading("토끼가 숲속으로 뛰어갔어요.", "토끼가 집으로 걸어갔어요", "ko");
  assert.equal(wrong.ok, false);
  assert.deepEqual(
    wrong.words.map((w) => w.ok),
    [true, false, false],
  );
});

test("이어서 읽기: 쉴 때마다의 도막으로 책의 어디를 읽었는지 따라가고, 문장마다 판정한다", () => {
  const book = [
    "Mr. Putter had a cat.",
    "Her name was Tabby.",
    "They lived in a small house.",
    "Every morning they had tea together.",
    "Then they took a nap.",
  ];
  const tracker = new ReadingTracker(book, "en");
  assert.deepEqual(tracker.states(), ["pending", "pending", "pending", "pending", "pending"]);
  // 첫 문장과 둘째 문장의 앞부분을 한 숨에 읽었다
  assert.equal(tracker.feed("mister putter had a cat her name"), true);
  assert.deepEqual(tracker.states(), ["ok", "reading", "pending", "pending", "pending"]);
  // 둘째 문장의 나머지, 셋째 문장은 엉뚱하게 읽었다
  tracker.feed("was tabby they lived in a big castle");
  // 넷째 문장을 읽었다 (읽는 곳이 셋째 문장을 지났다 → 셋째는 틀림)
  tracker.feed("every morning they had tea together");
  assert.deepEqual(tracker.states(), ["ok", "ok", "wrong", "ok", "pending"]);
  assert.deepEqual(
    tracker
      .words(2)
      .filter((w) => !w.ok)
      .map((w) => w.text),
    ["small", "house."],
  );
  // 책과 관계없는 말은 아무것도 바꾸지 않는다
  assert.equal(tracker.feed("mom can I have some water please"), false);
  assert.deepEqual(tracker.states(), ["ok", "ok", "wrong", "ok", "pending"]);
  // 읽기를 마치면 읽지 않은 문장도 틀린 것이다: 다섯 가운데 셋 → 60점
  assert.deepEqual(tracker.states(true), ["ok", "ok", "wrong", "ok", "wrong"]);
  assert.equal(readingScore(tracker.states(true)), 60);
  // 틀린 문장을 다시 읽으면 점수가 오른다
  assert.equal(tracker.retry(2, "they lived in a small house").ok, true);
  assert.equal(tracker.retry(4, "then they").ok, false);
  assert.equal(readingScore(tracker.states(true)), 80);
  assert.equal(tracker.retry(4, "then they took a nap").ok, true);
  assert.equal(readingScore(tracker.states(true)), 100);
  // 조금 앞으로 돌아가 다시 읽어도 따라간다
  const again = new ReadingTracker(book, "en");
  again.feed("mr putter had a");
  again.feed("mr putter had a cat her name was tabby");
  assert.deepEqual(again.states().slice(0, 3), ["ok", "ok", "pending"]);
  // 문장 열 개에서 셋을 틀리면 70점
  assert.equal(
    readingScore(["ok", "ok", "ok", "ok", "ok", "ok", "ok", "wrong", "wrong", "wrong"]),
    70,
  );
});

test("AI 가 꺼져 있으면 준비를 시작하지 않는다", async () => {
  const res = await upload(dad);
  assert.equal(res.status, 400);
  assert.match(res.body.error ?? "", /AI/);
  assert.equal((await call("", "GET", "/api/readings")).status, 401);
});

test("영어 책: 면마다 글을 옮기고, 문장과 번역의 소리를 만들어 둔다", async () => {
  await call(dad, "PATCH", "/api/admin/fish", { apiKey: "fish-test-key-0123456789" });
  const asked: FakeReq[] = [];
  setFake(async (req) => {
    asked.push(req);
    const second = req.prompt.includes("2번째");
    return second
      ? {
          title: "딴 제목",
          lang: "en",
          sentences: [
            { text: "  And he had a  good cat.  ", ko: "그리고 좋은 고양이도 있었어요." },
            { text: " " },
          ],
        }
      : {
          title: "Mr. Putter",
          lang: "en",
          sentences: [
            { text: "He had a pan.", ko: "그에게는 프라이팬이 있었어요." },
            { text: "He had a spoon.", ko: "숟가락도 있었어요." },
          ],
        };
  });
  sent = [];
  const created = await upload(mom, 2);
  assert.equal(created.status, 200);
  assert.equal(created.body.status, "preparing");
  assert.equal(created.body.pageCount, 2);
  await idle();

  // 면마다 그 면의 사진만 보내고, 둘째 면에는 앞 면의 마지막 문장을 알려 준다
  assert.equal(asked.length, 2);
  assert.equal(asked[0]!.images!.length, 1);
  assert.match(asked[1]!.prompt, /앞 면의 마지막 문장: He had a spoon\./);

  const book = (await call<Reading>(mom, "GET", `/api/readings/${created.body.id}`)).body;
  assert.equal(book.status, "ready");
  assert.equal(book.error, "");
  // 제목과 언어는 첫 면의 것
  assert.equal(book.title, "Mr. Putter");
  assert.equal(book.lang, "en");
  assert.deepEqual(
    book.sentences.map((s) => [s.page, s.text, s.ko, s.audio, s.koAudio]),
    [
      [1, "He had a pan.", "그에게는 프라이팬이 있었어요.", true, true],
      [1, "He had a spoon.", "숟가락도 있었어요.", true, true],
      [2, "And he had a good cat.", "그리고 좋은 고양이도 있었어요.", true, true],
    ],
  );
  assert.deepEqual(
    [book.sentenceCount, book.audioTotal, book.audioDone, book.pagesDone],
    [3, 6, 6, 2],
  );

  // 문장은 영어로, 번역은 한국어로 읽게 한다
  const tts = sent
    .filter((s) => s.url.endsWith("/v1/tts"))
    .map((s) => s.body as { text: string; language: string });
  assert.deepEqual(
    tts.map((b) => [b.text, b.language]),
    [
      ["He had a pan.", "en"],
      ["그에게는 프라이팬이 있었어요.", "ko"],
      ["He had a spoon.", "en"],
      ["숟가락도 있었어요.", "ko"],
      ["And he had a good cat.", "en"],
      ["그리고 좋은 고양이도 있었어요.", "ko"],
    ],
  );

  // 만들어 둔 소리와 사진을 내준다 (본인에게만)
  const audio = (n: string, cookie = mom) =>
    t.app.inject({
      method: "GET",
      url: `/api/readings/${book.id}/audio/${n}`,
      headers: { cookie },
    });
  assert.equal((await audio("1")).rawPayload.toString(), "mp3:He had a spoon.");
  assert.equal((await audio("1?ko=1")).rawPayload.toString(), "mp3:숟가락도 있었어요.");
  assert.equal((await audio("1")).headers["content-type"], "audio/mpeg");
  assert.equal((await audio("3")).statusCode, 404);
  assert.equal((await audio("x")).statusCode, 404);
  assert.equal((await audio("1", dad)).statusCode, 404);
  assert.equal((await call(dad, "GET", `/api/readings/${book.id}`)).status, 404);
  const image = (n: number) =>
    t.app.inject({
      method: "GET",
      url: `/api/readings/${book.id}/images/${n}`,
      headers: { cookie: mom },
    });
  assert.equal((await image(1)).statusCode, 200);
  assert.equal((await image(2)).statusCode, 404);
  assert.deepEqual((await call<ReadingSummary[]>(dad, "GET", "/api/readings")).body, []);
  assert.equal((await call<ReadingSummary[]>(mom, "GET", "/api/readings")).body[0]!.id, book.id);

  // 소리 내어 읽은 것은 그 책의 언어로 받아 적는다
  sent = [];
  const heard = await t.app.inject({
    method: "POST",
    url: `/api/readings/${book.id}/hear`,
    headers: { cookie: mom, "content-type": "audio/wav" },
    payload: Buffer.alloc(400, 1),
  });
  assert.deepEqual(heard.json(), { text: "he had a pan" });
  assert.equal((sent[0]!.body as FormData).get("language"), "en");
  const others = await t.app.inject({
    method: "POST",
    url: `/api/readings/${book.id}/hear`,
    headers: { cookie: dad, "content-type": "audio/wav" },
    payload: Buffer.alloc(400, 1),
  });
  assert.equal(others.statusCode, 404);

  // 지우면 사진과 소리도 지운다
  const files = () =>
    fs.readdirSync(path.join(t.dataDir, "reading")).filter((n) => n.startsWith(book.id));
  assert.equal(files().length, 2 + 6);
  await call(mom, "DELETE", `/api/readings/${book.id}`);
  assert.equal(files().length, 0);
  assert.equal((await call(mom, "GET", `/api/readings/${book.id}`)).status, 404);
});

test("한국어 책은 번역하지 않는다. 읽지 못한 면이 있어도 나머지로 준비하고, 다시 준비하면 그 면만 다시 읽는다", async () => {
  let fail = true;
  const asked: string[] = [];
  setFake(async (req) => {
    asked.push(req.prompt);
    if (req.prompt.includes("2번째") && fail) throw new Error("가짜 AI: 이 면은 한 번 실패합니다");
    // 한국어 책인데 번역을 붙여 와도 버린다
    return {
      title: "토끼",
      lang: "ko",
      sentences: [{ text: "토끼가 뛰어갔어요.", ko: "The rabbit ran." }],
    };
  });
  sent = [];
  const created = await upload(mom, 2);
  await idle();
  let book = (await call<Reading>(mom, "GET", `/api/readings/${created.body.id}`)).body;
  assert.equal(book.status, "ready");
  assert.equal(book.lang, "ko");
  assert.deepEqual(
    book.sentences.map((s) => [s.page, s.text, s.ko, s.audio, s.koAudio]),
    [[1, "토끼가 뛰어갔어요.", "", true, false]],
  );
  assert.deepEqual([book.audioTotal, book.audioDone, book.pagesDone], [1, 1, 2]);
  assert.deepEqual(
    sent
      .filter((s) => s.url.endsWith("/v1/tts"))
      .map((s) => (s.body as { language: string }).language),
    ["ko"],
  );

  // 다시 준비: 실패한 면만 다시 읽고, 있던 소리는 다시 만들지 않는다
  fail = false;
  asked.length = 0;
  sent = [];
  const retried = await call<Reading & { error?: string }>(
    mom,
    "POST",
    `/api/readings/${book.id}/prepare`,
  );
  assert.equal(retried.status, 200, retried.body.error);
  assert.equal(retried.body.status, "preparing");
  await idle();
  assert.equal(asked.length, 1);
  assert.match(asked[0]!, /2번째/);
  book = (await call<Reading>(mom, "GET", `/api/readings/${book.id}`)).body;
  assert.deepEqual(
    book.sentences.map((s) => [s.page, s.audio]),
    [
      [1, true],
      [2, true],
    ],
  );
  // 둘째 면의 문장은 첫 면의 것과 같은 글이라, 읽어 주기의 공용 캐시에 두었던 소리를 쓴다 (Fish Audio 에 다시 묻지 않는다)
  assert.equal(sent.filter((s) => s.url.endsWith("/v1/tts")).length, 0);
});

test("소리를 만들지 못해도 글은 준비되고, 글을 하나도 얻지 못하면 실패다", async () => {
  setFake(async () => ({
    title: "새 책",
    lang: "ko",
    sentences: [
      { text: "첫째 문장입니다." },
      { text: "둘째 문장입니다." },
      { text: "셋째 문장입니다." },
      { text: "넷째 문장입니다." },
    ],
  }));
  ttsFails = true;
  sent = [];
  const created = await upload(mom);
  await idle();
  const book = (await call<Reading>(mom, "GET", `/api/readings/${created.body.id}`)).body;
  assert.equal(book.status, "ready");
  assert.match(book.error, /잔액/);
  assert.deepEqual(
    book.sentences.map((s) => s.audio),
    [false, false, false, false],
  );
  // 잇달아 세 번 실패하면 더 묻지 않는다
  assert.equal(sent.filter((s) => s.url.endsWith("/v1/tts")).length, 3);
  ttsFails = false;

  setFake(async () => ({ title: "", lang: "other", sentences: [] }));
  const empty = await upload(mom);
  await idle();
  const none = (await call<Reading>(mom, "GET", `/api/readings/${empty.body.id}`)).body;
  assert.equal(none.status, "failed");
  assert.match(none.error, /읽을 글을 찾지 못했습니다/);

  // 사진이 아닌 것, 너무 많은 사진
  assert.equal(
    (
      await call(mom, "POST", "/api/readings", {
        images: [Buffer.alloc(300, 1).toString("base64")],
      })
    ).status,
    400,
  );
  assert.equal((await call(mom, "POST", "/api/readings", { images: [] })).status, 400);
});

test("모드마다 끝까지 읽은 결과를 적어 둔다: 일반 읽기는 점수, 따라 읽기는 완료", async () => {
  setFake(async () => ({ title: "결과", lang: "ko", sentences: [{ text: "첫째 문장입니다." }] }));
  const created = await upload(mom);
  // 준비가 끝나기 전에는 적지 못한다
  assert.equal(
    (await call(mom, "PUT", `/api/readings/${created.body.id}/results/free`, { score: 50 })).status,
    409,
  );
  await idle();
  const id = created.body.id;
  const put = (cookie: string, mode: string, body: unknown) =>
    call<Reading & { error?: string }>(cookie, "PUT", `/api/readings/${id}/results/${mode}`, body);
  assert.deepEqual((await call<Reading>(mom, "GET", `/api/readings/${id}`)).body.results, {});

  const free = await put(mom, "free", { score: 70 });
  assert.equal(free.status, 200);
  assert.equal(free.body.results.free!.score, 70);
  // 따라 읽기에는 점수가 없다 (보내도 버린다)
  const follow = await put(mom, "follow", { score: 30 });
  assert.equal(follow.body.results.follow!.score, null);
  assert.match(follow.body.results.follow!.at, /^\d{4}-/);
  // 다시 읽으면 덮어쓴다
  assert.equal((await put(mom, "free", { score: 90 })).body.results.free!.score, 90);
  const now = (await call<Reading>(mom, "GET", `/api/readings/${id}`)).body.results;
  assert.deepEqual(Object.keys(now).sort(), ["follow", "free"]);

  for (const bad of [{ score: 101 }, { score: -1 }, { score: 7.5 }, { score: "90" }, {}])
    assert.equal((await put(mom, "free", bad)).status, 400, JSON.stringify(bad));
  assert.equal((await put(mom, "karaoke", { score: null })).status, 404);
  // 남의 책에는 적지 못한다
  assert.equal((await put(dad, "free", { score: 10 })).status, 404);
});
