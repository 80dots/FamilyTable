# FamTable 개발 계획

> 시놀로지 NAS(DS1513+)에 DSM 패키지로 설치하는 가족용 서비스. 가계부부터 시작해 채팅, 메모, 일정, SmartThings 제어를 차례로 붙인다.
> 작성일: 2026-11-18 (v1)

---

## 0. 확정된 요구사항

| 항목          | 내용                                                                                       | 설계에 미치는 영향                                                                  |
| ------------- | ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| 서버          | 시놀로지 NAS DS1513+ 에서 구동, 외부에서 NAS 로 접속                                       | 네이티브 DSM 패키지(SPK). 아래 "DS1513+ 제약" 참고                                  |
| 외부 접속     | 시놀로지 DDNS + DSM 역방향 프록시 + DSM 인증서                                             | 앱과 API 가 같은 주소 → 쿠키 세션. WebSocket 은 프록시 설정과 60초 끊김을 고려      |
| 클라이언트    | 브라우저 + PWA 가 기본. Android 는 APK 도 배포                                             | 웹 UI 하나를 PWA·APK 에서 함께 쓴다                                                 |
| 데스크톱      | Windows·Mac 프로그램 (향후, Rust 기반)                                                     | Tauri 2 로 같은 웹 UI 를 감싼다                                                     |
| 월패드        | ESP32 기반 7인치 터치 디스플레이 기기 (향후)                                               | 브라우저가 없다 → 화면용으로 요약한 전용 API 와 기기 토큰                           |
| AI            | 곳곳에 AI 에이전트. Claude 헤드리스 모드가 기본이고 API 방식도 지원. 구독 토큰·API 키 모두 | 실행기를 추상화하고, 모듈의 도구를 한 번 정의해 양쪽에 노출                         |
| 기능          | 가족 채팅, 메모, 일정, SmartThings 제어, 가계부                                            | 기능마다 모듈 하나. 공개 범위·권한·이벤트는 공통 기반으로                           |
| 구현 순서     | 가계부부터, 이후 순차                                                                      | 로드맵 참고                                                                         |
| 가계부        | 정산 단위는 월. 구성원마다 자기 가계부. '공개'한 내용만 통합 가계부에 반영                 | 월(정산) 테이블, 항목별 공개 범위, 통합 가계부는 복사 없이 조회                     |
| 참고 프로젝트 | MyTube, TinyTerminal(Pocket) — 같은 NAS 에 배포된 형제 프로젝트                            | SPK 제작, Node·Claude Code 동봉, 역방향 프록시, SmartThings, ESP32 펌웨어를 재사용 |

### DS1513+ 제약 (MyTube·TinyTerminal 이 실기에서 확인한 것)

- CPU 는 Atom D2700/D2701(2코어 4스레드, SSE4.2 없음), 커널 3.10, DSM 7.1 이 마지막 버전(glibc 2.26), RAM 4GB 를 MyTube·Pocket Bridge 와 나눠 쓴다.
- Docker 대신 **네이티브 SPK** 로 배포한다. Node 는 unofficial-builds 의 `glibc-217` 변형(22.x)을 패키지에 넣는다.
- **네이티브 모듈을 쓰지 않는다.** DB 는 Node 내장 `node:sqlite`, 비밀번호 해시는 `node:crypto` 의 scrypt, 서버는 esbuild 로 파일 하나로 묶는다.
- Claude Code 는 **Node 로 도는 마지막 판(2.1.112)** 만 실행된다. 패키지에 넣고 동봉 Node 로 `node claude/cli.js -p` 로 띄운다. 한 번 띄우는 데 몇 초가 걸리므로 미리 띄워 두고, 동시에 2개 이하만 실행한다.
- Node 프로세스 메모리 상한은 512MB (`--max-old-space-size`).
- SPK 제작 주의점은 MyTube 의 `docs/spk-notes.md` 를 따른다: 패키지명 소문자, privilege 에 사용자 이름 명시, tar 로 실행 비트 강제, 공유 폴더(`FamTable`) 자동 생성, `/tmp`·`@appdata` 는 noexec.

---

## 1. 아키텍처

