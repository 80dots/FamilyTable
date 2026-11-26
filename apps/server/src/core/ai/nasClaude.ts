import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { AiModel } from "@famtable/shared";
import { config } from "../../config.js";
import { claudeCliPath } from "../../system.js";
import { getSettings } from "../settings.js";

/**
 * NAS 의 Claude Code: 패키지에 든 Claude Code(claude -p)를 이 서버가 직접 실행해 AI 작업을 처리한다.
 * Claude 구독 계정의 토큰(claude setup-token)으로 실행하므로 API 요금이 들지 않는다.
 * (MyTube 의 services/localClaude.ts 에서 가져와 줄였다. 그쪽이 DS1513+ 에서 확인한 실행 인자를 그대로 쓴다)
 *
 * 이 파일의 얼개:
 *  1. 실행 환경 (childEnv)                 — 어떤 환경 변수와 폴더로 띄우는가
 *  2. 프로세스 하나 (launch, finish)       — 띄우고, 질문을 넣고, 답을 받는다
 *  3. 미리 띄워 두기 (prewarm, takeWarm)   — 이 NAS 는 띄우는 데만 몇 초가 걸려, 다음 질문에 쓸 것을 미리 띄운다
 *  4. 바깥에 내주는 것 (nasClaudeRequest, nasClaudeWarm)
 */

/** Claude Code 로 처리하지 못했다 (토큰 없음, 실행 실패, Claude 쪽 오류). message 는 그대로 사용자에게 보여 준다 */
export class ClaudeRunError extends Error {}

/** 모델 이름표가 가리킬 모델. 패키지의 Claude Code 는 예전 판이라 이름표가 그때의 모델을 가리키므로 지금 모델로 바꿔 준다 */
export const MODEL_IDS: Record<AiModel, string> = {
  opus: "claude-opus-5-5",
  sonnet: "claude-sonnet-5-5",
  haiku: "claude-haiku-5-5",
};

/** Claude 한 번 실행의 최대 시간 */
const RUN_TIMEOUT_MS = 3 * 60_000;
/** 답을 다 받은 뒤 프로세스가 스스로 끝나기를 기다려 주는 시간. 지나면 강제로 끈다 */
const EXIT_GRACE_MS = 10_000;
/** 동시에 실행하는 수. NAS 의 CPU 가 느리고 메모리를 다른 패키지와 나눠 쓴다 */
const CONCURRENCY = 2;
const TIMED_OUT = "시간 초과";
/** 오류 출력은 끝부분만 남긴다 (실패 이유는 마지막 줄에 있다) */
const ERR_TAIL = 4000;

// ---------------------------------------------------------------------------------------------
// 1. 실행 환경
// ---------------------------------------------------------------------------------------------

/** 실행마다 달라지지 않는 환경 변수와 작업 폴더. 처음 한 번만 만든다 */
let baseEnv: { env: NodeJS.ProcessEnv; cwd: string } | null = null;

function childEnv(): { env: NodeJS.ProcessEnv; cwd: string } {
  if (!baseEnv) {
    const env: NodeJS.ProcessEnv = {};
    // API 키로 과금되지 않게 하고, 다른 Claude Code 세션 안에서 실행됐다는 표시를 지운다
    for (const [k, v] of Object.entries(process.env))
      if (
        k !== "ANTHROPIC_API_KEY" &&
        k !== "ANTHROPIC_AUTH_TOKEN" &&
        k !== "CLAUDECODE" &&
        !k.startsWith("CLAUDE_CODE_")
      )
        env[k] = v;
    // 설정과 임시 파일은 데이터 폴더 아래에 둔다 (패키지 폴더는 읽기 전용이다)
    const home = path.join(config.dataDir, "claude");
    // 작업 폴더는 빈 폴더: 프로젝트 설정이나 파일이 끼어들지 않게 한다
    const cwd = path.join(home, "work");
    fs.mkdirSync(cwd, { recursive: true });
    baseEnv = {
      cwd,
      env: {
        ...env,
        HOME: home,
        CLAUDE_CONFIG_DIR: path.join(home, "config"),
        ANTHROPIC_DEFAULT_HAIKU_MODEL: MODEL_IDS.haiku,
        ANTHROPIC_DEFAULT_SONNET_MODEL: MODEL_IDS.sonnet,
        ANTHROPIC_DEFAULT_OPUS_MODEL: MODEL_IDS.opus,
        // 14MB 인 cli.js 를 번역해 둔 것을 다시 쓴다 → 띄우는 시간이 준다
        NODE_COMPILE_CACHE: path.join(home, "compile-cache"),
        // 스스로 판을 올리지 않게 하고(새 판은 이 NAS 에서 돌지 않는다), 사용 통계도 보내지 않는다
        DISABLE_AUTOUPDATER: "1",
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      },
    };
  }
  // 토큰만은 관리자가 바꿀 수 있으므로 띄울 때마다 지금 것을 넣는다
  return {
    cwd: baseEnv.cwd,
    env: { ...baseEnv.env, CLAUDE_CODE_OAUTH_TOKEN: getSettings().claudeOAuthToken },
  };
}

