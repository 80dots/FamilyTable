import assert from "node:assert/strict";
import { test } from "node:test";
import { NET_WORTH_STATS, netWorthRank } from "@famtable/shared";

/** 가구 순자산의 전국 순위 (2025년 가계금융복지조사의 경계값, 상위 10% 안은 파레토 추정) */
test("순자산 순위: 경계값에서는 그 분위, 사이는 비례, 상위 10% 안은 추정, 하위 5% 아래는 범위 밖", () => {
  const man = 10_000;
  // 중앙값(P50)이면 상위 50%, P90 이면 상위 10%
  assert.equal(netWorthRank(23_860 * man).topPercent.toFixed(1), "50.0");
  assert.equal(netWorthRank(110_020 * man).topPercent.toFixed(1), "10.0");
  assert.equal(netWorthRank(110_020 * man).estimated, false);
  // P50 과 P60 의 가운데면 상위 45%
  assert.equal(netWorthRank(((23_860 + 33_050) / 2) * man).topPercent.toFixed(1), "45.0");
  // 상위 10% 안: 많을수록 줄고, 추정이다
  const rich = netWorthRank(300_000 * man);
  assert.ok(rich.estimated && rich.topPercent < 10 && rich.topPercent > 0.5, String(rich.topPercent));
  assert.ok(netWorthRank(1_000_000 * man).topPercent < rich.topPercent);
  // 위에 있는 가구 수 = 비율 × 전체 가구
  assert.equal(netWorthRank(23_860 * man).householdsAbove, Math.round(NET_WORTH_STATS.households / 2));
  // 하위: 1분위 평균은 하위 5%, 그 아래는 범위 밖
  assert.equal(netWorthRank(-771 * man).topPercent.toFixed(1), "95.0");
  assert.equal(netWorthRank(-50_000 * man).belowRange, true);
  // 값이 커질수록 순위가 올라간다 (어디서도 뒤집히지 않는다)
  let last = 101;
  for (let v = -2_000 * man; v < 2_000_000 * man; v += 7_000 * man) {
    const p = netWorthRank(v).topPercent;
    assert.ok(p <= last + 1e-9, `${v}: ${p} > ${last}`);
    last = p;
  }
});
