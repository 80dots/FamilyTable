#!/bin/sh
# DS1513+ 에 SSH 로 접속해 실행하는 환경 점검 스크립트. 결과를 그대로 복사해 보고하면 된다.
#   scp packaging/spk/check-nas.sh admin@<nas-ip>:/tmp/ && ssh admin@<nas-ip> sh /tmp/check-nas.sh
echo "===== FamilyTable NAS 점검 $(date) ====="
echo
echo "--- 모델 / DSM"
grep -E '^(productversion|buildnumber|smallfixnumber)=' /etc.defaults/VERSION 2>/dev/null
echo "model: $(cat /proc/sys/kernel/syno_hw_version 2>/dev/null)"
echo "platform: $(uname -m) / $(grep -m1 'model name' /proc/cpuinfo | cut -d: -f2)"
echo "cores: $(grep -c ^processor /proc/cpuinfo)"
echo
echo "--- glibc (Node 공식 빌드는 2.28 이상 필요, glibc-217 빌드는 2.17 이상)"
if [ -x /lib/libc.so.6 ]; then /lib/libc.so.6 2>/dev/null | head -n1; fi
if [ -x /lib64/libc.so.6 ]; then /lib64/libc.so.6 2>/dev/null | head -n1; fi
ldd --version 2>/dev/null | head -n1
echo
echo "--- 메모리"
free -m 2>/dev/null || grep -E 'MemTotal|MemAvailable' /proc/meminfo
echo
echo "--- 볼륨"
df -h 2>/dev/null | grep -E 'volume|Filesystem'
echo
echo "--- 설치된 관련 패키지"
ls /var/packages 2>/dev/null | grep -iE 'node|famtable|mytube|TinyTerminalBridge' || echo "(없음)"
echo
echo "--- 공유 폴더 FamTable"
/usr/syno/sbin/synoshare --get FamTable 2>/dev/null || echo "(아직 없음)"
echo
if [ -d /var/packages/famtable ]; then
  T=/var/packages/famtable/target
  echo "--- FamilyTable 패키지"
  grep -E '^version=' /var/packages/famtable/INFO
  echo "status: $(/var/packages/famtable/scripts/start-stop-status status >/dev/null 2>&1 && echo running || echo stopped)"
  echo "bin: $(ls -1 $T/bin 2>/dev/null | tr '\n' ' ')"
  echo "  node: $("$T/bin/node" -v 2>&1 | head -n1)"
  echo "  node:sqlite: $("$T/bin/node" -e 'const {DatabaseSync}=require("node:sqlite");console.log(new DatabaseSync(":memory:").prepare("select sqlite_version() v").get().v)' 2>&1 | tail -n1)"
  echo "  claude: $("$T/bin/node" "$T/bin/claude/cli.js" --version 2>&1 | head -n1)"
  echo
  echo "--- 헬스체크"
  wget -qO- http://127.0.0.1:7227/api/health 2>/dev/null || curl -s http://127.0.0.1:7227/api/health 2>/dev/null || echo "(응답 없음)"
  echo
  echo "--- 최근 로그"
  tail -n 30 "$(/var/packages/famtable/scripts/start-stop-status log 2>/dev/null)" 2>/dev/null
fi
echo
echo "===== 끝 ====="
