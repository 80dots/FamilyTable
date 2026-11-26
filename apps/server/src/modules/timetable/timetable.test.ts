import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import {
  clockText,
  durationText,
  parseClock,
  periodSlot,
  proposeTimetables,
  schoolPeriodRule,
  timetableChoices,
  timetableIssues,
  type NeisAcademy,
  type NeisSchool,
  type NeisTimetable,
  type Timetable,
  type TimetableAssistResult,
  type TimetableProgram,
  type TimetableRef,
  type TimetableSlot,
} from "@famtable/shared";
import { startTestApp, type TestApp } from "../../testing.js";

/**
 * 시간표: 겹치는 시간·비는 시간을 찾고 시안을 짜는 규칙(shared 의 timetable.ts)과, 시간표·레퍼런스·학교 시간표의 서버.
 * 실제 Claude 와 NEIS 는 부르지 않고 흉내 낸 답으로 바꿔 끼운다.
 */

type FakeReq = { system: string; prompt: string; images?: { mediaType: string; data: string }[] };

let t: TestApp;
let dad = "";
let mom = "";
let setFake: (fn: ((req: FakeReq) => Promise<unknown>) | null) => void;
let setNeis: (fn: typeof fetch | null) => void;
let idle: () => Promise<void>;
let asked: string[] = [];

const call: TestApp["call"] = (...args) => t.call(...args);
const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300, 7)]);
const H = (h: number, m = 0) => h * 60 + m;
const slot = (day: number, start: number, end: number): TimetableSlot => ({ day, start, end });
const program = (name: string, group: string, ...slots: TimetableSlot[]): TimetableProgram => ({
  name,
  group,
  note: "",
  slots,
});

before(async () => {
  t = await startTestApp();
  ({ dad, mom } = await t.signUpFamily());
  ({ setAiFakeForTests: setFake } = await import("../../core/ai/index.js"));
  ({ setNeisFetchForTests: setNeis } = await import("./neis.js"));
  ({ timetableIdle: idle } = await import("./service.js"));
});

after(async () => {
  setFake(null);
  setNeis(null);
  await t.close();
});

// ---------------------------------------------------------------------------------------------
// 규칙
// ---------------------------------------------------------------------------------------------

test("시각을 글로, 글을 시각으로", () => {
  assert.equal(clockText(H(9)), "09:00");
  assert.equal(clockText(H(16, 30)), "16:30");
  assert.equal(parseClock("16:30"), H(16, 30));
  assert.equal(parseClock("4:05"), H(4, 5));
  assert.equal(parseClock("9"), H(9));
  assert.equal(parseClock("24:00"), H(24));
  for (const bad of ["", "25:00", "12:60", "24:30", "오후"])
    assert.equal(parseClock(bad), null, bad);
  assert.equal(durationText(150), "2시간 30분");
  assert.equal(durationText(120), "2시간");
  assert.equal(durationText(45), "45분");
});

test("겹치는 시간: 같은 날에 시간이 겹치는 두 칸마다 알린다 (맞닿은 것은 겹친 것이 아니다)", () => {
  const { overlaps, gaps } = timetableIssues([
    { id: "a", ...slot(0, H(15), H(16)) },
    { id: "b", ...slot(0, H(15, 30), H(16, 30)) },
    // 맞닿았다: a 가 끝나는 때에 시작한다
    { id: "c", ...slot(0, H(16, 30), H(17)) },
    // 다른 날의 같은 시간
    { id: "d", ...slot(1, H(15), H(16)) },
  ]);
  assert.deepEqual(overlaps, [{ day: 0, start: H(15, 30), end: H(16), a: "a", b: "b" }]);
  assert.deepEqual(gaps, []);
});

test("길게 비는 시간: 앞 칸들이 끝나고 다음 칸까지 2시간 넘게 비면 알린다", () => {
  const entries = [
    { id: "school", ...slot(0, H(9), H(13)) },
    // 학교가 끝나고 3시간 뒤
    { id: "piano", ...slot(0, H(16), H(17)) },
    // 1시간 50분 뒤: 알리지 않는다
    { id: "math", ...slot(0, H(18, 50), H(20)) },
    // 긴 칸 안에 든 짧은 칸: 긴 칸이 끝나는 때부터 센다
    { id: "long", ...slot(2, H(9), H(15)) },
    { id: "inner", ...slot(2, H(10), H(11)) },
    { id: "late", ...slot(2, H(17), H(18)) },
  ];
  const { gaps, overlaps } = timetableIssues(entries);
  assert.deepEqual(gaps, [slot(0, H(13), H(16)), slot(2, H(15), H(17))]);
  assert.equal(overlaps.length, 1);
  // 문턱을 바꾸면 그만큼만 본다
  assert.equal(timetableIssues(entries, 60).gaps.length, 3);
  assert.equal(timetableIssues(entries, 240).gaps.length, 0);
});

