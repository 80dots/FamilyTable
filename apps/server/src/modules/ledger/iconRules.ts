/**
 * 표의 이름에 어울리는 이모지를 이름에 든 말로 정한다 (AI 없이).
 * AI 가 꺼져 있거나 아직 정하지 못한 표에 쓴다: 저장하지는 않고 읽을 때마다 셈한다 (AI 가 켜지면 AI 가 고른 것으로 바뀐다).
 * 위에서부터 먼저 맞는 것을 쓴다. 맞는 것이 없으면 null (화면은 이름의 첫 글자를 보인다)
 */
const RULES: [RegExp, string][] = [
  [/카드|card/i, "💳"],
  [/통장|계좌|은행|입출금|bank/i, "🏦"],
  [/급여|월급|수입|소득|income/i, "💰"],
  [/저축|적금|예금|비상금/i, "🐷"],
  [/투자|주식|펀드/i, "📈"],
  [/고정|관리비|월세|주거|집|공과금/i, "🏠"],
  [/식비|장보기|마트|식료|먹/i, "🛒"],
  [/외식|배달|카페|커피/i, "🍽️"],
  [/교통|주유|자동차|차량|차/i, "🚗"],
  [/교육|학원|학비|책|도서/i, "📚"],
  [/아이|육아|자녀|아기|용돈/i, "🧒"],
  [/의료|병원|건강|약/i, "🏥"],
  [/보험/i, "🛡️"],
  [/여행|휴가|숙박/i, "✈️"],
  [/통신|휴대폰|인터넷|구독/i, "📱"],
  [/경조|선물|모임|회비/i, "🎁"],
  [/쇼핑|의류|옷|생활용품/i, "🛍️"],
  [/현금|지갑/i, "👛"],
  [/생활비|지출|가계/i, "🧾"],
];

export function ruleIcon(name: string): string | null {
  for (const [re, icon] of RULES) if (re.test(name)) return icon;
  return null;
}

const segmenter = new Intl.Segmenter("ko", { granularity: "grapheme" });

/** 이모지 하나만 받는다: 글의 첫 글자(여러 부호가 붙은 것도 하나로 센다)가 이모지일 때 그것. 아니면 null */
export function oneEmoji(value: string): string | null {
  const first = [...segmenter.segment(value.trim())][0]?.segment ?? "";
  if (!first || first.length > 16 || !/\p{Extended_Pictographic}/u.test(first)) return null;
  return first;
}