// ---------------------------------------------------------------------------------------------
// 2. 프로세스 하나
// ---------------------------------------------------------------------------------------------

/** stream-json 출력의 마지막 줄: 실행의 결과 */
type Result = { type?: unknown; result?: unknown; is_error?: boolean; modelUsage?: Record<string, unknown> };

/** 실행한 Claude Code 하나. 질문은 표준 입력으로 나중에 넣는다 (그래서 미리 띄워 둘 수 있다) */
interface Proc {
  child: ChildProcess;
  /** 오류 출력의 끝부분 */
  err: string;
  exited: boolean;
  /** 프로세스가 끝나면 종료 코드로 풀린다 (띄우지 못했으면 -1) */
  exit: Promise<number>;
  /** 받은 결과 줄. 아직이면 null */
  result: Result | null;
  /** 결과 줄이 오면 부른다 */
  onResult: (() => void) | null;
}

/** 실행이 끝난 모습 */
interface Done {
  code: number;
  result: Result | null;
  err: string;
}

/** Claude Code 를 띄운다. 질문은 아직 넣지 않는다 (finish 가 넣는다). 출력은 한 줄씩 읽어 결과 줄만 남긴다 */
function launch(args: string[]): Proc | null {
  const cli = claudeCliPath();
  if (!cli) return null;
  const { env, cwd } = childEnv();
  const child = spawn(process.execPath, [cli, ...args], {
    env,
    cwd,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  const p: Proc = { child, err: "", exited: false, exit: Promise.resolve(-1), result: null, onResult: null };
  /** JSON 객체가 아닌 줄(경고 따위)과 결과가 아닌 줄(답의 조각)은 버린다 */
  const takeLine = (raw: string) => {
    const line = raw.trim();
    if (!line.startsWith("{")) return;
    let ev: unknown;
    try {
      ev = JSON.parse(line);
    } catch {
      return;
    }
    if (ev && typeof ev === "object" && (ev as Result).type === "result") {
      p.result = ev as Result;
      p.onResult?.();
    }
  };
  /** 아직 줄이 끝나지 않은 나머지 */
  let rest = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (d: string) => {
    rest += d;
    let from = 0;
    for (let i = rest.indexOf("\n"); i >= 0; i = rest.indexOf("\n", from)) {
      takeLine(rest.slice(from, i));
      from = i + 1;
    }
    rest = rest.slice(from);
  });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (d: string) => {
    p.err = (p.err + d).slice(-ERR_TAIL);
  });
  p.exit = new Promise((resolve) => {
    child.on("error", (e) => {
      p.err += e.message;
      p.exited = true;
      resolve(-1);
    });
    child.on("close", (code) => {
      // 줄바꿈 없이 끝난 마지막 줄
      if (rest) takeLine(rest);
      rest = "";
      p.exited = true;
      resolve(code ?? -1);
    });
  });
  // 먼저 꺼진 프로세스에 쓰면 나는 오류는 무시한다 (끝난 것은 exit 로 안다)
  child.stdin.on("error", () => {});
  return p;
}

function kill(p: Proc): void {
  if (!p.exited) p.child.kill("SIGKILL");
}

/**
 * 띄워 둔 Claude Code 에 질문을 넣고 답을 기다린다.
 * 결과 줄이 오면 프로세스가 끝나기를 기다리지 않고 바로 돌려준다 (느린 NAS 에서는 답을 다 쓴 뒤 정리하고
 * 꺼지는 데에도 시간이 걸린다). 프로세스는 스스로 끝나게 두되, 한참 남아 있으면 끈다
 */
function finish(p: Proc, input: string, timeoutMs: number): Promise<Done> {
  return new Promise((resolve) => {
    let settled = false;
    const settle = (code: number, err: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      p.onResult = null;
      resolve({ code, result: p.result, err });
    };
    const timer = setTimeout(() => {
      kill(p);
      settle(-1, TIMED_OUT);
    }, timeoutMs);
    p.onResult = () => {
      settle(0, p.err);
      setTimeout(() => kill(p), EXIT_GRACE_MS).unref();
    };
    void p.exit.then((code) => settle(code, p.err));
    p.child.stdin?.end(input);
  });
}