test("교시를 시각으로: 초등 40분 수업, 4교시 뒤 점심", () => {
  const els = schoolPeriodRule("초등학교");
  assert.deepEqual(periodSlot(els, 1), { start: H(9), end: H(9, 40) });
  assert.deepEqual(periodSlot(els, 4), { start: H(11, 30), end: H(12, 10) });
  // 점심 50분 뒤
  assert.deepEqual(periodSlot(els, 5), { start: H(13), end: H(13, 40) });
  assert.equal(schoolPeriodRule("중학교").lesson, 45);
  assert.equal(schoolPeriodRule("고등학교").lesson, 50);
  // 규칙을 고치면 그대로 따른다
  assert.deepEqual(periodSlot({ ...els, first: H(8, 50) }, 2), { start: H(9, 40), end: H(10, 20) });
});

test("시안: 레퍼런스의 프로그램을 종목별로 묶고, 종목마다 하나씩 골라 겹치지 않게 짠다", () => {
  const refs = [
    {
      id: "sports",
      title: "스포츠센터",
      programs: [
        program("축구A", "축구", slot(0, H(15), H(16)), slot(2, H(15), H(16))),
        program("축구B", "축구", slot(1, H(16), H(17)), slot(3, H(16), H(17))),
        program("농구A", "농구", slot(0, H(15), H(16))),
        program("농구B", "농구", slot(4, H(14), H(15))),
        // 시간을 모르는 프로그램은 고를 것에서 빠진다
        program("수영", "수영"),
      ],
    },
    { id: "art", title: "미술 학원", programs: [program("미술", "", slot(1, H(16), H(17)))] },
  ];
  const choices = timetableChoices(refs);
  assert.deepEqual(
    choices.map((c) => [c.refTitle, c.label, c.options.map((o) => o.name)]),
    [
      ["스포츠센터", "축구", ["축구A", "축구B"]],
      ["스포츠센터", "농구", ["농구A", "농구B"]],
      ["미술 학원", "미술", ["미술"]],
    ],
  );

  // 학교가 날마다 9시~13시 40분
  const school = [0, 1, 2, 3, 4].map((d) => slot(d, H(9), H(13, 40)));
  const proposals = proposeTimetables(school, choices);
  assert.ok(proposals.length >= 1);
  for (const p of proposals) {
    assert.equal(p.overlaps, 0);
    const names = p.picks.map((x) => x.program.name);
    // 고를 것을 준 순서대로: 축구, 농구, 미술
    assert.equal(names.length, 3);
    assert.equal(names[2], "미술");
    // 미술(화 16시)과 겹치는 축구B, 축구A 와 겹치는 농구A 는 함께 고르지 않는다
    assert.ok(!names.includes("축구B"));
    assert.deepEqual(names.slice(0, 2), ["축구A", "농구B"]);
    const all = p.picks.flatMap((x) => x.program.slots);
    assert.equal(timetableIssues(all.map((s, i) => ({ id: String(i), ...s }))).overlaps.length, 0);
  }
  // 가능한 짝이 하나뿐이다
  assert.equal(proposals.length, 1);
  assert.equal(proposals[0]!.label, "가능한 안");
  assert.equal(proposals[0]!.days, 4);
  assert.equal(proposals[0]!.latest, H(17));
});

test("시안: 가능한 짝이 여럿이면 좋은 점이 다른 시안들을 주고, 이미 있는 칸과 겹치는 반은 피한다", () => {
  const choices = timetableChoices([
    {
      id: "r",
      title: "센터",
      programs: [
        program("수영 월수", "수영", slot(0, H(14), H(15)), slot(2, H(14), H(15))),
        program("수영 화목", "수영", slot(1, H(18), H(19)), slot(3, H(18), H(19))),
        program("수영 토", "수영", slot(5, H(10), H(12))),
        program("영어 월수", "영어", slot(0, H(15), H(16)), slot(2, H(15), H(16))),
        program("영어 화목", "영어", slot(1, H(16), H(17)), slot(3, H(16), H(17))),
        // 학교 시간과 겹친다
        program("영어 오전", "영어", slot(0, H(10), H(11))),
      ],
    },
  ]);
  const school = [0, 1, 2, 3, 4].map((d) => slot(d, H(9), H(13, 40)));
  const proposals = proposeTimetables(school, choices, 4);
  assert.equal(proposals.length, 4);
  const key = (p: (typeof proposals)[number]) => p.picks.map((x) => x.program.name).join("+");
  assert.equal(new Set(proposals.map(key)).size, 4, "서로 다른 시안이어야 한다");
  for (const p of proposals) {
    assert.equal(p.overlaps, 0);
    assert.ok(!key(p).includes("영어 오전"));
  }
  const by = Object.fromEntries(proposals.map((p) => [p.label, p]));
  // 기다리는 시간이 적은 안: 학교 바로 뒤에 수영, 이어서 영어 (월수)
  assert.equal(key(by["기다리는 시간이 적은 안"]!), "수영 월수+영어 월수");
  assert.equal(by["기다리는 시간이 적은 안"]!.idle, 40);
  // 일찍 끝나는 안: 16시에 끝난다
  assert.equal(by["일찍 끝나는 안"]!.latest <= H(16), true);
  // 요일에 고르게 나눈 안: 하루에 한 시간씩만
  assert.equal(by["요일에 고르게 나눈 안"]!.busiest, 60);
  // 쉬는 날이 많은 안: 이틀만 간다
  assert.equal(by["쉬는 날이 많은 안"]!.days, 2);
});

