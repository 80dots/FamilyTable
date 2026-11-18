// 외부 라이브러리 없이 PNG 아이콘을 만든다 (녹색 둥근 사각형 + 흰 식탁).
// 앱(PWA) 아이콘도 이 스크립트로 만든다 (pnpm icons):
//   node gen-icons.mjs apps/web/public/icons <임시 폴더> 32,180,192,512 512 1024
//   node gen-icons.mjs <ui/images 폴더> <PACKAGE_ICON 출력 폴더>
// 그림을 바꾸면 apps/web/src/components/Logo.tsx 의 SVG 도 같이 바꾼다 (좌표가 같다).
import fsp from "node:fs/promises";
import path from "node:path";
import zlib from "node:zlib";

async function main() {
  const [, , imagesDir, iconDir] = process.argv;
  if (!imagesDir || !iconDir) {
    console.error("usage: gen-icons.mjs <imagesDir> <iconDir> [sizes] [maskableSizes] [splashSizes]");
    process.exit(1);
  }

  await fsp.mkdir(imagesDir, { recursive: true });
  await fsp.mkdir(iconDir, { recursive: true });

  // 기본은 DSM 데스크톱이 요청하는 크기들 (icon_{0}.png). 세 번째 인자로 "192,512" 처럼 바꿀 수 있다.
  const sizes = process.argv[4] ? process.argv[4].split(",").map(Number) : [16, 24, 32, 48, 64, 72, 256];
  for (const size of sizes) {
    await fsp.writeFile(path.join(imagesDir, `icon_${size}.png`), renderIcon(size));
  }
  // 네 번째 인자: 잘라 쓰는(maskable) 아이콘을 만들 크기들 (icon_{0}_maskable.png)
  for (const size of (process.argv[5] ?? "").split(",").map(Number).filter(Boolean)) {
    await fsp.writeFile(path.join(imagesDir, `icon_${size}_maskable.png`), renderIcon(size, true));
  }
  // 다섯 번째 인자: 앱 시작 화면용 아이콘을 만들 크기들 (icon_{0}_splash.png)
  for (const size of (process.argv[6] ?? "").split(",").map(Number).filter(Boolean)) {
    await fsp.writeFile(path.join(imagesDir, `icon_${size}_splash.png`), renderSplash(size));
  }
  await fsp.writeFile(path.join(iconDir, "PACKAGE_ICON.PNG"), renderIcon(72));
  await fsp.writeFile(path.join(iconDir, "PACKAGE_ICON_256.PNG"), renderIcon(256));
  console.log(`아이콘 생성: ${imagesDir}, ${iconDir}`);
}

/**
 * 아이콘 한 장을 그린다: 녹색 둥근 사각형 바탕 + 흰 식탁(상판과 다리 둘).
 * maskable: 안드로이드가 원·둥근 사각형 등으로 잘라 쓰는 아이콘. 바탕을 모서리까지 채운다 (그림은 가운데 80% 안에 있다)
 */
function renderIcon(size, maskable = false) {
  return encodePng(size, size, renderPixels(size, maskable));
}

/** 앱 시작 화면에서 로고가 화면 가득 커지지 않도록, 투명한 바탕 가운데에 로고를 이 비율로 줄여 넣는다 */
const SPLASH_SCALE = 0.3;

/**
 * 앱 시작 화면(안드로이드가 매니페스트의 가장 큰 아이콘으로 그린다)용 아이콘.
 * 안드로이드는 이 그림을 정해진 크기로 크게 보여 주므로, 그림 안의 로고를 줄여 화면에 보이는 크기를 줄인다.
 */
function renderSplash(size) {
  const inner = Math.round(size * SPLASH_SCALE);
  const src = renderPixels(inner, false);
  const px = new Uint8Array(size * size * 4);
  const off = Math.floor((size - inner) / 2);
  for (let y = 0; y < inner; y++)
    px.set(src.subarray(y * inner * 4, (y + 1) * inner * 4), ((y + off) * size + off) * 4);
  return encodePng(size, size, px);
}

const TILE = [22, 121, 79]; // 바탕 (#16794f)
const MARK = [255, 255, 255]; // 식탁
const TILE_RADIUS = 29;
/** 식탁을 이루는 둥근 사각형들: [x, y, 너비, 높이, 모서리 반지름] (128×128 기준) */
const MARK_RECTS = [
  [26, 44, 76, 14, 7], // 상판
  [36, 54, 12, 36, 6], // 왼쪽 다리
  [80, 54, 12, 36, 6], // 오른쪽 다리
];

function renderPixels(size, maskable = false) {
  const px = new Uint8Array(size * size * 4);
  const u = size / 128;
  const ss = 4; // 안티앨리어싱 서브샘플

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let cover = 0;
      let r = 0;
      let g = 0;
      let b = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          // 128 기준 좌표로 바꿔서 판단한다
          const nx = (x + (sx + 0.5) / ss) / u;
          const ny = (y + (sy + 0.5) / ss) / u;
          if (!maskable && !inRoundedRect(nx, ny, 0, 0, 128, 128, TILE_RADIUS)) continue;
          const c = MARK_RECTS.some(([rx, ry, rw, rh, rr]) => inRoundedRect(nx, ny, rx, ry, rw, rh, rr))
            ? MARK
            : TILE;
          cover++;
          r += c[0];
          g += c[1];
          b += c[2];
        }
      }
      const i = (y * size + x) * 4;
      if (cover > 0) {
        px[i] = Math.round(r / cover);
        px[i + 1] = Math.round(g / cover);
        px[i + 2] = Math.round(b / cover);
      }
      px[i + 3] = Math.round((cover / (ss * ss)) * 255);
    }
  }
  return px;
}

/** 점 (px, py) 가 (x, y) 에서 시작하는 w×h 둥근 사각형 안인가 */
function inRoundedRect(px, py, x, y, w, h, r) {
  const cx = Math.min(Math.max(px, x + r), x + w - r);
  const cy = Math.min(Math.max(py, y + r), y + h - r);
  const dx = px - cx;
  const dy = py - cy;
  return dx * dx + dy * dy <= r * r;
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
