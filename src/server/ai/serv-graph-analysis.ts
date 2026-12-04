import "server-only";
import { z } from "@/domain/zod";
import { DomainError, requireCondition } from "@/domain/errors";
import type { GraphTrace } from "@/domain/graph-trace";
import { changedPassages } from "@/domain/sources/coverage-passages";
import { validateCoverage } from "@/domain/sources/coverage-result";
import type { AnalysisContext } from "../reconciliation";
import { env } from "../env";
import { servGraphResponse } from "./serv-client";
import { resolveQuotedOutput, transportPayload } from "./citation-transport";
import { graphLayout, graphRunConsoleUrl } from "./graph-layouts";
import { servAnalysisAvailable } from "./serv-analysis";

// The route's 60s budget must also cover validation and persistence.
const graphATimeoutMs = 35_000;
const graphBTimeoutMs = 15_000;
const graphBudgetMs = 50_000;
const graphAOutCap = 5_000;
const graphBOutCap = 4_000;
const usdPerMillionScale = 1_000_000;

export function servGraphAvailable(config = env()) {
  return (
    servAnalysisAvailable(config) &&
    config.SERV_RECONCILE_GRAPH_ID.length > 0 &&
    config.SERV_COVERAGE_GRAPH_ID.length > 0
  );
}

function slimTasks(context: AnalysisContext) {
  return context.tasks.map(
    ({ id, title, status, assigneeId, dueDate, revision, archived }) => ({
      id,
      title,
      status,
      assigneeId,
      dueDate,
      revision,
      archived,
    }),
  );
}

function graphInput(context: AnalysisContext) {
  const previous = context.versions.find(
    ({ id }) => id === context.source.predecessorId,
  );
  requireCondition(
    previous,
    "INVALID_INPUT",
    "The SERV reconcile graph requires a predecessor revision. This revision cannot be analyzed by graphs.",
  );
  const diff = changedPassages(previous.text, context.source.text);
  requireCondition(
    !diff.coarse && diff.passages.length <= 60,
    "INVALID_INPUT",
    "This revision comparison is too large for the SERV reconcile graph.",
  );
  requireCondition(
    diff.passages.length > 0,
    "INVALID_INPUT",
    "There are no changed passages to reconcile.",
  );
  const input = {
    selectedSource: { id: context.source.id, text: context.source.text },
    changedPassages: diff.passages.map(({ id, side, text }) => ({
      id,
      side,
      text,
    })),
    tasks: context.tasks.map(
      ({ id, title, status, assigneeId, dueDate, revision }) => ({
        id,
        title,
        status,
        assigneeId,
        dueDate,
        revision,
      }),
    ),
    members: context.members,
  };
  return { input, previous, passages: diff.passages };
}

function reserveForGraphs(config: ReturnType<typeof env>, aBytes: number) {
  const reserve = (inTokens: number, outTokens: number) =>
    Math.ceil(
      ((inTokens * config.AI_INPUT_USD_PER_MILLION +
        outTokens * config.AI_OUTPUT_USD_PER_MILLION) /
        usdPerMillionScale) *
        usdPerMillionScale,
    ) / usdPerMillionScale;
  const estimated = aBytes * 2;
  return reserve(estimated, graphAOutCap) + reserve(estimated, graphBOutCap);
}

export function servGraphAnalysisRequest(context: AnalysisContext) {
  const config = env();
  const { input, passages, previous } = graphInput(context);
  const encoded = JSON.stringify(input);
  return {
    input,
    passages,
    previous,
    body: encoded,
    reservedUsd: reserveForGraphs(config, Buffer.byteLength(encoded)),
  };
}

// The graph's flattened item shape: every kind-specific field is present but
// nullable; map back to the transportRequest shape so the same validation runs.
const graphItem = z
  .object({
    key: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/),
    kind: z.enum(["create", "update", "decision"]),
    reason: z.string().min(1).max(2000),
    impact: z.string().max(1000),
    citations: z
      .array(
        z
          .object({
            sourceVersionId: z.uuid(),
            passageId: z.string().min(1).max(100).nullable(),
            quote: z.string().min(1).max(3000),
          })
          .strict(),
      )
      .min(1)
      .max(8),
    title: z.string().min(1).max(180).nullable(),
    fields: z
      .object({
        status: z.enum(["todo", "in_progress", "done"]),
        assigneeId: z.uuid().nullable(),
        dueDate: z
          .string()
          .regex(/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/)
          .nullable(),
      })
      .strict()
      .nullable(),
    taskId: z.string().nullable(),
    expectedRevision: z.number().int().positive().nullable(),
    field: z.enum(["status", "assigneeId", "dueDate"]).nullable(),
    value: z.string().max(100).nullable(),
    statement: z.string().min(1).max(1000).nullable(),
    needsReview: z.boolean().nullable(),
  })
  .strict();

