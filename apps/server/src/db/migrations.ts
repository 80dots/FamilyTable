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

  // 5: 학습 (문제집 사진 채점). 사진 파일은 data/study/<id> 에 둔다
  `
  -- 채점한 사진 한 장
  CREATE TABLE study_sessions (
    id         TEXT PRIMARY KEY,
    owner_id   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'family')),
    title      TEXT NOT NULL DEFAULT '',
    subject    TEXT NOT NULL DEFAULT '',
    comment    TEXT NOT NULL DEFAULT '',
    status     TEXT NOT NULL DEFAULT 'grading' CHECK (status IN ('grading', 'done', 'failed')),
    error      TEXT NOT NULL DEFAULT '',
    image_type TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (${NOW}),
    updated_at TEXT NOT NULL DEFAULT (${NOW}),
    deleted_at TEXT
  );
  CREATE INDEX study_sessions_owner ON study_sessions(owner_id, created_at);

  -- 사진 속의 문제 하나와 채점 결과
  CREATE TABLE study_problems (
    id             TEXT PRIMARY KEY,
    session_id     TEXT NOT NULL REFERENCES study_sessions(id) ON DELETE CASCADE,
    position       INTEGER NOT NULL,
    label          TEXT NOT NULL DEFAULT '',
    question       TEXT NOT NULL DEFAULT '',
    student_answer TEXT NOT NULL DEFAULT '',
    correct_answer TEXT NOT NULL DEFAULT '',
    verdict        TEXT NOT NULL CHECK (verdict IN ('correct', 'wrong', 'blank', 'unsure')),
    explanation    TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX study_problems_session ON study_problems(session_id, position);

  -- 문제에 대해 묻고 답한 말
  CREATE TABLE study_messages (
    id         TEXT PRIMARY KEY,
    problem_id TEXT NOT NULL REFERENCES study_problems(id) ON DELETE CASCADE,
    role       TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
    text       TEXT NOT NULL DEFAULT '',
    status     TEXT NOT NULL DEFAULT 'done' CHECK (status IN ('pending', 'done', 'failed')),
    created_at TEXT NOT NULL DEFAULT (${NOW})
  );
  CREATE INDEX study_messages_problem ON study_messages(problem_id, created_at);
  `,

  // 6: 학습에서 사진을 여러 장 올려 한 번에 채점한다.
  //    사진 파일은 첫 장이 data/study/<id>, 그 뒤는 data/study/<id>.<번호> (앞서 올린 한 장짜리 기록이 그대로 맞는다)
  `
  -- 사진들의 종류 (JSON 배열, 올린 순서대로). image_type 은 첫 장의 종류로 남겨 둔다
  ALTER TABLE study_sessions ADD COLUMN image_types TEXT NOT NULL DEFAULT '[]';
  UPDATE study_sessions SET image_types = json_array(image_type);
  -- 몇 번째 사진의 문제인가 (1부터)
  ALTER TABLE study_problems ADD COLUMN page INTEGER NOT NULL DEFAULT 1;
  `,

  // 7: 학습에서 사진을 한 장씩 차례로 채점한다 (20장까지). 사진마다의 상태를 적어 둔다.
  //    JSON 배열 [{ status, error, comment }], 올린 순서대로. 비어 있으면(앞서 만든 기록) 기록의 상태를 모든 사진에 준다
  `
  ALTER TABLE study_sessions ADD COLUMN pages TEXT NOT NULL DEFAULT '[]';
  `,

  // 8: 채팅. 가족 대화방 하나와, 두 구성원 사이의 대화방. 사진 파일은 data/chat/<말의 id> 에 둔다
  `
  CREATE TABLE chat_rooms (
    id         TEXT PRIMARY KEY,
    kind       TEXT NOT NULL CHECK (kind IN ('family', 'direct')),
    -- 같은 방이 둘 생기지 않게 하는 이름: 가족 대화방은 'family', 둘의 방은 두 id 를 작은 것부터 이은 것
    pair_key   TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL DEFAULT (${NOW})
  );

  -- 방에 든 구성원과, 어디까지 읽었는지. 가족 대화방은 모두가 들어 있으므로 처음 볼 때 줄을 만든다
  CREATE TABLE chat_members (
    room_id       TEXT NOT NULL REFERENCES chat_rooms(id) ON DELETE CASCADE,
    user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    last_read_seq INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (room_id, user_id)
  );
  CREATE INDEX chat_members_user ON chat_members(user_id);

  CREATE TABLE chat_messages (
    -- 보낸 순서 (같은 밀리초에 적힌 말도 순서가 정해진다)
    seq        INTEGER PRIMARY KEY AUTOINCREMENT,
    id         TEXT NOT NULL UNIQUE,
    room_id    TEXT NOT NULL REFERENCES chat_rooms(id) ON DELETE CASCADE,
    -- AI 비서의 말은 NULL
    sender_id  TEXT REFERENCES users(id) ON DELETE SET NULL,
    kind       TEXT NOT NULL DEFAULT 'user' CHECK (kind IN ('user', 'ai')),
    text       TEXT NOT NULL DEFAULT '',
    image_type TEXT,
    image_w    INTEGER,
    image_h    INTEGER,
    -- AI 비서에게 물은 말인가
    ask_ai     INTEGER NOT NULL DEFAULT 0,
    status     TEXT NOT NULL DEFAULT 'done' CHECK (status IN ('pending', 'done', 'failed')),
    created_at TEXT NOT NULL DEFAULT (${NOW}),
    deleted_at TEXT
  );
  CREATE INDEX chat_messages_room ON chat_messages(room_id, seq);
  `,

  // 9: 책 번역. 책의 면들을 찍으면 한국어로 옮긴다. 사진 파일은 data/books/<책 id>.<면 번호> 에 둔다
  `
  -- 한 번에 올린 면들
  CREATE TABLE books (
    id         TEXT PRIMARY KEY,
    owner_id   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'family')),
    title      TEXT NOT NULL DEFAULT '',
    language   TEXT NOT NULL DEFAULT '',
    status     TEXT NOT NULL DEFAULT 'translating' CHECK (status IN ('translating', 'done', 'failed')),
    error      TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (${NOW}),
    updated_at TEXT NOT NULL DEFAULT (${NOW}),
    deleted_at TEXT
  );
  CREATE INDEX books_owner ON books(owner_id, created_at);

  -- 면 하나 (page 는 1부터)
  CREATE TABLE book_pages (
    book_id    TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    page       INTEGER NOT NULL,
    image_type TEXT NOT NULL,
    width      INTEGER NOT NULL,
    height     INTEGER NOT NULL,
    status     TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'translating', 'done', 'failed')),
    error      TEXT NOT NULL DEFAULT '',
    -- 기기가 사진에서 찾은 낱말들: JSON 배열 [[글자, x0, y0, x1, y1, 줄], …] (자리는 사진을 10000 으로 본 값)
    words      TEXT NOT NULL DEFAULT '[]',
    -- 번역한 문장들: JSON 배열 [{ from, to, original, ko }, …]
    sentences  TEXT NOT NULL DEFAULT '[]',
    PRIMARY KEY (book_id, page)
  );

  -- 낱말의 설명 (한 번 만든 것은 다시 묻지 않는다). key 는 문장 안의 낱말이면 s<문장>:<낱말>, 아니면 w<낱말 순번>
  CREATE TABLE book_notes (
    book_id    TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    page       INTEGER NOT NULL,
    key        TEXT NOT NULL,
    note       TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (${NOW}),
    PRIMARY KEY (book_id, page, key)
  );
  `,

  // 10: 책 번역에서 기울게 찍힌 책도 읽는 곳을 정확히 표시한다.
  //     낱말의 자리(words)는 "바로 세운 틀"에서의 것이고, 그 틀을 사진의 가운데를 축으로 angle 만큼 돌리면 사진과 겹친다
  `
  -- 책이 사진에서 기운 각 (라디안, 시계 방향이 +)
  ALTER TABLE book_pages ADD COLUMN angle REAL NOT NULL DEFAULT 0;
  -- 글줄들: JSON 배열 [[기준선 x0, y0, x1, y1, 위로의 높이, 아래로의 깊이], …]. 비어 있으면(앞서 올린 책) 낱말의 네모로 표시한다
  ALTER TABLE book_pages ADD COLUMN lines TEXT NOT NULL DEFAULT '[]';
  `,

  // 11: 학습 연령. 구성원이 설정에서 고른다 (만 나이, 19 는 성인). 학습의 설명을 그 나이의 눈높이에 맞춘다
  `
  ALTER TABLE users ADD COLUMN study_age INTEGER;
  `,

  // 12, 13: 화면 편집 기능(구성원이 화면의 배치를 고쳐 쓰기)을 2026-11-23 에 시험 삼아 넣었다가 같은 날 걷어 냈다.
  //         12 는 그때 ui_layouts 표를 만들던 자리다. 그 판을 설치했던 DB 는 이미 12 를 지났으므로 자리를 비워 두지 않고 남기고,
  //         13 에서 그 표를 지운다 (새로 만드는 DB 에서는 둘 다 아무 일도 하지 않는다)
  `
  SELECT 1;
  `,
  `
  DROP TABLE IF EXISTS ui_layouts;
  `,

  // 14: 문제집 채점에서 문제마다 "문제 사진 보기"로 그 문제가 있는 곳만 잘라 보여 준다.
  //     사진에서의 자리: JSON 배열 [왼쪽, 위, 오른쪽, 아래] (사진의 폭과 높이를 1000 으로 본 값). 모르면 NULL
  `
  ALTER TABLE study_problems ADD COLUMN box TEXT;
  `,

  // 15: 문제집 채점에 지문 사진을 따로 올린다 (문제가 가리키는 글이나 자료. 채점하지 않고 참고만 한다).
  //     사진 파일은 data/study/<id>.p<번호>. 종류: JSON 배열, 올린 순서대로
  `
  ALTER TABLE study_sessions ADD COLUMN passage_types TEXT NOT NULL DEFAULT '[]';
  `,

  // 16: 책읽기. 읽을 책의 면들을 올리면 글(문장들)과 번역, 읽어 주는 소리를 미리 마련해 둔다.
  //     파일은 data/reading: 사진 <id>.<면>, 문장의 소리 <id>.a<문장>.mp3, 번역의 소리 <id>.k<문장>.mp3
  `
  CREATE TABLE readings (
    id          TEXT PRIMARY KEY,
    owner_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title       TEXT NOT NULL DEFAULT '',
    -- 글의 언어: ko, en, other
    lang        TEXT NOT NULL DEFAULT 'other',
    status      TEXT NOT NULL DEFAULT 'preparing' CHECK (status IN ('preparing', 'ready', 'failed')),
    error       TEXT NOT NULL DEFAULT '',
    -- 사진들의 종류 (JSON 배열, 올린 순서대로)
    image_types TEXT NOT NULL,
    -- 면마다 글을 읽었는지: JSON 배열 [{ status: pending | done | failed, error }]
    pages       TEXT NOT NULL,
    -- 읽을 문장들: JSON 배열 [{ page, text, ko, audio, koAudio }]
    sentences   TEXT NOT NULL DEFAULT '[]',
    created_at  TEXT NOT NULL DEFAULT (${NOW}),
    updated_at  TEXT NOT NULL DEFAULT (${NOW}),
    deleted_at  TEXT
  );
  CREATE INDEX readings_owner ON readings(owner_id, created_at);
  `,

  // 17: 책읽기에서 모드마다 끝까지 읽은 결과를 적어 둔다 (모드를 고르는 곳에 점수나 "완료"로 보인다).
  //     JSON: { free?: { score, at }, follow?: { score: null, at }, translate?: … }
  `
  ALTER TABLE readings ADD COLUMN results TEXT NOT NULL DEFAULT '{}';
  `,

  // 18: 시간표. 가족이 함께 보고 고친다 (owner_id 는 만든 사람).
  //     timetables: 한 주의 표. 칸들은 줄 안에 JSON 으로 둔다
  //       [{ id, day(0=월), start, end(자정부터의 분), title, note, source, group, refId }]
  //     timetable_refs: 안내문의 사진과, AI 가 읽어 낸 프로그램 목록
  //       [{ name, group, note, slots: [{ day, start, end }] }]. 사진은 data/timetable/<id>.<번호>
  `
  CREATE TABLE timetables (
    id          TEXT PRIMARY KEY,
    owner_id    TEXT REFERENCES users(id) ON DELETE SET NULL,
    title       TEXT NOT NULL,
    entries     TEXT NOT NULL DEFAULT '[]',
    created_at  TEXT NOT NULL DEFAULT (${NOW}),
    updated_at  TEXT NOT NULL DEFAULT (${NOW}),
    deleted_at  TEXT
  );
  CREATE TABLE timetable_refs (
    id          TEXT PRIMARY KEY,
    owner_id    TEXT REFERENCES users(id) ON DELETE SET NULL,
    title       TEXT NOT NULL DEFAULT '',
    status      TEXT NOT NULL DEFAULT 'preparing' CHECK (status IN ('preparing', 'ready', 'failed')),
    error       TEXT NOT NULL DEFAULT '',
    -- 사진들의 종류 (JSON 배열, 올린 순서대로)
    image_types TEXT NOT NULL,
    programs    TEXT NOT NULL DEFAULT '[]',
    created_at  TEXT NOT NULL DEFAULT (${NOW}),
    updated_at  TEXT NOT NULL DEFAULT (${NOW}),
    deleted_at  TEXT
  );
  `,

  // 19: 가계부의 분류마다 색을 정한다 ("#rrggbb"). 표의 분류 칸을 그 색으로 옅게 칠한다
  `
  ALTER TABLE ledger_categories ADD COLUMN color TEXT;
  `,

  // 20: 가계부의 표마다 태블릿·PC 와 휴대폰에서 보일 열을 따로 정한다 (JSON 배열. NULL 이면 columns 를 그대로 따른다),
  //     표의 아이콘 (이름에 어울리는 이모지. AI 가 고른다)
  `
  ALTER TABLE ledger_tables ADD COLUMN columns_wide TEXT;
  ALTER TABLE ledger_tables ADD COLUMN columns_mobile TEXT;
  ALTER TABLE ledger_tables ADD COLUMN icon TEXT;
  `,

  // 21: 가계부의 표마다 열을 놓는 순서 (JSON 배열. NULL 이면 정해진 순서),
  //     결제수단 프리셋 (가계부 설정에 등록해 두고 표의 결제수단 칸에서 고른다. 가족이 함께 쓴다)
  `
  ALTER TABLE ledger_tables ADD COLUMN column_order TEXT;
  CREATE TABLE ledger_methods (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    sort        INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL DEFAULT (${NOW}),
    deleted_at  TEXT
  );
  INSERT INTO ledger_methods(id, name, sort) VALUES
    ('method-cash', '현금', 0),
    ('method-credit', '신용카드', 1),
    ('method-debit', '체크카드', 2),
    ('method-transfer', '계좌이체', 3);
  `,

  // 22: 월 마감을 없앴다 (달을 잠그지 않는다). 대신 그 달의 정산 완료 알림을 가족에게 보낸 때를 적는다.
  //     ledger_months 의 status · closed_at 은 이제 쓰지 않는다 (남겨 두기만 한다)
  `
  ALTER TABLE ledger_months ADD COLUMN settled_at TEXT;
  `,

  // 23: 표마다 "모든 달에 표 자동 생성"을 켜는 옵션을 두었다가 같은 날 없앴다 (2026-11-26, 사용자가 정함).
  //     이 열(auto_create)은 이제 쓰지 않는다 (남겨 두기만 한다: 이미 이 판까지 올라간 DB 가 있다)
  `
  ALTER TABLE ledger_tables ADD COLUMN auto_create INTEGER NOT NULL DEFAULT 0;
  `,

  // 24: 가계부의 대출과 자산 (구성원마다 제 것만 본다), 고정 분류 (system_key = 'loan' 은 '원리금': 이름을 바꾸거나 숨길 수 없다.
  //     그 분류의 줄은 서버를 시작할 때 만든다: service.ts 의 ensureSystemCategories)
  `
  ALTER TABLE ledger_categories ADD COLUMN system_key TEXT;
  CREATE TABLE ledger_loans (
    id          TEXT PRIMARY KEY,
    owner_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name        TEXT NOT NULL,
    principal   INTEGER NOT NULL,
    -- 연 이율 (%)
    rate        REAL NOT NULL,
    -- 상환기간 (개월)
    months      INTEGER NOT NULL,
    method      TEXT NOT NULL CHECK (method IN ('equal_payment', 'equal_principal', 'bullet')),
    -- 납입을 마친 회차
    paid        INTEGER NOT NULL DEFAULT 0,
    -- 중도상환들 (JSON 배열: { after, amount })
    prepayments TEXT NOT NULL DEFAULT '[]',
    sort        INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL DEFAULT (${NOW}),
    updated_at  TEXT NOT NULL DEFAULT (${NOW}),
    deleted_at  TEXT
  );
  CREATE INDEX ledger_loans_owner ON ledger_loans(owner_id);
  CREATE TABLE ledger_assets (
    id          TEXT PRIMARY KEY,
    owner_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    -- 자산의 종류 (지금은 예금: deposit)
    kind        TEXT NOT NULL,
    name        TEXT NOT NULL,
    -- 현재 잔고 (원)
    balance     INTEGER NOT NULL DEFAULT 0,
    sort        INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL DEFAULT (${NOW}),
    updated_at  TEXT NOT NULL DEFAULT (${NOW}),
    deleted_at  TEXT
  );
  CREATE INDEX ledger_assets_owner ON ledger_assets(owner_id);
  `,

  // 25: 대출의 납입 내역 (JSON 배열: 손으로 적은 것은 { id, date, amount }, 가계부 줄에서 온 것은 { id, rowId }).
  //     paid 는 이제 '내역을 적기 전에 마친 회차'다 (납입 완료 회차 = paid + 내역의 줄 수)
  `
  ALTER TABLE ledger_loans ADD COLUMN payments TEXT NOT NULL DEFAULT '[]';
  `,

  // 26: 대출의 납입 내역을 가계부와 잇지 않는다 (2026-11-26, 사용자가 정함: 납입 내역은 따로 적는다).
  //     가계부 줄에 이어 있던 내역({ id, rowId })은 그 줄의 지금 날짜와 금액으로 바꿔 적는다 (날짜가 없으면 그 표의 달의 1일).
  //     읽을 때 이미 빠져 있던 것(줄을 지웠거나 분류를 바꾼 것)은 버린다
  (db) => {
    const loans = db
      .prepare("SELECT id, owner_id, payments FROM ledger_loans")
      .all() as { id: string; owner_id: string; payments: string }[];
    const findRow = db.prepare(
      `SELECT r.occurred_on AS occurred_on, r.amount AS amount, t.year_month AS year_month
         FROM ledger_rows r
         JOIN ledger_tables t ON t.id = r.table_id
         JOIN ledger_categories c ON c.id = r.category_id
        WHERE r.id = ? AND r.deleted_at IS NULL AND t.deleted_at IS NULL
          AND t.owner_id = ? AND c.system_key = 'loan'`,
    );
    const save = db.prepare("UPDATE ledger_loans SET payments = ? WHERE id = ?");
    for (const loan of loans) {
      let list: unknown;
      try {
        list = JSON.parse(loan.payments);
      } catch {
        continue;
      }
      if (!Array.isArray(list) || !list.some((p) => p && typeof p.rowId === "string")) continue;
      const next: unknown[] = [];
      for (const p of list) {
        if (!p || typeof p.rowId !== "string") {
          next.push(p);
          continue;
        }
        const row = findRow.get(p.rowId, loan.owner_id) as
          | { occurred_on: string | null; amount: number | null; year_month: string }
          | undefined;
        if (row && Number(row.amount) > 0)
          next.push({ id: p.id, date: row.occurred_on ?? `${row.year_month}-01`, amount: Number(row.amount) });
      }
      save.run(JSON.stringify(next), loan.id);
    }
  },

  // 27: 자산의 부동산(아파트)과 지분 (2026-11-26, 사용자가 정함).
  //     detail: 부동산의 집과 호가 (JSON: { lawdCd, umdNm, aptNm, jibun, area, askingPrice }), shares: 지분 (JSON: [{ userId, percent }], 비면 등록한 사람 100%).
  //     real_estate_months: 국토교통부 아파트 실거래가를 시군구 · 달마다 받아 둔 것 (JSON 배열)
  `
  ALTER TABLE ledger_assets ADD COLUMN detail TEXT;
  ALTER TABLE ledger_assets ADD COLUMN shares TEXT NOT NULL DEFAULT '[]';
  CREATE TABLE real_estate_months (
    lawd_cd    TEXT NOT NULL,
    deal_ym    TEXT NOT NULL,
    items      TEXT NOT NULL,
    fetched_at TEXT NOT NULL,
    PRIMARY KEY (lawd_cd, deal_ym)
  );
  `,

  // 28: 실거래가를 상세 자료(도로명이 있다)로 받았는지 기본 자료로 받았는지 (기본으로 받은 달은 상세를 쓸 수 있게 되면 다시 받는다),
  //     주식의 최근 종가 (금융위원회 주식시세정보, 종목마다 한 줄. 2026-11-26 사용자가 정함: 주식명과 수량을 적으면 평가액을 적는다)
  `
  ALTER TABLE real_estate_months ADD COLUMN source TEXT NOT NULL DEFAULT 'basic';
  CREATE TABLE stock_prices (
    srtn_cd    TEXT PRIMARY KEY,
    itms_nm    TEXT NOT NULL,
    mrkt_ctg   TEXT NOT NULL DEFAULT '',
    clpr       INTEGER NOT NULL,
    flt_rt     REAL,
    bas_dt     TEXT NOT NULL,
    fetched_at TEXT NOT NULL
  );
  `,

  // 29: 주식 시세를 키움증권 REST API 에서도 받는다 (2026-11-26, 사용자가 정함: 금융위원회는 전일 종가뿐이라 키움을 쓴다).
  //     stock_prices.source: 'kiwoom' (현재가) · 'fsc' (금융위원회 종가). stock_list: 키움의 종목 목록 (코스피 · 코스닥 · ETF, 하루에 한 번 받는다)
  `
  ALTER TABLE stock_prices ADD COLUMN source TEXT NOT NULL DEFAULT 'fsc';
  CREATE TABLE stock_list (
    srtn_cd    TEXT PRIMARY KEY,
    itms_nm    TEXT NOT NULL,
    mrkt_ctg   TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL
  );
  `,

  // 30: 주식 시세를 Yahoo Finance(yfinance 와 같은 API)에서 받는다 (2026-11-26, 사용자가 정함: 키움을 없애고 yfinance 를 쓴다. 해외 주식도 원화로).
  //     stock_prices 의 열쇠(srtn_cd)는 이제 Yahoo 심볼(005930.KS, AAPL)이다. currency: 통화, krw: 원화로 본 한 주의 값, market_time: 시장의 시각.
  //     stock_list 는 한국거래소 KIND 의 상장 목록 (한글 이름 → 종목코드). 키움의 설정(앱키 · 시크릿키)은 지운다
  `
  ALTER TABLE stock_prices ADD COLUMN currency TEXT;
  ALTER TABLE stock_prices ADD COLUMN krw REAL;
  ALTER TABLE stock_prices ADD COLUMN market_time TEXT;
  DELETE FROM stock_list;
  DELETE FROM settings WHERE key IN ('kiwoomAppKey', 'kiwoomSecretKey', 'kiwoomMock');
  `,

  // 31: 순자산 통계 (2026-11-26, 사용자가 정함: 'AI 분석'으로 AI 가 통계를 찾아 바꾼다). 한 줄뿐이다.
  //     data: AI 가 찾은 통계 (JSON, 없으면 앱의 기본값), head_age: 가족이 고른 가구주의 연령대, research_*: AI 분석의 상태
  `
  CREATE TABLE net_worth_stats (
    id                   INTEGER PRIMARY KEY CHECK (id = 1),
    data                 TEXT,
    origin               TEXT NOT NULL DEFAULT 'bundled',
    updated_at           TEXT,
    model                TEXT,
    note                 TEXT,
    head_age             TEXT,
    research_started_at  TEXT,
    research_finished_at TEXT,
    research_error       TEXT
  );
  `,
];