test("시안: 겹치지 않게 짤 수 없으면 가장 덜 겹치는 것을 주고 겹친 수를 알린다", () => {
  const choices = timetableChoices([
    { id: "a", title: "가", programs: [program("피아노", "", slot(0, H(15), H(16)))] },
    {
      id: "b",
      title: "나",
      programs: [
        program("태권도1", "태권도", slot(0, H(15, 30), H(16, 30))),
        program("태권도2", "태권도", slot(0, H(15), H(16)), slot(0, H(15, 30), H(16, 30))),
      ],
    },
  ]);
  const proposals = proposeTimetables([], choices);
  assert.equal(proposals.length, 1);
  assert.equal(proposals[0]!.overlaps, 1);
  assert.deepEqual(
    proposals[0]!.picks.map((x) => x.program.name),
    ["피아노", "태권도1"],
  );
  assert.deepEqual(proposeTimetables([], []), []);
});

// ---------------------------------------------------------------------------------------------
// 시간표
// ---------------------------------------------------------------------------------------------

type T = Timetable & { error?: string };

test("시간표: 여러 벌을 만들고, 가족이 함께 보고 고친다", async () => {
  assert.equal((await call("", "GET", "/api/timetables")).status, 401);
  assert.equal((await call(dad, "POST", "/api/timetables", { title: " " })).status, 400);

  const a = await call<T>(dad, "POST", "/api/timetables", { title: "2학기 가안" });
  assert.equal(a.status, 200);
  assert.equal(a.body.ownerName, "아빠");
  assert.deepEqual(a.body.entries, []);
  const id = a.body.id;

  // 엄마가 칸을 넣는다 (가족이 함께 고친다)
  const added = await call<T>(mom, "POST", `/api/timetables/${id}/entries`, {
    entries: [
      { day: 2, start: H(15), end: H(16), title: "축구A" },
      { day: 0, start: H(15), end: H(16), title: " 축구A ", note: "운동장" },
    ],
    source: "reference",
    refId: "ref-1",
  });
  assert.equal(added.status, 200);
  // 요일 순으로 준다
  assert.deepEqual(
    added.body.entries.map((e) => [e.day, e.title, e.note, e.source, e.refId]),
    [
      [0, "축구A", "운동장", "reference", "ref-1"],
      [2, "축구A", "", "reference", "ref-1"],
    ],
  );
  // 한 번에 넣은 칸들은 한 묶음이다
  assert.equal(added.body.entries[0]!.group, added.body.entries[1]!.group);

  const piano = await call<T>(dad, "POST", `/api/timetables/${id}/entries`, {
    entries: [{ day: 0, start: H(15, 30), end: H(16, 30), title: "피아노" }],
  });
  assert.equal(piano.body.entries.length, 3);
  assert.equal(timetableIssues(piano.body.entries).overlaps.length, 1);
  const pianoId = piano.body.entries.find((e) => e.title === "피아노")!.id;

  // 틀린 칸은 받지 않는다
  for (const bad of [
    { day: 0, start: H(16), end: H(16), title: "길이 없음" },
    { day: 0, start: H(17), end: H(16), title: "거꾸로" },
    { day: 7, start: H(15), end: H(16), title: "없는 요일" },
    { day: 0, start: H(15), end: H(25), title: "하루를 넘음" },
    { day: 0, start: 15.5, end: H(16), title: "분이 아님" },
    { day: 0, start: H(15), end: H(16), title: "" },
  ])
    assert.equal(
      (await call(dad, "POST", `/api/timetables/${id}/entries`, { entries: [bad] })).status,
      400,
      bad.title,
    );
  assert.equal(
    (await call(dad, "POST", `/api/timetables/${id}/entries`, { entries: [] })).status,
    400,
  );

  // 칸을 고친다: 겹치지 않게 옮긴다
  const moved = await call<T>(mom, "PUT", `/api/timetables/${id}/entries/${pianoId}`, {
    day: 0,
    start: H(16),
    end: H(17),
    title: "피아노",
    note: "학원",
  });
  assert.equal(moved.status, 200);
  assert.equal(timetableIssues(moved.body.entries).overlaps.length, 0);
  assert.equal(moved.body.entries.find((e) => e.id === pianoId)!.note, "학원");
  assert.equal(
    (
      await call(dad, "PUT", `/api/timetables/${id}/entries/nope`, {
        day: 0,
        start: 1,
        end: 2,
        title: "x",
      })
    ).status,
    404,
  );

  // 다른 판을 만든다: 칸들을 베낀다 (새 id 를 받는다)
  const b = await call<T>(dad, "POST", "/api/timetables", { title: "2학기 나안", copyFrom: id });
  assert.equal(b.body.entries.length, 3);
  assert.ok(b.body.entries.every((e) => !moved.body.entries.some((x) => x.id === e.id)));
  assert.equal(
    (await call(dad, "POST", "/api/timetables", { title: "x", copyFrom: "nope" })).status,
    404,
  );

  // 묶음째 지운다: 축구A 의 두 칸이 함께 없어진다. 베낀 판은 그대로다
  const soccer = moved.body.entries.find((e) => e.title === "축구A")!.id;
  const removed = await call<T>(dad, "DELETE", `/api/timetables/${id}/entries/${soccer}?group=1`);
  assert.deepEqual(
    removed.body.entries.map((e) => e.title),
    ["피아노"],
  );
  assert.equal((await call<T>(mom, "GET", `/api/timetables/${b.body.id}`)).body.entries.length, 3);
  // 칸 하나만 지운다
  const one = await call<T>(mom, "DELETE", `/api/timetables/${id}/entries/${pianoId}`);
  assert.deepEqual(one.body.entries, []);

  const renamed = await call<T>(mom, "PATCH", `/api/timetables/${id}`, { title: "2학기 확정" });
  assert.equal(renamed.body.title, "2학기 확정");
  const list = await call<T[]>(mom, "GET", "/api/timetables");
  assert.deepEqual(list.body.map((x) => x.title).sort(), ["2학기 나안", "2학기 확정"]);

  assert.equal((await call(mom, "DELETE", `/api/timetables/${b.body.id}`)).status, 200);
  assert.equal((await call(dad, "GET", `/api/timetables/${b.body.id}`)).status, 404);
  assert.equal((await call<T[]>(dad, "GET", "/api/timetables")).body.length, 1);
});

