import path from "node:path";
import { fileURLToPath } from "node:url";

declare const __APP_VERSION__: string | undefined;

const moduleDir = path.dirname(fileURLToPath(import.meta.url));

const env = process.env;

function resolveVersion(): string {
  if (env.APP_VERSION) return env.APP_VERSION;
  if (typeof __APP_VERSION__ === "string") return __APP_VERSION__;
  return "0.0.0-dev";
}

export const config = {
  version: resolveVersion(),
  isProduction: env.NODE_ENV === "production",
  port: Number(env.PORT ?? 7227),
  host: env.HOST ?? "0.0.0.0",
  logLevel: env.LOG_LEVEL ?? "info",

  /** SQLite, 로그. 개발 중에는 apps/server/var/data */
  dataDir: env.DATA_DIR ?? path.resolve(process.cwd(), "var", "data"),
  /** 동봉 실행 파일이 있는 폴더 (SPK: target/bin). 비어 있으면 동봉 파일 없이 동작 */
  binDir: env.BIN_DIR ?? "",
  /** Claude Code 의 cli.js 를 직접 지정 (개발용). 비어 있으면 <binDir>/claude/cli.js */
  claudeCli: env.CLAUDE_CLI ?? "",
  /** Fish Audio API 주소 (시험할 때 가짜 서버로 바꾼다) */
  fishApiBase: env.FISH_API_BASE ?? "https://api.fish.audio",
  /** 서버 stdout/stderr 가 기록되는 파일 (SPK start 스크립트가 지정) */
  serverLogFile: env.SERVER_LOG_FILE ?? "",
  /** 빌드된 웹앱 (index.html) 위치 */
  // src/ 와 dist/ 모두 apps/server 바로 아래라서 같은 상대 경로가 apps/web/dist 를 가리킨다
  webDist: env.WEB_DIST ?? path.resolve(moduleDir, "../../web/dist"),

  /** 로그인 유지 기간 */
  sessionTtlDays: 90,
} as const;

export type Config = typeof config;
