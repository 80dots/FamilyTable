import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";
import type { ChatMessage, ChatMessagePage, ChatRoom, ServerEvent } from "@famtable/shared";
import { startTestApp, type TestApp } from "../../testing.js";

/**
 * 채팅: 방 목록, 말 주고받기, 읽음, 지우기, 사진, AI 비서.
 * 남의 방이 새지 않는지와, 알림이 그 방의 사람에게만 가는지를 함께 본다.
 * 실제 Claude 는 부르지 않고 답을 흉내 낸 함수로 바꿔 끼운다.
 */

type FakeReq = { system: string; prompt: string; images?: { mediaType: string; data: string }[] };
type Sent = (ChatMessage[] & { error?: undefined }) | { error: string };

let t: TestApp;
let dad = "";
let mom = "";
let kid = "";
let setFake: (fn: ((req: FakeReq) => Promise<unknown>) | null) => void;
let idle: () => Promise<void>;
let recover: () => void;
let sql: (query: string, ...params: (string | number)[]) => unknown;
/** 알린 일들과 받을 사람 */
const published: { event: ServerEvent; audience: "all" | readonly string[] }[] = [];

const call: TestApp["call"] = (...args) => t.call(...args);

const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300, 7)]);

const rooms = async (cookie: string) => (await call<ChatRoom[]>(cookie, "GET", "/api/chat/rooms")).body;
const family = async (cookie: string) => (await rooms(cookie)).find((r) => r.kind === "family")!;
const direct = async (cookie: string, peer: string) =>
  (await rooms(cookie)).find((r) => r.kind === "direct" && r.peer?.name === peer)!;
const send = (cookie: string, roomId: string, body: object) =>
  call<Sent>(cookie, "POST", `/api/chat/rooms/${roomId}/messages`, body);
const say = async (cookie: string, roomId: string, text: string) => {
  const res = await send(cookie, roomId, { text });
  assert.equal(res.status, 200);
  return (res.body as ChatMessage[])[0]!;
};
const messages = async (cookie: string, roomId: string, before?: number) =>
  call<ChatMessagePage & { error?: string }>(
    cookie,
    "GET",
    `/api/chat/rooms/${roomId}/messages${before === undefined ? "" : `?before=${before}`}`,
  );
const idOf = async (cookie: string) => (await call<{ user: { id: string } }>(cookie, "GET", "/api/auth/status")).body.user.id;

before(async () => {
  t = await startTestApp();
  ({ dad, mom } = await t.signUpFamily());
  // 셋째 구성원 (둘의 방이 셋째에게 보이지 않는지 보려면 필요하다)
  const invite = await call<{ token: string }>(dad, "POST", "/api/admin/invites", {});
  const accept = await t.app.inject({
    method: "POST",
    url: `/api/invites/${invite.body.token}/accept`,
    payload: { name: "지우", password: "test-password-3" },
  });
  kid = String(accept.headers["set-cookie"]).split(";")[0]!;
  ({ setAiFakeForTests: setFake } = await import("../../core/ai/index.js"));
  ({ chatIdle: idle, recoverChat: recover } = await import("./service.js"));
  ({ run: sql } = await import("../../db/index.js"));
  const { subscribe } = await import("../../core/events.js");
  subscribe((p) => published.push(p));
});

after(async () => {
  setFake(null);
  await t.close();
});

test("로그인하지 않으면 쓸 수 없다", async () => {
  assert.equal((await call("", "GET", "/api/chat/rooms")).status, 401);
});

test("방 목록: 가족 대화방 하나와, 다른 구성원마다 둘의 대화방", async () => {
  const list = await rooms(dad);
  assert.deepEqual(
    list.map((r) => [r.kind, r.peer?.name ?? null, r.unread, r.lastMessage]),
    [
      ["family", null, 0, null],
      ["direct", "엄마", 0, null],
      ["direct", "지우", 0, null],
    ],
  );
  // 다시 물어도 방이 늘지 않고, 엄마가 보는 아빠와의 방은 같은 방이다
  assert.deepEqual((await rooms(dad)).map((r) => r.id), list.map((r) => r.id));
  assert.equal((await direct(mom, "아빠")).id, list[1]!.id);
  assert.equal((await family(mom)).id, list[0]!.id);
});

