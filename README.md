# FamilyTable

시놀로지 NAS(DS1513+)에 DSM 패키지로 설치하는 가족용 서비스. 가계부, 채팅, 메모, 일정, SmartThings 제어를 차례로 붙인다.

- 전체 계획: [PLAN.md](PLAN.md)
- NAS 설치와 점검 절차: [docs/phase0-nas-checklist.md](docs/phase0-nas-checklist.md)

## 빠른 시작

```bash
pnpm install
pnpm dev
```

브라우저에서 http://localhost:5174 를 연다. 서버는 7227 포트에서 돌고, 데이터는 `apps/server/var/data` 에 생긴다.
처음 열면 관리자 계정을 만드는 화면이 나온다. 환경 변수는 [.env.example](.env.example) 참고.

| 명령             | 하는 일                                 |
| ---------------- | --------------------------------------- |
| `pnpm dev`       | 서버와 웹을 함께 실행 (고치면 바로 반영) |
| `pnpm typecheck` | 전체 타입 검사                          |
| `pnpm test`      | 서버 테스트 (가계부 규칙, AI 설정)      |
| `pnpm lint`      | ESLint                                  |
| `pnpm build`     | 웹과 서버 빌드                          |
| `pnpm start`     | 빌드한 서버 실행 (웹 포함)              |
| `pnpm icons`     | PWA 아이콘 다시 만들기                  |
| `pnpm spk:build` | DSM 패키지 만들기                       |
| `pnpm spk:install` | 만든 패키지를 NAS 에 올려 설치        |
| `pnpm spk:deploy` | 패키지를 만들고 바로 NAS 에 설치       |

## 구조

```
apps/server      API 서버 (Fastify, node:sqlite)
apps/web         웹 UI (React, Tailwind, shadcn/ui, PWA)
packages/shared  서버와 웹이 함께 쓰는 Zod 스키마와 타입
packaging/spk    DSM 패키지 빌드
```

## DSM 패키지 만들기

```bash
pnpm spk:build
```

`dist/spk/famtable-<버전>-<빌드>-x86_64.spk` 가 생긴다. 빌드 번호는 빌드할 때마다 1씩 오른다. Windows 에서는 Git Bash 가 필요하다(tar, md5sum).
처음 빌드할 때 Node(약 60MB)와 Claude Code(약 19MB)를 받아 `packaging/spk/.cache` 에 둔다.

## NAS 에 설치

```bash
pnpm spk:deploy
```

패키지를 만들고 SSH 로 NAS 에 올린 뒤 `synopkg install` 로 설치하고, 서버가 새 버전으로 응답하는지 확인한다. 설치하는 1~2분 동안 서비스가 멈추고, 데이터(공유 폴더 `FamTable`)는 그대로 남는다.
접속 정보(`NAS_HOST`, `NAS_USER`, `NAS_SSH_PORT` 등)는 저장소 루트의 `.env` 에 적는다([.env.example](.env.example) 참고). 이 PC 의 SSH 키가 NAS 에 등록돼 있고, 그 계정이 `synopkg` 를 비밀번호 없이 sudo 할 수 있어야 한다.
손으로 설치하려면 패키지 센터 → 수동 설치에 SPK 파일을 올린다.

## 외부 접속

DSM 의 역방향 프록시로 `https://<DDNS 이름>:7897` → `http://localhost:7227` 을 잇는다. 규칙의 "사용자 지정 머리글"에 WebSocket 을 추가해야 실시간 연결이 지나간다. 자세한 절차는 [docs/phase0-nas-checklist.md](docs/phase0-nas-checklist.md).
