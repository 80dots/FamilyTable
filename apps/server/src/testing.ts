import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";

/**
 * 테스트용 서버: 임시 폴더의 DB 로 앱을 만들고, 서버를 띄우지 않은 채 app.inject 로 요청한다.
 * 테스트 파일마다 따로 도는 프로세스에서 한 번씩 부른다.
 */

// 설정은 모듈을 읽을 때 정해지므로, 앱 모듈을 읽기 전에 환경 변수를 둔다 (그래서 아래에서 import() 로 읽는다)
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "famtable-test-"));
process.env.LOG_LEVEL = "silent";
process.env.NODE_ENV = "production";
process.env.DATA_DIR = tmp;
// 개발 PC 에 있는 Claude Code 나 키가 테스트에 끼어들지 않게 한다
delete process.env.CLAUDE_CLI;
delete process.env.BIN_DIR;

export interface Res<T> {
  status: number;
  body: T;
}

export interface TestApp {
  app: FastifyInstance;
  dataDir: string;
  /** cookie 가 빈 글자면 로그인하지 않은 요청 */
  call<T = unknown>(
    cookie: string,
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
    url: string,
    payload?: unknown,
  ): Promise<Res<T>>;
  /** 관리자(아빠)와 초대로 들어온 구성원(엄마)을 만들고 두 사람의 쿠키를 돌려준다 */
  signUpFamily(): Promise<{ dad: string; mom: string }>;
  /** 관리자(adminCookie)가 이름이 name 인 구성원의 역할을 바꾼다 */
  setRole(adminCookie: string, name: string, role: "admin" | "member"): Promise<void>;
  close(): Promise<void>;
}

function sessionCookie(setCookie: string | string[] | undefined): string {
  const first = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  assert.ok(first, "로그인 쿠키가 내려와야 한다");
  return first.split(";")[0]!;
}

export async function startTestApp(): Promise<TestApp> {
  const { openDb, getDb } = await import("./db/index.js");
  const { ensureDefaultCategories } = await import("./modules/ledger/service.js");
  const { buildApp } = await import("./app.js");
  const { setTableIconsAutoForTests } = await import("./modules/ledger/icons.js");
  setTableIconsAutoForTests(false);
  openDb(path.join(tmp, "test.db"));
  ensureDefaultCategories();
  const app = await buildApp();

  const call: TestApp["call"] = async (cookie, method, url, payload) => {
    const res = await app.inject({
      method,
      url,
      headers: cookie ? { cookie } : {},
      ...(payload !== undefined ? { payload: payload as object } : {}),
    });
    return { status: res.statusCode, body: res.json() };
  };

  return {
    app,
    dataDir: tmp,
    call,
    async signUpFamily() {
      const setup = await app.inject({
        method: "POST",
        url: "/api/auth/setup",
        payload: { name: "아빠", password: "test-password-1" },
      });
      const dad = sessionCookie(setup.headers["set-cookie"]);
      const invite = await call<{ token: string }>(dad, "POST", "/api/admin/invites", {});
      const accept = await app.inject({
        method: "POST",
        url: `/api/invites/${invite.body.token}/accept`,
        payload: { name: "엄마", password: "test-password-2" },
      });
      return { dad, mom: sessionCookie(accept.headers["set-cookie"]) };
    },
    async setRole(adminCookie, name, role) {
      const members = await call<{ id: string; name: string }[]>(adminCookie, "GET", "/api/members");
      const who = members.body.find((m) => m.name === name);
      assert.ok(who, `구성원 ${name}`);
      const res = await call(adminCookie, "PATCH", `/api/admin/members/${who.id}`, { role });
      assert.equal(res.status, 200, JSON.stringify(res.body));
    },
    async close() {
      await app.close();
      getDb().close();
      fs.rmSync(tmp, { recursive: true, force: true });
    },
  };
}
