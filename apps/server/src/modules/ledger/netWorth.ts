import * as z from "zod/v4";
import {
  DEFAULT_NET_WORTH_STATS,
  NET_WORTH_AGE_KEYS,
  type NetWorthAgeKey,
  type NetWorthStats,
  type NetWorthStatsView,
} from "@famtable/shared";
import { aiJson, AiError, describeAiError } from "../../core/ai/index.js";
import { publish } from "../../core/events.js";
import { getSettings } from "../../core/settings.js";
import { one, run } from "../../db/index.js";
import { LedgerError } from "./service.js";

/**
 * 순자산 통계와 'AI 분석' (2026-11-26, 사용자가 정함: 순자산 상위 % 통계를 차트로 보이고, 'AI 분석' 단추를 누르면
 * AI 가 필요한 통계자료를 리서치하여 데이터를 업데이트한다).
 *
 * 숫자는 net_worth_stats 의 한 줄에 둔다 (없으면 앱에 넣어 둔 기본값: shared 의 netWorthStats.ts).
 * 'AI 분석'은 AI(설정 → AI 의 NAS Claude Code 또는 Claude API)에게 **웹 검색 · 가져오기를 켜고** 통계청(국가데이터처) KOSIS 의
 * 가계금융복지조사 · 인구총조사의 최신 값을 찾게 한다. 몇 분 걸리므로 뒤에서 돌리고, 화면은 상태를 보며 기다린다.
 * AI 가 가져온 값은 앞뒤가 맞는지(분위 경계값이 커지는 순서인지, 중위값이 P50 쯤인지, 가구 수가 그럴듯한지 따위) 확인하고
 * 맞지 않으면 쓰지 않는다 (전의 값을 둔다). 가구주의 연령대도 여기에 둔다 (가족이 함께 쓴다)
 */

const MAN = 10_000;
const RESEARCH_TIMEOUT_MS = 15 * 60 * 1000;

interface Row {
  data: string | null;
  origin: string;
  updated_at: string | null;
  model: string | null;
  note: string | null;
  head_age: string | null;
  research_started_at: string | null;
  research_finished_at: string | null;
  research_error: string | null;
}

function row(): Row | undefined {
  return one<Row>(
    `SELECT data, origin, updated_at, model, note, head_age, research_started_at, research_finished_at, research_error
       FROM net_worth_stats WHERE id = 1`,
  );
}

function ensureRow() {
  run("INSERT OR IGNORE INTO net_worth_stats(id, origin) VALUES (1, 'bundled')");
}

function parseStats(text: string | null): NetWorthStats | null {
  if (!text) return null;
  try {
    return JSON.parse(text) as NetWorthStats;
  } catch {
    return null;
  }
}

/** 지금 뒤에서 돌고 있는 분석 */
let running: Promise<void> | null = null;

export function netWorthView(): NetWorthStatsView {
  const r = row();
  // AI 가 찾은 값은 한 번만 읽는다 (읽지 못하면 앱의 기본값)
  const fromAi = r?.origin === "ai" ? parseStats(r.data) : null;
  const headAge = NET_WORTH_AGE_KEYS.find((k) => k === r?.head_age) ?? null;
  return {
    stats: fromAi || DEFAULT_NET_WORTH_STATS,
    origin: fromAi ? "ai" : "bundled",
    updatedAt: r?.origin === "ai" ? r.updated_at : null,
    model: r?.origin === "ai" ? r.model : null,
    note: r?.origin === "ai" ? r.note : null,
    headAge,
    research: {
      running: running !== null,
      startedAt: r?.research_started_at ?? null,
      finishedAt: r?.research_finished_at ?? null,
      error: r?.research_error ?? null,
    },
  };
}

export function setHeadAge(age: NetWorthAgeKey | null): NetWorthStatsView {
  ensureRow();
  run("UPDATE net_worth_stats SET head_age = ? WHERE id = 1", age);
  publish({ type: "ledger.changed", yearMonth: "" });
  return netWorthView();
}

// ---------------------------------------------------------------------------------------------
// AI 분석
// ---------------------------------------------------------------------------------------------