test("가족 대화방에 보낸 말은 모두가 보고, 보낸 사람이 아닌 쪽에 읽지 않은 수가 오른다", async () => {
  const room = await family(dad);
  published.length = 0;
  const first = await say(dad, room.id, "  저녁 뭐 먹을까?  ");
  assert.equal(first.text, "저녁 뭐 먹을까?");
  assert.equal(first.senderId, await idOf(dad));
  assert.equal(first.status, "done");
  await say(dad, room.id, "치킨?");

  // 가족 대화방의 말은 모두에게 알린다
  const told = published.filter((p) => p.event.type === "chat.message");
  assert.equal(told.length, 2);
  assert.ok(told.every((p) => p.audience === "all"));

  assert.equal((await family(dad)).unread, 0);
  assert.equal((await family(mom)).unread, 2);
  assert.equal((await family(kid)).unread, 2);
  assert.equal((await family(mom)).lastMessage?.text, "치킨?");
  const page = await messages(mom, room.id);
  assert.deepEqual(page.body.messages.map((m) => m.text), ["저녁 뭐 먹을까?", "치킨?"]);
  assert.equal(page.body.hasMore, false);
});

test("읽었다고 적으면 읽지 않은 수가 내려가고, 나에게만 알린다. 뒤로 돌아가지는 않는다", async () => {
  const room = await family(mom);
  const last = (await messages(mom, room.id)).body.messages.at(-1)!;
  published.length = 0;
  assert.equal((await call(mom, "POST", `/api/chat/rooms/${room.id}/read`, { seq: last.seq - 1 })).status, 200);
  assert.equal((await family(mom)).unread, 1);
  assert.deepEqual(
    published.map((p) => [p.event.type, p.audience]),
    [["chat.read", [await idOf(mom)]]],
  );
  // 있지도 않은 먼 번호를 보내도 마지막 말까지만 읽은 것이 된다
  await call(mom, "POST", `/api/chat/rooms/${room.id}/read`, { seq: 999_999 });
  assert.equal((await family(mom)).unread, 0);
  await say(dad, room.id, "피자?");
  assert.equal((await family(mom)).unread, 1);
  // 앞 번호로 다시 적어도 그대로다
  await call(mom, "POST", `/api/chat/rooms/${room.id}/read`, { seq: 1 });
  assert.equal((await family(mom)).unread, 1);
  // 남의 읽음은 건드리지 않는다
  assert.equal((await family(kid)).unread, 3);
  assert.equal((await call(mom, "POST", `/api/chat/rooms/${room.id}/read`, { seq: -1 })).status, 400);
});

test("말을 보내면 그 방을 거기까지 읽은 것이 된다", async () => {
  const room = await family(kid);
  await say(kid, room.id, "저는 떡볶이요");
  assert.equal((await family(kid)).unread, 0);
});

test("둘의 대화방은 그 둘만 보고, 알림도 둘에게만 간다", async () => {
  const room = await direct(dad, "엄마");
  published.length = 0;
  const secret = await say(dad, room.id, "지우 생일 선물 뭐로 할까");
  assert.deepEqual(
    [...(published[0]!.audience as string[])].sort(),
    [await idOf(dad), await idOf(mom)].sort(),
  );
  assert.equal((await direct(mom, "아빠")).unread, 1);
  assert.equal((await direct(mom, "아빠")).lastMessage?.text, "지우 생일 선물 뭐로 할까");

  // 셋째는 그 방을 읽지도, 거기에 쓰지도, 읽었다고 적지도, 말을 지우지도 못한다
  assert.ok(!(await rooms(kid)).some((r) => r.id === room.id));
  assert.equal((await messages(kid, room.id)).status, 404);
  assert.equal((await send(kid, room.id, { text: "뭐 해요" })).status, 404);
  assert.equal((await call(kid, "POST", `/api/chat/rooms/${room.id}/read`, { seq: 1 })).status, 404);
  assert.equal((await call(kid, "DELETE", `/api/chat/messages/${secret.id}`)).status, 404);
  assert.equal((await messages(dad, "없는-방")).status, 404);
});

test("빈 말과 너무 긴 말은 받지 않는다", async () => {
  const room = await family(dad);
  assert.equal((await send(dad, room.id, { text: "   " })).status, 400);
  assert.equal((await send(dad, room.id, {})).status, 400);
  assert.equal((await send(dad, room.id, { text: "가".repeat(2001) })).status, 400);
  assert.equal((await send(dad, room.id, { text: "가".repeat(2000) })).status, 200);
});

test("앞의 말을 묶음으로 더 받는다", async () => {
  const room = await direct(dad, "지우");
  // 말을 보내는 횟수 제한(1분에 60번)에 걸리지 않게 DB 에 바로 넣는다
  const dadId = await idOf(dad);
  for (let i = 1; i <= 60; i++)
    sql(
      "INSERT INTO chat_messages (id, room_id, sender_id, text) VALUES (?, ?, ?, ?)",
      `00000000-0000-7000-8000-${String(1000 + i).padStart(12, "0")}`,
      room.id,
      dadId,
      `말 ${i}`,
    );
  const newest = (await messages(kid, room.id)).body;
  assert.equal(newest.messages.length, 50);
  assert.equal(newest.hasMore, true);
  assert.equal(newest.messages[0]!.text, "말 11");
  assert.equal(newest.messages.at(-1)!.text, "말 60");
  const older = (await messages(kid, room.id, newest.messages[0]!.seq)).body;
  assert.deepEqual(older.messages.map((m) => m.text), Array.from({ length: 10 }, (_, i) => `말 ${i + 1}`));
  assert.equal(older.hasMore, false);
  assert.equal((await call(kid, "GET", `/api/chat/rooms/${room.id}/messages?before=abc`)).status, 400);
});

