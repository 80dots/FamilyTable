import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { DEFAULT_NET_WORTH_STATS, netWorthAgeRank, type NetWorthStatsView } from "@famtable/shared";
import { startTestApp, type TestApp } from "../../testing.js";

/**
 * 순자산 통계와 'AI 분석': 가구주 연령대를 고르고, AI(흉내 낸 것)가 찾은 통계로 숫자를 바꾸고, 앞뒤가 맞지 않으면 쓰지 않는다
 */

let t: TestApp;
let dad = "";
let mom = "";
const call: TestApp["call"] = (...args) => t.call(...args);
let answer: unknown = null;
let release: (() => void) | null = null;
const asked: { web?: boolean; prompt: string }[] = [];

/** 2026년 조사라고 치는 답 (만원) */
const good = {
  surveyYear: 2026,
  households: 22_700_000,
  householdsYear: 2026,
  mean: 49_000,
  median: 24_500,
  deciles: [1_300, 5_300, 10_600, 17_000, 24_500, 34_000, 47_500, 71_000, 113_000],
  bottomDecileMean: -800,
  topDecileMean: 222_000,
  ageGroups: [
    { key: "under30", share: 4.1, mean: 11_000, median: 5_100 },
    { key: "30s", share: 14.2, mean: 25_500, median: 16_000 },
    { key: "40s", share: 18.4, mean: 49_500, median: 29_000 },
    { key: "50s", share: 22.0, mean: 56_000, median: 32_000 },
    { key: "60plus", share: 41.3, mean: 55_000, median: 25_500 },
  ],
  sources: [{ title: "KOSIS 가계금융복지조사", url: "https://kosis.kr/statHtml/statHtml.do?orgId=101&tblId=DT_1HDAAA21" }],
  note: "2026년 가계금융복지조사 값을 찾았습니다",
};

before(async () => {
  t = await startTestApp();
  ({ dad, mom } = await t.signUpFamily());
  const { setAiFakeForTests } = await import("../../core/ai/index.js");
  setAiFakeForTests(async (req) => {
    asked.push(req as { web?: boolean; prompt: string });
    if (release === null) await new Promise<void>((r) => (release = r));
    return answer;
  });
});

after(() => t.close());

const view = async (who = dad) => (await call<NetWorthStatsView>(who, "GET", "/api/ledger/net-worth")).body;
const settle = async () => (await import("./netWorth.js")).settleResearchForTests();

test("순자산 통계: 처음에는 앱의 기본값, 가구주 연령대는 가족이 함께 고른다", async () => {
  const v = await view();
  assert.deepEqual([v.origin, v.headAge, v.research.running, v.stats.surveyYear], ["bundled", null, false, 2025]);
  assert.equal(v.stats.median, 23_860 * 10_000);
  // 자산(순자산 통계째)은 관리자만 (2026-11-26, 사용자가 정함)
  assert.equal((await call(mom, "GET", "/api/ledger/net-worth")).status, 403);
  assert.equal((await call(mom, "PATCH", "/api/ledger/net-worth", { headAge: "40s" })).status, 403);
  assert.equal((await call(dad, "PATCH", "/api/ledger/net-worth", { headAge: "teen" })).status, 400);
  const set = await call<NetWorthStatsView>(dad, "PATCH", "/api/ledger/net-worth", { headAge: "40s" });
  assert.equal(set.body.headAge, "40s");
  assert.equal((await view(dad)).headAge, "40s");
});

test("연령대별 상위 %: 그 연령대의 중앙값이면 상위 50% 쯤, 가구 수는 전체 × 그 연령대의 비율 (추정)", () => {
  const r = netWorthAgeRank(28_384 * 10_000, "40s", DEFAULT_NET_WORTH_STATS)!;
  assert.equal(r.topPercent.toFixed(1), "50.0");
  assert.equal(r.groupHouseholds, Math.round((22_495_096 * 18.6) / 100));
  assert.equal(r.estimated, true);
  // 같은 돈이면 젊은 연령대에서 더 위다
  assert.ok(netWorthAgeRank(3e8, "30s")!.topPercent < netWorthAgeRank(3e8, "50s")!.topPercent);
});

test("AI 분석: 웹을 켜고 묻고, 찾은 값을 원으로 바꿔 쓴다. 도는 동안에는 다시 시작할 수 없다", async () => {
  answer = good;
  release = null;
  assert.equal((await call(mom, "POST", "/api/ledger/net-worth/research")).status, 403, "구성원은 쓰지 못한다");
  const started = await call<NetWorthStatsView>(dad, "POST", "/api/ledger/net-worth/research");
  assert.equal(started.status, 200, JSON.stringify(started.body));
  assert.equal(started.body.research.running, true);
  assert.equal((await call(dad, "POST", "/api/ledger/net-worth/research")).status, 409);
  while (!release) await new Promise((r) => setTimeout(r, 5));
  (release as () => void)();
  await settle();
  const v = await view();
  assert.equal(asked.at(-1)!.web, true, "웹 검색 · 가져오기를 켜고 묻는다");
  assert.match(asked.at(-1)!.prompt, /23860/, "지금 값(만원)을 함께 준다");
  assert.deepEqual([v.origin, v.stats.surveyYear, v.stats.households, v.stats.median], ["ai", 2026, 22_700_000, 245_000_000]);
  assert.equal(v.stats.ageGroups.find((g) => g.key === "40s")!.mean, 495_000_000);
  assert.equal(v.note, "2026년 가계금융복지조사 값을 찾았습니다");
  assert.deepEqual([v.research.running, v.research.error], [false, null]);
  assert.equal(v.headAge, "40s", "연령대는 그대로");
});

test("AI 분석: 앞뒤가 맞지 않는 값은 쓰지 않고 까닭을 남긴다. 관리자는 기본값으로 되돌린다", async () => {
  answer = { ...good, surveyYear: 2027, deciles: [...good.deciles].reverse() };
  release = () => {};
  await call(dad, "POST", "/api/ledger/net-worth/research");
  await settle();
  const v = await view();
  assert.equal(v.stats.surveyYear, 2026, "전의 값을 둔다");
  assert.match(v.research.error!, /AI 가 찾은 값이 맞지 않아 쓰지 않았습니다: 분위 경계값이 커지는 순서가 아닙니다/);

  // 원으로 적어 보낸 값(단위 틀림)도 받지 않는다
  answer = { ...good, mean: good.mean * 10_000, median: good.median * 10_000, deciles: good.deciles.map((d) => d * 10_000), topDecileMean: good.topDecileMean * 10_000, bottomDecileMean: good.bottomDecileMean * 10_000 };
  await call(dad, "POST", "/api/ledger/net-worth/research");
  await settle();
  assert.match((await view()).research.error!, /단위/);

  assert.equal((await call(mom, "POST", "/api/ledger/net-worth/reset")).status, 403);
  const reset = await call<NetWorthStatsView>(dad, "POST", "/api/ledger/net-worth/reset");
  assert.deepEqual([reset.body.origin, reset.body.stats.surveyYear], ["bundled", 2025]);
});