test("학교 시간표를 다시 넣으면 앞서 넣은 학교 칸들만 갈아 끼운다. 말로 넣은 칸들은 따로 묶인다", async () => {
  const { body: table } = await call<T>(dad, "POST", "/api/timetables", { title: "학교" });
  const url = `/api/timetables/${table.id}/entries`;
  await call(dad, "POST", url, {
    entries: [{ day: 0, start: H(16), end: H(17), title: "피아노" }],
  });
  await call(dad, "POST", url, {
    entries: [
      { day: 0, start: H(9), end: H(9, 40), title: "국어" },
      { day: 0, start: H(9, 50), end: H(10, 30), title: "수학" },
    ],
    source: "school",
  });
  const again = await call<T>(dad, "POST", url, {
    entries: [{ day: 0, start: H(9), end: H(9, 40), title: "체육" }],
    source: "school",
    replaceSchool: true,
  });
  assert.deepEqual(
    again.body.entries.map((e) => e.title),
    ["체육", "피아노"],
  );
  const voice = await call<T>(dad, "POST", url, {
    entries: [
      { day: 1, start: H(15), end: H(16), title: "수영" },
      { day: 3, start: H(15), end: H(16), title: "미술" },
    ],
    source: "voice",
    separate: true,
  });
  const [swim, art] = voice.body.entries.filter((e) => e.source === "voice");
  assert.notEqual(swim!.group, art!.group);
});

// ---------------------------------------------------------------------------------------------
// 레퍼런스
// ---------------------------------------------------------------------------------------------

type R = TimetableRef & { error?: string };
const upload = (cookie: string, pages = 1) =>
  call<R>(cookie, "POST", "/api/timetable-refs", {
    images: Array.from({ length: pages }, (_, i) =>
      Buffer.concat([jpeg, Buffer.from(`page-${i}`)]).toString("base64"),
    ),
  });