/** AI 가 돌려주는 모양 (금액은 **만원**: 통계표의 단위 그대로) */
const researchSchema = z.object({
  surveyYear: z.number().int().min(2017).max(2100),
  households: z.number().int().min(1_000_000).max(100_000_000),
  householdsYear: z.number().int().min(2015).max(2100),
  mean: z.number(),
  median: z.number(),
  deciles: z.array(z.number()).length(9),
  bottomDecileMean: z.number(),
  topDecileMean: z.number(),
  ageGroups: z
    .array(
      z.object({
        key: z.enum(NET_WORTH_AGE_KEYS),
        share: z.number().min(0).max(100),
        mean: z.number(),
        median: z.number(),
      }),
    )
    .length(5),
  sources: z.array(z.object({ title: z.string().max(200), url: z.string().max(500) })).max(20),
  note: z.string().max(1000),
});
type Research = z.infer<typeof researchSchema>;

const SYSTEM = `당신은 대한민국 가계 자산 통계를 찾아 정리하는 리서처입니다. 웹 검색과 웹 페이지 가져오기를 써서 국가데이터처(옛 통계청)의 공식 통계에서 숫자를 찾습니다.
찾을 것 (모두 가장 최근에 공표된 해의 값, 금액은 만원 단위의 숫자):
1) 가계금융복지조사의 가구 순자산: 평균, 중위값(P50), 분위 경계값 P10 ~ P90 (KOSIS 'tblId=DT_1HDAAA21' 순자산, 가구소득의 분위별 평균, 점유율 및 경계값)
2) 같은 조사의 순자산 10분위별 평균 가운데 1분위(하위 10%)와 10분위(상위 10%)의 평균 순자산 (KOSIS 'tblId=DT_1HDAAD03')
3) 같은 조사의 가구주 연령계층별(10세) 가구분포(%) · 순자산 평균 · 순자산 중앙값: 29세 이하(under30), 30~39세(30s), 40~49세(40s), 50~59세(50s), 60세 이상(60plus) (KOSIS 'tblId=DT_1HDAAA06', 전가구 평균과 보유가구 중앙값)
4) 인구총조사의 전국 일반가구 수 (가장 최근 해, KOSIS 'tblId=DT_1JC1515')
규칙:
- 공식 출처(kosis.kr, mods.go.kr, kostat.go.kr, 보도자료)의 숫자만 씁니다. 찾은 페이지를 sources 에 제목과 주소로 적습니다.
- 확인하지 못한 값은 지어내지 말고, 질문에 함께 준 지금 값을 그대로 돌려주고 note 에 무엇을 확인하지 못했는지 적습니다.
- 답은 설명 없이 JSON 하나만: {"surveyYear":숫자,"households":숫자,"householdsYear":숫자,"mean":만원,"median":만원,"deciles":[P10,…,P90 만원 9개],"bottomDecileMean":만원,"topDecileMean":만원,"ageGroups":[{"key":"under30","share":%,"mean":만원,"median":만원}, … 다섯],"sources":[{"title":"…","url":"…"}],"note":"한국어로 짧게: 어느 해의 무엇을 찾았는지, 확인하지 못한 것"}`;

function promptFor(current: NetWorthStats): string {
  const m = (v: number) => Math.round(v / MAN);
  return `오늘은 ${new Date().toISOString().slice(0, 10)} 입니다. 지금 앱에 있는 값 (만원):
${JSON.stringify(
  {
    surveyYear: current.surveyYear,
    households: current.households,
    householdsYear: current.householdsYear,
    mean: m(current.mean),
    median: m(current.median),
    deciles: current.deciles.map(m),
    bottomDecileMean: m(current.bottomDecileMean),
    topDecileMean: m(current.topDecileMean),
    ageGroups: current.ageGroups.map((g) => ({ key: g.key, share: g.share, mean: m(g.mean), median: m(g.median) })),
  },
  null,
  0,
)}
이보다 새로 공표된 값이 있는지 찾아 모두 확인하고, 위의 JSON 모양으로 돌려주세요.`;
}

