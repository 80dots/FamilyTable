import { execFile } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { ClaudeCliStatus, SystemInfo } from "@famtable/shared";
import { config } from "./config.js";
import { one } from "./db/index.js";

const startedAt = Date.now();

export function uptimeSec(): number {
  return Math.round((Date.now() - startedAt) / 1000);
}

/**
 * Claude Code 의 cli.js 자리 (SPK: bin/claude/cli.js). 개발 중에는 CLAUDE_CLI 로 준다.
 * 패키지에는 Node 로 도는 마지막 판(2.1.112)을 넣는다: 그 뒤의 판은 네이티브 실행 파일이라
 * DS1513+ 의 CPU(SSE4.2 없음)와 커널(3.10)에서 실행되지 않는다. 이 서버를 돌리는 Node 로 실행한다.
 */
export function claudeCliPath(): string | null {
  const file = config.claudeCli || (config.binDir ? path.join(config.binDir, "claude", "cli.js") : "");
  return file && fs.existsSync(file) ? file : null;
}

/** 실행 확인 결과는 기억해 둔다 (이 NAS 에서는 한 번 띄우는 데 몇 초가 걸린다). refresh 면 다시 실행한다 */
let claudeProbe: Promise<ClaudeCliStatus> | null = null;

export function probeClaudeCli(refresh = false): Promise<ClaudeCliStatus> {
  if (!claudeProbe || refresh) claudeProbe = runClaudeVersion();
  return claudeProbe;
}

function runClaudeVersion(): Promise<ClaudeCliStatus> {
  const cli = claudeCliPath();
  if (!cli)
    return Promise.resolve({ present: false, path: null, version: null, error: "cli.js 없음" });
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [cli, "--version"],
      { timeout: 60_000, windowsHide: true, env: { ...process.env, CLAUDECODE: undefined } },
      (err, stdout, stderr) => {
        const line = `${stdout}${stderr}`.split(/\r?\n/).find((l) => l.trim()) ?? "";
        if (err) resolve({ present: true, path: cli, version: null, error: line.trim() || err.message });
        else resolve({ present: true, path: cli, version: line.trim(), error: null });
      },
    );
  });
}

async function isWritable(dir: string): Promise<boolean> {
  try {
    await fsp.access(dir, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

export async function collectSystemInfo(
  request: SystemInfo["request"],
  realtimeClients: number,
  refresh: boolean,
): Promise<SystemInfo> {
  const [dataDirWritable, claude] = await Promise.all([
    isWritable(config.dataDir),
    probeClaudeCli(refresh),
  ]);
  const cpus = os.cpus();
  return {
    version: config.version,
    nodeVersion: process.version,
    sqliteVersion: String(one<{ v: string }>("SELECT sqlite_version() AS v")?.v ?? ""),
    platform: process.platform,
    arch: process.arch,
    hostname: os.hostname(),
    cpuModel: cpus[0]?.model ?? "unknown",
    cpuCount: cpus.length,
    totalMemMb: Math.round(os.totalmem() / 1024 / 1024),
    freeMemMb: Math.round(os.freemem() / 1024 / 1024),
    rssMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
    uptimeSec: uptimeSec(),
    paths: { dataDir: config.dataDir, binDir: config.binDir, webDist: config.webDist },
    dataDirWritable,
    request,
    realtimeClients,
    claude,
  };
}
