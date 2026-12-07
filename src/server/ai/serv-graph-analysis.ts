import "server-only";
import { z } from "@/domain/zod";
import { DomainError, requireCondition } from "@/domain/errors";
import type { GraphTrace } from "@/domain/graph-trace";
import {
  changedPassages,
  chunkPassagesByHunk,
  splitStructuralPassages,
  type CoveragePassage,
} from "@/domain/sources/coverage-passages";
import {
  coverageOutput,
  validateCoverage,
} from "@/domain/sources/coverage-result";
import {
  cites,
  clip,
  enforceAffectedPassageBacking,
} from "@/domain/reconciliation/affects-task";
import {
  orderQuestions,
  sameTitleTokens,
} from "@/domain/reconciliation/questions";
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
// Console-confirmed step budgets: Reconcile visits 2n + 2p + 6 steps and
// Coverage 2n + 4 of maxSteps=50, so passages run in bounded parallel groups,
// each carrying whole diff hunks so a modified line's two sides reconcile in
// the same run.
const reconcileGroupSize = 8;
const coverageGroupSize = 20;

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

const passageInput = ({ id, side, text }: CoveragePassage) => ({
  id,
  side,
  text,
});

function reserveForGraphs(
  config: ReturnType<typeof env>,
  aBytes: number,
  aGroups: number,
  bGroups: number,
) {
  const reserve = (inTokens: number, outTokens: number) =>
    Math.ceil(
      ((inTokens * config.AI_INPUT_USD_PER_MILLION +
        outTokens * config.AI_OUTPUT_USD_PER_MILLION) /
        usdPerMillionScale) *
        usdPerMillionScale,
    ) / usdPerMillionScale;
  // Each group re-sends the source, tasks and members, so the full encoded
  // input is a conservative per-group estimate; the cap covers every group run.
  const estimated = aBytes * 2;
  return (
    aGroups * reserve(estimated, graphAOutCap) +
    bGroups * reserve(estimated, graphBOutCap)
  );
}

