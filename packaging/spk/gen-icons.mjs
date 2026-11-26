// 외부 라이브러리 없이 PNG 아이콘을 만든다: 원본 그림(icon-source.png, 흰 바탕의 검은 선 그림)을
// 읽어 흰 둥근 사각형 위에 크기별로 줄여 넣는다.
// 앱(PWA) 아이콘도 이 스크립트로 만든다 (pnpm icons):
//   node gen-icons.mjs apps/web/public/icons <임시 폴더> 32,180,192,512 512 1024 128
//   node gen-icons.mjs <ui/images 폴더> <PACKAGE_ICON 출력 폴더>
// 아이콘을 바꾸려면 icon-source.png 를 바꾸고 pnpm icons 를 돌린다 (정사각형, 8비트 RGB 나 RGBA, 인터레이스 없음).
// 화면의 로고(apps/web/src/components/Logo.tsx)는 여기서 만든 mark_128.png 를 쓴다.
import fsp from "node:fs/promises";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const SOURCE = path.join(path.dirname(fileURLToPath(import.meta.url)), "icon-source.png");

async function main() {
  const [, , imagesDir, iconDir] = process.argv;
  if (!imagesDir || !iconDir) {
    console.error(
      "usage: gen-icons.mjs <imagesDir> <iconDir> [sizes] [maskableSizes] [splashSizes] [markSizes]",
    );
    process.exit(1);
  }
  const numbers = (text) => (text ?? "").split(",").map(Number).filter(Boolean);
  const art = loadArt(await fsp.readFile(SOURCE));

  await fsp.mkdir(imagesDir, { recursive: true });
  await fsp.mkdir(iconDir, { recursive: true });

  // 기본은 DSM 데스크톱이 요청하는 크기들 (icon_{0}.png). 세 번째 인자로 "192,512" 처럼 바꿀 수 있다.
  const sizes = process.argv[4] ? numbers(process.argv[4]) : [16, 24, 32, 48, 64, 72, 256];
  for (const size of sizes) {
    await fsp.writeFile(path.join(imagesDir, `icon_${size}.png`), renderIcon(art, size));
  }
  // 네 번째 인자: 잘라 쓰는(maskable) 아이콘을 만들 크기들 (icon_{0}_maskable.png)
  for (const size of numbers(process.argv[5])) {
    await fsp.writeFile(
      path.join(imagesDir, `icon_${size}_maskable.png`),
      renderIcon(art, size, { maskable: true }),
    );
  }
  // 다섯 번째 인자: 앱 시작 화면용 아이콘을 만들 크기들 (icon_{0}_splash.png)
  for (const size of numbers(process.argv[6])) {
    await fsp.writeFile(path.join(imagesDir, `icon_${size}_splash.png`), renderSplash(art, size));
  }
  // 여섯 번째 인자: 바탕 없이 선만 있는 그림을 만들 크기들 (mark_{0}.png. 화면의 로고가 가림막으로 쓴다)
  for (const size of numbers(process.argv[7])) {
    await fsp.writeFile(
      path.join(imagesDir, `mark_${size}.png`),
      // 로고는 32px 안팎으로 보인다: 그 크기에서 선이 1px 쯤 되게 굵힌다
      renderIcon(art, size, { bare: true, minStroke: size * MARK_MIN_STROKE }),
    );
  }
  await fsp.writeFile(path.join(iconDir, "PACKAGE_ICON.PNG"), renderIcon(art, 72));
  await fsp.writeFile(path.join(iconDir, "PACKAGE_ICON_256.PNG"), renderIcon(art, 256));
  console.log(`아이콘 생성: ${imagesDir}, ${iconDir}`);
}

const TILE = [255, 255, 255]; // 바탕
const MARK = [10, 10, 10]; // 선 (#0a0a0a)
/** 바탕의 모서리 반지름 (128×128 기준) */
const TILE_RADIUS = 29;
/** 원본에서 이보다 옅은 곳은 바탕으로, 이보다 진한 곳은 선으로 본다 (그 사이는 선의 가장자리) */
const INK_FLOOR = 0.12;
const INK_CEIL = 0.88;
/** 그림이 바탕에서 차지하는 비율 (그림의 긴 변 / 바탕의 변) */
const TILE_FIT = 0.82;
/** 바탕 없이 선만 그릴 때 그림이 차지하는 비율 */
const MARK_FIT = 0.94;
/** maskable: 그림이 가운데에서 이만큼(변의 비율) 안에 들어온다 (잘려도 안전한 원의 반지름은 0.4) */
const MASK_REACH = 0.39;
/** 작은 아이콘에서 선이 흐려지지 않게, 선의 굵기가 이 픽셀보다 가늘어지면 굵힌다 */
const MIN_STROKE = 1.25;
/** 로고(선만 있는 그림)의 선 굵기: 그림의 변에 대한 비율 */
const MARK_MIN_STROKE = 0.03;
/** 앱 시작 화면에서 로고가 화면 가득 커지지 않도록, 투명한 바탕 가운데에 로고를 이 비율로 줄여 넣는다 */
const SPLASH_SCALE = 0.3;

