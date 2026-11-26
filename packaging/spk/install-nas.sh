#!/usr/bin/env bash
# 빌드한 SPK 를 NAS 에 올려 설치한다 (MyTube 와 같은 방식: SSH 키 접속 + synopkg).
#   pnpm spk:install                                              # dist/spk 의 가장 새 파일
#   bash packaging/spk/install-nas.sh dist/spk/<파일>.spk         # 파일 지정
#   pnpm spk:deploy                                               # 빌드하고 바로 설치
#
# 접속 정보는 저장소 루트의 .env (git 에 올리지 않는다) 나 환경 변수로 준다:
#   NAS_HOST            NAS 주소 (내부망)
#   NAS_HOST_FALLBACK   NAS_HOST 에 닿지 않을 때 쓸 주소 (Tailscale 등, 선택)
#   NAS_USER            SSH 계정
#   NAS_SSH_PORT        SSH 포트 (기본 22)
#   NAS_APP_PORT        설치 뒤 확인할 FamilyTable 포트 (기본 7227)
#
# 전제: 이 PC 의 SSH 키가 NAS 에 등록돼 있고, 그 계정이 synopkg 만은 비밀번호 없이 sudo 할 수 있다
#       (/etc/sudoers.d 에 "%administrators ALL=(root) NOPASSWD: /usr/syno/bin/synopkg").
# 설치하는 동안(1~2분) 서비스가 멈춘다. 데이터(공유 폴더 FamTable)는 그대로 남는다.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
PKG="famtable"

# .env 에서 NAS_ 로 시작하는 줄만 읽는다 (이미 환경 변수로 준 값이 우선)
if [ -f "$ROOT/.env" ]; then
  while IFS='=' read -r key value; do
    case "$key" in
      NAS_HOST | NAS_HOST_FALLBACK | NAS_USER | NAS_SSH_PORT | NAS_APP_PORT)
        value="${value%$'\r'}"
        if [ -z "${!key:-}" ]; then export "$key=$value"; fi
        ;;
    esac
  done < "$ROOT/.env"
fi

: "${NAS_HOST:?NAS_HOST 가 없습니다 (.env 에 적으세요. .env.example 참고)}"
: "${NAS_USER:?NAS_USER 가 없습니다 (.env 에 적으세요. .env.example 참고)}"
SSH_PORT="${NAS_SSH_PORT:-22}"
APP_PORT="${NAS_APP_PORT:-7227}"

SPK="${1:-}"
if [ -z "$SPK" ]; then
  SPK="$(ls -t "$ROOT"/dist/spk/${PKG}-*.spk 2>/dev/null | head -n1 || true)"
fi
if [ -z "$SPK" ] || [ ! -f "$SPK" ]; then
  echo "설치할 SPK 가 없습니다. 먼저 pnpm spk:build 를 실행하세요." >&2
  exit 1
fi
# 파일 이름 famtable-<버전>-<빌드>-x86_64.spk → 설치 뒤 서버가 알려 줄 버전 "<버전>-<빌드>"
EXPECT_VERSION="$(basename "$SPK" | sed -E "s/^${PKG}-(.+)-x86_64\.spk$/\1/")"

# ---------- 닿는 주소 고르기 ----------
SSH_BASE=(-p "$SSH_PORT" -o BatchMode=yes -o ConnectTimeout=8 -o StrictHostKeyChecking=yes -o LogLevel=ERROR)
HOST=""
SSH_OPTS=()
for candidate in "$NAS_HOST" "${NAS_HOST_FALLBACK:-}"; do
  [ -n "$candidate" ] || continue
  opts=("${SSH_BASE[@]}")
  # 다른 주소로 붙더라도 호스트 키는 원래 주소로 등록된 것과 대조한다
  [ "$candidate" = "$NAS_HOST" ] || opts+=(-o "HostKeyAlias=$NAS_HOST")
  if ssh "${opts[@]}" "$NAS_USER@$candidate" true 2>/dev/null; then
    HOST="$candidate"
    SSH_OPTS=("${opts[@]}")
    break
  fi
  echo "   $candidate 에 닿지 않음"