/** 한 번에 max 개까지만 실행한다. 넘치는 일은 차례를 기다린다 */
function limiter(max: number): <T>(task: () => Promise<T>) => Promise<T> {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async function limited<T>(task: () => Promise<T>): Promise<T> {
    if (active >= max) await new Promise<void>((go) => waiting.push(go));
    else active++;
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      // 기다리는 일이 있으면 내 자리를 그대로 넘기고(수를 줄이지 않는다), 없으면 자리를 비운다
      if (next) next();
      else active--;
    }
  };
}

const slot = limiter(CONCURRENCY);

// ---------------------------------------------------------------------------------------------
// 3. 미리 띄워 두기
// ---------------------------------------------------------------------------------------------

/**
 * 미리 띄워 둔 Claude Code. 이 NAS 에서는 띄우는 데만 몇 초가 걸리므로, 곧 올 질문에 쓸 것을 미리 띄워 둔다
 * (띄워 둔 것은 질문을 기다리기만 한다. 하나에 메모리 100MB 남짓). 한동안 쓰지 않으면 끈다
 */
interface Warm {
  /** 무엇으로 띄웠는가 (sigOf). 이것이 같은 질문에만 쓸 수 있다 */
  sig: string;
  proc: Proc;
  /** 쓰이지 않은 채 WARM_TTL_MS 가 지나면 끄는 타이머 */
  timer: NodeJS.Timeout;
}
/** 띄워 두는 수의 상한 (메모리). 넘으면 가장 먼저 띄운 것부터 끈다 */
const WARM_MAX = 2;
const WARM_TTL_MS = 5 * 60_000;
const warm: Warm[] = [];

/** 띄울 때 정해지는 것(모델, 시스템 프롬프트, 토큰)이 같아야 띄워 둔 것을 쓸 수 있다 */
function sigOf(args: string[]): string {
  return JSON.stringify([args, getSettings().claudeOAuthToken]);
}

function dropWarm(w: Warm): void {
  clearTimeout(w.timer);
  const i = warm.indexOf(w);
  if (i >= 0) warm.splice(i, 1);
  kill(w.proc);
}

/** 이 인자로 쓸 것을 하나 띄워 둔다. 이미 있으면 끄는 시각만 뒤로 미룬다 */
function prewarm(args: string[]): void {
  const sig = sigOf(args);
  // 그 사이에 스스로 꺼진 것은 치운다
  for (const w of warm.filter((x) => x.proc.exited)) dropWarm(w);
  const have = warm.find((w) => w.sig === sig);
  if (have) {
    have.timer.refresh();
    return;
  }
  while (warm.length >= WARM_MAX) dropWarm(warm[0]!);
  const proc = launch(args);
  if (!proc) return;
  const w: Warm = { sig, proc, timer: setTimeout(() => dropWarm(w), WARM_TTL_MS) };
  // 이 타이머 때문에 서버가 꺼지지 못하는 일이 없게 한다
  w.timer.unref();
  warm.push(w);
}

/** 이 인자로 띄워 둔 것이 있으면 꺼내 준다 (꺼낸 것은 목록에서 빠진다) */
function takeWarm(args: string[]): Proc | null {
  const sig = sigOf(args);
  const w = warm.find((x) => x.sig === sig && !x.proc.exited);
  if (!w) return null;
  clearTimeout(w.timer);
  warm.splice(warm.indexOf(w), 1);
  return w.proc;
}

/** 띄워 둔 것을 모두 끈다 (서버가 꺼질 때, 토큰이 바뀌었을 때) */
export function nasClaudeShutdown(): void {
  for (const w of [...warm]) dropWarm(w);
}

process.once("exit", nasClaudeShutdown);

// ---------------------------------------------------------------------------------------------
// 4. 바깥에 내주는 것
// ---------------------------------------------------------------------------------------------

/** 띄울 때 정해지는 것. 달라지는 내용(오늘 날짜, 분류 목록 등)은 system 이 아니라 질문에 넣어야 미리 띄워 둔 것이 쓰인다 */
export interface ClaudeSpec {
  system: string;
  model: AiModel;
  /**
   * 웹 검색 · 가져오기(WebSearch · WebFetch)를 켠다 (2026-11-26: 순자산 통계를 AI 가 찾아 바꾸는 'AI 분석').
   * 그 밖의 도구(파일 · 명령)는 여전히 켜지 않는다
   */
  web?: boolean;
}

