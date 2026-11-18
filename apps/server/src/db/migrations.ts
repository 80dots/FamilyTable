/**
 * 스키마 변경 이력. 배열의 n번째 SQL 을 실행하면 PRAGMA user_version 이 n+1 이 된다.
 * 이미 배포한 항목은 고치지 않고, 바꿀 것이 있으면 새 항목을 뒤에 붙인다.
 *
 * 규칙:
 *  - id 는 UUIDv7 글자 (core/id.ts). 오프라인 클라이언트와 동기화할 때 겹치지 않는다
 *  - 시각은 UTC ISO 8601 글자
 *  - 개인이 만드는 데이터에는 owner_id 와 visibility('private' | 'family') 를 둔다
 */
const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";

export const migrations: string[] = [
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
];