export function servGraphAnalysisRequest(context: AnalysisContext) {
  const config = env();
  const { input, passages, previous } = graphInput(context);
  const encoded = JSON.stringify(input);
  const groups =
    chunkPassagesByHunk(passages, reconcileGroupSize).length +
    chunkPassagesByHunk(passages, coverageGroupSize).length;
  return {
    input,
    passages,
    previous,
    body: encoded,
    reservedUsd: reserveForGraphs(
      config,
      Buffer.byteLength(encoded),
      groups,
      0,
    ),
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

const passageLabel = z.enum([
  "no_change",
  "affects_task",
  "new_task",
  "question",
]);
const graphOutput = z
  .object({
    items: z.array(graphItem).max(40),
    questions: z.array(z.string().min(1).max(1000)).max(20),
    preserved: z.array(z.string().min(1).max(1000)).max(30),
    passages: z.array(
      z.object({ passageId: z.string(), label: passageLabel }).strict(),
    ),
  })
  .strict();

type FlatItem = z.infer<typeof graphItem>;

// A group's item keys get a stable group prefix so keys stay unique and inside
// the transport key charset after concatenation.
const rekey = (key: string, groupIndex: number) =>
  `g${groupIndex}-${key}`.slice(0, 80);

function toTransport(item: FlatItem) {
  // The graph's citation.passageId names a changed passage, not a citation
  // line passage; only the quote crosses into the transport shape.
  const base = {
    key: item.key,
    kind: item.kind,
    reason: item.reason,
    impact: item.impact,
    citations: item.citations.map((citation) => ({
      ...citation,
      passageId: null,
    })),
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

type TraceGraph = GraphTrace["graphs"][number];

function traceEntry(
  role: "reconcile" | "coverage",
  graphId: string,
  runId: string | null,
  group: TraceGraph["group"],
  run: TraceGraph["run"],
): TraceGraph {
  return {
    role,
    graphId,
    consoleUrl: graphRunConsoleUrl(graphId, runId),
    runId,
    group,
    layout: graphLayout(graphId),
    run,
  };
}

const graphRun = (
  status: "completed" | "failed" | "skipped",
  extra: Partial<TraceGraph["run"]> = {},
): TraceGraph["run"] => ({
  source: "api-totals",
  status,
  durationMs: null,
  usage: null,
  errorCode: null,
  ...extra,
});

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

type ApiUsage = NonNullable<ReturnType<typeof traceUsage>>;

function sumUsage(usages: (ApiUsage | null)[]) {
  const present = usages.filter((usage): usage is ApiUsage => usage != null);
  if (!present.length) return null;
  const total = (field: keyof ApiUsage) =>
    present.reduce((sum, usage) => sum + (usage[field] ?? 0), 0);
  return {
    input_tokens: total("inputTokens"),
    output_tokens: total("outputTokens"),
    total_tokens: total("totalTokens"),
    reasoning_tokens: present.some((u) => u.reasoningTokens != null)
      ? total("reasoningTokens")
      : undefined,
    cached_tokens: present.some((u) => u.cachedTokens != null)
      ? total("cachedTokens")
      : undefined,
  };
}

// Merge parallel Reconcile groups: re-keyed items, deduped questions, the
// intersection of preserved lists minus anything a surviving item touches,
// and concatenated passage labels.
function mergeReconcileGroups(
  outputs: z.infer<typeof graphOutput>[],
  tasks: { id: string; title: string }[],
  groups: CoveragePassage[][],
) {
  const grouped = outputs.flatMap((output, index) =>
    output.items.map((item) => ({
      item: { ...item, key: rekey(item.key, index) },
      group: index,
    })),
  );
  // Creates from different groups citing the same changed passage are either
  // the same task twice (equal title token sets → keep one copy, the owning
  // group's or else the lowest-index group's) or genuinely different new
  // tasks (drop all of them and ask which should be added). Same-group items
  // are never touched.
  const droppedCreates = new Set<FlatItem>();
  const createQuestions: string[] = [];
  const passageOwner = new Map<string, number>();
  groups.forEach((passages, index) => {
    for (const passage of passages) passageOwner.set(passage.id, index);
  });
  for (const passage of groups.flat()) {
    const candidates = grouped.filter(
      ({ item }) =>
        item.kind === "create" &&
        item.citations.some((citation) => cites(citation, passage)),
    );
    const groupsSeen = new Set(candidates.map(({ group }) => group));
    if (groupsSeen.size < 2) continue;
    const owner = passageOwner.get(passage.id);
    const [first, ...rest] = candidates;
    const sameTask = rest.every(({ item }) =>
      sameTitleTokens(item.title ?? "", first.item.title ?? ""),
    );
    if (sameTask) {
      const winner =
        candidates.find(({ group }) => group === owner)?.group ??
        Math.min(...groupsSeen);
      let kept = false;
      for (const { item, group } of candidates) {
        if (group === winner && !kept) {
          kept = true;
          continue;
        }
        droppedCreates.add(item);
      }
      continue;
    }
    for (const { item } of candidates) droppedCreates.add(item);
    const titles = [
      ...new Set(candidates.map(({ item }) => item.title ?? "a new task")),
    ];
    createQuestions.push(
      `These passages led to different new tasks: ${titles
        .map((title) => `“${title}”`)
        .join(
          ", ",
        )}. Which should be added — one, several, or none? Passage: “${clip(passage.text)}”`,
    );
  }
  // Cross-group updates conflict only on the same (task, field): identical
  // values are the same change twice — keep one copy, the owning group's or
  // else the lowest-index group's; different values drop all and ask.
  // Different fields of the same task never conflict, and same-group items
  // are never touched.
  const updatesByField = new Map<string, { item: FlatItem; group: number }[]>();
  for (const { item, group } of grouped) {
    if (item.kind !== "update" || !item.taskId) continue;
    const key = `${item.taskId} ${item.field ?? ""}`;
    const entries = updatesByField.get(key) ?? [];
    entries.push({ item, group });
    updatesByField.set(key, entries);
  }
  const citesGroup = (item: FlatItem, group: number) =>
    item.citations.some((citation) =>
      groups[group].some((passage) => cites(citation, passage)),
    );
  const droppedUpdates = new Set<FlatItem>();
  const conflicted = new Set<string>();
  for (const entries of updatesByField.values()) {
    const groupsSeen = new Set(entries.map(({ group }) => group));
    if (groupsSeen.size < 2) continue;
    const values = new Set(entries.map(({ item }) => item.value));
    if (values.size > 1) {
      for (const { item } of entries) droppedUpdates.add(item);
      if (entries[0].item.taskId) conflicted.add(entries[0].item.taskId);
      continue;
    }
    const owner = entries.find(({ item, group }) => citesGroup(item, group));
    const winner = owner?.group ?? Math.min(...groupsSeen);
    let kept = false;
    for (const { item, group } of entries) {
      if (group === winner && !kept) {
        kept = true;
        continue;
      }
      droppedUpdates.add(item);
    }
  }
  const items = grouped
    .filter(
      ({ item }) => !droppedCreates.has(item) && !droppedUpdates.has(item),
    )
    .map(({ item }) => item);
  const titles = new Map(tasks.map((task) => [task.id, task.title]));
  const modelQuestions = [...new Set(outputs.flatMap((o) => o.questions))];
  const ruleQuestions = [...createQuestions];
  for (const taskId of conflicted)
    ruleQuestions.push(
      `Several passages propose changes to “${titles.get(taskId) ?? "a task"}”. Which change should apply?`,
    );
  const preservedVotes = new Map<string, number>();
  for (const output of outputs)
    for (const title of new Set(output.preserved))
      preservedVotes.set(title, (preservedVotes.get(title) ?? 0) + 1);
  const touchedTitles = new Set(
    items
      .filter((item) => item.kind === "update" && item.taskId)
      .map((item) => titles.get(item.taskId as string))
      .filter((title): title is string => Boolean(title)),
  );
  const preserved = [...preservedVotes]
    .filter(
      ([title, votes]) => votes === outputs.length && !touchedTitles.has(title),
    )
    .map(([title]) => title);
  const passages = outputs.flatMap((output) => output.passages);
  return {
    items,
    modelQuestions,
    ruleQuestions,
    preserved,
    passages,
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
export type RawGraphResponse = {
  role: "reconcile" | "coverage";
  groupIndex: number;
  runId: string | null;
  raw: string;
};

type GraphCallOpts = {
  signal?: AbortSignal;
  captureResponse?: (entry: RawGraphResponse) => Promise<void>;
};

// Harness entry point (Milestone 3): the same validate-merge-enforce-order
// pipeline the app runs, returned with its per-group trace entries.
export async function runReconcileGraph(
  context: AnalysisContext,
  opts: GraphCallOpts & {
    request?: ReturnType<typeof servGraphAnalysisRequest>;
  } = {},
): Promise<{
  request: ReturnType<typeof servGraphAnalysisRequest>;
  resolved: ReturnType<typeof resolveQuotedOutput>;
  trace: TraceGraph[];
  wallMs: number;
}> {
  const config = env();
  const apiKey = config.SERV_API_KEY;
  const request = opts.request ?? servGraphAnalysisRequest(context);
  const started = Date.now();
  const graphs: TraceGraph[] = [];
  const aId = config.SERV_RECONCILE_GRAPH_ID;

  const failWith = (error: DomainError): never => {
    throw Object.assign(error, { graphTrace: { version: 1, graphs } });
  };

  // --- Graph A: reconcile, one parallel call per passage group ---
  const aGroups = chunkPassagesByHunk(request.passages, reconcileGroupSize);
  const aSettled = await Promise.allSettled(
    aGroups.map((group) =>
      servGraphResponse(
        aId,
        { ...request.input, changedPassages: group.map(passageInput) },
        apiKey,
        { signal: opts.signal, timeoutMs: graphATimeoutMs },
      ),
    ),
  );
  const aOutputs: (z.infer<typeof graphOutput> | undefined)[] = aGroups.map(
    () => undefined,
  );
  let aFailure: DomainError | null = null;
  for (const [index, settled] of aSettled.entries()) {
    const group = {
      index,
      count: aGroups.length,
      passageCount: aGroups[index].length,
    };
    if (settled.status === "rejected") {
      const code =
        settled.reason instanceof DomainError
          ? settled.reason.code
          : "UNAVAILABLE";
      graphs.push(
        traceEntry(
          "reconcile",
          aId,
          null,
          group,
          graphRun("failed", { errorCode: code }),
        ),
      );
      aFailure ??=
        settled.reason instanceof DomainError
          ? settled.reason
          : new DomainError("PROVIDER_FAILED", "SERV graph analysis failed.");
      continue;
    }
    const result = settled.value;
    await opts.captureResponse?.({
      role: "reconcile",
      groupIndex: index,
      runId: result.runId,
      raw: result.raw,
    });
    try {
      aOutputs[index] = graphOutput.parse(JSON.parse(result.content));
      graphs.push(
        traceEntry(
          "reconcile",
          aId,
          result.runId,
          group,
          graphRun("completed", {
            durationMs: result.durationMs,
            usage: traceUsage(result.usage),
          }),
        ),
      );
    } catch (cause) {
      graphs.push(
        traceEntry(
          "reconcile",
          aId,
          result.runId,
          group,
          graphRun("failed", {
            durationMs: result.durationMs,
            usage: traceUsage(result.usage),
            errorCode: "INVALID_OUTPUT",
          }),
        ),
      );
      aFailure ??= new DomainError(
        "INVALID_OUTPUT",
        "The SERV reconcile graph returned malformed output. No proposal was saved and no repair call was made.",
        { cause },
      );
    }
  }
  if (aFailure) failWith(aFailure);

  const merged = mergeReconcileGroups(
    aOutputs as z.infer<typeof graphOutput>[],
    context.tasks,
    aGroups,
  );
  const labelledPassages = merged.passages.flatMap(({ passageId, label }) => {
    const passage = request.passages.find(({ id }) => id === passageId);
    return passage
      ? [
          {
            id: passage.id,
            text: passage.text,
            label,
            side: passage.side,
            hunk: passage.hunk,
          },
        ]
      : [];
  });
  const enforced = enforceAffectedPassageBacking({
    items: merged.items,
    questions: merged.modelQuestions,
    ruleQuestions: merged.ruleQuestions,
    preserved: merged.preserved,
    passages: labelledPassages,
    allPassages: request.passages,
    tasks: context.tasks,
  });
  const questions = orderQuestions({
    rule: enforced.ruleQuestions,
    model: enforced.questions,
    tasks: context.tasks,
  });
  let resolved: ReturnType<typeof resolveQuotedOutput>;
  try {
    resolved = resolveQuotedOutput(
      transportPayload({
        items: enforced.items.map(toTransport),
        questions,
        preserved: enforced.preserved,
      }),
      context.source,
    );
  } catch (error) {
    const code = error instanceof DomainError ? error.code : "INVALID_OUTPUT";
    for (const entry of graphs.filter((graph) => graph.role === "reconcile")) {
      entry.run.status = "failed";
      entry.run.errorCode = code;
    }
    return failWith(
      error instanceof DomainError
        ? error
        : new DomainError("INVALID_OUTPUT", "Graph output failed validation."),
    );
  }
  return {
    request,
    resolved,
    trace: graphs,
    wallMs: Date.now() - started,
  };
}

// Harness entry point (Milestone 3): coverage over the same input shape the
// app sends Graph B. Structural passages are classified in code; failures
// return null classifications with failed trace entries — never thrown.
export async function runCoverageGraph(
  passages: CoveragePassage[],
  proposals: { key: string; text: string }[],
  tasks: { id: string; text: string }[],
  opts: GraphCallOpts = {},
): Promise<{
  classifications:
    ReturnType<typeof validateCoverage>["classifications"] | null;
  trace: TraceGraph[];
  wallMs: number;
}> {
  const config = env();
  const apiKey = config.SERV_API_KEY;
  const bId = config.SERV_COVERAGE_GRAPH_ID;
  const started = Date.now();
  const graphs: TraceGraph[] = [];

  // Headings and blank lines are classified in code, never sent to the graph.
  const { model: modelPassages, structural } =
    splitStructuralPassages(passages);
  const bGroups = chunkPassagesByHunk(modelPassages, coverageGroupSize);
  const bClassifications: unknown[] = [];
  let bFailed = false;
  if (bGroups.length > 0) {
    const bInput = (group: CoveragePassage[]) => ({
      passages: group.map(passageInput),
      proposals,
      tasks,
    });
    const bSettled = await Promise.allSettled(
      bGroups.map((group) =>
        servGraphResponse(bId, bInput(group), apiKey, {
          signal: opts.signal,
          timeoutMs: graphBTimeoutMs,
        }),
      ),
    );
    for (const [index, settled] of bSettled.entries()) {
      const group = {
        index,
        count: bGroups.length,
        passageCount: bGroups[index].length,
      };
      if (settled.status === "rejected") {
        const code =
          settled.reason instanceof DomainError
            ? settled.reason.code
            : "UNAVAILABLE";
        graphs.push(
          traceEntry(
            "coverage",
            bId,
            null,
            group,
            graphRun("failed", { errorCode: code }),
          ),
        );
        bFailed = true;
        continue;
      }
      const result = settled.value;
      await opts.captureResponse?.({
        role: "coverage",
        groupIndex: index,
        runId: result.runId,
        raw: result.raw,
      });
      try {
        const parsed = JSON.parse(result.content);
        const classifications = coverageOutput.shape.classifications.parse(
          parsed.classifications ?? parsed,
        );
        bClassifications.push(...classifications);
        graphs.push(
          traceEntry(
            "coverage",
            bId,
            result.runId,
            group,
            graphRun("completed", {
              durationMs: result.durationMs,
              usage: traceUsage(result.usage),
            }),
          ),
        );
      } catch (error) {
        const code =
          error instanceof DomainError || error instanceof z.ZodError
            ? error instanceof z.ZodError
              ? "INVALID_OUTPUT"
              : error.code
            : "INVALID_OUTPUT";
        graphs.push(
          traceEntry(
            "coverage",
            bId,
            result.runId,
            group,
            graphRun("failed", {
              durationMs: result.durationMs,
              usage: traceUsage(result.usage),
              errorCode: code,
            }),
          ),
        );
        bFailed = true;
      }
    }
  }
  let classifications:
    ReturnType<typeof validateCoverage>["classifications"] | null = null;
  if (!bFailed) {
    try {
      // All groups merged with the code-classified structural lines, then
      // validated once against every changed passage.
      const validated = validateCoverage(
        { classifications: [...bClassifications, ...structural] },
        {
          passageIds: passages.map(({ id }) => id),
          proposalKeys: proposals.map(({ key }) => key),
          taskIds: tasks.map(({ id }) => id),
        },
      );
      classifications = validated.classifications;
    } catch (error) {
      const code = error instanceof DomainError ? error.code : "INVALID_OUTPUT";
      for (const entry of graphs.filter((graph) => graph.role === "coverage")) {
        entry.run.status = "failed";
        entry.run.errorCode = code;
      }
    }
  }
  return { classifications, trace: graphs, wallMs: Date.now() - started };
}

export async function callServGraphAnalysis(
  request: ReturnType<typeof servGraphAnalysisRequest>,
  context: AnalysisContext,
  signal?: AbortSignal,
  captureResponse?: (entry: RawGraphResponse) => Promise<void>,
  observeUsage?: (metadata: {
    usage: Record<string, number | undefined> | null;
    durationMs: number;
  }) => void,
): Promise<ServGraphResult> {
  const config = env();
  const started = Date.now();
  const graphs: TraceGraph[] = [];
  const bId = config.SERV_COVERAGE_GRAPH_ID;

  const failWith = (error: DomainError): never => {
    throw Object.assign(error, { graphTrace: { version: 1, graphs } });
  };

  const reconcileUsage = () =>
    sumUsage(
      graphs
        .filter((entry) => entry.role === "reconcile")
        .map((entry) => entry.run.usage),
    );

  let a: Awaited<ReturnType<typeof runReconcileGraph>>;
  try {
    a = await runReconcileGraph(context, { request, signal, captureResponse });
  } catch (error) {
    const trace = (error as { graphTrace?: { graphs: TraceGraph[] } })
      .graphTrace;
    graphs.push(...(trace?.graphs ?? []));
    observeUsage?.({
      usage: reconcileUsage(),
      durationMs: Date.now() - started,
    });
    return failWith(
      error instanceof DomainError
        ? error
        : new DomainError("PROVIDER_FAILED", "SERV graph analysis failed.", {
            cause: error,
          }),
    );
  }
  graphs.push(...a.trace);
  observeUsage?.({
    usage: reconcileUsage(),
    durationMs: Date.now() - started,
  });
  const resolved = a.resolved;

  // --- Graph B: coverage, fed by A's validated output, in parallel groups ---
  const bBudgetLeft = started + graphBudgetMs - Date.now();
  let coverage: ServGraphResult["coverage"] = null;
  const tasks = slimTasks(context);
  // The skip bookkeeping needs the same split the coverage run applies.
  const { model: modelPassages } = splitStructuralPassages(request.passages);
  const bGroups = chunkPassagesByHunk(modelPassages, coverageGroupSize);
  if (bGroups.length > 0 && bBudgetLeft < graphBTimeoutMs) {
    for (const [index, group] of bGroups.entries())
      graphs.push(
        traceEntry(
          "coverage",
          bId,
          null,
          { index, count: bGroups.length, passageCount: group.length },
          graphRun("skipped", { errorCode: "TIME_BUDGET" }),
        ),
      );
  } else {
    const proposals = resolved.items.map((item) => ({
      key: item.key,
      text: JSON.stringify(item),
    }));
    const b = await runCoverageGraph(
      request.passages,
      proposals,
      tasks.map((task) => ({ id: task.id, text: JSON.stringify(task) })),
      { signal, captureResponse },
    );
    graphs.push(...b.trace);
    if (b.classifications) {
      coverage = {
        passages: request.passages,
        classifications: b.classifications,
      };
    }
  }

  return {
    output: {
      items: resolved.items,
      questions: resolved.questions,
      preserved: resolved.preserved,
    },
    usage: sumUsage(graphs.map((entry) => entry.run.usage)) as Record<
      string,
      number | undefined
    > | null,
    durationMs: Date.now() - started,
    trace: { version: 1, graphs },
    coverage,
  };
}
