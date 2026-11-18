import { aiModelSchema, aiProviderSchema, type AiModel, type AiProvider } from "@famtable/shared";
import { all, run, transaction } from "../db/index.js";
import { decryptSecret, encryptSecret } from "./secrets.js";

/**
 * 관리자가 바꾸는 서버 설정. settings 테이블에 키마다 한 줄(JSON)로 둔다.
 * 비밀 값(SECRET_KEYS)은 암호화해 두고, 이 파일 밖으로는 풀린 값으로만 나간다.
 */
export interface Settings {
  aiProvider: AiProvider;
  aiModel: AiModel;
  /** `claude setup-token` 으로 만든 Claude 구독 토큰 (NAS 의 Claude Code 가 쓴다) */
  claudeOAuthToken: string;
  /** Claude API 키 */
  anthropicApiKey: string;
}

const DEFAULTS: Settings = {
  aiProvider: "off",
  aiModel: "opus",
  claudeOAuthToken: "",
  anthropicApiKey: "",
};

const SECRET_KEYS = new Set<keyof Settings>(["claudeOAuthToken", "anthropicApiKey"]);

let cache: Settings | null = null;

function read(): Settings {
  const stored = new Map(
    all<{ key: string; value: string }>("SELECT key, value FROM settings").map((r) => [r.key, r.value]),
  );
  const text = (key: keyof Settings): string => {
    const raw = stored.get(key);
    if (raw === undefined) return "";
    try {
      const v: unknown = JSON.parse(raw);
      return typeof v === "string" ? v : "";
    } catch {
      return "";
    }
  };
  // 모르는 값(옛 판이 남긴 것, 손으로 고친 것)은 기본값으로 읽는다
  const provider = aiProviderSchema.safeParse(text("aiProvider"));
  const model = aiModelSchema.safeParse(text("aiModel"));
  return {
    aiProvider: provider.success ? provider.data : DEFAULTS.aiProvider,
    aiModel: model.success ? model.data : DEFAULTS.aiModel,
    claudeOAuthToken: decryptSecret(text("claudeOAuthToken")),
    anthropicApiKey: decryptSecret(text("anthropicApiKey")),
  };
}

export function getSettings(): Settings {
  cache ??= read();
  return cache;
}

export function updateSettings(patch: Partial<Settings>): Settings {
  transaction(() => {
    for (const [key, value] of Object.entries(patch) as [keyof Settings, string | undefined][]) {
      if (value === undefined) continue;
      const stored = SECRET_KEYS.has(key) ? encryptSecret(value) : value;
      run(
        `INSERT INTO settings(key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
        key,
        JSON.stringify(stored),
      );
    }
  });
  cache = null;
  return getSettings();
}

/** DB 를 바꿔 열었을 때(테스트) 기억해 둔 설정을 버린다 */
export function resetSettingsCache() {
  cache = null;
}
