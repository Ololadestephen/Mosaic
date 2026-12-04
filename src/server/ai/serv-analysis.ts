import "server-only";
import { z } from "@/domain/zod";
import { DomainError } from "@/domain/errors";
import type { AnalysisContext } from "../reconciliation";
import { env } from "../env";
import {
  encodeRequest,
  maxOutputTokens,
  reconcileSystemPrompt,
  reconcileUserMessage,
} from "./prompt";
import {
  resolveQuotedOutput,
  transportPayload,
  transportRequest,
} from "./citation-transport";
import { servChatCompletion } from "./serv-client";
import { rewriteOneOfToAnyOf } from "./json-schema";

const usdPerMillionScale = 1_000_000;

export function servAnalysisAvailable(config = env()) {
  return (
    config.AI_ENABLED === "true" &&
    config.SERV_API_KEY.trim().length > 0 &&
    config.AI_DAILY_BUDGET_USD > 0 &&
    config.AI_INPUT_USD_PER_MILLION > 0 &&
    config.AI_OUTPUT_USD_PER_MILLION > 0
  );
}

export function servAnalysisRequest(context: AnalysisContext) {
  const config = env();
  const body = {
    model: config.SERV_ANALYSIS_MODEL,
    reasoning_effort: "low",
    max_completion_tokens: maxOutputTokens,
    messages: [
      { role: "system", content: reconcileSystemPrompt },
      { role: "user", content: reconcileUserMessage(context) },
    ],
    response_format: {
      type: "json_schema",
      json_schema: {
        name: "mosaic_proposal",
        strict: true,
        // Strict mode rejects oneOf; the discriminated union's variants are
        // identical under anyOf and response zod validation is unchanged.
        schema: rewriteOneOfToAnyOf(
          z.toJSONSchema(transportRequest, { target: "draft-7" }),
        ),
      },
    },
  };
  const encoded = encodeRequest(body);
  const reservedInputTokens = Buffer.byteLength(encoded, "utf8") * 2;
  const reservedUsd =
    Math.ceil(
      ((reservedInputTokens * config.AI_INPUT_USD_PER_MILLION +
        maxOutputTokens * config.AI_OUTPUT_USD_PER_MILLION) /
        usdPerMillionScale) *
        usdPerMillionScale,
    ) / usdPerMillionScale;
  return { body: encoded, reservedUsd };
}

export async function callServAnalysis(
  body: string,
  source: AnalysisContext["source"],
  signal?: AbortSignal,
  captureResponse?: (raw: string) => Promise<void>,
  observeUsage?: (metadata: {
    usage: Record<string, number | undefined> | null;
    durationMs: number;
  }) => void,
) {
  const response = await servChatCompletion(body, env().SERV_API_KEY, {
    signal,
    // Leave time for validation and persistence within the route's 60s limit.
    timeoutMs: 55_000,
    captureResponse,
  });
  let transport: unknown;
  try {
    transport = transportPayload(JSON.parse(response.content));
  } catch (error) {
    if (error instanceof DomainError) throw error;
    throw new DomainError(
      "INVALID_OUTPUT",
      "SERV returned malformed JSON or unsupported proposal fields. No proposal was saved and no repair call was made. Your source is saved.",
      { cause: error },
    );
  }
  observeUsage?.({
    usage: response.usage,
    durationMs: response.durationMs,
  });
  return {
    output: resolveQuotedOutput(transport, source),
    usage: response.usage,
    durationMs: response.durationMs,
    runId: response.runId,
  };
}
