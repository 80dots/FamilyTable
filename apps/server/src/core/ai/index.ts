import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type * as z from "zod/v4";
import type { AiSettingsView, AiTestResult } from "@famtable/shared";
import { probeClaudeCli } from "../../system.js";
import { getSettings } from "../settings.js";
import {
  ClaudeRunError,
  MODEL_IDS,
  nasClaudeAvailable,
  nasClaudeRequest,
  nasClaudeWarm,
} from "./nasClaude.js";

/**
 * AI 작업의 공통 부분: 관리자 설정의 방식대로 Claude 에 한 번 묻고, 정해 둔 모양(JSON)의 답을 받는다.
 *  nas: 패키지에 든 Claude Code 를 NAS 가 직접 실행한다 (구독 토큰, 요금 없음)
 *  api: Claude API 키로 서버가 직접 요청한다 (쓴 만큼 요금)
 *
 * 부르는 쪽은 방식을 몰라도 된다: aiJson 으로 묻고 schema 에 맞는 값을 받는다.
 * 지금은 "한 번 묻고 답 받기"만 한다. 도구를 쓰는 에이전트(채팅 비서)는 그 기능을 만들 때 여기에 더한다.
 */

/** AI 를 쓸 수 없거나 답을 쓸 수 없다. message 는 그대로 사용자에게 보여 준다 */
export class AiError extends Error {}

/** 질문에 함께 보내는 사진 (base64) */
export interface AiImage {
  mediaType: "image/jpeg" | "image/png" | "image/webp";
  data: string;
}

export interface AiJsonRequest<S extends z.ZodType> {
  /** 무슨 일인지 (로그용) */
  kind: string;
  /** 달라지지 않는 지시. 그때그때 다른 내용은 prompt 에 넣는다 (NAS 방식에서 미리 띄워 둔 것을 쓰려면 같아야 한다) */
  system: string;
  prompt: string;
  /** 답의 모양. API 방식은 이 모양을 강제하고, NAS 방식은 받은 글에서 JSON 을 찾아 이것으로 확인한다 */
  schema: S;
  /** 함께 볼 사진 (문제집 채점 등) */
  images?: AiImage[];
  /** 얼마나 깊이 생각할지 (API 방식). 글을 옮기는 일은 low, 문제를 푸는 일은 medium. 기본 low */
  effort?: "low" | "medium" | "high";
  /** 답을 기다리는 최대 시간 (NAS 방식). 기본 3분 */
  timeoutMs?: number;
  /**
   * 웹 검색 · 가져오기를 켜고 묻는다 (통계를 찾아 오는 일). NAS 방식은 Claude Code 의 WebSearch · WebFetch,
   * API 방식은 서버 도구 web_search · web_fetch. 답은 글에서 JSON 을 찾아 schema 로 확인한다
   */
  web?: boolean;
  /**
   * 답의 최대 길이 (API 방식). 기본 16000.
   * 스트리밍 없이 받으므로 SDK 가 허용하는 21000 남짓을 넘기지 않는다
   */
  maxTokens?: number;
}

/** 테스트에서 실제 Claude 대신 쓸 답. 있으면 어떤 방식이든 이것을 부른다 */
let fake: ((req: { system: string; prompt: string; images?: AiImage[] }) => Promise<unknown>) | null = null;
export function setAiFakeForTests(fn: typeof fake) {
  fake = fn;
}

/** 마지막 실패 이유 (관리자 화면에 보여 준다). 성공하면 지운다 */
let lastError: string | null = null;

/** AI 기능을 쓸 수 있는가: NAS 방식이면 Claude Code 와 구독 토큰이, API 방식이면 키가 있어야 한다 */
export function aiEnabled(): boolean {
  if (fake) return true;
  const s = getSettings();
  if (s.aiProvider === "nas") return s.claudeOAuthToken.length > 0 && nasClaudeAvailable();
  if (s.aiProvider === "api") return s.anthropicApiKey.length > 0;
  return false;
}

/** 곧 물을 것 같을 때 미리 준비한다: NAS 방식은 Claude Code 를 띄워 둔다. API 방식은 준비할 것이 없다 */
export function aiWarm(system: string): void {
  const s = getSettings();
  if (fake || s.aiProvider !== "nas" || !aiEnabled()) return;
  nasClaudeWarm({ system, model: s.aiModel });
}

