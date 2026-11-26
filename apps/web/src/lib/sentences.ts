/**
 * 글을 문장으로 나눈다. 읽어 줄 때 한 문장씩 소리를 만들어, 지금 어느 문장을 읽는지 알 수 있게 하는 데 쓴다.
 * 문장 끝 부호(. ! ? …) 뒤에 빈칸이 오거나 글이 끝나면 끊고, 줄이 바뀌어도 끊는다.
 * "0.5" 나 "3.14" 의 점에서는 끊지 않는다 (뒤에 빈칸이 없으므로).
 */

const ENDS = ".!?。！？…";
/** 이보다 짧은 조각("1." 같은 번호)은 따로 읽지 않고 다음 문장의 앞에 붙인다 */
const MIN = 4;

export function splitSentences(text: string): string[] {
  const out: string[] = [];
  let buf = "";
  const flush = () => {
    const s = buf.trim();
    if (s.length < MIN) return;
    out.push(s);
    buf = "";
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === "\n") {
      flush();
      buf += " ";
      continue;
    }
    buf += ch;
    if (ENDS.includes(ch)) {
      const next = text[i + 1];
      if (next === undefined || /\s/.test(next)) flush();
    }
  }
  // 끝에 남은 것: 짧으면 앞 문장의 뒤에 붙인다
  const rest = buf.trim();
  if (rest) {
    if (rest.length < MIN && out.length > 0) out[out.length - 1] += ` ${rest}`;
    else out.push(rest);
  }
  return out;
}
