// binaries.json 에 적힌 리눅스 실행 파일을 내려받아 <out>/ 에 놓는다.
//   node fetch-binaries.mjs --out <dir> [--cache <dir>] [--only node,ffmpeg]
// sha256 은 binaries.lock.json 에 기록/검증한다 (첫 실행은 trust-on-first-use).
import { createHash } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const args = parseArgs(process.argv.slice(2));
const outDir = path.resolve(args.out ?? path.join(here, ".cache", "bin"));
const cacheDir = path.resolve(args.cache ?? path.join(here, ".cache", "downloads"));
const only = args.only ? String(args.only).split(",") : null;

const manifest = JSON.parse(await fsp.readFile(path.join(here, "binaries.json"), "utf8"));
const lockPath = path.join(here, "binaries.lock.json");
const lock = fs.existsSync(lockPath) ? JSON.parse(await fsp.readFile(lockPath, "utf8")) : {};

await fsp.mkdir(outDir, { recursive: true });
await fsp.mkdir(cacheDir, { recursive: true });

for (const [name, spec] of Object.entries(manifest)) {
  if (name.startsWith("$")) continue;
  if (only && !only.includes(name)) continue;
  const url = resolveUrl(name, spec);
  console.log(`\n== ${name}\n   ${url}`);

  const fileName = `${name}-${safe(path.basename(new URL(url).pathname))}`;
  const archivePath = path.join(cacheDir, fileName);
  if (!fs.existsSync(archivePath)) {
    await download(url, archivePath);
  } else {
    console.log(`   캐시 사용: ${archivePath}`);
  }

  const sha = await sha256(archivePath);
  const prev = lock[name]?.sha256;
  if (prev && prev !== sha) {
    if (args.update) {
      console.log(`   sha256 변경 감지 → lock 갱신 (--update)`);
    } else {
      throw new Error(
        `${name}: sha256 불일치\n  lock: ${prev}\n  file: ${sha}\n  의도한 업데이트라면 --update 로 다시 실행하세요.`,
      );
    }
  }
  lock[name] = { url, sha256: sha, fetchedAt: lock[name]?.fetchedAt ?? new Date().toISOString() };
  if (!prev || args.update) lock[name].fetchedAt = new Date().toISOString();

  const target = path.join(outDir, spec.target);
  if (spec.archive === "none") {
    await fsp.copyFile(archivePath, target);
  } else if (spec.extractDir) {
    await extractDir(archivePath, spec.archive, target, spec.prune ?? []);
    await applyCopies(target, spec.copies ?? []);
  } else {
    await extractOne(
      archivePath,
      spec.archive,
      spec.extract.replaceAll("{version}", spec.version ?? ""),
      target,
    );
  }
  const st = await fsp.stat(target);
  if (st.isDirectory()) {
    const size = await dirSize(target);
    console.log(
      `   -> ${target}/ (${(size / 1024 / 1024).toFixed(1)} MB) sha256=${sha.slice(0, 12)}…`,
    );
  } else {
    await fsp.chmod(target, 0o755).catch(() => {});
    console.log(
      `   -> ${target} (${(st.size / 1024 / 1024).toFixed(1)} MB) sha256=${sha.slice(0, 12)}…`,
    );
  }
  // 중간에 실패해도 지금까지의 해시는 남긴다
  await fsp.writeFile(lockPath, JSON.stringify(lock, null, 2) + "\n");
}

console.log(`\nlock 저장: ${lockPath}`);

// ---------- helpers ----------

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith("--")) {
      out[key] = next;
      i++;
    } else {
      out[key] = true;
    }
  }
  return out;
}

function resolveUrl(name, spec) {
  if (name === "node") {
    const version = process.env.NODE_VERSION ?? spec.version;
    const flavor = process.env.NODE_FLAVOR ?? spec.flavor;
    const tpl = spec.flavors[flavor];
    if (!tpl) throw new Error(`알 수 없는 NODE_FLAVOR: ${flavor}`);
    spec.version = version;
    return tpl.replaceAll("{version}", version);
  }
  return spec.url;
}

/**
 * tar 에 넘길 경로. GNU tar 는 -C 의 값에서 역슬래시 표기(역슬래시 + f, n 등)를 풀어 읽는다.
 * Windows 의 임시 폴더 경로(…/Temp/famtable-… 를 역슬래시로 적은 것)가 다른 글자로 바뀌어
 * "Cannot open" 이 된다 → 역슬래시를 / 로 바꿔 넘긴다
 */
function tarPath(p) {
  return process.platform === "win32" ? p.replaceAll("\\", "/") : p;
}

function safe(s) {
  return s.replace(/[^A-Za-z0-9._-]/g, "_");
}

