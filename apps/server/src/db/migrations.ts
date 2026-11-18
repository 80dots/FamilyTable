import type { DatabaseSync } from "node:sqlite";
import { ledgerEntriesToTables } from "./ledgerEntriesToTables.js";

/**
 * 스키마 변경 이력. 배열의 n번째를 실행하면 PRAGMA user_version 이 n+1 이 된다.
 * 이미 배포한 항목은 고치지 않고, 바꿀 것이 있으면 새 항목을 뒤에 붙인다.
 * 항목은 SQL 글이거나, 데이터를 다른 모양으로 옮겨야 할 때는 DB 를 받는 함수다.
 *
 * 규칙:
 *  - id 는 UUIDv7 글자 (core/id.ts). 오프라인 클라이언트와 동기화할 때 겹치지 않는다
 *  - 시각은 UTC ISO 8601 글자
 *  - 개인이 만드는 데이터에는 owner_id 와 visibility('private' | 'family') 를 둔다
 */
export type Migration = string | ((db: DatabaseSync) => void);

const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";

export const migrations: Migration[] = [
  // 1: 구성원, 세션, 초대, 설정
  `
  CREATE TABLE users (
    id            TEXT PRIMARY KEY,
    name          TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    role          TEXT NOT NULL DEFAULT 'member',
    status        TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
    created_at    TEXT NOT NULL DEFAULT (${NOW}),
    updated_at    TEXT NOT NULL DEFAULT (${NOW}),
    last_seen_at  TEXT
  );

  CREATE TABLE sessions (
    token_hash   TEXT PRIMARY KEY,
    user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    user_agent   TEXT,
    created_at   TEXT NOT NULL DEFAULT (${NOW}),
    last_seen_at TEXT NOT NULL DEFAULT (${NOW}),
    expires_at   TEXT NOT NULL
  );
  CREATE INDEX sessions_user ON sessions(user_id);

  CREATE TABLE invites (
    id         TEXT PRIMARY KEY,
    token_hash TEXT NOT NULL UNIQUE,
    role       TEXT NOT NULL DEFAULT 'member',
    created_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL DEFAULT (${NOW}),
    expires_at TEXT NOT NULL,
    used_by    TEXT REFERENCES users(id) ON DELETE SET NULL,
    used_at    TEXT,
    revoked_at TEXT
  );

  CREATE TABLE settings (
    key        TEXT PRIMARY KEY,
    value      TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (${NOW})
  );
  `,

  // 2: 가계부 (분류, 월 정산 상태, 항목)
  `
  CREATE TABLE ledger_categories (
    id                 TEXT PRIMARY KEY,
    kind               TEXT NOT NULL CHECK (kind IN ('income', 'expense')),
    name               TEXT NOT NULL,
    default_visibility TEXT NOT NULL DEFAULT 'private' CHECK (default_visibility IN ('private', 'family')),
    sort               INTEGER NOT NULL DEFAULT 0,
    archived_at        TEXT,
    created_at         TEXT NOT NULL DEFAULT (${NOW}),
    updated_at         TEXT NOT NULL DEFAULT (${NOW})
  );

  -- 구성원의 한 달. 줄이 없으면 작성 중(open)인 달이다
  CREATE TABLE ledger_months (
    owner_id   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    year_month TEXT NOT NULL,
    status     TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
    closed_at  TEXT,
    created_at TEXT NOT NULL DEFAULT (${NOW}),
    updated_at TEXT NOT NULL DEFAULT (${NOW}),
    PRIMARY KEY (owner_id, year_month)
  );

  CREATE TABLE ledger_entries (
    id          TEXT PRIMARY KEY,
    owner_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    year_month  TEXT NOT NULL,
    occurred_on TEXT,
    kind        TEXT NOT NULL CHECK (kind IN ('income', 'expense')),
    amount      INTEGER NOT NULL CHECK (amount > 0),
    category_id TEXT NOT NULL REFERENCES ledger_categories(id),
    memo        TEXT NOT NULL DEFAULT '',
    visibility  TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'family')),
    source      TEXT NOT NULL DEFAULT 'manual',
    created_at  TEXT NOT NULL DEFAULT (${NOW}),
    updated_at  TEXT NOT NULL DEFAULT (${NOW}),
    deleted_at  TEXT
  );
  CREATE INDEX ledger_entries_owner_month ON ledger_entries(owner_id, year_month);
  CREATE INDEX ledger_entries_month_visibility ON ledger_entries(year_month, visibility);
  `,

  // 3: 가계부를 표 방식으로 바꾼다 (표와 줄). 공개 범위는 항목이 아니라 표에 둔다
  `
  -- 그 달에 표를 한 번이라도 가졌는가 (지난달 표를 자동으로 복제할지 정한다. 다 지운 달에 다시 복제하지 않게)
  ALTER TABLE ledger_months ADD COLUMN seeded INTEGER NOT NULL DEFAULT 0;

  CREATE TABLE ledger_tables (
    id           TEXT PRIMARY KEY,
    owner_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    year_month   TEXT NOT NULL,
    name         TEXT NOT NULL,
    visibility   TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'family')),
    -- 쓰는 열의 이름들 (JSON 배열)
    columns      TEXT NOT NULL,
    default_kind TEXT NOT NULL DEFAULT 'expense' CHECK (default_kind IN ('income', 'expense')),
    sort         INTEGER NOT NULL DEFAULT 0,
    -- 지난달의 어느 표를 복제한 것인가
    copied_from  TEXT,
    created_at   TEXT NOT NULL DEFAULT (${NOW}),
    updated_at   TEXT NOT NULL DEFAULT (${NOW}),
    deleted_at   TEXT
  );
  CREATE INDEX ledger_tables_owner_month ON ledger_tables(owner_id, year_month);
  CREATE INDEX ledger_tables_month_visibility ON ledger_tables(year_month, visibility);

  -- 표의 한 줄. 열마다 칸을 따로 둔다 (표에 없는 열의 칸은 비어 있다)
  CREATE TABLE ledger_rows (
    id          TEXT PRIMARY KEY,
    table_id    TEXT NOT NULL REFERENCES ledger_tables(id) ON DELETE CASCADE,
    position    REAL NOT NULL,
    occurred_on TEXT,
    name        TEXT NOT NULL DEFAULT '',
    memo        TEXT NOT NULL DEFAULT '',
    kind        TEXT CHECK (kind IN ('income', 'expense')),
    category_id TEXT REFERENCES ledger_categories(id),
    method      TEXT NOT NULL DEFAULT '',
    amount      INTEGER CHECK (amount >= 0),
    fixed       INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL DEFAULT (${NOW}),
    updated_at  TEXT NOT NULL DEFAULT (${NOW}),
    deleted_at  TEXT
  );
  CREATE INDEX ledger_rows_table ON ledger_rows(table_id, position);
  `,

  // 4: 앞서 항목으로 적어 둔 것을 표로 옮기고, 옛 항목 테이블을 없앤다
  ledgerEntriesToTables,
];