/**
 * 아이콘 한 장을 그린다: 흰 둥근 사각형 바탕 + 원본의 선 그림.
 *  - maskable: 안드로이드가 원·둥근 사각형 등으로 잘라 쓰는 아이콘. 바탕을 모서리까지 채우고 그림은 가운데 80% 안에 둔다
 *  - bare: 바탕 없이 선만 (투명한 바탕에 선의 진하기가 알파로 들어간다)
 */
function renderIcon(art, size, options) {
  return encodePng(size, size, renderPixels(art, size, options));
}

/**
 * 앱 시작 화면(안드로이드가 매니페스트의 가장 큰 아이콘으로 그린다)용 아이콘.
 * 안드로이드는 이 그림을 정해진 크기로 크게 보여 주므로, 그림 안의 로고를 줄여 화면에 보이는 크기를 줄인다.
 */
function renderSplash(art, size) {
  const inner = Math.round(size * SPLASH_SCALE);
  const src = renderPixels(art, inner);
  const px = new Uint8Array(size * size * 4);
  const off = Math.floor((size - inner) / 2);
  for (let y = 0; y < inner; y++)
    px.set(src.subarray(y * inner * 4, (y + 1) * inner * 4), ((y + off) * size + off) * 4);
  return encodePng(size, size, px);
}

function renderPixels(art, size, { maskable = false, bare = false, minStroke = MIN_STROKE } = {}) {
  const px = new Uint8Array(size * size * 4);
  const u = size / 128;
  // 원본의 한 픽셀이 아이콘에서 차지하는 크기
  let scale = ((bare ? MARK_FIT : TILE_FIT) * size) / Math.max(art.boxW, art.boxH);
  if (maskable) scale = Math.min(scale, (MASK_REACH * size) / art.reach);
  // 선이 minStroke 보다 가늘어지면 원본에서 양쪽으로 이만큼 굵힌다
  const grow = Math.max(0, (minStroke / scale - art.stroke) / 2);
  // 안티앨리어싱 서브샘플: 원본의 픽셀을 거의 빠짐없이 훑는다
  const ss = Math.min(64, Math.max(4, Math.ceil(1 / scale)));

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let cover = 0;
      let ink = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const ox = x + (sx + 0.5) / ss;
          const oy = y + (sy + 0.5) / ss;
          // 128 기준 좌표로 바꿔서 바탕 안인지 본다
          if (!maskable && !bare && !inRoundedRect(ox / u, oy / u, 0, 0, 128, 128, TILE_RADIUS))
            continue;
          cover++;
          // 원본의 좌표로: 그림의 가운데가 아이콘의 가운데에 온다
          ink += inkAt(
            art,
            Math.floor(art.centerX + (ox - size / 2) / scale),
            Math.floor(art.centerY + (oy - size / 2) / scale),
            grow,
          );
        }
      }
      const i = (y * size + x) * 4;
      if (bare) {
        px[i] = MARK[0];
        px[i + 1] = MARK[1];
        px[i + 2] = MARK[2];
        px[i + 3] = Math.round((ink / (ss * ss)) * 255);
        continue;
      }
      if (cover > 0) {
        const t = ink / cover;
        px[i] = Math.round(TILE[0] + (MARK[0] - TILE[0]) * t);
        px[i + 1] = Math.round(TILE[1] + (MARK[1] - TILE[1]) * t);
        px[i + 2] = Math.round(TILE[2] + (MARK[2] - TILE[2]) * t);
      }
      px[i + 3] = Math.round((cover / (ss * ss)) * 255);
    }
  }
  return px;
}

/** 원본의 그 자리가 선인 정도 (0~1). grow 만큼 굵힌 선으로 본다 */
function inkAt(art, x, y, grow) {
  if (x < 0 || y < 0 || x >= art.w || y >= art.h) return 0;
  const i = y * art.w + x;
  if (grow <= 0) return art.ink[i];
  return Math.max(art.ink[i], Math.min(1, Math.max(0, grow + 0.5 - art.dist[i])));
}

/**
 * 원본을 읽어 선의 지도를 만든다.
 *  - ink: 픽셀마다 선인 정도 (흰 바탕 0 ~ 검은 선 1)
 *  - dist: 가장 가까운 선까지의 거리 (선을 굵힐 때 쓴다)
 *  - boxW·boxH·centerX·centerY: 선이 있는 곳의 테두리 상자, reach: 그 가운데에서 가장 먼 선까지의 거리
 *  - stroke: 선의 굵기 (어림)
 */
