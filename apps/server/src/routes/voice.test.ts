import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { FishBalance, FishSettingsView, FishTestResult, SttResult } from "@famtable/shared";
import { startTestApp, type TestApp } from "../testing.js";

/**
 * 음성 (Fish Audio). 실제 Fish Audio 는 부르지 않는다: fetch 를 바꿔 끼워,
 * 서버가 무엇을 보내고 받은 것을 어떻게 다루는지를 본다.
 */

interface Sent {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

let t: TestApp;
let dad = "";
let mom = "";
let sent: Sent[] = [];
/** 다음 요청들에 줄 응답 (주소의 끝부분 → 응답) */
let respond: (url: string) => Response = () => new Response("{}", { status: 500 });
let setFetch: (fn: typeof fetch | null) => void;

const call: TestApp["call"] = (...args) => t.call(...args);
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
/** 이 테스트에서만 쓰는 가짜 값 */
const KEY = "fish-test-key-0123456789";

before(async () => {
  t = await startTestApp();
  ({ dad, mom } = await t.signUpFamily());
  ({ setFishFetchForTests: setFetch } = await import("../core/fish.js"));
  setFetch(async (input, init) => {
    const url = String(input);
    sent.push({
      url,
      method: init?.method ?? "GET",
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      body: init?.body,
    });
    return respond(url);
  });
});

after(async () => {
  setFetch(null);
  await t.close();
});

test("키가 없으면 음성 기능은 꺼져 있다", async () => {
  assert.deepEqual((await call(mom, "GET", "/api/voice/status")).body, { enabled: false });
  assert.equal((await call(mom, "POST", "/api/voice/tts", { text: "안녕" })).status, 400);
  assert.equal((await call("", "GET", "/api/voice/status")).status, 401);
});

test("Fish Audio 설정은 관리자만 보고 바꾼다. 키는 암호화해 두고 다시 내주지 않는다", async () => {
  assert.equal((await call(mom, "GET", "/api/admin/fish")).status, 403);
  assert.equal((await call(mom, "PATCH", "/api/admin/fish", { apiKey: KEY })).status, 403);

  const saved = await call<FishSettingsView>(dad, "PATCH", "/api/admin/fish", { apiKey: `  ${KEY} ` });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.body, { apiKeySet: true, ttsModel: "s2.1-pro", voiceId: "", enabled: true });
  assert.ok(!JSON.stringify(saved.body).includes(KEY));

  const { all } = await import("../db/index.js");
  const stored = all<{ value: string }>("SELECT value FROM settings WHERE key = 'fishApiKey'")[0]!.value;
  assert.ok(!stored.includes(KEY));
  assert.match(stored, /enc:v1:/);

  assert.deepEqual((await call(mom, "GET", "/api/voice/status")).body, { enabled: true });
  assert.equal((await call(dad, "PATCH", "/api/admin/fish", { apiKey: "짧음" })).status, 400);
  assert.equal((await call(dad, "PATCH", "/api/admin/fish", { ttsModel: "없는모델" })).status, 400);
});

test("목소리 주소를 통째로 붙여 넣어도 id 만 저장한다", async () => {
  const id = "0123456789abcdef0123456789abcdef";
  const saved = await call<FishSettingsView>(dad, "PATCH", "/api/admin/fish", {
    voiceId: `https://fish.audio/m/${id}/`,
    ttsModel: "s1",
  });
  assert.equal(saved.body.voiceId, id);
  assert.equal(saved.body.ttsModel, "s1");
});

test("글을 읽어 준다: 모델·목소리·키를 실어 보내고, 같은 글은 두었던 소리를 준다", async () => {
  const audio = Buffer.from("ID3-fake-mp3-bytes");
  sent = [];
  respond = () => new Response(new Uint8Array(audio), { status: 200, headers: { "content-type": "audio/mpeg" } });
  const speak = () =>
    t.app.inject({ method: "POST", url: "/api/voice/tts", headers: { cookie: mom }, payload: { text: "분모를 맞춥니다." } });

  const first = await speak();
  assert.equal(first.statusCode, 200);
  assert.equal(first.headers["content-type"], "audio/mpeg");
  assert.ok(first.rawPayload.equals(audio));
  assert.equal(sent.length, 1);
  assert.match(sent[0]!.url, /\/v1\/tts$/);
  assert.equal(sent[0]!.headers.authorization, `Bearer ${KEY}`);
  assert.equal(sent[0]!.headers.model, "s1");
  const body = JSON.parse(String(sent[0]!.body)) as Record<string, unknown>;
  assert.equal(body.text, "분모를 맞춥니다.");
  assert.equal(body.reference_id, "0123456789abcdef0123456789abcdef");
  assert.equal(body.format, "mp3");

  const second = await speak();
  assert.ok(second.rawPayload.equals(audio));
  assert.equal(sent.length, 1, "두 번째는 Fish Audio 에 묻지 않는다");

  assert.equal(body.language, "ko", "언어를 주지 않으면 한국어로 읽는다");

  assert.equal((await call(mom, "POST", "/api/voice/tts", { text: "" })).status, 400);
  assert.equal((await call(mom, "POST", "/api/voice/tts", { text: "가".repeat(2001) })).status, 400);
});

