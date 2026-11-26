import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { VitePWA } from "vite-plugin-pwa";

/**
 * 책 번역의 글자 인식(tesseract.js)이 실행 중에 받아 쓰는 파일들을 앱과 함께 내보낸다:
 * 작업자 스크립트, WASM 엔진(기기가 지원하는 것 하나를 고른다), 영어 글자 자료.
 * 그대로 두면 외부 CDN 에서 받는데, NAS 만으로 돌아가야 하므로 같이 싣는다 (모두 15MB 남짓, 책 번역을 쓸 때만 받는다).
 * 주소에 버전을 넣어(/assets/ocr-<버전>/…) 오래 캐시하고, 버전을 올리면 새로 받게 한다. 화면은 __OCR_PATH__ 로 이 주소를 안다.
 */
function ocrAssets(): Plugin {
  const require = createRequire(import.meta.url);
  const tess = path.dirname(require.resolve("tesseract.js/package.json"));
  const version = (JSON.parse(fs.readFileSync(path.join(tess, "package.json"), "utf8")) as { version: string }).version;
  // 엔진은 tesseract.js 가 쓰는 바로 그 판을 싣는다
  const core = path.dirname(createRequire(path.join(tess, "package.json")).resolve("tesseract.js-core/package.json"));
  const eng = path.resolve(__dirname, "node_modules/@tesseract.js-data/eng/4.0.0_best_int");
  const base = `assets/ocr-${version}`;
  const files: Record<string, string> = {
    "worker.min.js": path.join(tess, "dist/worker.min.js"),
    "tesseract-core-lstm.wasm.js": path.join(core, "tesseract-core-lstm.wasm.js"),
    "tesseract-core-simd-lstm.wasm.js": path.join(core, "tesseract-core-simd-lstm.wasm.js"),
    "tesseract-core-relaxedsimd-lstm.wasm.js": path.join(core, "tesseract-core-relaxedsimd-lstm.wasm.js"),
    "eng.traineddata.gz": path.join(eng, "eng.traineddata.gz"),
  };
  return {
    name: "famtable-ocr-assets",
    config: () => ({ define: { __OCR_PATH__: JSON.stringify(`/${base}`) } }),
    // 개발 서버에서는 원래 자리의 파일을 바로 내준다
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = (req.url ?? "").split("?")[0]!;
        const file = url.startsWith(`/${base}/`) ? files[url.slice(base.length + 2)] : undefined;
        if (!file) return next();
        res.setHeader("Content-Type", file.endsWith(".js") ? "text/javascript" : "application/gzip");
        fs.createReadStream(file).pipe(res);
      });
    },
    generateBundle() {
      for (const [name, file] of Object.entries(files))
        this.emitFile({ type: "asset", fileName: `${base}/${name}`, source: fs.readFileSync(file) });
    },
  };
}

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    ocrAssets(),
    VitePWA({
      registerType: "autoUpdate",
      includeAssets: ["icons/*.png"],
      manifest: {
        name: "FamilyTable",
        short_name: "FamilyTable",
        description: "우리 가족의 가계부·채팅·메모·일정",
        lang: "ko",
        start_url: "/",
        scope: "/",
        display: "standalone",
        orientation: "any",
        background_color: "#ffffff",
        theme_color: "#ffffff",
        icons: [
          { src: "/icons/icon_192.png", sizes: "192x192", type: "image/png" },
          { src: "/icons/icon_512.png", sizes: "512x512", type: "image/png" },
          // 앱 시작 화면용: 안드로이드는 가장 큰 아이콘을 시작 화면에 크게 그린다 → 로고를 줄여 넣은 그림을 따로 둔다
          { src: "/icons/icon_1024_splash.png", sizes: "1024x1024", type: "image/png" },
          {
            src: "/icons/icon_512_maskable.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "maskable",
          },
        ],
      },
      workbox: {
        // 앱 셸만 캐시. API 는 절대 캐시하지 않는다 (가계부는 늘 서버의 값을 본다).
        // 해시가 붙은 에셋만 프리캐시. index.html 은 프리캐시하지 않고 항상 네트워크 우선으로 받는다.
        // (배포 직후 옛 index.html 이 사라진 에셋을 가리켜 빈 화면이 되는 문제 방지)
        globPatterns: ["**/*.{js,css,png,svg,woff2}"],
        // 글자 인식 파일은 크고(15MB) 책 번역에서만 쓴다: 미리 받아 두지 않는다
        globIgnores: ["**/ocr-*/**"],
        navigateFallback: null,
        runtimeCaching: [
          {
            urlPattern: ({ request }) => request.mode === "navigate",
            handler: "NetworkFirst",
            options: { cacheName: "pages", networkTimeoutSeconds: 5, expiration: { maxEntries: 10 } },
          },
        ],
        cleanupOutdatedCaches: true,
      },
    }),
  ],
  resolve: {
    alias: { "@": path.resolve(__dirname, "src") },
  },
  server: {
    // MyTube 개발 서버(5173)와 겹치지 않게
    port: 5174,
    host: true,
    proxy: {
      "/api": { target: "http://localhost:7227", changeOrigin: false, ws: true },
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: false,
    rollupOptions: {
      output: {
        // 거의 바뀌지 않는 라이브러리는 따로 묶는다 → 앱을 새로 배포해도 이 파일은 다시 받지 않는다
        manualChunks(id) {
          if (!id.includes("node_modules")) return undefined;
          if (
            /[\\/]node_modules[\\/](\.pnpm[\\/])?(react|react-dom|react-router|react-router-dom|scheduler|@tanstack|zod)[@\\/+]/.test(
              id,
            )
          )
            return "vendor";
          return undefined;
        },
      },
    },
  },
});
