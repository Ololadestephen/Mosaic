import "server-only";
import { requireCondition } from "@/domain/errors";
import type { GraphTrace } from "@/domain/graph-trace";
import { env } from "../env";
import type { AnalysisContext } from "../reconciliation";
import { ServHttpError } from "./serv-client";
import {
  callServAnalysis,
  servAnalysisAvailable,
  servAnalysisRequest,
} from "./serv-analysis";
import {
  callServGraphAnalysis,
  servGraphAnalysisRequest,
  servGraphAvailable,
  type RawGraphResponse,
  type ServGraphResult,
} from "./serv-graph-analysis";

export type ProviderResult = {
  output: unknown;
  usage: Record<string, number | undefined> | null;
  durationMs: number;
  trace?: GraphTrace;
  coverage?: ServGraphResult["coverage"];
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
  if (config.AI_PROVIDER === "serv-graph")
    return {
      id: "serv-graph" as const,
      name: "SERV graphs" as const,
      model: config.SERV_RECONCILE_GRAPH_ID,
      enabled: servGraphAvailable(config),
    };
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
  const request =
    provider.id === "serv"
      ? servAnalysisRequest(context)
      : servGraphAnalysisRequest(context);
  return { ...request, provider: provider.id, model: provider.model, context };
}

// Graph runs capture every group's raw body separately; the plain path
// captures its single response as before.
export type ProviderRawCapture = { raw: string } | RawGraphResponse;

export async function callProvider(
  request: ReturnType<typeof prepareAnalysis>,
  source: AnalysisContext["source"],
  signal?: AbortSignal,
  captureResponse?: (entry: ProviderRawCapture) => Promise<void>,
  observeUsage?: (
    metadata: Pick<ProviderResult, "usage" | "durationMs">,
  ) => void,
): Promise<ProviderResult> {
  if (request.provider === "serv-graph")
    return callServGraphAnalysis(
      request as unknown as ReturnType<typeof servGraphAnalysisRequest>,
      request.context,
      signal,
      captureResponse,
      observeUsage,
    );
  const result = await callServAnalysis(
    request.body,
    source,
    signal,
    captureResponse ? (raw) => captureResponse({ raw }) : undefined,
    observeUsage,
  );
  return result;
}