test("글의 언어를 정해 읽는다: 영어, 알아서 고르기. 같은 글도 언어가 다르면 따로 둔다", async () => {
  sent = [];
  respond = () => new Response(new Uint8Array(Buffer.from("ID3-word")), { status: 200 });
  const speak = async (lang?: string) =>
    (
      await t.app.inject({
        method: "POST",
        url: "/api/voice/tts",
        headers: { cookie: mom },
        payload: lang === undefined ? { text: "magnificent" } : { text: "magnificent", lang },
      })
    ).statusCode;
  const sentBody = (i: number) => JSON.parse(String(sent[i]!.body)) as Record<string, unknown>;

  assert.equal(await speak("en"), 200);
  assert.equal(sentBody(0).language, "en");
  assert.equal(await speak("auto"), 200);
  assert.equal("language" in sentBody(1), false, "auto 면 언어를 싣지 않는다");
  assert.equal(await speak(), 200);
  assert.equal(sentBody(2).language, "ko");
  assert.equal(sent.length, 3, "언어가 다르면 두었던 소리를 쓰지 않는다");
  assert.equal(await speak("en"), 200);
  assert.equal(sent.length, 3, "같은 언어로 다시 읽으면 두었던 소리를 준다");

  assert.equal(await speak("xx"), 400);
});

test("Fish Audio 가 거절하면 이유를 알려 준다", async () => {
  respond = () => json({ status: 401, message: "Invalid token" }, 401);
  const res = await call<{ error: string }>(mom, "POST", "/api/voice/tts", { text: "처음 읽는 글" });
  assert.equal(res.status, 502);
  assert.match(res.body.error, /API 키/);
});

test("녹음을 받아 적는다", async () => {
  sent = [];
  respond = () => json({ text: " 왜 분모는 안 더해요? ", duration: 2.1 });
  const recording = Buffer.alloc(1000, 3);
  const res = await t.app.inject({
    method: "POST",
    url: "/api/voice/stt",
    headers: { cookie: mom, "content-type": "audio/webm;codecs=opus" },
    payload: recording,
  });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json() as SttResult, { text: "왜 분모는 안 더해요?" });
  assert.match(sent[0]!.url, /\/v1\/asr$/);
  assert.equal(sent[0]!.headers.model, "transcribe-1-pro");
  const form = sent[0]!.body as FormData;
  const file = form.get("audio") as File;
  assert.equal(file.type, "audio/webm");
  assert.equal(file.size, recording.length);
  assert.equal(form.get("language"), "ko");

  const empty = await t.app.inject({
    method: "POST",
    url: "/api/voice/stt",
    headers: { cookie: mom, "content-type": "audio/webm" },
    payload: Buffer.alloc(10),
  });
  assert.equal(empty.statusCode, 400);
});

test("설정 확인: 키와 목소리를 Fish Audio 에 물어 알려 준다", async () => {
  sent = [];
  respond = (url) =>
    url.includes("/wallet/") ? json({ credit: "12.5" }) : json({ _id: "x", title: "차분한 선생님" });
  const ok = await call<FishTestResult>(dad, "POST", "/api/admin/fish/test");
  assert.equal(ok.body.ok, true);
  assert.match(ok.body.message, /남은 충전금 \$12\.50/);
  assert.match(ok.body.message, /차분한 선생님/);
  assert.equal(sent.length, 2);

  respond = () => json({ status: 401, message: "Invalid token" }, 401);
  const bad = await call<FishTestResult>(dad, "POST", "/api/admin/fish/test");
  assert.equal(bad.body.ok, false);
  assert.match(bad.body.message, /API 키/);
  assert.equal((await call(mom, "POST", "/api/admin/fish/test")).status, 403);
});

test("남은 충전금: 관리자가 볼 때 Fish Audio 에 물어 알려 준다", async () => {
  sent = [];
  respond = () => json({ _id: "w", user_id: "u", credit: "9.8731", cumulative_top_up: "20" });
  const ok = await call<FishBalance>(dad, "GET", "/api/admin/fish/balance");
  assert.equal(ok.status, 200);
  assert.equal(ok.body.credit, 9.8731);
  assert.ok(!Number.isNaN(Date.parse(ok.body.checkedAt)));
  assert.equal(sent.length, 1);
  assert.match(sent[0]?.url ?? "", /\/wallet\/self\/api-credit$/);
  assert.equal(sent[0]?.method, "GET");
  assert.equal(sent[0]?.headers.authorization, `Bearer ${KEY}`);
  // 다 쓴 것(0)도 금액이다
  respond = () => json({ credit: "0" });
  assert.equal((await call<FishBalance>(dad, "GET", "/api/admin/fish/balance")).body.credit, 0);

  // 관리자만 본다
  assert.equal((await call(mom, "GET", "/api/admin/fish/balance")).status, 403);
  assert.equal((await call("", "GET", "/api/admin/fish/balance")).status, 401);

  // 키가 틀렸거나 읽을 수 없는 답이면 까닭을 알려 준다
  respond = () => json({ status: 401, message: "Invalid token" }, 401);
  const bad = await call<{ error: string }>(dad, "GET", "/api/admin/fish/balance");
  assert.equal(bad.status, 502);
  assert.match(bad.body.error, /API 키/);
  for (const body of [{}, { credit: "많음" }, { credit: "" }, { credit: null }]) {
    respond = () => json(body);
    const odd = await call<{ error: string }>(dad, "GET", "/api/admin/fish/balance");
    assert.equal(odd.status, 502, JSON.stringify(body));
    assert.match(odd.body.error, /충전금/);
  }
});
