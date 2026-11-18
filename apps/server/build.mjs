// 서버를 단일 ESM 파일(dist/server.js)로 번들링한다.
// SPK에는 node_modules 없이 이 파일 하나와 웹 빌드 결과만 들어간다.
import { build } from "esbuild";
import { readFileSync } from "node:fs";

const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));

await build({
  entryPoints: ["src/server.ts"],
  outfile: "dist/server.js",
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  sourcemap: true,
  minify: false,
  legalComments: "none",
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  // ws 의 선택적 네이티브 가속 모듈. 설치하지 않으며(NAS 바이너리 호환 문제), 없으면 ws 가 순수 JS 로 동작한다
  external: ["bufferutil", "utf-8-validate"],
  banner: {
    // CJS 의존성(fastify, pino 등)이 내부에서 쓰는 require/__dirname 호환 셈
    js: [
      "import { createRequire as __createRequire } from 'node:module';",
      "import { fileURLToPath as __fileURLToPath } from 'node:url';",
      "import { dirname as __pathDirname } from 'node:path';",
      "const require = __createRequire(import.meta.url);",
      "const __filename = __fileURLToPath(import.meta.url);",
      "const __dirname = __pathDirname(__filename);",
    ].join("\n"),
  },
  logLevel: "info",
});