const graphOutput = z
  .object({
    items: z.array(graphItem).max(40),
    questions: z.array(z.string().min(1).max(1000)).max(20),
    preserved: z.array(z.string().min(1).max(1000)).max(30),
    passages: z
      .array(
        z
          .object({
            passageId: z.string(),
            label: z.enum([
              "no_change",
              "affects_task",
              "new_task",
              "question",
            ]),
          })
          .strict(),
      )
      .optional(),
  })
  .strict();

function toTransport(item: z.infer<typeof graphItem>) {
  const base = {
    key: item.key,
    kind: item.kind,
    reason: item.reason,
    impact: item.impact,
    citations: item.citations,
  };
  if (item.kind === "create")
    return { ...base, title: item.title, fields: item.fields };
  if (item.kind === "update")
    return {
      ...base,
      taskId: item.taskId,
      expectedRevision: item.expectedRevision,
      field: item.field,
      value: item.value,
    };
  return {
    ...base,
    statement: item.statement,
    needsReview: item.needsReview,
  };
}

function costUpperBound(
  usage: {
    input_tokens?: number;
    output_tokens?: number;
    total_tokens?: number;
    reasoning_tokens?: number;
    cached_tokens?: number;
  } | null,
  config: ReturnType<typeof env>,
) {
  if (!usage) return null;
  return (
    Math.ceil(
      (((usage.input_tokens ?? 0) * config.AI_INPUT_USD_PER_MILLION +
        (usage.output_tokens ?? 0) * config.AI_OUTPUT_USD_PER_MILLION) /
        usdPerMillionScale) *
        usdPerMillionScale,
    ) / usdPerMillionScale
  );
}

type TraceGraph = GraphTrace["graphs"][number];

function traceEntry(
  role: "reconcile" | "coverage",
  graphId: string,
  runId: string | null,
  run: TraceGraph["run"],
): TraceGraph {
  return {
    role,
    graphId,
    consoleUrl: graphRunConsoleUrl(graphId, runId),
    runId,
    layout: graphLayout(graphId),
    run,
  };
}

function traceUsage(
  usage: {
    input_tokens?: number;
    output_tokens?: number;
    total_tokens?: number;
    reasoning_tokens?: number;
    cached_tokens?: number;
  } | null,
) {
  if (!usage) return null;
  return {
    inputTokens: usage.input_tokens ?? 0,
    outputTokens: usage.output_tokens ?? 0,
    totalTokens: usage.total_tokens ?? 0,
    reasoningTokens: usage.reasoning_tokens ?? null,
    cachedTokens: usage.cached_tokens ?? null,
  };
}

export type ServGraphResult = {
  output: unknown;
  usage: Record<string, number | undefined> | null;
  durationMs: number;
  trace: GraphTrace;
  coverage: {
    passages: {
      id: string;
      side: "previous" | "selected";
      start: number;
      end: number;
      text: string;
    }[];
    classifications: ReturnType<typeof validateCoverage>["classifications"];
  } | null;
};

