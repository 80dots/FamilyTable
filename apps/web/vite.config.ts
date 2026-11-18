import path from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { VitePWA } from "vite-plugin-pwa";

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: "autoUpdate",
      includeAssets: ["icons/*.png"],
      manifest: {
        name: "FamTable",
        short_name: "FamTable",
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
