import "server-only";
import { requireCondition } from "@/domain/errors";
import { env } from "../env";
import type { AnalysisContext } from "../reconciliation";
import { ServHttpError } from "./serv-client";
import {
  callServAnalysis,
  servAnalysisAvailable,
  servAnalysisRequest,
} from "./serv-analysis";

export type ProviderResult = {
  output: unknown;
  usage: Record<string, number | undefined> | null;
  durationMs: number;
};

export function providerFailureDetails(error: unknown) {
  if (!(error instanceof ServHttpError)) return null;
  return {
    httpStatus: error.httpStatus,
    code: error.providerCode,
    details: { status: error.httpStatus, code: error.providerCode },
  };
}

export function analysisProvider(config = env()) {
  return {
    id: "serv" as const,
    name: "SERV" as const,
    model: config.SERV_ANALYSIS_MODEL,
    enabled: servAnalysisAvailable(config),
  };
}

export function prepareAnalysis(context: AnalysisContext) {
  const provider = analysisProvider();
  requireCondition(
    provider.enabled,
    "UNAVAILABLE",
    `${provider.name} analysis is unavailable. Check the server configuration. Your source is saved; no fixture fallback is used.`,
  );
  const request = servAnalysisRequest(context);
  return { ...request, provider: provider.id, model: provider.model };
}

export async function callProvider(
  request: ReturnType<typeof prepareAnalysis>,
  source: AnalysisContext["source"],
  signal?: AbortSignal,
  captureResponse?: (raw: string) => Promise<void>,
  observeUsage?: (
    metadata: Pick<ProviderResult, "usage" | "durationMs">,
  ) => void,
): Promise<ProviderResult> {
  const result = await callServAnalysis(
    request.body,
    source,
    signal,
    captureResponse,
    observeUsage,
  );
  return result;
}
