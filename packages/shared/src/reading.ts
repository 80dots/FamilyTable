import { z } from "zod";

/**
 * 책읽기: 읽을 책의 면들을 찍어 두면 서버가 글과 (영어 책이면) 번역, 읽어 주는 소리를 미리 마련해 두고,
 * 소리 내어 읽는 것을 마이크로 듣고 제대로 읽었는지 견준다.
 *
 * 여기에는 주고받는 꼴과, **읽은 소리를 책의 글과 견주는 규칙**이 있다 (화면이 쓰고, 서버 테스트로 확인한다).
 */

/** 한 번에 올리는 면(사진)의 수 */
export const READING_PAGES_MAX = 30;
/** 책 하나에서 받아들이는 문장의 수 */
export const READING_SENTENCES_MAX = 600;

/** 글의 언어. en 이면 번역과 "따라 읽고 번역하기"가 붙는다. other 는 한국어도 영어도 아닌 글 */
export const READING_LANGS = ["ko", "en", "other"] as const;
export type ReadingLang = (typeof READING_LANGS)[number];

/**
 * 준비 상태.
 *  preparing: 글을 읽고 소리를 만드는 중 (끝나면 reading.changed 로 알린다) / ready: 읽을 수 있다 / failed: 글을 하나도 얻지 못했다
 */
export const READING_STATUSES = ["preparing", "ready", "failed"] as const;
export type ReadingStatus = (typeof READING_STATUSES)[number];

/** 읽을 문장 하나 */
export interface ReadingSentence {
  /** 몇 번째 사진의 문장인가 (1부터) */
  page: number;
  /** 책에 적힌 그대로의 글 */
  text: string;
  /** 한국어로 옮긴 것 (영어 책일 때만. 아니면 빈 글자) */
  ko: string;
  /** 읽어 주는 소리를 만들어 두었는가 */
  audio: boolean;
  /** 번역을 읽어 주는 소리를 만들어 두었는가 */
  koAudio: boolean;
}

export interface ReadingSummary {
  id: string;
  /** AI 가 붙인 제목 */
  title: string;
  lang: ReadingLang;
  status: ReadingStatus;
  error: string;
  /** 올린 사진의 수. 사진은 /api/readings/<id>/images/<0부터의 번호> 로 받는다 */
  pageCount: number;
  /** 글을 다 읽은(읽었거나 읽지 못한) 사진의 수 */
  pagesDone: number;
  sentenceCount: number;
  /** 만들어야 할 소리의 수와, 만든 수 (준비하는 동안의 진행을 보여 준다) */
  audioTotal: number;
  audioDone: number;
  createdAt: string;
  updatedAt: string;
}

/** 읽기 모드. free: 일반 읽기 / follow: 따라 읽기 / translate: 따라 읽고 번역하기 */
export const READING_MODES = ["free", "follow", "translate"] as const;
export type ReadingMode = (typeof READING_MODES)[number];

/** 그 모드로 끝까지 읽은 결과 (가장 최근의 것) */
export interface ReadingResult {
  /** 일반 읽기의 점수 (0~100). 따라 읽기는 점수가 없다: null */
  score: number | null;
  /** 마친 시각 */
  at: string;
}

export const readingResultSchema = z.object({ score: z.number().int().min(0).max(100).nullable() });

export interface Reading extends ReadingSummary {
  sentences: ReadingSentence[];
  /** 모드마다: 끝까지 읽었으면 그 결과. 모드를 고르는 곳에 점수나 "완료"로 보인다 */
  results: Partial<Record<ReadingMode, ReadingResult>>;
}

export const createReadingSchema = z.object({
  /** 책의 면들 (base64), 읽을 순서대로 */
  images: z.array(z.string().min(100).max(6_000_000)).min(1).max(READING_PAGES_MAX),
});

/** 받아 적은 말 */
export interface ReadingHeard {
  text: string;
}

// ---------------------------------------------------------------------------------------------
// 읽은 소리를 책의 글과 견주기
// ---------------------------------------------------------------------------------------------

/**
 * 견줄 때의 낱개. 영어는 낱말, 한국어는 글자다 (받아 적은 글은 띄어쓰기가 책과 다르기 일쑤라 띄어쓰기를 보지 않는다).
 * 문장 부호와 대소문자는 보지 않는다.
 */
