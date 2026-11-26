import { z } from "zod";

/**
 * 가구 순자산의 전국 분포 (2026-11-26, 사용자가 정함: 순자산을 보일 때 상위 몇 퍼센트이고 위에 몇 가구가 있는지 보인다.
 * 같은 날 더함: 차트로 보이고, 'AI 분석' 단추로 AI 가 통계를 찾아 숫자를 바꾼다. 전체 가구 수 · 위/아래 가구 수 · 상위 % ·
 * 연령대별 상위 % · 연령대별 평균 순자산 · 순자산 중위값을 보인다).
 *
 * 기본값 (KOSIS 국가통계포털에서 2026-11-26 에 옮겼다. 'AI 분석'으로 새 값을 찾으면 서버가 적어 둔 것을 쓴다):
 *  - 분위 경계값 P10 ~ P90 · 평균 · 중위값: 「가계금융복지조사」 2025년, '순자산, 가구소득의 분위별 평균, 점유율 및 경계값' (DT_1HDAAA21)
 *  - 1분위 · 10분위의 평균: 같은 조사의 '순자산 10분위별 가구의 순자산 점유율' (DT_1HDAAD03)
 *  - 연령대별 가구 비율 · 평균 · 중앙값: 같은 조사의 '가구주연령계층별(10세) 자산, 부채, 소득 현황' (DT_1HDAAA06)
 *  - 가구 수: 「인구총조사」 2025년 일반가구 (DT_1JC1515)
 *
 * 계산: 경계값 사이는 곧게 잇는다. 상위 10% 안쪽은 파레토 꼬리로 **추정**한다 (α = 상위 10% 평균 / (평균 − P90),
 * 순자산이 x 보다 많은 비율 = 10% × (P90 / x)^α). 하위 10% 안쪽은 1분위 평균을 P5 로 보고 잇는다 (그 아래는 '하위 5%').
 * **연령대별 상위 %** 는 조사가 연령대마다의 분포를 주지 않아, 전국의 분포를 그 연령대의 중앙값에 맞춰 늘이거나 줄여 **추정**한다
 * (우리 순자산 × 전국 중앙값 / 그 연령대의 중앙값 을 전국 분포에서 찾는다).
 * 비교하는 것은 **가구**다 (구성원 한 사람이 아니라 가족 전체의 순자산). 가구주의 연령대는 가족이 고른다
 */

/** 만원 */
const MAN = 10_000;

/** 가구주의 연령대 (조사의 10세 계층) */
export const NET_WORTH_AGE_KEYS = ["under30", "30s", "40s", "50s", "60plus"] as const;
export type NetWorthAgeKey = (typeof NET_WORTH_AGE_KEYS)[number];

export interface NetWorthAgeGroup {
  key: NetWorthAgeKey;
  /** 전체 가구 가운데 이 연령대의 비율 (%) */
  share: number;
  /** 평균 순자산 (원) */
  mean: number;
  /** 순자산 중앙값 (원) */
  median: number;
}

export interface NetWorthSource {
  title: string;
  url: string;
}

/** 순자산 통계 (금액은 원) */
export interface NetWorthStats {
  /** 가계금융복지조사의 연도 (그해 3월 말 기준의 자산 · 부채) */
  surveyYear: number;
  /** 전국 가구 수 (일반가구) */
  households: number;
  householdsYear: number;
  /** 평균 순자산 */
  mean: number;
  /** 순자산 중위값 (P50) */
  median: number;
  /** P10, P20, … P90 */
  deciles: number[];
  /** 하위 10% 의 평균 (P5 쯤으로 쓴다) */
  bottomDecileMean: number;
  /** 상위 10% 의 평균 (꼬리의 기울기를 구한다) */
  topDecileMean: number;
  ageGroups: NetWorthAgeGroup[];
  sources: NetWorthSource[];
}

const man = (v: number) => v * MAN;

/** 기본값: 2025년 가계금융복지조사 · 2025년 인구총조사 */
export const DEFAULT_NET_WORTH_STATS: NetWorthStats = {
  surveyYear: 2025,
  households: 22_495_096,
  householdsYear: 2025,
  mean: man(47_144),
  median: man(23_860),
  deciles: [1_210, 5_108, 10_296, 16_472, 23_860, 33_050, 46_180, 69_380, 110_020].map(man),
  bottomDecileMean: man(-771),
  topDecileMean: man(217_122),
  ageGroups: [
    { key: "under30", share: 4.0, mean: man(10_796), median: man(5_000) },
    { key: "30s", share: 14.4, mean: man(25_060), median: man(15_585) },
    { key: "40s", share: 18.6, mean: man(48_389), median: man(28_384) },
    { key: "50s", share: 22.3, mean: man(55_161), median: man(31_685) },
    { key: "60plus", share: 40.7, mean: man(53_591), median: man(25_000) },
  ],
  sources: [
    {
      title: "가계금융복지조사: 순자산, 가구소득의 분위별 평균, 점유율 및 경계값",
      url: "https://kosis.kr/statHtml/statHtml.do?orgId=101&tblId=DT_1HDAAA21",
    },
    {
      title: "가계금융복지조사: 순자산 10분위별 가구의 순자산 점유율",
      url: "https://kosis.kr/statHtml/statHtml.do?orgId=101&tblId=DT_1HDAAD03",
    },
    {
      title: "가계금융복지조사: 가구주연령계층별(10세) 자산, 부채, 소득 현황",
      url: "https://kosis.kr/statHtml/statHtml.do?orgId=101&tblId=DT_1HDAAA06",
    },
    {
      title: "인구총조사: 세대구성별 가구 및 가구원(일반가구)",
      url: "https://kosis.kr/statHtml/statHtml.do?orgId=101&tblId=DT_1JC1515",
    },
  ],
};