test("레퍼런스: 안내문 사진에서 프로그램 목록을 읽어 두고 다시 쓴다", async () => {
  // AI 가 꺼져 있으면 올리지 못한다
  assert.equal((await upload(dad)).status, 400);

  let seen: FakeReq | null = null;
  setFake(async (req) => {
    seen = req;
    return {
      title: "  스포츠센터 가을 학기  ",
      programs: [
        {
          name: "축구A",
          group: "축구",
          note: "초1~2 · 운동장",
          slots: [
            { day: "wed", start: "16:00", end: "16:50" },
            { day: "mon", start: "16:00", end: "16:50" },
            // 같은 시간을 두 번 줬다
            { day: "Monday", start: "16:00", end: "16:50" },
            // 읽을 수 없는 시간은 버린다
            { day: "mon", start: "오후 4시", end: "17:00" },
            { day: "someday", start: "16:00", end: "17:00" },
            { day: "fri", start: "17:00", end: "16:00" },
          ],
        },
        { name: "농구A", slots: [{ day: "화요일", start: "9:5", end: "10:00" }] },
        { name: "농구B", slots: [{ day: "화", start: "17:00", end: "18:00" }] },
        // 이름이 없는 것은 버리고, 시간을 모르는 것은 시간 없이 둔다
        { name: " ", slots: [] },
        { name: "수영", group: "수영", slots: [] },
      ],
    };
  });
  const created = await upload(dad, 2);
  assert.equal(created.status, 200);
  assert.equal(created.body.status, "preparing");
  assert.equal(created.body.pageCount, 2);
  await idle();

  // 엄마도 본다 (가족이 함께 쓴다)
  const ref = (await call<R>(mom, "GET", `/api/timetable-refs/${created.body.id}`)).body;
  assert.equal(ref.status, "ready");
  assert.equal(ref.title, "스포츠센터 가을 학기");
  assert.equal(ref.ownerName, "아빠");
  assert.deepEqual(ref.programs, [
    {
      name: "축구A",
      group: "축구",
      note: "초1~2 · 운동장",
      slots: [slot(0, H(16), H(16, 50)), slot(2, H(16), H(16, 50))],
    },
    // "9:5" 는 시각이 아니다. 종목이 없으면 이름을 종목으로 쓴다
    { name: "농구A", group: "농구A", note: "", slots: [] },
    { name: "농구B", group: "농구B", note: "", slots: [slot(1, H(17), H(18))] },
    { name: "수영", group: "수영", note: "", slots: [] },
  ]);
  // 사진 두 장을 한 번에 보낸다
  assert.equal(seen!.images?.length, 2);
  assert.match(seen!.prompt, /2장/);

  // 사진을 내준다
  const image = await t.app.inject({
    method: "GET",
    url: `/api/timetable-refs/${ref.id}/images/1`,
    headers: { cookie: mom },
  });
  assert.equal(image.statusCode, 200);
  assert.equal(image.headers["content-type"], "image/jpeg");
  assert.ok(image.rawPayload.subarray(-6).equals(Buffer.from("page-1")));
  assert.equal((await call(mom, "GET", `/api/timetable-refs/${ref.id}/images/2`)).status, 404);
  assert.equal((await call("", "GET", `/api/timetable-refs/${ref.id}/images/0`)).status, 401);

  // 잘못 읽은 것을 바로잡는다
  const patched = await call<R>(mom, "PATCH", `/api/timetable-refs/${ref.id}`, {
    title: "스포츠센터",
    programs: [
      { name: "농구A", group: "농구", slots: [{ day: 1, start: H(16), end: H(17) }] },
      { name: "농구B", group: "농구", slots: [{ day: 1, start: H(17), end: H(18) }] },
    ],
  });
  assert.equal(patched.status, 200);
  assert.equal(patched.body.title, "스포츠센터");
  assert.deepEqual(
    timetableChoices([patched.body]).map((c) => [c.label, c.options.length]),
    [["농구", 2]],
  );
  assert.equal(
    (
      await call(mom, "PATCH", `/api/timetable-refs/${ref.id}`, {
        programs: [{ name: "x", slots: [{ day: 0, start: H(10), end: H(9) }] }],
      })
    ).status,
    400,
  );

  // 다시 읽으면 프로그램 목록을 새로 만든다. 붙여 둔 이름은 그대로 둔다
  const again = await call<R>(dad, "POST", `/api/timetable-refs/${ref.id}/read`);
  assert.equal(again.body.status, "preparing");
  await idle();
  const reread = (await call<R>(dad, "GET", `/api/timetable-refs/${ref.id}`)).body;
  assert.equal(reread.title, "스포츠센터");
  assert.equal(reread.programs.length, 4);

  // 시간표가 없는 사진
  setFake(async () => ({ title: "", programs: [] }));
  const none = await upload(mom);
  await idle();
  const failed = (await call<R>(mom, "GET", `/api/timetable-refs/${none.body.id}`)).body;
  assert.equal(failed.status, "failed");
  assert.match(failed.error, /찾지 못했습니다/);
  // 손으로 프로그램을 적으면 쓸 수 있게 된다
  const fixed = await call<R>(mom, "PATCH", `/api/timetable-refs/${none.body.id}`, {
    title: "손으로 적은 것",
    programs: [{ name: "바둑", slots: [{ day: 5, start: H(10), end: H(11) }] }],
  });
  assert.equal(fixed.body.status, "ready");
  assert.equal(fixed.body.programs[0]!.group, "바둑");

  assert.equal((await call<R[]>(dad, "GET", "/api/timetable-refs")).body.length, 2);
  assert.equal((await call(dad, "DELETE", `/api/timetable-refs/${none.body.id}`)).status, 200);
  assert.equal((await call(mom, "GET", `/api/timetable-refs/${none.body.id}`)).status, 404);
  assert.equal(
    (await call(mom, "GET", `/api/timetable-refs/${none.body.id}/images/0`)).status,
    404,
  );

  // 사진이 아닌 것
  const bad = await call<R>(dad, "POST", "/api/timetable-refs", {
    images: [Buffer.alloc(300, 1).toString("base64")],
  });
  assert.equal(bad.status, 400);
  assert.equal((await upload(dad, 6)).status, 400);
});