export async function callServGraphAnalysis(
  request: ReturnType<typeof servGraphAnalysisRequest>,
  context: AnalysisContext,
  signal?: AbortSignal,
  captureResponse?: (raw: string) => Promise<void>,
  observeUsage?: (metadata: {
    usage: Record<string, number | undefined> | null;
    durationMs: number;
  }) => void,
): Promise<ServGraphResult> {
  const config = env();
  const apiKey = config.SERV_API_KEY;
  const started = Date.now();
  const graphs: TraceGraph[] = [];
  const aId = config.SERV_RECONCILE_GRAPH_ID;
  const bId = config.SERV_COVERAGE_GRAPH_ID;

  // --- Graph A: reconcile ---
  let aResult;
  try {
    aResult = await servGraphResponse(aId, request.input, apiKey, {
      signal,
      timeoutMs: graphATimeoutMs,
      captureResponse,
    });
  } catch (error) {
    const code = error instanceof DomainError ? error.code : "UNAVAILABLE";
    graphs.push(
      traceEntry("reconcile", aId, null, {
        source: "api-totals",
        status: "failed",
        durationMs: null,
        usage: null,
        costUpperBoundUsd: null,
        errorCode: code,
      }),
    );
    const wrapped = error instanceof DomainError ? error : undefined;
    throw Object.assign(
      wrapped ??
        new DomainError("PROVIDER_FAILED", "SERV graph analysis failed."),
      { graphTrace: { version: 1, graphs } },
    );
  }
  observeUsage?.({ usage: aResult.usage, durationMs: aResult.durationMs });
  graphs.push(
    traceEntry("reconcile", aId, aResult.runId, {
      source: "api-totals",
      status: "completed",
      durationMs: aResult.durationMs,
      usage: traceUsage(aResult.usage),
      costUpperBoundUsd: costUpperBound(aResult.usage, config),
      errorCode: null,
    }),
  );

  let parsedGraph;
  try {
    parsedGraph = graphOutput.parse(JSON.parse(aResult.content));
  } catch (error) {
    graphs[0].run.status = "failed";
    graphs[0].run.errorCode = "INVALID_OUTPUT";
    throw Object.assign(
      new DomainError(
        "INVALID_OUTPUT",
        "The SERV reconcile graph returned malformed output. No proposal was saved and no repair call was made.",
        { cause: error },
      ),
      { graphTrace: { version: 1, graphs } },
    );
  }
  let resolved;
  try {
    resolved = resolveQuotedOutput(
      transportPayload({
        items: parsedGraph.items.map(toTransport),
        questions: parsedGraph.questions,
        preserved: parsedGraph.preserved,
      }),
      context.source,
    );
  } catch (error) {
    graphs[0].run.status = "failed";
    graphs[0].run.errorCode =
      error instanceof DomainError ? error.code : "INVALID_OUTPUT";
    throw Object.assign(
      error instanceof DomainError
        ? error
        : new DomainError("INVALID_OUTPUT", "Graph output failed validation."),
      { graphTrace: { version: 1, graphs } },
    );
  }

  // --- Graph B: coverage, fed by A's validated output ---
  const bBudgetLeft = started + graphBudgetMs - Date.now();
  let coverage: ServGraphResult["coverage"] = null;
  const tasks = slimTasks(context);
  if (bBudgetLeft < graphBTimeoutMs) {
    graphs.push(
      traceEntry("coverage", bId, null, {
        source: "api-totals",
        status: "skipped",
        durationMs: null,
        usage: null,
        costUpperBoundUsd: null,
        errorCode: "TIME_BUDGET",
      }),
    );
  } else {
    const bInput = {
      passages: request.passages,
      proposals: resolved.items.map((item) => ({
        key: item.key,
        text: JSON.stringify(item),
      })),
      tasks: tasks.map((task) => ({ id: task.id, text: JSON.stringify(task) })),
    };
    try {
      const bResult = await servGraphResponse(bId, bInput, apiKey, {
        signal,
        timeoutMs: graphBTimeoutMs,
      });
      const bParsed = JSON.parse(bResult.content);
      const validated = validateCoverage(bParsed, {
        passageIds: request.passages.map(({ id }) => id),
        proposalKeys: resolved.items.map(({ key }) => key),
        taskIds: tasks.map(({ id }) => id),
      });
      coverage = {
        passages: request.passages,
        classifications: validated.classifications,
      };
      graphs.push(
        traceEntry("coverage", bId, bResult.runId, {
          source: "api-totals",
          status: "completed",
          durationMs: bResult.durationMs,
          usage: traceUsage(bResult.usage),
          costUpperBoundUsd: costUpperBound(bResult.usage, config),
          errorCode: null,
        }),
      );
    } catch (error) {
      const code = error instanceof DomainError ? error.code : "UNAVAILABLE";
      graphs.push(
        traceEntry("coverage", bId, null, {
          source: "api-totals",
          status: "failed",
          durationMs: null,
          usage: null,
          costUpperBoundUsd: null,
          errorCode: code,
        }),
      );
    }
  }

  return {
    output: {
      items: resolved.items,
      questions: resolved.questions,
      preserved: resolved.preserved,
    },
    usage: aResult.usage,
    durationMs: Date.now() - started,
    trace: { version: 1, graphs },
    coverage,
  };
}
