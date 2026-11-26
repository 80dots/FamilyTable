/**
 * 읽어 주는 문장과 관련 있는 곳 찾기: 풀이의 한 문장을 읽는 동안, 문제와 답에서 그 문장이 말하는
 * 낱말과 숫자를 찾아 표시하는 데 쓴다. AI 에게 묻지 않고 글자를 견주어 찾는다:
 *  - 숫자는 값이 같을 때. 분수는 통째로 본다 ("6분의 5" = "5/6", "6분의 3" 의 6 은 "6" 과 다르다)
 *  - 한글 낱말은 앞의 두 글자가 같을 때 ("분모는"·"분모가", "더하기"·"더합니다"),
 *    한 글자 낱말은 조사를 뗀 것이 같을 때 ("합을"·"합은")
 *  - 영어 낱말은 같거나 앞의 네 글자가 같을 때 ("play"·"played")
 * 어디에나 나오는 말("입니다", "다음", "구하시오" …)은 견주지 않는다.
 */

type Token =
  | { start: number; end: number; kind: "num"; key: string }
  | { start: number; end: number; kind: "han" | "lat"; word: string };

/** 숫자·영어 뒤에 바로 붙은 한글(조사, 단위)은 함께 읽고 버린다: "3을", "x는", "6분의 5입니다" */
const TOKEN =
  /(?<frac>(?<den>\d+(?:\.\d+)?)\s*분의\s*(?<num>\d+(?:\.\d+)?))[가-힣]*|(?<sfrac>(?<snum>\d+)\s*\/\s*(?<sden>\d+))[가-힣]*|(?<n>\d+(?:,\d{3})*(?:\.\d+)?)[가-힣]*|(?<c>[①-⑳])|(?<lat>[A-Za-z]+)[가-힣]*|(?<han>[가-힣]+)/g;

/** 조사와 "입니다" 따위 (긴 것부터). 혼자 떨어져 있으면 낱말로 보지 않고, 한 글자 낱말에서는 떼고 견준다 */
const JOSA = [
  "으로부터",
  "에서는",
  "으로는",
  "이라고",
  "입니다",
  "이에요",
  "에서",
  "에게",
  "으로",
  "이고",
  "이며",
  "이니",
  "이라",
  "이다",
  "예요",
  "부터",
  "까지",
  "보다",
  "처럼",
  "마다",
  "은",
  "는",
  "이",
  "가",
  "을",
  "를",
  "의",
  "에",
  "도",
  "만",
  "과",
  "와",
  "로",
];

/** 이 두 글자로 시작하는 낱말은 견주지 않는다: 어느 글에나 나오는 말, 문제의 지시말 */
const STOP2 = new Set(
  (
    "입니 습니 합니 됩니 있습 없습 있어 없어 있는 없는 아니 아닙 그리 그러 그래 그런 그렇 이런 이렇 저런 어떻 어떤 어느 " +
    "따라 때문 이것 그것 저것 여기 거기 이때 그때 이제 먼저 다음 이번 우리 무엇 모두 모든 대한 대해 위해 위한 경우 " +
    "하지 하면 해서 하고 하는 하여 한다 했습 해요 해야 되어 되고 되는 것입 것이 것은 것을 " +
    "구하 고르 쓰시 쓰세 알맞 계산 문제 정답 풀이 다시 바로 또는 또한 정말 아주 조금 그냥 왜냐 그대"
  ).split(" "),
);

/** 한 글자 낱말 가운데 견주지 않는 것 */
const STOP1 = new Set(
  "것 등 중 및 한 번 줄 안 못 잘 꼭 좀 곧 즉 들 약 총 몇 첫 명 더 덜 또".split(" "),
);

const STOP_LATIN = new Set(
  (
    "the an is are was were be been am to of in on at and or it its this that these those for with without as by from " +
    "he she they we you do does did not have has had will would can could what which who when where why how there here " +
    "then than so but if because"
  ).split(" "),
);

/** 받침으로 붙을 수 있는 활용 어미: ㄴ ㄹ ㅁ ㅂ ㅆ ("더하" → "더한", "더할", "더함", "더합니다", "더했") */
const ENDING_FINALS = new Set([4, 8, 16, 17, 20]);

