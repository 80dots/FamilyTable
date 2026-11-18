import type { DatabaseSync } from "node:sqlite";
import { newId } from "../core/id.js";

/**
 * 마이그레이션 4: 항목 하나씩 적던 가계부(ledger_entries)를 표로 옮긴다.
 *
 * 공개 범위가 항목 단위에서 표 단위로 바뀌었으므로, 구성원의 한 달을 공개 범위별로 표 하나씩으로 나눈다:
 *  가족 공개 항목 → "가계부" 표(가족 공개), 비공개 항목 → "개인 가계부" 표(비공개).
 * 통합 가계부에 보이던 것과 보이지 않던 것이 옮긴 뒤에도 그대로다.
 */
interface EntryRow {
  owner_id: string;
  year_month: string;
  visibility: "private" | "family";
  occurred_on: string | null;
  kind: "income" | "expense";
  amount: number;
  category_id: string;
  memo: string;
}

const COLUMNS = JSON.stringify(["date", "memo", "kind", "category", "amount", "fixed"]);

export function ledgerEntriesToTables(db: DatabaseSync): void {
  const entries = db
    .prepare(
      `SELECT owner_id, year_month, visibility, occurred_on, kind, amount, category_id, memo
         FROM ledger_entries WHERE deleted_at IS NULL
        ORDER BY owner_id, year_month, visibility, occurred_on IS NULL, occurred_on, created_at`,
    )
    .all() as unknown as EntryRow[];

  const insertTable = db.prepare(
    `INSERT INTO ledger_tables(id, owner_id, year_month, name, visibility, columns, default_kind, sort)
     VALUES (?, ?, ?, ?, ?, ?, 'expense', ?)`,
  );
  const insertRow = db.prepare(
    `INSERT INTO ledger_rows(id, table_id, position, occurred_on, memo, kind, category_id, amount)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const markSeeded = db.prepare(
    `INSERT INTO ledger_months(owner_id, year_month, seeded) VALUES (?, ?, 1)
     ON CONFLICT(owner_id, year_month) DO UPDATE SET seeded = 1`,
  );

  /** 구성원·달·공개 범위 → 그 표의 id 와 지금까지 넣은 줄 수 */
  const tables = new Map<string, { id: string; rows: number }>();
  for (const e of entries) {
    const key = `${e.owner_id}|${e.year_month}|${e.visibility}`;
    let table = tables.get(key);
    if (!table) {
      table = { id: newId(), rows: 0 };
      tables.set(key, table);
      const family = e.visibility === "family";
      // 가족 공개 표를 앞에 둔다
      insertTable.run(
        table.id,
        e.owner_id,
        e.year_month,
        family ? "가계부" : "개인 가계부",
        e.visibility,
        COLUMNS,
        family ? 0 : 1,
      );
      markSeeded.run(e.owner_id, e.year_month);
    }
    table.rows++;
    insertRow.run(
      newId(),
      table.id,
      table.rows,
      e.occurred_on,
      e.memo,
      e.kind,
      e.category_id,
      Number(e.amount),
    );
  }

  db.exec("DROP TABLE ledger_entries");
}