async function download(url, dest, attempt = 1) {
  const MAX_ATTEMPTS = 10;
  const tmp = `${dest}.part`;
  const res = await fetch(url, { redirect: "follow" }).catch((e) => ({
    ok: false,
    status: e.message,
    body: null,
  }));
  if (!res.ok || !res.body) {
    if (attempt < MAX_ATTEMPTS) {
      const wait = Math.min(attempt * 5000, 30000);
      console.log(
        `   실패(${res.status}) → ${wait / 1000}초 후 재시도 (${attempt + 1}/${MAX_ATTEMPTS})`,
      );
      await new Promise((r) => setTimeout(r, wait));
      return download(url, dest, attempt + 1);
    }
    throw new Error(`다운로드 실패 ${res.status} ${url}`);
  }
  const total = Number(res.headers.get("content-length") ?? 0);
  let got = 0;
  let lastPct = -1;
  const ws = fs.createWriteStream(tmp);
  for await (const chunk of res.body) {
    ws.write(chunk);
    got += chunk.length;
    if (total) {
      const pct = Math.floor((got / total) * 100);
      if (pct !== lastPct && pct % 10 === 0) {
        process.stdout.write(`   ${pct}%\r`);
        lastPct = pct;
      }
    }
  }
  await new Promise((r, j) => ws.end((e) => (e ? j(e) : r())));
  await fsp.rename(tmp, dest);
  console.log(`   받음 ${(got / 1024 / 1024).toFixed(1)} MB`);
}

async function sha256(file) {
  const h = createHash("sha256");
  for await (const c of fs.createReadStream(file)) h.update(c);
  return h.digest("hex");
}

async function extractOne(archivePath, kind, pattern, target) {
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), "famtable-bin-"));
  try {
    const flag = kind === "tar.xz" ? "-xJf" : "-xzf";
    // GNU tar 의 --wildcards 로 패턴 하나만 풀어낸다 (Git Bash 의 tar 포함).
    // Windows 에서는 "C:\..." 를 원격 호스트로 해석하므로 --force-local 이 필요하다.
    const extra = process.platform === "win32" ? ["--force-local"] : [];
    execFileSync("tar", [...extra, flag, tarPath(archivePath), "-C", tarPath(tmp), "--wildcards", pattern], {
      stdio: "inherit",
    });
    const found = await findFile(tmp);
    if (!found) throw new Error(`아카이브에서 ${pattern} 을 찾지 못함`);
    await fsp.copyFile(found, target);
  } finally {
    await fsp.rm(tmp, { recursive: true, force: true });
  }
}

/**
 * 아카이브 전체를 디렉터리로 푼다. 최상위 디렉터리가 하나뿐이면 그 안의 내용을 target 으로 옮기고,
 * prune 에 적힌 상대 경로는 지운다 (테스트·정적 라이브러리 등 패키지 크기 절감).
 */
async function extractDir(archivePath, kind, target, prune) {
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), "famtable-dir-"));
  try {
    if (kind === "zip") {
      try {
        execFileSync("unzip", ["-q", "-o", archivePath, "-d", tmp], { stdio: ["ignore", "inherit", "pipe"] });
      } catch {
        // zipapp 은 앞에 shebang 이 있어 unzip 이 경고(상태 1)로 끝난다. 풀린 게 없으면 python 으로 다시
        if ((await fsp.readdir(tmp).catch(() => [])).length === 0) execFileSync("python", ["-m", "zipfile", "-e", archivePath, tmp], { stdio: "inherit" });
      }
    } else {
      const flag = kind === "tar.xz" ? "-xJf" : "-xzf";
      const extra = process.platform === "win32" ? ["--force-local"] : [];
      try {
        execFileSync("tar", [...extra, flag, tarPath(archivePath), "-C", tarPath(tmp)], { stdio: ["ignore", "inherit", "pipe"] });
      } catch (err) {
        // Windows 의 tar 는 심볼릭 링크를 만들 수 없어(terminfo, bin/python3 등) 상태 2로 끝난다. 파일은 풀렸으므로 계속
        if ((await fsp.readdir(tmp).catch(() => [])).length === 0) throw err;
        console.log("   (tar: 심볼릭 링크 생성 실패는 무시 — 필요한 링크는 copies 로 대체)");
      }
    }
    const entries = await fsp.readdir(tmp, { withFileTypes: true });
    const root = entries.length === 1 && entries[0].isDirectory() ? path.join(tmp, entries[0].name) : tmp;
    await fsp.rm(target, { recursive: true, force: true });
    await copyTree(root, target);
    for (const rel of prune) await fsp.rm(path.join(target, rel), { recursive: true, force: true });
  } finally {
    await fsp.rm(tmp, { recursive: true, force: true });
  }
}

/** 심볼릭 링크는 건너뛰고 일반 파일·디렉터리만 복사 */
async function copyTree(src, dst) {
  await fsp.mkdir(dst, { recursive: true });
  for (const e of await fsp.readdir(src, { withFileTypes: true })) {
    const a = path.join(src, e.name);
    const b = path.join(dst, e.name);
    if (e.isSymbolicLink()) continue;
    if (e.isDirectory()) await copyTree(a, b);
    else await fsp.copyFile(a, b);
  }
}

/** 심볼릭 링크 대신 파일 복사 ([from, to] 는 target 기준 상대 경로). 이미 있으면 건너뜀 */
async function applyCopies(target, copies) {
  for (const [from, to] of copies) {
    const a = path.join(target, from);
    const b = path.join(target, to);
    if (fs.existsSync(b) || !fs.existsSync(a)) continue;
    await fsp.copyFile(a, b);
    console.log(`   copy ${from} → ${to}`);
  }
}

async function dirSize(dir) {
  let total = 0;
  for (const e of await fsp.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    total += e.isDirectory() ? await dirSize(p) : (await fsp.stat(p)).size;
  }
  return total;
}

async function findFile(dir) {
  for (const entry of await fsp.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const f = await findFile(p);
      if (f) return f;
    } else {
      return p;
    }
  }
  return null;
}