```
[휴대폰·PC 브라우저 / PWA / APK / 데스크톱]
        │ HTTPS  https://<DDNS 이름>:7897
        ▼
[공유기 포트포워딩] → [DSM 역방향 프록시 (인증서, WebSocket)] → http://localhost:7227
                                                                    │
[DSM 데스크톱 아이콘] ── 같은 호스트의 7227(http) 또는 7897(https) ──┤
[월패드(ESP32)] ── 내부망 http 또는 DDNS https, 기기 토큰 ───────────┤
                                                                    ▼
                         ┌─ DSM 패키지 "famtable" (/var/packages/famtable) ─┐
                         │  node server.js (Fastify)                         │
                         │    ├─ API + 정적 SPA                              │
                         │    ├─ 실시간 연결 (WebSocket /api/ws)             │
                         │    ├─ core: 인증·구성원·권한·이벤트·AI 실행기     │
                         │    ├─ modules: ledger, chat, memo, calendar, …    │
                         │    └─ SQLite (node:sqlite)                        │
                         │  동봉: node (glibc-217), claude (2.1.112)         │
                         └───────────────────────────────────────────────────┘
                                             │
                                             ▼
                              /volume1/FamTable/data   (패키지가 만드는 공유 폴더)
                                ├─ famtable.db, backups/
                                └─ logs/ (start.log, server.log)
```

서버 하나가 중심이고, 클라이언트는 모두 같은 API 를 쓴다. 웹 UI 를 한 번 만들어 PWA·APK·데스크톱에서 함께 쓰고, 브라우저를 돌릴 수 없는 ESP32 만 전용 API 를 쓴다.

---

## 2. 기술 스택

| 영역     | 선택                                                              | 이유                                                                 |
| -------- | ----------------------------------------------------------------- | -------------------------------------------------------------------- |
| 런타임   | Node.js 22 (glibc-217), TypeScript                                | DS1513+ 에서 확인된 조합                                             |
| 서버     | Fastify 5, Zod, `@fastify/websocket`                              | 가볍고 MyTube 와 같다. 서버는 esbuild 로 `server.js` 하나로 묶는다   |
| DB       | SQLite (`node:sqlite`) + 얇은 SQL 계층 + `user_version` 마이그레이션 | 네이티브 모듈이 없다. 파일 하나로 백업                               |
| 웹       | React 19, Vite, Tailwind CSS 4, shadcn/ui, TanStack Query, PWA    | 정적 파일로 빌드해 서버가 함께 서빙                                  |
| 계약     | `packages/shared` 의 Zod 스키마와 타입                            | 서버와 웹이 같은 정의를 쓴다. 나중에 여기서 OpenAPI 문서를 만든다    |
| Android  | 웹 UI 를 감싼 APK (Capacitor)                                     | UI 재사용. 카드 결제 알림 자동 입력 같은 네이티브 기능을 붙일 수 있다 |
| 데스크톱 | Tauri 2 (Rust)                                                    | Rust 기반이면서 웹 UI 재사용                                         |
| 월패드   | ESP32-S3, ESP-IDF 5.5, LVGL 9                                     | TinyTerminal 펌웨어와 같은 도구                                      |
| AI       | NAS 의 Claude Code(구독 토큰) 또는 `@anthropic-ai/sdk`(API 키)    | 설정에서 고른다                                                      |

---

## 3. 저장소 구조

```
apps/server        API 서버
  src/core         id, 이벤트 버스, 구성원 (이후: 권한, 알림, AI 실행기)
  src/auth         비밀번호, 세션, 요청 검사
  src/db           node:sqlite 헬퍼, 마이그레이션
  src/routes       HTTP·WebSocket 라우트
  src/modules      기능 모듈 (Phase 1 부터: ledger, …)
apps/web           웹 UI (PWA)
apps/android       APK 래퍼 (Phase 3)
apps/desktop       Tauri (Phase 8)
firmware/wallpad   ESP32 (Phase 7)
packages/shared    Zod 스키마, 타입
packaging/spk      DSM 패키지 빌드
docs               NAS 점검 절차 등
```

새 기능은 `apps/server/src/modules/<이름>` (라우트, 서비스, 이벤트, AI 도구)과 `apps/web/src/features/<이름>`, 그리고 `packages/shared` 의 계약을 더하는 것으로 끝나게 한다.

---

## 4. 공통 기반

