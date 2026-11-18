#!/bin/sh
# 모든 패키지 스크립트가 공유하는 변수. DSM 7 이 SYNOPKG_* 환경변수를 넣어 준다.
PKG_NAME="${SYNOPKG_PKGNAME:-famtable}"
PKG_DIR="/var/packages/${PKG_NAME}"
TARGET_DIR="${SYNOPKG_PKGDEST:-${PKG_DIR}/target}"
VAR_DIR="${SYNOPKG_PKGVAR:-${PKG_DIR}/var}"

# var 디렉터리마저 못 쓰면 /tmp 로 (진단 목적)
if ! mkdir -p "$VAR_DIR" 2>/dev/null || ! touch "$VAR_DIR/.w" 2>/dev/null; then
  VAR_DIR="/tmp/${PKG_NAME}-var"
  mkdir -p "$VAR_DIR" 2>/dev/null
fi
rm -f "$VAR_DIR/.w" 2>/dev/null

# 설치/제거 스크립트용 로그. 이전 패키지 사용자가 남긴 파일이면 못 쓰므로 uid 별 파일로 우회한다.
LOG_FILE="${VAR_DIR}/install.log"
if [ -e "$LOG_FILE" ] && [ ! -w "$LOG_FILE" ]; then
  LOG_FILE="${VAR_DIR}/install-$(id -u).log"
fi
PID_FILE="${VAR_DIR}/famtable.pid"

# data-share 로 만든 공유 폴더의 실제 경로 (/volumeN/FamTable).
share_path() {
  p=""
  if [ -x /usr/syno/sbin/synoshare ]; then
    p=$(/usr/syno/sbin/synoshare --get FamTable 2>/dev/null | sed -n 's/.*Path[^[]*\[\([^]]*\)\].*/\1/p' | head -n1)
  fi
  if [ -z "$p" ]; then
    for v in /volume1 /volume2 /volume3 /volume4 /volume5 /volume6 /volume7 /volume8; do
      if [ -d "$v/FamTable" ]; then p="$v/FamTable"; break; fi
    done
  fi
  echo "$p"
}

SHARE_DIR="$(share_path)"
SHARE_WRITABLE=0
if [ -n "$SHARE_DIR" ] && mkdir -p "$SHARE_DIR/data" 2>/dev/null && touch "$SHARE_DIR/data/.w" 2>/dev/null; then
  SHARE_WRITABLE=1
  rm -f "$SHARE_DIR/data/.w"
fi

if [ "$SHARE_WRITABLE" -eq 1 ]; then
  DATA_DIR="${SHARE_DIR}/data"
else
  # 공유 폴더에 못 쓰면 일단 var 아래에서 기동한다. 설정 → 시스템 상태가 데이터 폴더 위치를 보여 준다.
  DATA_DIR="${VAR_DIR}/data"
fi

log() {
  echo "$(date '+%Y-%m-%d %H:%M:%S') [$1] $2" >> "$LOG_FILE" 2>/dev/null
}