/** 질문을 표준 입력으로 받는 실행 인자 (마지막에 result 한 줄이 온다). 도구는 켜지 않는다 (web 이면 웹 검색 · 가져오기만) */
function argsFor(spec: ClaudeSpec): string[] {
  return [
    "-p",
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--verbose",
    "--model",
    spec.model,
    "--system-prompt",
    spec.system,
    // 빈 값이면 도구를 하나도 켜지 않는다: 파일을 읽거나 명령을 실행할 수 없다.
    // web 이면 웹 검색 · 가져오기만 켜고, 묻지 않고 쓰게 허락한다 (-p 에서는 물을 사람이 없다)
    ...(spec.web ? ["--tools", "WebSearch,WebFetch", "--allowedTools", "WebSearch,WebFetch"] : ["--tools", ""]),
    // 대화를 디스크에 남기지 않고, 사용자·프로젝트 설정과 MCP 서버를 읽지 않는다
    "--no-session-persistence",
    "--disable-slash-commands",
    "--strict-mcp-config",
    "--setting-sources",
    "",
  ];
}

export function nasClaudeAvailable(): boolean {
  return claudeCliPath() !== null;
}

/** 곧 올 질문에 쓸 Claude Code 를 미리 띄워 둔다. 이미 있으면 그대로 둔다 */
export function nasClaudeWarm(spec: ClaudeSpec): void {
  if (!nasClaudeAvailable() || !getSettings().claudeOAuthToken) return;
  try {
    prewarm(argsFor(spec));
  } catch {
    /* 미리 띄우지 못하면 질문이 올 때 띄운다 */
  }
}

/** 질문 하나를 NAS 의 Claude Code 로 처리한다. 실패는 ClaudeRunError */
export async function nasClaudeRequest(
  req: ClaudeSpec & {
    prompt: string;
    /** 질문과 함께 볼 사진 (base64) */
    images?: { mediaType: string; data: string }[];
    /** 답을 기다리는 최대 시간. 기본 RUN_TIMEOUT_MS */
    timeoutMs?: number;
  },
): Promise<{ text: string; model: string }> {
  if (!nasClaudeAvailable())
    throw new ClaudeRunError("이 패키지에는 Claude Code 가 들어 있지 않습니다");
  if (!getSettings().claudeOAuthToken)
    throw new ClaudeRunError("Claude 토큰이 없습니다. 설정 → AI 에서 Claude 토큰을 넣으세요");
  const args = argsFor(req);
  // 사진이 있으면 사진 조각들 뒤에 글을 붙인 목록으로 보낸다 (Claude API 의 메시지 모양 그대로)
  const content = req.images?.length
    ? [
        ...req.images.map((image) => ({
          type: "image",
          source: { type: "base64", media_type: image.mediaType, data: image.data },
        })),
        { type: "text", text: req.prompt },
      ]
    : req.prompt;
  const message = JSON.stringify({ type: "user", message: { role: "user", content } });
  const r = await slot(() => {
    // 미리 띄워 둔 것이 있으면 그것에, 없으면 새로 띄워 질문을 넣는다
    const p = takeWarm(args) ?? launch(args);
    if (!p) return Promise.resolve<Done>({ code: -1, result: null, err: "Claude Code 를 띄우지 못했습니다" });
    return finish(p, `${message}\n`, req.timeoutMs ?? RUN_TIMEOUT_MS);
  });
  const data = r.result;
  if (!data || typeof data.result !== "string") {
    const why =
      r.err.trim().split(/\r?\n/).pop() ||
      (r.code === -1 ? "실행하지 못했습니다" : `종료 코드 ${r.code}`);
    throw new ClaudeRunError(`NAS 의 Claude 실행 실패: ${why.slice(0, 300)}`);
  }
  if (data.is_error) {
    // 토큰이 틀렸거나 만료된 경우는 무엇을 해야 하는지 알려 준다
    if (/authenticat|login|log in|OAuth|token|API key/i.test(data.result))
      throw new ClaudeRunError(
        "Claude 토큰이 맞지 않거나 만료됐습니다. PC 의 터미널에서 claude setup-token 으로 새 토큰을 만들어 설정 → AI 에 넣으세요",
      );
    throw new ClaudeRunError(`Claude: ${data.result.slice(0, 400)}`);
  }
  // 실제로 답한 모델 이름은 결과의 사용량에 적혀 온다. 없으면 이름표가 가리키는 모델로 적는다
  return { text: data.result, model: Object.keys(data.modelUsage ?? {})[0] ?? MODEL_IDS[req.model] };
}
