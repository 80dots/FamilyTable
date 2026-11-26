import fsp from "node:fs/promises";
import path from "node:path";
import { buildApp } from "./app.js";
import { config } from "./config.js";
import { openDb, run } from "./db/index.js";
import { claudeCliPath } from "./system.js";
import { ensureDefaultCategories } from "./modules/ledger/service.js";
import { recoverStudy } from "./modules/study/service.js";
import { recoverChat } from "./modules/chat/service.js";
import { recoverBooks } from "./modules/book/service.js";
import { recoverReadings } from "./modules/reading/service.js";
import { recoverTimetableRefs } from "./modules/timetable/service.js";

async function main() {
  await fsp.mkdir(path.join(config.dataDir, "logs"), { recursive: true });
  openDb(path.join(config.dataDir, "famtable.db"));
  ensureDefaultCategories();
  // 지난번에 꺼지며 끊긴 일을 정리한다: 채점은 이어서 하고, 답하던 말은 실패로 적는다 (화면이 끝없이 기다리지 않게)
  recoverStudy();
  recoverChat();
  recoverBooks();
  recoverReadings();
  recoverTimetableRefs();
  const app = await buildApp();

  const shutdown = async (signal: string) => {
    app.log.info({ signal }, "종료 중");
    try {
      await app.close();
      process.exit(0);
    } catch (err) {
      app.log.error(err, "종료 실패");
      process.exit(1);
    }
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));

  await app.listen({ port: config.port, host: config.host });

  // 만료된 세션을 하루에 한 번 지운다
  const purge = () => {
    try {
      run("DELETE FROM sessions WHERE expires_at < strftime('%Y-%m-%dT%H:%M:%fZ','now')");
    } catch (err) {
      app.log.warn({ err }, "만료된 세션 정리 실패");
    }
  };
  setTimeout(purge, 60_000).unref();
  setInterval(purge, 24 * 3600_000).unref();

  app.log.info(
    {
      version: config.version,
      node: process.version,
      dataDir: config.dataDir,
      claudeCli: claudeCliPath() ?? "(없음)",
    },
    "FamilyTable 서버 시작",
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