test("말로 넣기: 말에서 찾은 칸들을 다듬어 돌려준다 (넣지는 않는다)", async () => {
  let prompt = "";
  setFake(async (req) => {
    prompt = req.prompt;
    return {
      entries: [
        { title: "피아노", day: "thu", start: "15:00", end: "16:00" },
        { title: "피아노", day: "tue", start: "15:00", end: "16:00", note: "음악 학원" },
        { title: "", day: "mon", start: "15:00", end: "16:00" },
        { title: "모름", day: "언젠가", start: "15:00", end: "16:00" },
      ],
    };
  });
  const res = await call<TimetableAssistResult>(mom, "POST", "/api/timetables/assist", {
    text: "화요일 목요일 세 시에 피아노",
  });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.entries, [
    { day: 1, start: H(15), end: H(16), title: "피아노", note: "음악 학원" },
    { day: 3, start: H(15), end: H(16), title: "피아노", note: "" },
  ]);
  assert.match(prompt, /화요일 목요일 세 시에 피아노/);
  assert.equal((await call(mom, "POST", "/api/timetables/assist", { text: "" })).status, 400);
  assert.equal((await call("", "POST", "/api/timetables/assist", { text: "x" })).status, 401);
});

// ---------------------------------------------------------------------------------------------
// 학교 시간표 (NEIS)
// ---------------------------------------------------------------------------------------------

const neisBody = (service: string, rows: Record<string, string>[]) => ({
  [service]: [
    {
      head: [{ list_total_count: rows.length }, { RESULT: { CODE: "INFO-000", MESSAGE: "정상" } }],
    },
    { row: rows },
  ],
});