done
if [ -z "$HOST" ]; then
  echo "NAS 에 SSH 로 접속하지 못했습니다 ($NAS_HOST${NAS_HOST_FALLBACK:+, $NAS_HOST_FALLBACK})." >&2
  exit 1
fi
nas() { ssh "${SSH_OPTS[@]}" "$NAS_USER@$HOST" "$@"; }
health() { curl -s --max-time 5 "http://$HOST:$APP_PORT/api/health" 2>/dev/null || true; }

echo "== $(basename "$SPK") → $NAS_USER@$HOST"

# ---------- 1. 올리기 ----------
echo "== 1/4 올리기"
REMOTE_DIR="$(nas 'cd && pwd -P')"
REMOTE_SPK="$REMOTE_DIR/${PKG}-install.spk"
cleanup() { nas "rm -f '$REMOTE_SPK'" 2>/dev/null || true; }
trap cleanup EXIT
LOCAL_SHA="$(sha256sum "$SPK" | cut -d' ' -f1)"
# scp 대신 ssh + cat (DSM 의 scp 는 옛 프로토콜만 받는다)
REMOTE_SHA="$(nas "cat > '$REMOTE_SPK' && sha256sum '$REMOTE_SPK' | cut -d' ' -f1" < "$SPK")"
if [ "$LOCAL_SHA" != "$REMOTE_SHA" ]; then
  echo "올린 파일이 원본과 다릅니다 (sha256 $LOCAL_SHA ≠ $REMOTE_SHA)" >&2
  exit 1
fi
echo "   sha256 일치 ${LOCAL_SHA:0:12}…"

# ---------- 2. 설치 ----------
echo "== 2/4 설치 (synopkg install)"
BEFORE="$(health)"
[ -n "$BEFORE" ] && echo "   설치 전: $BEFORE" || echo "   설치 전: 실행 중이 아님"
if ! INSTALL_OUT="$(nas "sudo -n /usr/syno/bin/synopkg install '$REMOTE_SPK'")"; then
  echo "$INSTALL_OUT"
  echo "synopkg install 실패" >&2
  exit 1
fi
echo "$INSTALL_OUT"
case "$INSTALL_OUT" in
  *'"success":true'*) ;;
  *)
    echo "synopkg install 이 성공을 알리지 않았습니다" >&2
    exit 1
    ;;
esac
# 처음 설치한 패키지는 멈춘 채로 끝난다 (업그레이드는 돌던 패키지를 스스로 다시 시작한다)
case "$INSTALL_OUT" in
  *installed_and_stopped*)
    echo "   처음 설치라 시작을 요청합니다 (synopkg start)"
    nas "sudo -n /usr/syno/bin/synopkg start $PKG" || true
    echo
    ;;
esac

# ---------- 3. 시작 확인 ----------
echo "== 3/4 시작 확인"
wait_health() {
  local i=0
  while [ "$i" -lt "$1" ]; do
    case "$(health)" in *"\"version\":\"$EXPECT_VERSION\""*) return 0 ;; esac
    sleep 3
    i=$((i + 3))
  done
  return 1
}
if ! wait_health 45; then
  echo "   아직 응답이 없어 시작을 요청합니다 (synopkg start)"
  nas "sudo -n /usr/syno/bin/synopkg start $PKG" || true
  echo
  if ! wait_health 150; then
    echo "서버가 $EXPECT_VERSION 으로 응답하지 않습니다. 지금 응답: $(health)" >&2
    echo "--- start.log (마지막 40줄)" >&2
    nas "tail -n 40 /volume*/FamTable/data/logs/start.log /var/packages/$PKG/var/start.log 2>/dev/null" >&2 || true
    exit 1
  fi
fi

# ---------- 4. 결과 ----------
echo "== 4/4 설치 완료"
echo "   $(health)"
echo "   내부망 주소: http://$NAS_HOST:$APP_PORT/"