test("내가 보낸 말만 지울 수 있고, 지우면 글이 사라지며 읽지 않은 수에서도 빠진다", async () => {
  const room = await direct(mom, "지우");
  const mine = await say(mom, room.id, "잘못 보낸 말");
  assert.equal((await direct(kid, "엄마")).unread, 1);
  assert.equal((await call(kid, "DELETE", `/api/chat/messages/${mine.id}`)).status, 403);

  published.length = 0;
  const gone = await call<ChatMessage>(mom, "DELETE", `/api/chat/messages/${mine.id}`);
  assert.equal(gone.status, 200);
  assert.equal(gone.body.deleted, true);
  assert.equal(gone.body.text, "");
  const event = published[0]!.event;
  assert.ok(event.type === "chat.message" && event.message.deleted && event.message.text === "");
  assert.equal((await direct(kid, "엄마")).unread, 0);
  const row = (await messages(kid, room.id)).body.messages.find((m) => m.id === mine.id)!;
  assert.deepEqual([row.deleted, row.text], [true, ""]);
  // 또 지워도 그대로다
  assert.equal((await call(mom, "DELETE", `/api/chat/messages/${mine.id}`)).status, 200);
  assert.equal((await call(mom, "DELETE", "/api/chat/messages/없는-말")).status, 404);
});

test("사진을 붙여 보낸다: 그 방의 사람만 받아 볼 수 있고, 지우면 파일도 없어진다", async () => {
  const room = await direct(dad, "엄마");
  const res = await send(dad, room.id, { image: { data: jpeg.toString("base64"), width: 800, height: 600 } });
  assert.equal(res.status, 200);
  const photo = (res.body as ChatMessage[])[0]!;
  assert.deepEqual(photo.image, { width: 800, height: 600 });
  assert.equal(photo.text, "");
  const file = path.join(t.dataDir, "chat", photo.id);
  assert.ok(fs.readFileSync(file).equals(jpeg));

  const got = await t.app.inject({ method: "GET", url: `/api/chat/messages/${photo.id}/image`, headers: { cookie: mom } });
  assert.equal(got.statusCode, 200);
  assert.equal(got.headers["content-type"], "image/jpeg");
  assert.ok(got.rawPayload.equals(jpeg));
  assert.equal((await call(kid, "GET", `/api/chat/messages/${photo.id}/image`)).status, 404);
  assert.equal((await call("", "GET", `/api/chat/messages/${photo.id}/image`)).status, 401);

  // 사진이 아닌 것은 받지 않는다
  const bad = await send(dad, room.id, { image: { data: Buffer.alloc(400, 1).toString("base64"), width: 10, height: 10 } });
  assert.equal(bad.status, 400);

  assert.equal((await call(dad, "DELETE", `/api/chat/messages/${photo.id}`)).status, 200);
  assert.ok(!fs.existsSync(file));
  assert.equal((await call(mom, "GET", `/api/chat/messages/${photo.id}/image`)).status, 404);
});

test("AI 가 꺼져 있으면 AI 비서에게 물을 수 없다", async () => {
  const room = await family(dad);
  const res = await send(dad, room.id, { text: "내일 뭐 하지", askAi: true });
  assert.equal(res.status, 400);
  assert.match((res.body as { error: string }).error, /AI/);
});