test("학원 찾기: 교육청과 이름으로 찾아, 문을 연 곳만 과정과 수강료를 모아 내준다", async () => {
  const KEY = "abcdef0123456789abcdef0123456789";
  let asked: string[] = [];
  const row = (o: Record<string, string | number | null>) => ({
    ATPT_OFCDC_SC_CODE: "B10",
    ADMST_ZONE_NM: "강남구",
    ACA_INSTI_SC_NM: "학원",
    REG_STTUS_NM: "개원",
    REALM_SC_NM: "입시.검정 및 보습",
    LE_CRSE_LIST_NM: null,
    LE_CRSE_NM: "보습",
    PSNBY_THCC_CNTNT: " ",
    THCC_OTHBC_YN: "Y",
    FA_RDNMA: "서울특별시 강남구 어느로 1",
    FA_RDNDA: ", 2층",
    FA_TELNO: "02-0000-0000",
    TOFOR_SMTOT: 36,
    ...o,
  });
  setNeis(async (input) => {
    const url = new URL(String(input));
    asked.push(url.pathname.split("/").pop() + "?" + url.searchParams.toString());
    const p = url.searchParams;
    if (p.get("KEY") !== KEY)
      return Response.json({
        RESULT: { CODE: "ERROR-290", MESSAGE: "인증키가 유효하지 않습니다." },
      });
    if (!url.pathname.endsWith("/acaInsTiInfo")) return new Response("{}", { status: 500 });
    if (p.get("ACA_NM") === "없는학원")
      return Response.json({
        RESULT: { CODE: "INFO-200", MESSAGE: "해당하는 데이터가 없습니다." },
      });
    return Response.json({
      acaInsTiInfo: [
        { head: [{ list_total_count: 4 }, { RESULT: { CODE: "INFO-000", MESSAGE: "정상" } }] },
        {
          row: [
            row({
              ACA_ASNUM: "3000000001",
              ACA_NM: "가나수학학원",
              LE_CRSE_LIST_NM: "수학",
              PSNBY_THCC_CNTNT: "수학:540000, 수학:540000, 심화:800000",
              FA_TELNO: "02-555-1234",
            }),
            // 같은 학원의 다른 과정: 한 곳으로 모은다
            row({
              ACA_ASNUM: "3000000001",
              ACA_NM: "가나수학학원",
              LE_CRSE_LIST_NM: "과학",
              PSNBY_THCC_CNTNT: "과학:300000",
              FA_TELNO: "02-555-1234",
            }),
            // 수강료를 공개하지 않은 교습소, 전화번호를 등록하지 않았다
            row({
              ACA_ASNUM: "3000000002",
              ACA_NM: "다라수학교습소",
              ACA_INSTI_SC_NM: "교습소",
              PSNBY_THCC_CNTNT: "수학:100000",
              THCC_OTHBC_YN: "N",
            }),
            // 문을 닫은 곳은 내주지 않는다
            row({ ACA_ASNUM: "3000000003", ACA_NM: "마바수학학원", REG_STTUS_NM: "폐원" }),
          ],
        },
      ],
    });
  });
  await call(dad, "PATCH", "/api/admin/neis", { apiKey: "" });
  const query = (o: Record<string, string>) =>
    "/api/neis/academies?" +
    new URLSearchParams({ office: "B10", zone: "", q: "수학", ...o }).toString();

  // 키가 없으면 찾지 못한다
  const off = await call<{ error: string }>(mom, "GET", query({}));
  assert.equal(off.status, 502);
  assert.match(off.body.error, /인증키/);
  await call(dad, "PATCH", "/api/admin/neis", { apiKey: KEY });

  asked = [];
  const found = await call<NeisAcademy[]>(mom, "GET", query({ zone: "강남구" }));
  assert.equal(found.status, 200);
  assert.match(asked[0]!, /^acaInsTiInfo\?/);
  assert.match(asked[0]!, /ATPT_OFCDC_SC_CODE=B10/);
  assert.match(asked[0]!, new RegExp("ADMST_ZONE_NM=" + encodeURIComponent("강남구")));
  assert.deepEqual(found.body, [
    {
      office: "B10",
      id: "3000000001",
      name: "가나수학학원",
      kind: "학원",
      zone: "강남구",
      realm: "입시.검정 및 보습",
      courses: "수학, 과학",
      address: "서울특별시 강남구 어느로 1, 2층",
      phone: "02-555-1234",
      fees: [
        { name: "수학", fee: 540000 },
        { name: "심화", fee: 800000 },
        { name: "과학", fee: 300000 },
      ],
    },
    {
      office: "B10",
      id: "3000000002",
      name: "다라수학교습소",
      kind: "교습소",
      zone: "강남구",
      realm: "입시.검정 및 보습",
      courses: "보습",
      address: "서울특별시 강남구 어느로 1, 2층",
      phone: "",
      fees: [],
    },
  ]);
  // 구·군을 적지 않으면 그 조건 없이 묻는다
  asked = [];
  await call(mom, "GET", query({}));
  assert.doesNotMatch(asked[0]!, /ADMST_ZONE_NM/);
  assert.deepEqual((await call(mom, "GET", query({ q: "없는학원" }))).body, []);
  const bads: Record<string, string>[] = [
    { office: "Z99" },
    { q: "수" },
    { zone: "<b>" },
    { zone: "가".repeat(21) },
  ];
  for (const bad of bads)
    assert.equal((await call(mom, "GET", query(bad))).status, 400, JSON.stringify(bad));
  // 로그인하지 않으면 쓸 수 없다
  assert.equal((await call("", "GET", query({}))).status, 401);
  await call(dad, "PATCH", "/api/admin/neis", { apiKey: "" });
});