- **공개 범위**: 개인이 만드는 모든 데이터에 `owner_id` 와 `visibility`(`private` | `family`)를 둔다. 가계부의 '공개'가 메모·일정에도 그대로 쓰인다.
- **권한 검사는 한 곳**: 서비스 계층에서만 "본인 것이거나 `family`" 를 검사한다. AI 에이전트도 요청한 구성원의 권한으로 도구를 호출해, 비공개 항목이 채팅 답변 등으로 새지 않게 한다.
- **이벤트 버스** (`core/events.ts`): 데이터가 바뀌면 이벤트를 알리고, 실시간 연결·푸시 알림·AI 가 이를 듣는다. 이벤트마다 받을 사람(모두 또는 구성원 목록)을 정한다.
- **id 와 시각**: id 는 UUIDv7 글자, 시각은 UTC ISO 8601 글자. 모든 줄에 수정 시각을 두고, 지울 때는 지운 시각을 적는다(오프라인 클라이언트 동기화 대비).
- **기기 토큰**: 월패드는 공용 기기다. 구성원 세션이 아닌 기기 토큰을 쓰고, `family` 로 공개한 데이터만 본다.
- **배포 허브**: APK, 데스크톱 업데이트, ESP32 펌웨어는 NAS 의 서버가 직접 내려 준다.

---

## 5. 가계부 설계 (Phase 1)

| 테이블              | 내용                                                                                                   |
| ------------------- | ------------------------------------------------------------------------------------------------------ |
| `ledger_months`     | 구성원, 연월, 상태(작성 중/마감), 마감 시각. **정산의 단위** (이월 금액은 Phase 2)                     |
| `ledger_entries`    | 소유자, 귀속 월, 날짜(선택), 수입/지출/이체, 금액(원 단위 정수), 분류, 결제수단, 메모, 공개 범위, 입력 출처 |
| `ledger_categories` | 가족 공용 분류 트리                                                                                    |
| `ledger_accounts`   | 구성원별 결제수단·계좌                                                                                 |
| `ledger_recurring`  | 고정 수입·지출(월세, 통신비 등). 매월 자동으로 항목을 만든다                                           |
| `ledger_budgets`    | 월 예산 (개인 / 가족)                                                                                  |

- 항목은 한 달에 속하고, 그 달을 **마감**하면 잠긴다. 고치려면 마감을 푼다.
- **통합 가계부**는 데이터를 복사하지 않고 `visibility = 'family'` 인 항목을 조회하는 화면이다. 공개를 바꾸면 바로 반영된다. 월 단위 정산 화면으로 만들고 구성원별 마감 여부를 함께 보여 준다.
- 공개는 항목 단위로 정하되, 분류·결제수단별 기본값을 둔다.
- 분류는 가족 공용이다(구성원마다 다르면 통합 집계가 되지 않는다).
- 금액은 원 단위 정수로 저장한다.
- Phase 1 에서 만든 것은 `ledger_categories`, `ledger_months`, `ledger_entries` 다. 결제수단·고정 항목·예산·이월은 Phase 2 에서 더한다.
- 규칙은 `apps/server/src/modules/ledger/service.ts` 한 곳에 있고, `ledger.test.ts` 가 공개 범위와 마감 잠금을 확인한다.

---

## 6. AI 에이전트 (Phase 2)

- 실행기(`apps/server/src/core/ai`)를 하나로 추상화하고 구현을 둘 둔다. 관리자가 설정 → AI 에서 방식·모델·토큰/키를 정한다.
  - **NAS 의 Claude Code**: 동봉한 2.1.112 를 `claude -p` 로 실행. 인증은 `claude setup-token` 으로 만든 구독 토큰(`CLAUDE_CODE_OAUTH_TOKEN`). MyTube 의 `services/localClaude.ts` 가 선례.
  - **API**: `@anthropic-ai/sdk`. 인증은 API 키.
- 지금의 실행기는 "한 번 묻고 정해 둔 모양(JSON)의 답 받기"(`aiJson`)만 한다. 가계부 입력처럼 글을 정해진 모양으로 옮기는 일에는 이것으로 충분하다.
- 도구를 쓰는 에이전트는 채팅 비서를 만들 때(Phase 4) 더한다: 각 모듈이 도구(예: 가계부 항목 추가, 월 요약 조회)를 한 번 정의하면 Claude Code 에는 MCP 서버로, API 에는 tool 정의로 노출한다. TinyTerminal 의 `smartthings-mcp.ts` 가 선례.
- AI 의 답은 믿지 않고 서버가 다시 확인한다 (금액·날짜·분류). 구성원의 글 안에 지시처럼 보이는 말이 있어도 따르지 않게 지시문에 적는다.
- AI 가 데이터를 쓸 때는 "제안 → 구성원 확인" 으로 한다.
- 가계부에서의 쓰임: 자연어 입력("어제 이마트 5만3천원"), 영수증 사진 읽기(이미지 축소는 클라이언트에서), 자동 분류, 월간 리포트.
- 토큰과 키는 암호화해 저장한다.