/** Claude 에 한 번 묻고 schema 에 맞는 값을 받는다. 실패는 AiError (message 를 사용자에게 보여 줄 수 있다) */
export async function aiJson<S extends z.ZodType>(req: AiJsonRequest<S>): Promise<z.infer<S>> {
  if (!aiEnabled()) throw new AiError("AI 가 꺼져 있습니다. 관리자가 설정 → AI 에서 켤 수 있습니다");
  try {
    const raw = fake
      ? await fake(req)
      : getSettings().aiProvider === "nas"
        ? await askNas(req)
        : req.web
          ? await askApiWeb(req)
          : await askApi(req);
    const parsed = req.schema.safeParse(raw);
    if (!parsed.success) throw new AiError("AI 의 답을 읽지 못했습니다. 다시 시도하세요");
    lastError = null;
    return parsed.data;
  } catch (err) {
    const message = describeAiError(err);
    lastError = `${req.kind}: ${message}`.slice(0, 400);
    throw err instanceof AiError ? err : new AiError(message);
  }
}

/** NAS 의 Claude Code 로 묻는다. 답은 글이므로 그 안의 JSON 을 찾아 읽는다 */
async function askNas(req: AiJsonRequest<z.ZodType>): Promise<unknown> {
  const a = await nasClaudeRequest({
    system: req.system,
    model: getSettings().aiModel,
    prompt: req.prompt,
    images: req.images,
    timeoutMs: req.timeoutMs,
    web: req.web,
  });
  return extractJson(a.text);
}

/** 글에서 JSON 객체를 찾는다 (모델이 앞뒤에 설명이나 ``` 를 붙이는 경우가 있다) */
export function extractJson(text: string): unknown {
  const from = text.indexOf("{");
  const to = text.lastIndexOf("}");
  if (from < 0 || to <= from) throw new AiError("AI 의 답을 읽지 못했습니다. 다시 시도하세요");
  try {
    return JSON.parse(text.slice(from, to + 1));
  } catch {
    throw new AiError("AI 의 답을 읽지 못했습니다. 다시 시도하세요");
  }
}

/** API 클라이언트. 키가 바뀌지 않는 한 하나를 계속 쓴다 (서버와의 연결을 이어 쓴다) */
let apiClient: { key: string; client: Anthropic } | null = null;
function clientFor(key: string): Anthropic {
  if (apiClient?.key !== key) apiClient = { key, client: new Anthropic({ apiKey: key }) };
  return apiClient.client;
}

/** Claude API 로 묻는다. 답의 모양을 API 가 강제한다 (구조화 출력) */
async function askApi(req: AiJsonRequest<z.ZodType>): Promise<unknown> {
  const s = getSettings();
  const res = await clientFor(s.anthropicApiKey).beta.messages.parse({
    model: MODEL_IDS[s.aiModel],
    max_tokens: req.maxTokens ?? 16000,
    // 모델이 정책상 답을 거절하면 서버가 정해 둔 다른 모델로 같은 요청을 다시 처리한다
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    // 글을 정해진 모양으로 옮기는 일은 깊이 생각할 필요가 없다 (생각 자체는 모델이 알아서 한다)
    output_config: { effort: req.effort ?? "low", format: betaZodOutputFormat(req.schema) },
    system: req.system,
    messages: [
      {
        role: "user",
        content: req.images?.length
          ? [
              ...req.images.map((image) => ({
                type: "image" as const,
                source: { type: "base64" as const, media_type: image.mediaType, data: image.data },
              })),
              { type: "text" as const, text: req.prompt },
            ]
          : req.prompt,
      },
    ],
  });
  if (res.stop_reason === "refusal") throw new AiError("AI 가 이 요청에 답하지 않았습니다");
  if (res.stop_reason === "max_tokens") throw new AiError("AI 의 답이 너무 길어 끊겼습니다");
  if (res.parsed_output === null) throw new AiError("AI 의 답을 읽지 못했습니다. 다시 시도하세요");
  return res.parsed_output;
}