/** 기본값을 예전 이름으로도 (이전 코드가 쓰던 이름) */
export const NET_WORTH_STATS = DEFAULT_NET_WORTH_STATS;

export interface NetWorthRank {
  /** 상위 몇 % 인가 (0 ~ 100. 작을수록 위) */
  topPercent: number;
  /** 우리보다 순자산이 많은 가구 수 (어림) */
  householdsAbove: number;
  /** 우리보다 순자산이 적은 가구 수 (어림) */
  householdsBelow: number;
  /** 상위 10% 안쪽이라 추정한 값인가 */
  estimated: boolean;
  /** 하위 5% 보다 아래라 그 안의 순위를 모른다 */
  belowRange: boolean;
}

/** 이 순자산(원)이 전국 가구 가운데 어디쯤인가. households 를 주면 그 가구 수로 센다 (연령대) */
export function netWorthRank(netWorth: number, stats: NetWorthStats = DEFAULT_NET_WORTH_STATS, households = stats.households): NetWorthRank {
  const { deciles, bottomDecileMean, topDecileMean } = stats;
  const p90 = deciles[8]!;
  let below: number; // 순자산이 이보다 적은 가구의 비율 (0 ~ 1)
  let estimated = false;
  let belowRange = false;
  if (netWorth >= p90) {
    const alpha = topDecileMean / (topDecileMean - p90);
    below = 1 - 0.1 * Math.pow(p90 / netWorth, alpha);
    estimated = netWorth > p90;
  } else if (netWorth >= deciles[0]!) {
    let i = 0;
    while (netWorth >= deciles[i + 1]!) i++;
    const lo = deciles[i]!;
    const hi = deciles[i + 1]!;
    below = (i + 1) / 10 + ((netWorth - lo) / (hi - lo)) * 0.1;
  } else if (netWorth >= bottomDecileMean) {
    below = 0.05 + ((netWorth - bottomDecileMean) / (deciles[0]! - bottomDecileMean)) * 0.05;
  } else {
    below = 0.05;
    belowRange = true;
  }
  const topShare = Math.min(1, Math.max(0, 1 - below));
  const above = Math.round(topShare * households);
  return {
    topPercent: topShare * 100,
    householdsAbove: above,
    householdsBelow: belowRange ? 0 : Math.max(0, households - above),
    estimated,
    belowRange,
  };
}

/**
 * 가구주 연령대 안에서의 순위 (추정): 전국 분포를 그 연령대의 중앙값에 맞춰 늘이거나 줄인다.
 * 가구 수는 전체 가구 × 그 연령대의 비율
 */
export function netWorthAgeRank(
  netWorth: number,
  age: NetWorthAgeKey,
  stats: NetWorthStats = DEFAULT_NET_WORTH_STATS,
): (NetWorthRank & { group: NetWorthAgeGroup; groupHouseholds: number }) | null {
  const group = stats.ageGroups.find((g) => g.key === age);
  if (!group || !(group.median > 0)) return null;
  const groupHouseholds = Math.round((stats.households * group.share) / 100);
  const scaled = netWorth * (stats.median / group.median);
  return { ...netWorthRank(scaled, stats, groupHouseholds), estimated: true, group, groupHouseholds };
}

// ---- 서버와 주고받는 것 ----

/** AI 분석 (통계를 찾아 숫자를 바꾸는 일)의 상태 */
export interface NetWorthResearchState {
  running: boolean;
  startedAt: string | null;
  finishedAt: string | null;
  /** 마지막 분석이 실패했으면 그 까닭 */
  error: string | null;
}

export interface NetWorthStatsView {
  stats: NetWorthStats;
  /** 어디서 온 숫자인가: bundled (앱에 넣어 둔 기본값) · ai (AI 분석으로 바꾼 값) */
  origin: "bundled" | "ai";
  /** AI 분석으로 바꾼 때와 모델, AI 의 메모 */
  updatedAt: string | null;
  model: string | null;
  note: string | null;
  /** 가족이 고른 가구주의 연령대 (고르지 않았으면 null) */
  headAge: NetWorthAgeKey | null;
  research: NetWorthResearchState;
}

export const netWorthPrefsSchema = z.object({ headAge: z.enum(NET_WORTH_AGE_KEYS).nullable() });