function tokens(text: string): Token[] {
  const out: Token[] = [];
  for (const m of text.matchAll(TOKEN)) {
    const g = m.groups!;
    const start = m.index;
    if (g.frac)
      out.push({
        start,
        end: start + g.frac.length,
        kind: "num",
        key: `${Number(g.num)}/${Number(g.den)}`,
      });
    else if (g.sfrac)
      out.push({
        start,
        end: start + g.sfrac.length,
        kind: "num",
        key: `${Number(g.snum)}/${Number(g.sden)}`,
      });
    else if (g.n)
      out.push({
        start,
        end: start + g.n.length,
        kind: "num",
        key: String(Number(g.n.replace(/,/g, ""))),
      });
    else if (g.c)
      out.push({ start, end: start + 1, kind: "num", key: String(g.c.charCodeAt(0) - 0x245f) });
    else if (g.lat) out.push({ start, end: start + g.lat.length, kind: "lat", word: g.lat });
    else if (g.han && !JOSA.includes(g.han))
      out.push({ start, end: start + g.han.length, kind: "han", word: g.han });
  }
  return out;
}

/** 한글 한 글자를 [첫소리, 가운뎃소리, 받침(없으면 0)] 으로 */
function jamo(ch: string): [number, number, number] {
  const c = ch.charCodeAt(0) - 0xac00;
  return [Math.floor(c / 588), Math.floor((c % 588) / 28), c % 28];
}

function stem(word: string): string {
  for (const j of JOSA)
    if (word.length > j.length && word.endsWith(j)) return word.slice(0, -j.length);
  return word;
}

function sameHangul(a: string, b: string): boolean {
  if (a[0] !== b[0]) return false;
  if (STOP2.has(a.slice(0, 2)) || STOP2.has(b.slice(0, 2))) return false;
  // 두 글자가 같다. 둘째 글자는 활용으로 받침만 붙은 것까지 같다고 본다 ("더하기"·"더합니다")
  if (a.length >= 2 && b.length >= 2) {
    const [ai, am, af] = jamo(a[1]!);
    const [bi, bm, bf] = jamo(b[1]!);
    if (ai === bi && am === bm) {
      if (af === bf) return true;
      if ((af === 0 && ENDING_FINALS.has(bf)) || (bf === 0 && ENDING_FINALS.has(af))) return true;
    }
  }
  // 한 글자 낱말: 조사를 떼면 같다 ("합을"·"합은"). 받침 없는 한 글자("수", "이")는 너무 흔해 견주지 않는다
  const sa = stem(a);
  return sa.length === 1 && sa === stem(b) && jamo(sa)[2] !== 0 && !STOP1.has(sa);
}

function sameLatin(a: string, b: string): boolean {
  // 한 글자는 문자(x, y, A)다: 대소문자까지 같아야 한다. 영어의 a, I 는 뺀다
  if (a.length === 1 || b.length === 1) return a === b && a !== "a" && a !== "A" && a !== "I";
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  if (STOP_LATIN.has(x) || STOP_LATIN.has(y)) return false;
  return x === y || (x.length >= 4 && y.length >= 4 && x.slice(0, 4) === y.slice(0, 4));
}

function same(a: Token, b: Token): boolean {
  if (a.kind === "num" || b.kind === "num")
    return a.kind === "num" && b.kind === "num" && a.key === b.key;
  if (a.kind !== b.kind) return false;
  return a.kind === "han" ? sameHangul(a.word, b.word) : sameLatin(a.word, b.word);
}

/**
 * target(문제나 답) 가운데, spoken(지금 읽는 문장)이 말하는 곳들을 [시작, 끝) 으로 돌려준다.
 * 빈칸만 사이에 두고 이어진 곳은 하나로 잇는다
 */
export function relatedRanges(target: string, spoken: string): [number, number][] {
  const said = tokens(spoken);
  if (said.length === 0) return [];
  const out: [number, number][] = [];
  for (const t of tokens(target)) {
    if (!said.some((s) => same(t, s))) continue;
    const last = out[out.length - 1];
    if (last && target.slice(last[1], t.start).trim() === "") last[1] = t.end;
    else out.push([t.start, t.end]);
  }
  return out;
}