/**
 * Claude API 로, 웹 검색 · 가져오기 서버 도구를 켜고 묻는다. 서버 도구가 오래 돌면 pause_turn 으로 멈추므로
 * 받은 것을 그대로 이어 붙여 다시 부른다 (몇 번까지). 답의 마지막 글에서 JSON 을 찾는다
 */
async function askApiWeb(req: AiJsonRequest<z.ZodType>): Promise<unknown> {
  const s = getSettings();
  const client = clientFor(s.anthropicApiKey);
  const messages: Anthropic.MessageParam[] = [{ role: "user", content: req.prompt }];
  for (let turn = 0; turn < 6; turn++) {
    const res = await client.messages.create({
      model: MODEL_IDS[s.aiModel],
      max_tokens: req.maxTokens ?? 16000,
      system: req.system,
      tools: [
        { type: "web_search_20260209", name: "web_search", max_uses: 12 },
        { type: "web_fetch_20260209", name: "web_fetch", max_uses: 12 },
      ],
      messages,
    });
    if (res.stop_reason === "pause_turn") {
      messages.push({ role: "assistant", content: res.content });
      continue;
    }
    if (res.stop_reason === "refusal") throw new AiError("AI 가 이 요청에 답하지 않았습니다");
    if (res.stop_reason === "max_tokens") throw new AiError("AI 의 답이 너무 길어 끊겼습니다");
    const text = res.content
      .flatMap((b) => (b.type === "text" ? [b.text] : []))
      .join("\n");
    return extractJson(text);
  }
  throw new AiError("AI 가 자료를 찾는 데 너무 오래 걸렸습니다. 다시 시도하세요");
}

/** 사용자에게 보여 줄 실패 이유 */
export function describeAiError(err: unknown): string {
  if (err instanceof AiError || err instanceof ClaudeRunError) return err.message;
  if (err instanceof Anthropic.AuthenticationError) return "Claude API 키가 올바르지 않습니다";
  if (err instanceof Anthropic.PermissionDeniedError) return "Claude API 키에 권한이 없습니다";
  if (err instanceof Anthropic.RateLimitError)
    return "Claude API 사용 한도를 넘었습니다. 잠시 뒤 다시 시도하세요";
  if (err instanceof Anthropic.BadRequestError)
    return `Claude API 요청 오류: ${err.message.slice(0, 200)}`;
  if (err instanceof Anthropic.APIConnectionError) return "Claude API 에 연결할 수 없습니다";
  if (err instanceof Anthropic.APIError) return `Claude API 오류 (${err.status ?? "?"})`;
  return "AI 요청에 실패했습니다";
}

/** 관리자 화면에 보여 줄 AI 설정과 상태 */
export async function aiSettingsView(): Promise<AiSettingsView> {
  const s = getSettings();
  return {
    provider: s.aiProvider,
    model: s.aiModel,
    tokenSet: s.claudeOAuthToken.length > 0,
    apiKeySet: s.anthropicApiKey.length > 0,
    nas: await probeClaudeCli(),
    enabled: aiEnabled(),
    lastError,
  };
}

/** 지금 설정으로 Claude 가 실제로 답하는지 짧게 확인한다 (구독 한도나 요금을 아주 조금 쓴다) */
export async function aiTest(): Promise<AiTestResult> {
  const { z } = await import("zod/v4");
  const started = Date.now();
  try {
    const answer = await aiJson({
      kind: "test",
      system: '시키는 대로 JSON 만 출력합니다. 다른 글은 쓰지 않습니다.',
      prompt: '{"ok": true} 를 그대로 출력하세요.',
      schema: z.object({ ok: z.boolean() }),
    });
    if (!answer.ok) return { ok: false, message: "AI 가 엉뚱한 답을 했습니다" };
    const s = getSettings();
    const how = s.aiProvider === "nas" ? "NAS 의 Claude Code" : "Claude API";
    return {
      ok: true,
      message: `정상입니다 (${how}, ${MODEL_IDS[s.aiModel]}, ${((Date.now() - started) / 1000).toFixed(1)}초)`,
    };
  } catch (err) {
    return { ok: false, message: describeAiError(err) };
  }
}
