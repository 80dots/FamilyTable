#!/usr/bin/env bash
# FamilyTable DSM 패키지(.spk) 빌드.
#   bash packaging/spk/build.sh                 # 바이너리 포함 (최초 1회 다운로드, 이후 캐시)
#   bash packaging/spk/build.sh --skip-binaries # 구조 검증용 (bin/ 비움)
#   SPK_BUILD=2 bash packaging/spk/build.sh     # 빌드 번호 지정 (주지 않으면 지난 빌드 번호 + 1)
# 결과: dist/spk/FamTable-<ver>-<build>-x86_64.spk
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SPK_SRC="$ROOT/packaging/spk"
OUT_DIR="$ROOT/dist/spk"
WORK="$OUT_DIR/work"
PKG="$WORK/package"
SPK="$WORK/spk"

SKIP_BIN=0
SKIP_BUILD=0
for a in "$@"; do
  case "$a" in
    --skip-binaries) SKIP_BIN=1 ;;
    --skip-build) SKIP_BUILD=1 ;;
    *) echo "unknown option: $a" >&2; exit 1 ;;
  esac
done

VERSION="$(node -e "process.stdout.write(require(process.argv[1]).version)" "$ROOT/package.json")"
# 빌드 번호: NAS 는 버전이 올라간 패키지를 업그레이드로 받는다 → 빌드할 때마다 1씩 올린다.
# 지난 번호는 이 PC 의 .cache/build-number 에 둔다 (git 에 올리지 않는다)
BUILD_FILE="$SPK_SRC/.cache/build-number"
if [ -n "${SPK_BUILD:-}" ]; then
  BUILD="$SPK_BUILD"
else
  BUILD=$(( $(cat "$BUILD_FILE" 2>/dev/null || echo 0) + 1 ))
fi
mkdir -p "$(dirname "$BUILD_FILE")"
echo "$BUILD" > "$BUILD_FILE"
SPK_NAME="famtable-${VERSION}-${BUILD}-x86_64.spk"

echo "== FamilyTable SPK ${VERSION}-${BUILD}"

if [ "$SKIP_BUILD" -eq 0 ]; then
  echo "== 1/5 웹·서버 빌드"
  (cd "$ROOT" && pnpm --filter @famtable/web build && pnpm --filter @famtable/server build)
else
  echo "== 1/5 빌드 생략 (--skip-build)"
fi

echo "== 2/5 패키지 트리 구성"
rm -rf "$WORK"
mkdir -p "$PKG/app/web" "$PKG/bin" "$PKG/ui/images" "$SPK/scripts" "$SPK/conf"

cp -r "$ROOT/apps/server/dist/." "$PKG/app/"
rm -f "$PKG/app/"*.map   # 소스맵은 패키지에 넣지 않는다 (3MB+)
cp -r "$ROOT/apps/web/dist/." "$PKG/app/web/"
cp "$SPK_SRC/ui/config" "$PKG/ui/config"
cp "$SPK_SRC/ui/index.html" "$PKG/ui/index.html"   # DSM 데스크톱 창 안에서 앱을 여는 래퍼
node "$SPK_SRC/gen-icons.mjs" "$PKG/ui/images" "$SPK"

echo "== 3/5 실행 파일"
if [ "$SKIP_BIN" -eq 0 ]; then
  node "$SPK_SRC/fetch-binaries.mjs" --out "$PKG/bin"
else
  echo "   생략 (--skip-binaries). start-stop-status 는 bin/node 가 없으면 실패합니다."
  echo "placeholder" > "$PKG/bin/.gitkeep"
fi

echo "== 4/5 package.tgz"
# 스크립트는 LF 로, 실행 비트 포함. Windows 파일시스템에서도 tar 의 --mode 로 권한을 강제한다.
for f in "$SPK_SRC"/scripts/*; do
  sed 's/\r$//' "$f" > "$SPK/scripts/$(basename "$f")"
done
for f in "$SPK_SRC"/conf/*; do
  sed 's/\r$//' "$f" > "$SPK/conf/$(basename "$f")"
done
sed 's/\r$//' "$PKG/ui/config" > "$PKG/ui/config.tmp" && mv "$PKG/ui/config.tmp" "$PKG/ui/config"

# bin/ 의 실행 파일은 반드시 0755 로. DSM 7 은 target 폴더를 root 소유 읽기 전용으로 두므로
# 설치 후 chmod 로 고칠 수 없다. (Windows 파일시스템에는 실행 비트가 없어 tar --mode 로 강제)
tar -cf "$SPK/package.tar" -C "$PKG" --owner=0 --group=0 --mode='u+rwX,go+rX' --exclude='./bin/*' .
if ls "$PKG/bin"/* >/dev/null 2>&1; then
  tar -rf "$SPK/package.tar" -C "$PKG" --owner=0 --group=0 --mode=0755 ./bin
fi
gzip -9 -n "$SPK/package.tar" && mv "$SPK/package.tar.gz" "$SPK/package.tgz"
echo "   실행 비트 확인:"; tar -tzvf "$SPK/package.tgz" | grep -E ' \./bin/[^/]+$' | awk '{print "   " $1, $6}'

CHECKSUM="$(md5sum "$SPK/package.tgz" | cut -d' ' -f1)"
sed -e "s/@VERSION@/${VERSION}/" -e "s/@BUILD@/${BUILD}/" -e "s/@CHECKSUM@/${CHECKSUM}/" \
  "$SPK_SRC/INFO.template" | sed 's/\r$//' > "$SPK/INFO"

echo "== 5/5 ${SPK_NAME}"
mkdir -p "$OUT_DIR"
tar -cf "$OUT_DIR/$SPK_NAME" -C "$SPK" --owner=0 --group=0 --mode='u+rwx,go+rx' \
  INFO PACKAGE_ICON.PNG PACKAGE_ICON_256.PNG package.tgz scripts conf

ls -la "$OUT_DIR/$SPK_NAME"
echo
echo "설치: DSM 패키지 센터 → 수동 설치 → $OUT_DIR/$SPK_NAME"
echo "     (패키지 센터 → 설정 → 신뢰 수준: '모든 게시자' 필요)"