test("AI 비서에게 물으면 '답하는 중'인 말이 달리고, 뒤에서 답을 만들어 맨 뒤에 적는다", async () => {
  const room = await direct(dad, "엄마");
  await say(mom, room.id, "주말에 등산 갈까");
  let seen: FakeReq | null = null;
  let release = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  setFake(async (req) => {
    seen = req;
    await gate;
    return { answer: "  관악산 어떠세요?  " };
  });
  published.length = 0;
  const res = await send(dad, room.id, { text: "어느 산이 좋을까", askAi: true, now: "2026-11-22T14:05" });
  assert.equal(res.status, 200);
  const [question, waiting] = res.body as ChatMessage[];
  assert.deepEqual([question!.askedAi, question!.status], [true, "done"]);
  assert.deepEqual([waiting!.senderId, waiting!.status, waiting!.text], [null, "pending", ""]);
  // 답하는 중인 말은 읽지 않은 수에 들지 않는다
  assert.equal((await direct(mom, "아빠")).unread, 1);
  // 그 사이에 또 물을 수는 없다
  assert.equal((await send(mom, room.id, { text: "나도 물어볼래", askAi: true })).status, 409);
  // 그 사이에 엄마가 말을 하고, 거기까지 읽는다
  const between = await say(mom, room.id, "나는 북한산");
  assert.equal((await direct(mom, "아빠")).unread, 0);

  release();
  await idle();
  const req = seen as FakeReq | null;
  assert.ok(req);
  assert.match(req.prompt, /지금: 2026년 11월 22일 \(일\) 14:05/);
  assert.match(req.prompt, /아빠와\(과\) 엄마 둘의 대화방/);
  assert.match(req.prompt, /엄마: 주말에 등산 갈까/);
  assert.match(req.prompt, /아빠의 질문:\n<<<\n어느 산이 좋을까\n>>>/);
  // 질문 뒤에 온 말은 보내지 않는다
  assert.doesNotMatch(req.prompt, /북한산/);

  const list = (await messages(dad, room.id)).body.messages;
  const answer = list.at(-1)!;
  assert.deepEqual([answer.id, answer.status, answer.text, answer.senderId], [waiting!.id, "done", "관악산 어떠세요?", null]);
  // 그 사이에 온 말보다 뒤에 놓이고, 엄마에게는 읽지 않은 말이 된다
  assert.ok(answer.seq > between.seq);
  assert.equal((await direct(mom, "아빠")).unread, 1);
  const last = published.at(-1)!;
  assert.ok(last.event.type === "chat.message" && last.event.message.id === waiting!.id && last.event.message.status === "done");
  assert.equal((last.audience as string[]).length, 2);
});

test("AI 비서가 답하지 못하면 그 이유를 적는다. 붙인 사진은 함께 보낸다", async () => {
  const room = await family(dad);
  let images = 0;
  setFake(async (req) => {
    images = req.images?.length ?? 0;
    throw new Error("boom");
  });
  const res = await send(dad, room.id, {
    text: "이 사진 뭐야",
    askAi: true,
    image: { data: jpeg.toString("base64"), width: 100, height: 100 },
  });
  assert.equal(res.status, 200);
  await idle();
  assert.equal(images, 1);
  const answer = (await messages(dad, room.id)).body.messages.at(-1)!;
  assert.equal(answer.status, "failed");
  assert.ok(answer.text.length > 0);
  // AI 비서의 말은 그 방의 누구나 지울 수 있다
  assert.equal((await call(mom, "DELETE", `/api/chat/messages/${answer.id}`)).status, 200);
});

test("답을 기다리는 동안 지운 말에는 답을 적지 않는다", async () => {
  const room = await direct(dad, "엄마");
  let release = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  setFake(async () => {
    await gate;
    return { answer: "늦은 답" };
  });
  const res = await send(dad, room.id, { text: "취소할 질문", askAi: true });
  const waiting = (res.body as ChatMessage[])[1]!;
  assert.equal((await call(dad, "DELETE", `/api/chat/messages/${waiting.id}`)).status, 200);
  release();
  await idle();
  const row = (await messages(dad, room.id)).body.messages.find((m) => m.id === waiting.id)!;
  assert.deepEqual([row.deleted, row.text], [true, ""]);
  // 지운 뒤에는 다시 물을 수 있다
  setFake(async () => ({ answer: "네" }));
  assert.equal((await send(dad, room.id, { text: "다시 물을게", askAi: true })).status, 200);
  await idle();
});

test("서버가 꺼지며 끊긴 답은 다시 켤 때 실패로 적는다", async () => {
  const room = await direct(dad, "엄마");
  const id = "00000000-0000-7000-8000-000000000001";
  sql("INSERT INTO chat_messages (id, room_id, sender_id, kind, status) VALUES (?, ?, NULL, 'ai', 'pending')", id, room.id);
  recover();
  const row = (await messages(dad, room.id)).body.messages.find((m) => m.id === id)!;
  assert.equal(row.status, "failed");
  assert.match(row.text, /다시/);
});

test("쓰지 않게 된 구성원과의 방은 나눈 말이 있을 때만 남는다", async () => {
  const kidId = await idOf(kid);
  assert.equal((await call(dad, "PATCH", `/api/admin/members/${kidId}`, { status: "disabled" })).status, 200);
  // 아빠와는 말을 나눴다 → 남는다 (쓰지 않는 계정으로 표시)
  const withDad = await direct(dad, "지우");
  assert.equal(withDad.peer?.active, false);
  // 엄마와는 지운 말만 있다 → 말이 있었으므로 남는다
  assert.ok(await direct(mom, "지우"));
  await call(dad, "PATCH", `/api/admin/members/${kidId}`, { status: "active" });
});