test("학교 시간표: 인증키를 관리자가 넣고, 학교를 찾아 한 주의 시간표를 가져온다", async () => {
  const KEY = "abcdef0123456789abcdef0123456789";
  setNeis(async (input) => {
    const url = new URL(String(input));
    asked.push(url.pathname.split("/").pop() + "?" + url.searchParams.toString());
    const p = url.searchParams;
    if (p.get("KEY") !== KEY)
      return Response.json({
        RESULT: { CODE: "ERROR-290", MESSAGE: "인증키가 유효하지 않습니다." },
      });
    if (url.pathname.endsWith("/schoolInfo"))
      return Response.json(
        p.get("SCHUL_NM") === "없는학교"
          ? { RESULT: { CODE: "INFO-200", MESSAGE: "해당하는 데이터가 없습니다." } }
          : neisBody("schoolInfo", [
              {
                ATPT_OFCDC_SC_CODE: "B10",
                SD_SCHUL_CODE: "7051166",
                SCHUL_NM: "서울초당초등학교",
                SCHUL_KND_SC_NM: "초등학교",
                ORG_RDNMA: "서울특별시 도봉구 해등로32길 11",
              },
            ]),
      );
    if (url.pathname.endsWith("/elsTimetable")) {
      const row = (date: string, period: string, subject: string) => ({
        ALL_TI_YMD: date,
        PERIO: period,
        ITRT_CNTNT: subject,
      });
      return Response.json(
        neisBody("elsTimetable", [
          row("20261117", "2", "수학"),
          row("20261116", "1", "국어"),
          row("20261116", "2", "-영어"),
          // 같은 칸에 과목이 둘
          row("20261120", "5", "음악"),
          row("20261120", "5", "미술"),
          row("20261120", "5", "음악"),
          // 읽을 수 없는 줄
          row("20261116", "0", "조회"),
          row("2026", "1", "국어"),
        ]),
      );
    }
    return new Response("{}", { status: 500 });
  });

  // 키가 없다
  assert.deepEqual((await call(mom, "GET", "/api/neis/status")).body, { enabled: false });
  const off = await call<{ error: string }>(
    mom,
    "GET",
    "/api/neis/schools?q=" + encodeURIComponent("초당"),
  );
  assert.equal(off.status, 502);
  assert.match(off.body.error, /인증키/);

  // 키는 관리자만 넣는다. 내주지는 않는다
  assert.equal((await call(mom, "PATCH", "/api/admin/neis", { apiKey: KEY })).status, 403);
  assert.equal((await call(dad, "PATCH", "/api/admin/neis", { apiKey: "short" })).status, 400);
  const view = await call(dad, "PATCH", "/api/admin/neis", { apiKey: ` ${KEY} ` });
  assert.deepEqual(view.body, { apiKeySet: true });
  assert.deepEqual((await call(dad, "POST", "/api/admin/neis/test")).body, {
    ok: true,
    message: "NEIS 에 연결했습니다",
  });
  assert.deepEqual((await call(mom, "GET", "/api/neis/status")).body, { enabled: true });

  const schools = await call<NeisSchool[]>(
    mom,
    "GET",
    "/api/neis/schools?q=" + encodeURIComponent("초당"),
  );
  assert.deepEqual(schools.body, [
    {
      office: "B10",
      code: "7051166",
      name: "서울초당초등학교",
      kind: "초등학교",
      address: "서울특별시 도봉구 해등로32길 11",
    },
  ]);
  assert.deepEqual(
    (await call(mom, "GET", "/api/neis/schools?q=" + encodeURIComponent("없는학교"))).body,
    [],
  );
  assert.equal((await call(mom, "GET", "/api/neis/schools?q=a")).status, 400);

  // 수요일을 주면 그 주의 월요일~금요일을 묻는다
  asked = [];
  const query = (o: Record<string, string>) =>
    "/api/neis/timetable?" +
    new URLSearchParams({
      office: "B10",
      code: "7051166",
      kind: "초등학교",
      grade: "3",
      classNm: "1",
      date: "2026-11-18",
      ...o,
    }).toString();
  const week = await call<NeisTimetable>(mom, "GET", query({}));
  assert.equal(week.status, 200);
  assert.match(asked[0]!, /^elsTimetable\?/);
  assert.match(asked[0]!, /TI_FROM_YMD=20261116&TI_TO_YMD=20261120/);
  assert.match(asked[0]!, /GRADE=3&CLASS_NM=1/);
  assert.deepEqual(week.body, {
    from: "2026-11-16",
    to: "2026-11-20",
    lessons: [
      { day: 0, period: 1, subject: "국어" },
      { day: 0, period: 2, subject: "영어" },
      { day: 1, period: 2, subject: "수학" },
      { day: 4, period: 5, subject: "음악·미술" },
    ],
  });
  // 일요일은 지난 월요일의 주
  asked = [];
  await call(mom, "GET", query({ date: "2026-11-22" }));
  assert.match(asked[0]!, /TI_FROM_YMD=20261116/);
  // 중학교는 다른 서비스에 묻는다 (흉내 낸 NEIS 는 모르는 서비스에 500)
  asked = [];
  const mid = await call<{ error: string }>(mom, "GET", query({ kind: "중학교" }));
  assert.match(asked[0]!, /^misTimetable\?/);
  assert.equal(mid.status, 502);
  assert.equal((await call(mom, "GET", query({ kind: "유치원" }))).status, 502);
  const bads: Record<string, string>[] = [
    { grade: "x" },
    { date: "20261118" },
    { office: "b 10" },
    { classNm: "" },
  ];
  for (const bad of bads)
    assert.equal((await call(mom, "GET", query(bad))).status, 400, JSON.stringify(bad));
  assert.equal((await call("", "GET", query({}))).status, 401);

  // 키가 틀렸다
  await call(dad, "PATCH", "/api/admin/neis", { apiKey: "0000000000000000" });
  const wrong = await call<{ ok: boolean; message: string }>(dad, "POST", "/api/admin/neis/test");
  assert.equal(wrong.body.ok, false);
  assert.match(wrong.body.message, /맞지 않습니다/);
  // 키를 지운다
  assert.deepEqual((await call(dad, "PATCH", "/api/admin/neis", { apiKey: "" })).body, {
    apiKeySet: false,
  });
});