---

## 7. 보안

- 공개 가입이 없다. 첫 관리자는 설치 직후 한 번 만들고, 나머지는 관리자가 만든 초대 링크(기한 있음, 1회용)로 들어온다.
- 비밀번호는 scrypt 해시, 세션 토큰은 서버에 해시만 저장. 쿠키는 `HttpOnly`, `SameSite=Lax`, https 접속에서는 `Secure`.
- 상태를 바꾸는 요청과 WebSocket 연결은 같은 호스트의 페이지에서 온 것만 받는다.
- 접속 주소는 NAS 자신의 역방향 프록시가 알려 준 값만 믿는다. 로그인·초대 수락은 접속 주소당 15분에 10회로 제한한다.
- 다른 사이트가 앱을 창 안에 넣지 못하게 한다(같은 호스트의 DSM 창만 허용).
- 내부 포트(7227)는 공유기에서 밖으로 열지 않는다. 밖에서는 역방향 프록시(https)만 거친다.

---

## 8. 로드맵

| 단계 | 내용                                                                                        |
| ---- | ------------------------------------------------------------------------------------------- |
| 0    | 기반: 모노레포, 서버 골격, 인증·구성원·초대, DB 마이그레이션, 웹 셸(PWA), 실시간 연결, SPK  |
| 1    | 가계부 MVP: 내 가계부 월 화면, 항목 입력·수정, 분류, 공개 설정, 월 마감, 통합 가계부        |
| 2    | 가계부 확장 + AI: 고정 항목, 예산, 엑셀/CSV 가져오기·내보내기, AI 실행기, AI 입력·리포트    |
| 3    | Android APK: 서버에서 배포, 푸시 알림                                                       |
| 4    | 채팅: 실시간 대화, 대화방에 AI 비서 참여                                                    |
| 5    | 메모·일정                                                                                   |
| 6    | SmartThings: 기기 조회·제어, AI 도구로 노출 (TinyTerminal 의 `smartthings.ts` 를 옮겨 쓴다) |
| 7    | 월패드: 기기 전용 API, ESP32 펌웨어, OTA                                                    |
| 8    | 데스크톱: Tauri 로 Windows·Mac 빌드                                                         |

### Phase 0 진행 상황

- [x] 모노레포 (pnpm), 공유 계약 (`packages/shared`)
- [x] 서버: 설정, `node:sqlite` + 마이그레이션, 세션 인증, 초기 설정, 초대, 구성원 관리, 시스템 정보
- [x] 실시간 연결: 이벤트 버스, WebSocket `/api/ws` (25초마다 신호)
- [x] 웹: PWA 셸, 초기 설정·로그인·초대 수락, 홈, 설정, 구성원과 초대, 시스템 상태
- [x] SPK 빌드 (`pnpm spk:build`): Node 22.23.4 glibc-217, Claude Code 2.1.112 동봉
- [x] 개발 PC 에서 확인 (2026-11-18): 타입 검사, 빌드, API 시나리오(인증·초대·권한·Origin 검사), WebSocket, 화면
- [x] NAS 자동 설치 (`pnpm spk:deploy`): SSH 키 접속으로 올리고 `synopkg install` (MyTube 와 같은 방식)
- [x] NAS 실기 확인 (2026-11-18, 빌드 1 설치 → 빌드 2 업그레이드): Node v22.23.4, SQLite 3.53.4, Claude Code 2.1.112 실행, 공유 폴더 `FamTable` 생성과 쓰기, 업그레이드 전 DB 백업, 서버 메모리 약 60MB, WebSocket 응답
- [x] 외부 접속 (2026-11-18): 관리자 계정 생성, 역방향 프록시(https 7897 → 7227)와 포트포워딩 뒤 https 응답(유효한 인증서)과 WebSocket 통과를 확인. 처음에는 규칙에 WebSocket 머리글이 빠져 연결 요청이 404 로 돌아왔다
- [ ] 남은 확인 ([docs/phase0-nas-checklist.md](docs/phase0-nas-checklist.md)): 로그인한 화면에서 실시간 연결이 2분 넘게 유지되는지(프록시 읽기 제한 60초, 서버 신호 25초), DSM 데스크톱 창
- [ ] PWA 설치(서비스 워커)를 실제 브라우저에서 확인 (개발 도구의 브라우저에서는 서비스 워커를 등록할 수 없었다)

