/** 자산 목록의 조회 열쇠 */
export const ASSETS_KEY = ["ledger", "assets"] as const;

/** 9억 2,500만원 · 3,000만원 · 1억원 (부동산 금액은 만원 단위로 거래된다) */
export function manwon(amount: number): string {
  const eok = Math.floor(amount / 100_000_000);
  const man = Math.round((amount % 100_000_000) / 10_000);
  if (eok === 0) return `${man.toLocaleString("ko-KR")}만원`;
  return man === 0 ? `${eok.toLocaleString("ko-KR")}억원` : `${eok.toLocaleString("ko-KR")}억 ${man.toLocaleString("ko-KR")}만원`;
}

/** 전용면적(㎡)을 평으로 (1평 = 3.3058㎡) */
export function pyeong(area: number): number {
  return Math.round(area / 3.3058);
}

/** "84.97㎡ (26평)" */
export function areaLabel(area: number): string {
  return `${area}㎡ (${pyeong(area)}평)`;
}
