import type { FastifyInstance } from "fastify";
import { aiSettingsPatchSchema, type AiSettingsView, type AiTestResult } from "@famtable/shared";
import { requireAdmin, requireAuth } from "../auth/guards.js";
import { aiEnabled, aiSettingsView, aiTest } from "../core/ai/index.js";
import { nasClaudeShutdown } from "../core/ai/nasClaude.js";
import { updateSettings, type Settings } from "../core/settings.js";

/** `claude setup-token` 의 출력을 통째로 붙여 넣어도 토큰만 골라낸다 */
function extractToken(pasted: string): string | null {
  return /sk-ant-[A-Za-z0-9_-]{20,}/.exec(pasted)?.[0] ?? null;
}

export async function aiRoutes(app: FastifyInstance) {
  /** AI 기능을 쓸 수 있는지 (화면이 AI 입력 칸을 보여 줄지 정한다) */
  app.get("/api/ai/status", { preHandler: requireAuth }, async () => ({ enabled: aiEnabled() }));

  app.get("/api/admin/ai", { preHandler: requireAdmin }, async (): Promise<AiSettingsView> =>
    aiSettingsView(),
  );

  app.patch("/api/admin/ai", { preHandler: requireAdmin }, async (request, reply) => {
    const body = aiSettingsPatchSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "바꿀 값을 확인하세요" });
    const patch: Partial<Settings> = {};
    if (body.data.provider) patch.aiProvider = body.data.provider;
    if (body.data.model) patch.aiModel = body.data.model;
    if (body.data.claudeOAuthToken !== undefined) {
      const pasted = body.data.claudeOAuthToken.trim();
      const token = pasted ? extractToken(pasted) : "";
      if (token === null)
        return reply
          .code(400)
          .send({ error: "Claude 토큰을 찾지 못했습니다. claude setup-token 이 보여 준 sk-ant-… 값을 넣으세요" });
      patch.claudeOAuthToken = token;
    }
    if (body.data.anthropicApiKey !== undefined) {
      const key = body.data.anthropicApiKey.trim();
      if (key && !/^sk-ant-[A-Za-z0-9_-]{20,}$/.test(key))
        return reply.code(400).send({ error: "Claude API 키는 sk-ant- 로 시작합니다" });
      patch.anthropicApiKey = key;
    }
    updateSettings(patch);
    // 예전 토큰·모델로 미리 띄워 둔 Claude Code 는 더 쓸 수 없다
    nasClaudeShutdown();
    return aiSettingsView();
  });

  /** 지금 설정으로 Claude 가 답하는지 확인한다 (NAS 에서는 십여 초가 걸릴 수 있다) */
  app.post("/api/admin/ai/test", { preHandler: requireAdmin }, async (): Promise<AiTestResult> =>
    aiTest(),
  );
}