### Phase 1 진행 상황

- [x] 계약과 DB: 분류, 월(정산 상태), 항목 (`packages/shared`, 마이그레이션 2)
- [x] 서버: 내 가계부(한 달의 항목·합·분류별 합), 항목 쓰기·고치기·지우기, 월 마감·마감 풀기, 통합 가계부, 분류 관리, 변경 알림(`ledger.changed`, 비공개 항목은 본인에게만)
- [x] 서버 테스트 (`pnpm test`): 비공개 항목이 새지 않는가, 남의 항목을 못 고치는가, 마감한 달이 잠기는가, 잘못된 값을 거르는가
- [x] 웹: 가계부(내 가계부 / 통합 가계부, 달 옮기기), 항목 적기·고치기 대화상자, 마감, 설정 → 가계부 분류
- [x] 개발 PC 에서 화면 확인 (2026-11-18): 적기, 고치기, 분류의 처음 공개 범위 따라가기, 통합 가계부에 공개 항목만 모이는지, 다른 구성원의 변경이 새로 고침 없이 반영되는지, 마감 뒤 잠금
- [ ] 가족이 실제로 써 보며 다듬기 (분류 구성, 입력 흐름)

Phase 2 로 넘긴 것: 결제수단, 고정 항목, 예산, 이월, 연간 보기, 엑셀/CSV, AI 입력.

### Phase 2 진행 상황

AI 부터 만든다 (이 NAS 에서 가장 불확실한 부분이라 먼저 확인한다).

- [x] AI 설정: 방식(쓰지 않음 / NAS 의 Claude Code / Claude API), 모델(Opus·Sonnet·Haiku), 토큰·키(암호화해 저장, 화면에 다시 내주지 않음), "Claude 에 물어보기" 확인
- [x] AI 실행기: NAS 의 Claude Code(미리 띄워 두기, 동시 2개), Claude API(구조화 출력, 거절 시 서버 쪽 대체 모델)
- [x] 가계부 말로 적기: 글 → AI 의 제안 → 구성원이 "이대로 적기" 또는 "고쳐서 적기"
- [x] 서버 테스트: 설정 권한, 비밀 값 암호화, 제안 만들기(AI 의 답을 다시 확인), AI 가 꺼졌을 때
- [x] 개발 PC 에서 확인 (2026-11-18): 가짜 토큰·키로 두 방식이 실제로 실행돼 인증 오류로 돌아오는 것, 가짜 답으로 화면 흐름
- [ ] **실제 토큰·키로 확인**: 설정 → AI 에 토큰을 넣고 "Claude 에 물어보기"와 말로 적기를 NAS 에서 써 본다 (걸리는 시간, 답의 정확도)
- [ ] 고정 항목, 예산, 이월, 결제수단
- [ ] 엑셀/CSV 가져오기·내보내기, 연간 보기, 월간 리포트(AI), 영수증 사진 읽기(AI)

---

## 9. 미정 사항

- **AI 기본 모델**: 처음 값은 Opus 5.5 다 (설정 → AI 에서 바꾼다). 가계부 입력처럼 짧은 일에는 Haiku 로도 충분할 수 있다. 실제로 써 보고 정한다. MyTube 는 `claude-haiku-5-5` 를 쓴다.
- **구독 계정의 헤드리스 사용**: 본인의 Claude Code 와 사용량 한도를 공유한다. 가족 서비스 용도가 약관에 맞는지는 확인하지 않았다 (사용자가 판단할 일). 말로 적기는 구성원당 10분에 30번으로 제한한다.
- **포트**: 내부 7227, 외부 7897 (7000번대에서 무작위로 정했다. 3000/3443 은 MyTube, 8787~8790/8443/8444 는 Pocket Bridge). 바꾸려면 `packaging/spk/scripts/start-stop-status`, `INFO.template`, `ui/index.html`, `apps/server/src/config.ts`, `apps/web/vite.config.ts` 를 함께 고친다.
- **월패드 보드**: 7인치 터치 ESP32-S3 보드 선정 (Phase 7).