export function readingTokens(text: string, lang: ReadingLang): string[] {
  const clean = text
    .normalize("NFKC")
    .toLowerCase()
    // 줄임말의 작은따옴표는 없앤다 (don't → dont), 그 밖의 부호는 띄어쓰기로
    .replace(/['’‘`]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
  if (!clean) return [];
  if (lang === "ko") return [...clean.replace(/ /g, "")];
  return clean.split(" ");
}

/** 두 낱개가 같은 것으로 칠 만한가: 영어의 긴 낱말은 한 글자 다른 것까지 봐준다 (받아 적기의 흔한 어긋남: cat/cats) */
function same(a: string, b: string, lang: ReadingLang): boolean {
  if (a === b) return true;
  if (lang === "ko" || Math.min(a.length, b.length) < 4 || Math.abs(a.length - b.length) > 1)
    return false;
  // 편집 거리가 1 이하인가
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  let x = a.length - 1;
  let y = b.length - 1;
  while (x >= i && y >= i && a[x] === b[y]) {
    x--;
    y--;
  }
  return x - i + 1 <= 1 && y - i + 1 <= 1;
}

/** 이만큼 맞으면 그 문장을 제대로 읽은 것으로 본다 (받아 적기가 조금 어긋나는 것을 봐준다) */
export function readingPassRatio(lang: ReadingLang): number {
  return lang === "ko" ? 0.8 : 0.75;
}

/** 책의 낱개들 가운데 들은 말에 (순서대로) 들어 있는 것을 표시한다: 가장 긴 공통 부분열 */
function matchFlags(expected: string[], heard: string[], lang: ReadingLang): boolean[] {
  const n = expected.length;
  const m = heard.length;
  const flags = new Array<boolean>(n).fill(false);
  if (n === 0 || m === 0) return flags;
  const w = m + 1;
  const table = new Uint16Array((n + 1) * w);
  for (let i = 1; i <= n; i++)
    for (let j = 1; j <= m; j++)
      table[i * w + j] = same(expected[i - 1]!, heard[j - 1]!, lang)
        ? table[(i - 1) * w + j - 1]! + 1
        : Math.max(table[(i - 1) * w + j]!, table[i * w + j - 1]!);
  for (let i = n, j = m; i > 0 && j > 0;) {
    if (
      same(expected[i - 1]!, heard[j - 1]!, lang) &&
      table[i * w + j] === table[(i - 1) * w + j - 1]! + 1
    ) {
      flags[i - 1] = true;
      i--;
      j--;
    } else if (table[(i - 1) * w + j]! >= table[i * w + j - 1]!) i--;
    else j--;
  }
  return flags;
}

/** 문장의 낱말 하나와, 그것을 제대로 읽었는지 (틀린 곳을 보여 줄 때 쓴다) */
export interface ReadingWord {
  text: string;
  ok: boolean;
}

/** 낱개마다의 맞음 표시를 책의 낱말(띄어쓰기로 나눈 것)마다의 표시로 바꾼다 */
function wordsOf(text: string, flags: boolean[], lang: ReadingLang): ReadingWord[] {
  let at = 0;
  return text
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => {
      const count = readingTokens(word, lang).length;
      const hit = flags.slice(at, at + count).filter(Boolean).length;
      at += count;
      // 부호뿐인 낱말은 맞은 것으로 본다. 낱말은 그 낱개가 모두 맞아야 맞은 것이다 (한 글자만 달라도 다른 낱말이다)
      return { text: word, ok: hit === count };
    });
}

export interface ReadingCheck {
  /** 제대로 읽었는가 */
  ok: boolean;
  /** 책의 낱개 가운데 맞은 비율 (0~1) */
  ratio: number;
  /** 낱말마다 맞았는지 (틀린 곳을 보여 준다) */
  words: ReadingWord[];
}

/** 문장 하나를 읽은 것(받아 적은 글)을 책의 문장과 견준다 */
export function checkReading(expected: string, heard: string, lang: ReadingLang): ReadingCheck {
  const tokens = readingTokens(expected, lang);
  const flags = matchFlags(tokens, readingTokens(heard, lang), lang);
  const ratio = tokens.length === 0 ? 1 : flags.filter(Boolean).length / tokens.length;
  return { ok: ratio >= readingPassRatio(lang), ratio, words: wordsOf(expected, flags, lang) };
}

/**
 * 문장마다의 상태 (이어서 읽기).
 *  pending: 아직 읽지 않았다 / reading: 읽는 중이다 / ok: 제대로 읽었다 / wrong: 지나갔는데 제대로 읽지 못했다
 */
export type ReadingState = "pending" | "reading" | "ok" | "wrong";

/**
 * 이어서 읽는 것을 따라간다 (일반 읽기). 쉴 때마다 받아 적은 도막을 feed 에 넣으면, 책의 어디를 읽었는지 찾아
 * 문장마다의 상태를 고친다.
 *
 *  - 도막은 "지금 읽는 곳" 가까이에서 가장 잘 맞는 자리에 맞춘다 (조금 앞으로 돌아가 다시 읽거나, 몇 낱말을 건너뛰어도 따라간다)
 *  - 한 번 맞은 낱개는 맞은 것으로 남는다 (틀린 문장을 다시 읽으면 고쳐진다)
 *  - 읽는 곳이 문장의 끝을 지나면 그 문장을 판정한다: 맞은 비율이 기준을 넘으면 ok, 아니면 wrong
 */
export class ReadingTracker {
  private readonly tokens: string[] = [];
  /** 낱개마다: 어느 문장의 것인가 */
  private readonly owner: number[] = [];
  private readonly matched: boolean[] = [];
  /** 문장마다: 낱개의 [처음, 끝) */
  private readonly ranges: [number, number][] = [];
  /** 지금까지 읽은 곳 (낱개의 순번) */
  private pointer = 0;

  constructor(
    private readonly sentences: readonly string[],
    private readonly lang: ReadingLang,
  ) {
    sentences.forEach((text, index) => {
      const start = this.tokens.length;
      for (const token of readingTokens(text, lang)) {
        this.tokens.push(token);
        this.owner.push(index);
        this.matched.push(false);
      }
      this.ranges.push([start, this.tokens.length]);
    });
  }

  /** 받아 적은 도막을 넣는다. 책의 어디에도 맞지 않으면(딴소리) 아무것도 바꾸지 않고 false 를 돌려준다 */
  feed(heardText: string): boolean {
    const heard = readingTokens(heardText, this.lang);
    if (heard.length === 0 || this.tokens.length === 0) return false;
    // 지금 읽는 곳의 조금 앞부터, 이 도막이 닿을 만한 곳까지만 본다
    const back = this.lang === "ko" ? 60 : 25;
    const from = Math.max(0, this.pointer - back);
    const to = Math.min(
      this.tokens.length,
      this.pointer + heard.length * 2 + (this.lang === "ko" ? 40 : 15),
    );
    const n = to - from;
    const m = heard.length;
    if (n <= 0) return false;
    // 부분 맞춤 (Smith–Waterman): 맞으면 +2, 다르거나 건너뛰면 -1
    const w = m + 1;
    const score = new Int16Array((n + 1) * w);
    let best = 0;
    let bestI = 0;
    let bestJ = 0;
    for (let i = 1; i <= n; i++)
      for (let j = 1; j <= m; j++) {
        const hit = same(this.tokens[from + i - 1]!, heard[j - 1]!, this.lang);
        const value = Math.max(
          0,
          score[(i - 1) * w + j - 1]! + (hit ? 2 : -1),
          score[(i - 1) * w + j]! - 1,
          score[i * w + j - 1]! - 1,
        );
        score[i * w + j] = value;
        // 점수가 같으면 지금 읽는 곳에 가까운(앞쪽의) 자리를 고른다
        if (value > best) {
          best = value;
          bestI = i;
          bestJ = j;
        }
      }
    // 들은 말의 3할도 맞지 않으면 책을 읽은 것이 아니다
    if (best < 2 * Math.max(1, Math.ceil(m * 0.3))) return false;
    for (let i = bestI, j = bestJ; i > 0 && j > 0 && score[i * w + j]! > 0;) {
      const hit = same(this.tokens[from + i - 1]!, heard[j - 1]!, this.lang);
      const here = score[i * w + j]!;
      if (here === score[(i - 1) * w + j - 1]! + (hit ? 2 : -1)) {
        if (hit) this.matched[from + i - 1] = true;
        i--;
        j--;
      } else if (here === score[(i - 1) * w + j]! - 1) i--;
      else j--;
    }
    this.pointer = Math.max(this.pointer, from + bestI);
    return true;
  }

  private ratio(index: number): number {
    const [start, end] = this.ranges[index]!;
    if (end === start) return 1;
    let hit = 0;
    for (let i = start; i < end; i++) if (this.matched[i]) hit++;
    return hit / (end - start);
  }

  /** 문장마다의 상태. done 이면(읽기를 마쳤다) 읽지 않았거나 읽다 만 문장도 판정한다 */
  states(done = false): ReadingState[] {
    const pass = readingPassRatio(this.lang);
    return this.ranges.map(([start, end], index) => {
      if (this.ratio(index) >= pass) return "ok";
      if (done || end <= this.pointer) return "wrong";
      return start < this.pointer ? "reading" : "pending";
    });
  }

  /** 문장의 낱말마다 맞았는지 */
  words(index: number): ReadingWord[] {
    const [start, end] = this.ranges[index]!;
    return wordsOf(this.sentences[index]!, this.matched.slice(start, end), this.lang);
  }

  /** 문장 하나를 따로 다시 읽은 결과를 넣는다 (다시 읽기). 맞은 낱개는 맞은 것으로 남는다 */
  retry(index: number, heardText: string): ReadingCheck {
    const [start, end] = this.ranges[index]!;
    const flags = matchFlags(
      this.tokens.slice(start, end),
      readingTokens(heardText, this.lang),
      this.lang,
    );
    flags.forEach((ok, i) => {
      if (ok) this.matched[start + i] = true;
    });
    const ratio = this.ratio(index);
    return { ok: ratio >= readingPassRatio(this.lang), ratio, words: this.words(index) };
  }
}

/** 점수: 문장마다 같은 몫이다. 문장이 열이면 하나에 10점, 셋을 틀리면 70점 */
export function readingScore(states: readonly ReadingState[]): number {
  if (states.length === 0) return 0;
  return Math.round((states.filter((s) => s === "ok").length / states.length) * 100);
}