/** AI 가 찾은 값을 원으로 바꾸고, 앞뒤가 맞는지 본다. 맞지 않으면 까닭을 던진다 */
export function checkResearch(r: Research): NetWorthStats {
  const won = (v: number) => Math.round(v * MAN);
  const problems: string[] = [];
  for (let i = 1; i < 9; i++) if (!(r.deciles[i]! > r.deciles[i - 1]!)) problems.push("분위 경계값이 커지는 순서가 아닙니다");
  if (!(r.median >= r.deciles[3]! && r.median <= r.deciles[5]!)) problems.push("중위값이 P40 ~ P60 밖입니다");
  if (!(r.topDecileMean > r.deciles[8]!)) problems.push("상위 10% 평균이 P90 보다 작습니다");
  if (!(r.bottomDecileMean < r.deciles[0]!)) problems.push("하위 10% 평균이 P10 보다 큽니다");
  if (!(r.mean > r.median)) problems.push("평균이 중위값보다 작습니다");
  if (!(r.households >= 15_000_000 && r.households <= 35_000_000)) problems.push("가구 수가 그럴듯하지 않습니다");
  if (new Set(r.ageGroups.map((g) => g.key)).size !== 5) problems.push("연령대가 다섯이 아닙니다");
  const share = r.ageGroups.reduce((a, g) => a + g.share, 0);
  if (Math.abs(share - 100) > 1.5) problems.push("연령대의 가구 비율을 더하면 100% 가 아닙니다");
  if (r.ageGroups.some((g) => !(g.median > 0 && g.mean > 0))) problems.push("연령대의 평균 · 중앙값이 0 이하입니다");
  // 만원이 아니라 원이나 억으로 적었을 때를 잡는다
  if (!(r.median > 1_000 && r.median < 1_000_000)) problems.push("중위값의 단위가 만원이 아닌 것 같습니다");
  if (problems.length) throw new AiError(`AI 가 찾은 값이 맞지 않아 쓰지 않았습니다: ${[...new Set(problems)].join(", ")}`);
  return {
    surveyYear: r.surveyYear,
    households: r.households,
    householdsYear: r.householdsYear,
    mean: won(r.mean),
    median: won(r.median),
    deciles: r.deciles.map(won),
    bottomDecileMean: won(r.bottomDecileMean),
    topDecileMean: won(r.topDecileMean),
    ageGroups: NET_WORTH_AGE_KEYS.map((key) => {
      const g = r.ageGroups.find((x) => x.key === key)!;
      return { key, share: g.share, mean: won(g.mean), median: won(g.median) };
    }),
    sources: r.sources.filter((s) => /^https?:\/\//.test(s.url)),
  };
}

/** 'AI 분석'을 뒤에서 시작한다 (이미 돌고 있으면 409) */
export function startResearch(): NetWorthStatsView {
  if (running) throw new LedgerError(409, "AI 분석이 이미 돌고 있습니다");
  ensureRow();
  run(
    "UPDATE net_worth_stats SET research_started_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), research_error = NULL WHERE id = 1",
  );
  const current = netWorthView().stats;
  running = (async () => {
    try {
      const answer = await aiJson({
        kind: "ledger.netWorthResearch",
        system: SYSTEM,
        prompt: promptFor(current),
        schema: researchSchema,
        web: true,
        effort: "medium",
        timeoutMs: RESEARCH_TIMEOUT_MS,
      });
      const stats = checkResearch(answer);
      run(
        `UPDATE net_worth_stats SET data = ?, origin = 'ai', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), model = ?, note = ?,
           research_finished_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), research_error = NULL WHERE id = 1`,
        JSON.stringify(stats),
        `${getSettings().aiProvider === "nas" ? "NAS Claude Code" : "Claude API"} · ${getSettings().aiModel}`,
        answer.note.slice(0, 1000),
      );
    } catch (err) {
      run(
        "UPDATE net_worth_stats SET research_finished_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), research_error = ? WHERE id = 1",
        describeAiError(err).slice(0, 400),
      );
    } finally {
      running = null;
      publish({ type: "ledger.changed", yearMonth: "" });
    }
  })();
  return netWorthView();
}

/** 테스트: 뒤에서 도는 분석이 끝나기를 기다린다 */
export async function settleResearchForTests() {
  while (running) await running;
}

/** 기본값으로 되돌린다 (AI 분석으로 바꾼 값을 버린다) */
export function resetNetWorthStats(): NetWorthStatsView {
  ensureRow();
  run("UPDATE net_worth_stats SET data = NULL, origin = 'bundled', updated_at = NULL, model = NULL, note = NULL WHERE id = 1");
  publish({ type: "ledger.changed", yearMonth: "" });
  return netWorthView();
}
