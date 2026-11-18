import fs from "node:fs";
import path from "node:path";
import { DatabaseSync, type SQLInputValue, type StatementSync } from "node:sqlite";
import { migrations } from "./migrations.js";

export type Row = Record<string, unknown>;

let db: DatabaseSync | null = null;

/** upTo: 스키마를 이 판까지만 올린다 (옛 판의 DB 를 만들어 변환을 시험할 때) */
export function openDb(file: string, upTo = migrations.length): DatabaseSync {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const d = new DatabaseSync(file);
  d.exec("PRAGMA journal_mode = WAL");
  // WAL 에서 NORMAL 은 커밋마다 fsync 하지 않는다 (정전 시 마지막 몇 건만 유실 가능, DB 손상은 없음).
  // HDD NAS 에서 작업 진행 기록이 커밋당 수십 ms 씩 재생 시작을 늦추던 것을 없앤다
  d.exec("PRAGMA synchronous = NORMAL");
  d.exec("PRAGMA foreign_keys = ON");
  d.exec("PRAGMA busy_timeout = 5000");
  migrate(d, upTo);
  db = d;
  // 앞서 열었던 DB 의 문장은 새 DB 에서 쓸 수 없다
  statements.clear();
  return d;
}

function migrate(d: DatabaseSync, upTo: number) {
  const row = d.prepare("PRAGMA user_version").get() as { user_version: number };
  let version = Number(row.user_version ?? 0);
  while (version < upTo) {
    const step = migrations[version]!;
    d.exec("BEGIN");
    try {
      // SQL 글이면 그대로 실행하고, 함수면 DB 를 넘겨 준다 (데이터를 다른 모양으로 옮길 때)
      if (typeof step === "string") d.exec(step);
      else step(d);
      d.exec(`PRAGMA user_version = ${version + 1}`);
      d.exec("COMMIT");
    } catch (err) {
      d.exec("ROLLBACK");
      throw err;
    }
    version++;
  }
}

export function getDb(): DatabaseSync {
  if (!db) throw new Error("DB가 아직 열리지 않았습니다");
  return db;
}

// ---- 준비해 둔 문장 ----

/**
 * SQL 글 → 준비해 둔 문장. 전에는 부를 때마다 SQL 을 다시 읽어 실행 계획을 세웠는데(prepare),
 * 같은 SQL 은 한 번 준비한 것을 다시 쓴다. 이 서버의 쿼리는 대부분 글이 고정돼 있고 자주 되풀이되므로
 * (목록의 영상마다, 앱이 몇 초마다 묻는 것마다) 느린 NAS 의 CPU 를 덜 쓴다.
 *
 * node:sqlite 는 동기 API 라 한 문장의 실행이 끝난 뒤에야 다음 호출이 온다 (get/all/run 은 끝나면 문장을
 * 처음 상태로 되돌린다). 그래서 같은 문장을 여러 곳에서 다시 써도 섞이지 않는다.
 */
const statements = new Map<string, StatementSync>();
/**
 * 기억해 두는 문장 수의 상한. "IN (?, ?, …)" 처럼 물음표 수가 그때그때 다른 SQL 은 글이 매번 달라 끝없이 쌓일 수 있으므로,
 * 넘으면 가장 먼저 넣은 것부터 버린다 (버려진 문장은 다음에 다시 준비하면 된다)
 */
const STATEMENTS_MAX = 400;

function prepared(sql: string): StatementSync {
  let st = statements.get(sql);
  if (!st) {
    st = getDb().prepare(sql);
    if (statements.size >= STATEMENTS_MAX) statements.delete(statements.keys().next().value as string);
    statements.set(sql, st);
  }
  return st;
}

// ---- 짧은 헬퍼 (node:sqlite 는 동기 API) ----

/** 한 줄을 읽는다 (없으면 undefined) */
export function one<T = Row>(sql: string, ...params: SQLInputValue[]): T | undefined {
  return prepared(sql).get(...params) as T | undefined;
}

/** 모든 줄을 읽는다 */
export function all<T = Row>(sql: string, ...params: SQLInputValue[]): T[] {
  return prepared(sql).all(...params) as T[];
}

/** 쓰는 문장을 실행한다 (바뀐 줄 수와 새 줄의 id 를 돌려준다) */
export function run(sql: string, ...params: SQLInputValue[]) {
  return prepared(sql).run(...params);
}

/** fn 안의 쓰기를 한 번에 반영한다. fn 이 예외를 던지면 모두 되돌린다 */
export function transaction<T>(fn: () => T): T {
  const d = getDb();
  d.exec("BEGIN");
  try {
    const result = fn();
    d.exec("COMMIT");
    return result;
  } catch (err) {
    d.exec("ROLLBACK");
    throw err;
  }
}

export function nowIso(): string {
  return new Date().toISOString();
}