function loadArt(buf) {
  const { w, h, bpp, data } = decodePng(buf);
  const ink = new Float32Array(w * h);
  const dist = new Float32Array(w * h);
  let minX = w;
  let minY = h;
  let maxX = -1;
  let maxY = -1;
  for (let i = 0; i < w * h; i++) {
    const o = i * bpp;
    const light = (data[o] + data[o + 1] + data[o + 2]) / 765;
    const alpha = bpp === 4 ? data[o + 3] / 255 : 1;
    // 바탕이 완전한 흰색이 아니어도(옅은 얼룩) 바탕은 0, 선은 1 이 되게 양 끝을 잘라 낸다
    const dark = (1 - light) * alpha;
    ink[i] = Math.min(1, Math.max(0, (dark - INK_FLOOR) / (INK_CEIL - INK_FLOOR)));
    const on = ink[i] > 0.5;
    dist[i] = on ? 0 : 1e9;
    if (!on) continue;
    const x = i % w;
    const y = (i - x) / w;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  if (maxX < 0) throw new Error("icon-source.png 에 선이 없습니다");

  // 가장 가까운 선까지의 거리: 두 번 훑는 어림 (가로·세로 1, 대각선 √2)
  const D = Math.SQRT2;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      let d = dist[i];
      if (x > 0) d = Math.min(d, dist[i - 1] + 1);
      if (y > 0) {
        d = Math.min(d, dist[i - w] + 1);
        if (x > 0) d = Math.min(d, dist[i - w - 1] + D);
        if (x < w - 1) d = Math.min(d, dist[i - w + 1] + D);
      }
      dist[i] = d;
    }
  }
  for (let y = h - 1; y >= 0; y--) {
    for (let x = w - 1; x >= 0; x--) {
      const i = y * w + x;
      let d = dist[i];
      if (x < w - 1) d = Math.min(d, dist[i + 1] + 1);
      if (y < h - 1) {
        d = Math.min(d, dist[i + w] + 1);
        if (x < w - 1) d = Math.min(d, dist[i + w + 1] + D);
        if (x > 0) d = Math.min(d, dist[i + w - 1] + D);
      }
      dist[i] = d;
    }
  }

  const centerX = (minX + maxX + 1) / 2;
  const centerY = (minY + maxY + 1) / 2;
  let reach = 0;
  let area = 0;
  let edge = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (dist[i] !== 0) continue;
      area++;
      reach = Math.max(reach, Math.hypot(x + 0.5 - centerX, y + 0.5 - centerY));
      // 선의 가장자리: 옆에 선이 아닌 픽셀이 있다
      if (
        x === 0 ||
        y === 0 ||
        x === w - 1 ||
        y === h - 1 ||
        dist[i - 1] !== 0 ||
        dist[i + 1] !== 0 ||
        dist[i - w] !== 0 ||
        dist[i + w] !== 0
      )
        edge++;
    }
  }
  return {
    w,
    h,
    ink,
    dist,
    boxW: maxX - minX + 1,
    boxH: maxY - minY + 1,
    centerX,
    centerY,
    reach,
    // 길이 L, 굵기 t 인 선은 넓이가 t·L, 가장자리가 2·L 쯤이다
    stroke: (2 * area) / edge,
  };
}

/** 점 (px, py) 가 (x, y) 에서 시작하는 w×h 둥근 사각형 안인가 */
function inRoundedRect(px, py, x, y, w, h, r) {
  const cx = Math.min(Math.max(px, x + r), x + w - r);
  const cy = Math.min(Math.max(py, y + r), y + h - r);
  const dx = px - cx;
  const dy = py - cy;
  return dx * dx + dy * dy <= r * r;
}

// ---------- 최소 PNG 디코더 (8bit RGB·RGBA, 인터레이스 없음) ----------

function decodePng(buf) {
  let w = 0;
  let h = 0;
  let bpp = 0;
  const idat = [];
  for (let o = 8; o < buf.length; ) {
    const len = buf.readUInt32BE(o);
    const type = buf.toString("ascii", o + 4, o + 8);
    if (type === "IHDR") {
      w = buf.readUInt32BE(o + 8);
      h = buf.readUInt32BE(o + 12);
      const color = buf[o + 17];
      if (buf[o + 16] !== 8 || (color !== 2 && color !== 6) || buf[o + 20] !== 0)
        throw new Error("icon-source.png 는 8비트 RGB 나 RGBA, 인터레이스 없는 PNG 여야 합니다");
      bpp = color === 6 ? 4 : 3;
    } else if (type === "IDAT") {
      idat.push(buf.subarray(o + 8, o + 8 + len));
    }
    o += 12 + len;
  }
  if (!w || w !== h) throw new Error("icon-source.png 는 정사각형이어야 합니다");

  const stride = w * bpp;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const data = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y++) {
    const filter = raw[y * (stride + 1)];
    const row = y * stride;
    for (let i = 0; i < stride; i++) {
      const left = i >= bpp ? data[row + i - bpp] : 0;
      const up = y > 0 ? data[row - stride + i] : 0;
      const upLeft = i >= bpp && y > 0 ? data[row - stride + i - bpp] : 0;
      let predicted = 0;
      if (filter === 1) predicted = left;
      else if (filter === 2) predicted = up;
      else if (filter === 3) predicted = (left + up) >> 1;
      else if (filter === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        predicted = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
      }
      data[row + i] = (raw[y * (stride + 1) + 1 + i] + predicted) & 0xff;
    }
  }
  return { w, h, bpp, data };
}

// ---------- 최소 PNG 인코더 (RGBA, 8bit, 필터 0) ----------

function encodePng(w, h, rgba) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    Buffer.from(rgba.buffer, y * w * 4, w * 4).copy(raw, y * (w * 4 + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])) >>> 0, 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

await main();
