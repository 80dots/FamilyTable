import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

/**
 * 옛 판의 DB(항목을 하나씩 적던 가계부)를 새 판이 열었을 때, 적어 둔 것이 표로 옮겨지는지 본다.
 * 실제 NAS 의 데이터가 이 길로 넘어온다.
 */
test("항목으로 적어 둔 가계부가 표로 옮겨진다 (공개 범위는 그대로)", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "famtable-migrate-"));
  const file = path.join(dir, "old.db");
  const { openDb, all, run } = await import("./index.js");

  // 표 테이블까지만 있는 판(3)으로 열어, 옛 방식으로 적어 둔다
  let db = openDb(file, 3);
  run("INSERT INTO users(id, name, password_hash, role) VALUES ('u1', '아빠', 'x', 'admin')");
  run("INSERT INTO users(id, name, password_hash) VALUES ('u2', '엄마', 'x')");
  run("INSERT INTO ledger_categories(id, kind, name) VALUES ('c1', 'expense', '식비'), ('c2', 'income', '급여')");
  run("INSERT INTO ledger_months(owner_id, year_month, status, closed_at) VALUES ('u1', '2026-10', 'closed', '2026-11-01T00:00:00.000Z')");
  const entry = (id: string, owner: string, ym: string, date: string | null, kind: string, amount: number, cat: string, memo: string, vis: string, deleted = false) =>
    run(
      `INSERT INTO ledger_entries(id, owner_id, year_month, occurred_on, kind, amount, category_id, memo, visibility, deleted_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, owner, ym, date, kind, amount, cat, memo, vis, deleted ? "2026-11-02T00:00:00.000Z" : null,
    );
  entry("e1", "u1", "2026-11", "2026-11-17", "expense", 53000, "c1", "장보기", "family");
  entry("e2", "u1", "2026-11", "2026-11-10", "income", 4200000, "c2", "급여", "family");
  entry("e3", "u1", "2026-11", null, "expense", 120000, "c1", "비밀 선물", "private");
  entry("e4", "u1", "2026-11", "2026-11-05", "expense", 999, "c1", "지운 항목", "family", true);
  entry("e5", "u1", "2026-10", "2026-10-03", "expense", 7000, "c1", "지난달", "family");
  entry("e6", "u2", "2026-11", "2026-11-12", "expense", 41000, "c1", "영화", "private");
  db.close();

  // 지금 판으로 다시 연다 → 변환이 돈다
  db = openDb(file);
  const tables = all<{ id: string; owner_id: string; year_month: string; name: string; visibility: string; columns: string }>(
    "SELECT id, owner_id, year_month, name, visibility, columns FROM ledger_tables ORDER BY owner_id, year_month, sort",
  );
  assert.deepEqual(
    tables.map((x) => [x.owner_id, x.year_month, x.name, x.visibility]),
    [
      ["u1", "2026-10", "가계부", "family"],
      ["u1", "2026-11", "가계부", "family"],
      ["u1", "2026-11", "개인 가계부", "private"],
      ["u2", "2026-11", "개인 가계부", "private"],
    ],
  );
  assert.deepEqual(JSON.parse(tables[0]!.columns), ["date", "memo", "kind", "category", "amount", "fixed"]);

  const rowsOf = (tableId: string) =>
    all<{ occurred_on: string | null; memo: string; kind: string; amount: number; category_id: string }>(
      "SELECT occurred_on, memo, kind, amount, category_id FROM ledger_rows WHERE table_id = ? ORDER BY position",
      tableId,
    ).map((r) => [r.occurred_on, r.memo, r.kind, Number(r.amount), r.category_id]);
  // 날짜 순서로, 지운 항목은 빼고
  assert.deepEqual(rowsOf(tables[1]!.id), [
    ["2026-11-10", "급여", "income", 4200000, "c2"],
    ["2026-11-17", "장보기", "expense", 53000, "c1"],
  ]);
  assert.deepEqual(rowsOf(tables[2]!.id), [[null, "비밀 선물", "expense", 120000, "c1"]]);
  assert.deepEqual(rowsOf(tables[3]!.id), [["2026-11-12", "영화", "expense", 41000, "c1"]]);

  // 옛 테이블은 없어지고, 마감 상태는 남고, 옮긴 달은 다시 복제하지 않게 표시된다
  assert.equal(all("SELECT name FROM sqlite_master WHERE name = 'ledger_entries'").length, 0);
  const months = all<{ owner_id: string; year_month: string; status: string; seeded: number }>(
    "SELECT owner_id, year_month, status, seeded FROM ledger_months ORDER BY owner_id, year_month",
  ).map((m) => [m.owner_id, m.year_month, m.status, Number(m.seeded)]);
  assert.deepEqual(months, [
    ["u1", "2026-10", "closed", 1],
    ["u1", "2026-11", "open", 1],
    ["u2", "2026-11", "open", 1],
  ]);

  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
