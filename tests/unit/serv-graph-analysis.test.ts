import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { graphTrace } from "@/domain/graph-trace";
import {
  changedPassages,
  chunkPassagesByHunk,
} from "@/domain/sources/coverage-passages";
import type { AnalysisContext } from "@/server/reconciliation";
import { graphRunConsoleUrl } from "@/server/ai/graph-layouts";
import {
  callServGraphAnalysis,
  runCoverageGraph,
  runReconcileGraph,
  servGraphAnalysisRequest,
  servGraphAvailable,
} from "@/server/ai/serv-graph-analysis";
import { prepareAnalysis } from "@/server/ai/provider";

const reconcileId = "gr_069340c11c09c8d5";
const coverageId = "gr_35684395572c8d04";
const reconcileConsoleId = "6b0fdfbfe160a7cb115e42ca";

const context = (changedRows = 1): AnalysisContext => {
  const sourceId = randomUUID();
  const lines = (word: string) =>
    Array.from({ length: changedRows }, (_, index) => `${word} ${index}.`).join(
      "\n",
    ) + "\nShared line.\n";
  const previous = {
    id: randomUUID(),
    sourceId,
    text: lines("Keep the old task"),
    number: 1,
    predecessorId: null,
  };
  const selected = {
    id: randomUUID(),
    sourceId,
    text: lines("Add the new review"),
    number: 2,
    predecessorId: previous.id,
  };
  return {
    source: selected,
    versions: [previous, selected],
    tasks: [
      {
        id: randomUUID(),
        workspaceId: randomUUID(),
        title: "Old task",
        status: "todo",
        assigneeId: null,
        dueDate: null,
        revision: 1,
        restrictedTo: null,
        archived: false,
        lineage: {},
      },
    ],
    members: [{ id: randomUUID(), name: "Synthetic Member" }],
    memberIds: [],
    restrictedTo: null,
  };
};

const flatItem = (
  kind: "create" | "update" | "decision",
  sourceVersionId: string,
  quote: string,
  extra: object = {},
) => ({
  key: `key-${kind}`,
  kind,
  reason: "The changed passage needs this.",
  impact: "",
  citations: [{ sourceVersionId, passageId: null, quote }],
  title: kind === "create" ? "Review the new requirement" : null,
  fields:
    kind === "create"
      ? { status: "todo", assigneeId: null, dueDate: null }
      : null,
  taskId: kind === "update" ? randomUUID() : null,
  expectedRevision: kind === "update" ? 1 : null,
  field: kind === "update" ? "status" : null,
  value: kind === "update" ? "done" : null,
  statement: kind === "decision" ? "The new policy applies." : null,
  needsReview: kind === "decision" ? false : null,
  ...extra,
});

const graphOutput = (ctx: AnalysisContext, extra: object = {}) => ({
  items: [flatItem("create", ctx.source.id, "Add the new review 0.")],
  questions: ["Who owns the review?"],
  preserved: ["Old task"],
  passages: [],
  ...extra,
});

const apiResponse = (output: unknown, runId = randomUUID()) =>
  new Response(
    JSON.stringify({
      id: `resp_${runId}`,
      object: "response",
      created_at: 0,
      status: "completed",
      output: [],
      output_text: JSON.stringify(output),
      usage: {
        input_tokens: 20,
        output_tokens: 10,
        total_tokens: 30,
        input_tokens_details: { cached_tokens: 0 },
        output_tokens_details: { reasoning_tokens: 2 },
      },
    }),
    {
      status: 200,
      headers: {
        "content-type": "application/json",
        "x-openserv-request-id": runId,
      },
    },
  );

// Answers Graph A from a static fixture and Graph B from the passages in its
// own request, so classifications always cover the diff exactly.
const graphFetch = (aOutput: unknown) =>
  vi.fn((url: RequestInfo | URL, init?: RequestInit) => {
    expect(String(url)).toBe("https://inference-api.openserv.ai/v1/responses");
    const sent = JSON.parse(String(init?.body));
    const input = JSON.parse(sent.instructions);
    if (sent.model === reconcileId)
      return Promise.resolve(apiResponse(aOutput));
    expect(sent.model).toBe(coverageId);
    return Promise.resolve(
      apiResponse({
        classifications: input.passages.map(
          (passage: { id: string }, index: number) => ({
            passageId: passage.id,
            status: index === 0 ? "covered" : "no_task_change",
            reason: "Recorded by the mock.",
            proposalKeys:
              index === 0
                ? input.proposals.map((p: { key: string }) => p.key)
                : [],
            taskIds: [],
          }),
        ),
      }),
    );
  });

beforeEach(() => {
  vi.stubEnv("DATABASE_URL", "postgresql://local@localhost/mosaic_test");
  vi.stubEnv("AI_ENABLED", "true");
  vi.stubEnv("AI_PROVIDER", "serv-graph");
  vi.stubEnv("SERV_API_KEY", "mock-serv-key-never-sent");
  vi.stubEnv("SERV_RECONCILE_GRAPH_ID", reconcileId);
  vi.stubEnv("SERV_COVERAGE_GRAPH_ID", coverageId);
  vi.stubEnv("AI_DAILY_BUDGET_USD", "1");
  vi.stubEnv("AI_DAILY_CALL_LIMIT", "10");
  vi.stubEnv("AI_INPUT_USD_PER_MILLION", "1");
  vi.stubEnv("AI_OUTPUT_USD_PER_MILLION", "6");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("SERV graph availability and request", () => {
  it("needs the SERV conditions plus both graph ids", () => {
    vi.stubEnv("SERV_RECONCILE_GRAPH_ID", "");
    expect(servGraphAvailable()).toBe(false);
    vi.stubEnv("SERV_RECONCILE_GRAPH_ID", reconcileId);
    vi.stubEnv("SERV_COVERAGE_GRAPH_ID", "");
    expect(servGraphAvailable()).toBe(false);
    vi.stubEnv("SERV_COVERAGE_GRAPH_ID", coverageId);
    expect(servGraphAvailable()).toBe(true);
    vi.stubEnv("SERV_API_KEY", " ");
    expect(servGraphAvailable()).toBe(false);
  });

  it("builds the reconcile input and reserves for every group run", () => {
    const ctx = context(5); // 10 changed passages → 2 reconcile + 1 coverage groups
    const request = servGraphAnalysisRequest(ctx);
    expect(request.input.selectedSource).toEqual({
      id: ctx.source.id,
      text: ctx.source.text,
    });
    expect(request.passages).toHaveLength(10);
    expect(request.passages[0]).toMatchObject({
      id: expect.stringMatching(/^previous:\d+$/),
      side: "previous",
      text: "Keep the old task 0.\n",
    });
    expect(request.input.tasks).toEqual([
      {
        id: ctx.tasks[0].id,
        title: "Old task",
        status: "todo",
        assigneeId: null,
        dueDate: null,
        revision: 1,
      },
    ]);
    expect(request.input.members).toEqual(ctx.members);
    // 3 group runs each resend the full context; more groups reserve more.
    const small = servGraphAnalysisRequest(context(1));
    expect(request.reservedUsd).toBeGreaterThan(small.reservedUsd);
  });

  it("refuses a revision with no predecessor instead of falling back", () => {
    const ctx = context();
    ctx.source = { ...ctx.source, predecessorId: null };
    ctx.versions = [ctx.source];
    const error = (() => {
      try {
        servGraphAnalysisRequest(ctx);
      } catch (cause) {
        return cause;
      }
    })();
    expect(error).toMatchObject({
      code: "INVALID_INPUT",
      message: expect.stringContaining("predecessor"),
    });
  });

  it("selects the serv-graph provider and reports the reconcile graph as the model", () => {
    const request = prepareAnalysis(context());
    expect(request.provider).toBe("serv-graph");
    expect(request.model).toBe(reconcileId);
  });
});

describe("passage group chunking", () => {
  it("bounds reconcile groups at 8 and coverage groups at 20", () => {
    const seq = (n: number) =>
      Array.from({ length: n }, (_, hunk) => ({ hunk }));
    for (const [n, aGroups] of [
      [0, 0],
      [1, 1],
      [8, 1],
      [9, 2],
      [17, 3],
    ] as const)
      expect(chunkPassagesByHunk(seq(n), 8)).toHaveLength(aGroups);
    for (const [n, bGroups] of [
      [20, 1],
      [21, 2],
    ] as const)
      expect(chunkPassagesByHunk(seq(n), 20)).toHaveLength(bGroups);
    const groups = chunkPassagesByHunk(seq(17), 8);
    expect(groups.map((group) => group.length)).toEqual([8, 8, 1]);
  });

  it("splits a hunk wider than a group into consecutive chunks", () => {
    const groups = chunkPassagesByHunk(
      Array.from({ length: 12 }, () => ({ hunk: 0 })),
      8,
    );
    expect(groups.map((group) => group.length)).toEqual([8, 4]);
  });

  it("keeps a modified line's removed and added halves in one group", () => {
    // The case-10 shape: 12 modified lines → 12 hunks of two passages each.
    const lines = (word: string) =>
      Array.from({ length: 25 }, (_, index) =>
        index % 2 === 0 ? `${word} ${index}` : `Shared ${index}`,
      ).join("\n") + "\n";
    const { passages } = changedPassages(lines("Old"), lines("New"));
    expect(passages).toHaveLength(26); // 13 modified lines → 13 hunks
    const groups = chunkPassagesByHunk(passages, 8);
    expect(groups.map((group) => group.length)).toEqual([8, 8, 8, 2]);
    for (const group of groups) {
      const hunks = new Set(group.map((passage) => passage.hunk));
      for (const hunk of hunks) {
        const pair = group.filter((passage) => passage.hunk === hunk);
        expect(pair.map(({ side }) => side)).toEqual(["previous", "selected"]);
      }
    }
  });
});

describe("console run deep links", () => {
  it("links graph and run ids through the console when both are known", () => {
    const runId = "d0ae0d3f-0709-4ef4-a772-bd7323566a00";
    expect(graphRunConsoleUrl(reconcileId, runId)).toBe(
      `https://console.openserv.ai/graphs?graph=${reconcileConsoleId}&run=${runId}`,
    );
  });
  it("falls back to the graphs list for unknown ids or missing runs", () => {
    expect(graphRunConsoleUrl(reconcileId, null)).toBe(
      "https://console.openserv.ai/graphs",
    );
    expect(graphRunConsoleUrl("gr_0000000000000000", randomUUID())).toBe(
      "https://console.openserv.ai/graphs",
    );
  });
});

describe("SERV graph orchestration with mocked HTTP only", () => {
  it("maps flattened graph items to the transport shape and validates them as before", async () => {
    const ctx = context();
    const runA = randomUUID();
    const runB = randomUUID();
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(apiResponse(graphOutput(ctx), runA))
      .mockImplementationOnce((url, init?: RequestInit) => {
        const input = JSON.parse(JSON.parse(String(init?.body)).instructions);
        return Promise.resolve(
          apiResponse(
            {
              classifications: input.passages.map(
                (passage: { id: string }, index: number) => ({
                  passageId: passage.id,
                  status: index === 0 ? "covered" : "no_task_change",
                  reason: "Recorded by the mock.",
                  proposalKeys: index === 0 ? ["g0-key-create"] : [],
                  taskIds: [],
                }),
              ),
            },
            runB,
          ),
        );
      });
    vi.stubGlobal("fetch", fetch);
    const result = await callServGraphAnalysis(
      servGraphAnalysisRequest(ctx),
      ctx,
    );
    const output = result.output as {
      items: Record<string, unknown>[];
      questions: string[];
      preserved: string[];
    };
    expect(output.items).toHaveLength(1);
    const create = output.items[0];
    expect(create).toMatchObject({
      key: "g0-key-create",
      kind: "create",
      title: "Review the new requirement",
      fields: { status: "todo", assigneeId: null, dueDate: null },
    });
    // Kind-specific fields the flattened shape nulls out are dropped, not passed on.
    for (const key of [
      "taskId",
      "expectedRevision",
      "field",
      "value",
      "statement",
      "needsReview",
      "editedBy",
    ])
      expect(create).not.toHaveProperty(key);
    const citation = (create.citations as Record<string, unknown>[])[0];
    expect(citation).toMatchObject({
      sourceVersionId: ctx.source.id,
      start: 0,
      end: "Add the new review 0.".length,
      quote: "Add the new review 0.",
    });
    // The graph's changed-passage citation id never reaches the transport shape.
    expect(citation).not.toHaveProperty("passageId");
    expect(output.questions).toEqual(["Who owns the review?"]);
    expect(result.coverage?.classifications).toHaveLength(2);

    // The stored trace carries the static layout plus one entry per group run.
    expect(graphTrace.parse(result.trace)).toEqual(result.trace);
    const [a, b] = result.trace.graphs;
    expect(a.role).toBe("reconcile");
    expect(a.graphId).toBe(reconcileId);
    expect(a.runId).toBe(runA);
    expect(a.group).toEqual({ index: 0, count: 1, passageCount: 2 });
    expect(a.consoleUrl).toBe(
      `https://console.openserv.ai/graphs?graph=${reconcileConsoleId}&run=${runA}`,
    );
    expect(a.layout?.source).toBe("stored-layout");
    expect(a.layout?.recordedAt).toBe("2026-12-04");
    expect(a.layout?.steps).toHaveLength(8);
    expect(a.layout?.steps.map((step) => step.label)).toContain(
      "Classify passage",
    );
    expect(a.run.status).toBe("completed");
    expect(a.run.usage).toEqual({
      inputTokens: 20,
      outputTokens: 10,
      totalTokens: 30,
      reasoningTokens: 2,
      cachedTokens: 0,
    });
    expect(b.role).toBe("coverage");
    expect(b.graphId).toBe(coverageId);
    expect(b.runId).toBe(runB);
    expect(b.group).toEqual({ index: 0, count: 1, passageCount: 2 });
    expect(b.run.status).toBe("completed");
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("runs reconcile groups in parallel, re-keys items and merges output", async () => {
    const ctx = context(5); // 10 passages → reconcile groups of 8 + 2
    const aOutput = (index: number) => ({
      items: [
        flatItem("decision", ctx.source.id, "Shared line.", {
          key: `d-${index}`,
        }),
      ],
      questions: index === 0 ? ["Same question?"] : ["Same question?"],
      preserved: ["Old task"],
      passages: [],
    });
    const calls: { model: string; input: Record<string, unknown> }[] = [];
    const fetch = vi.fn((url, init?: RequestInit) => {
      const sent = JSON.parse(String(init?.body));
      const input = JSON.parse(sent.instructions);
      calls.push({ model: sent.model, input });
      if (sent.model === reconcileId) {
        const index = input.changedPassages.length === 8 ? 0 : 1;
        return Promise.resolve(apiResponse(aOutput(index)));
      }
      return Promise.resolve(
        apiResponse({
          classifications: input.passages.map((passage: { id: string }) => ({
            passageId: passage.id,
            status: "no_task_change",
            reason: "Recorded by the mock.",
            proposalKeys: [],
            taskIds: [],
          })),
        }),
      );
    });
    vi.stubGlobal("fetch", fetch);
    const result = await callServGraphAnalysis(
      servGraphAnalysisRequest(ctx),
      ctx,
    );
    const aCalls = calls.filter((call) => call.model === reconcileId);
    expect(aCalls).toHaveLength(2);
    expect(
      aCalls.map((call) => (call.input.changedPassages as unknown[]).length),
    ).toEqual([8, 2]);
    // Every group re-sends the full source, tasks and members.
    for (const call of aCalls) {
      expect(call.input.selectedSource).toEqual({
        id: ctx.source.id,
        text: ctx.source.text,
      });
      expect(call.input.tasks).toHaveLength(1);
      expect(call.input.members).toHaveLength(1);
    }
    const output = result.output as {
      items: { key: string }[];
      questions: string[];
    };
    expect(output.items.map((item) => item.key).sort()).toEqual([
      "g0-d-0",
      "g1-d-1",
    ]);
    // Exact duplicate questions collapse to one.
    expect(output.questions).toEqual(["Same question?"]);
    const reconcile = result.trace.graphs.filter(
      (entry) => entry.role === "reconcile",
    );
    expect(reconcile.map((entry) => entry.group.index)).toEqual([0, 1]);
    expect(reconcile[0].group).toMatchObject({ count: 2, passageCount: 8 });
    expect(reconcile[1].group).toMatchObject({ count: 2, passageCount: 2 });
    const coverage = result.trace.graphs.filter(
      (entry) => entry.role === "coverage",
    );
    expect(coverage).toHaveLength(1);
    expect(result.coverage?.classifications).toHaveLength(10);
    expect(graphTrace.parse(result.trace)).toEqual(result.trace);
  });

  it("drops items when two groups change the same task differently and asks which applies", async () => {
    const ctx = context(5);
    const taskId = ctx.tasks[0].id;
    const update = (groupKey: string, value: string) => ({
      ...flatItem("update", ctx.source.id, "Shared line.", {
        key: groupKey,
      }),
      taskId,
      value,
    });
    const fetch = vi.fn((url, init?: RequestInit) => {
      const sent = JSON.parse(String(init?.body));
      const input = JSON.parse(sent.instructions);
      if (sent.model === reconcileId) {
        const index = input.changedPassages.length === 8 ? 0 : 1;
        return Promise.resolve(
          apiResponse({
            items: [update(`u-${index}`, index === 0 ? "done" : "todo")],
            questions: [],
            preserved: ["Old task"],
            passages: [],
          }),
        );
      }
      return Promise.resolve(
        apiResponse({
          classifications: input.passages.map((passage: { id: string }) => ({
            passageId: passage.id,
            status: "uncovered",
            reason: "Recorded by the mock.",
            proposalKeys: [],
            taskIds: [],
          })),
        }),
      );
    });
    vi.stubGlobal("fetch", fetch);
    const result = await callServGraphAnalysis(
      servGraphAnalysisRequest(ctx),
      ctx,
    );
    const output = result.output as {
      items: unknown[];
      questions: string[];
      preserved: string[];
    };
    expect(output.items).toHaveLength(0);
    expect(output.questions).toEqual([
      "Several passages propose changes to “Old task”. Which change should apply?",
    ]);
    // The task is touched by dropped items only, so it stays preserved.
    expect(output.preserved).toEqual(["Old task"]);
  });

  it("dedupes cross-group updates with identical values, keeping the citing group", async () => {
    const ctx = context(5);
    const taskId = ctx.tasks[0].id;
    const update = (groupKey: string) => ({
      ...flatItem("update", ctx.source.id, "Shared line.", {
        key: groupKey,
      }),
      taskId,
      value: "done",
      citations: [
        {
          sourceVersionId: ctx.source.id,
          passageId: "selected:88",
          quote: "Add the new review 4.",
        },
      ],
    });
    const fetch = vi.fn((url, init?: RequestInit) => {
      const sent = JSON.parse(String(init?.body));
      const input = JSON.parse(sent.instructions);
      if (sent.model === reconcileId) {
        const index = input.changedPassages.length === 8 ? 0 : 1;
        return Promise.resolve(
          apiResponse({
            items: [update(`u-${index}`)],
            questions: [],
            preserved: [],
            passages: [],
          }),
        );
      }
      return Promise.resolve(apiResponse({ classifications: [] }));
    });
    vi.stubGlobal("fetch", fetch);
    const result = await callServGraphAnalysis(
      servGraphAnalysisRequest(ctx),
      ctx,
    );
    const output = result.output as {
      items: { key: string }[];
      questions: string[];
    };
    // Both copies cite a group-1 passage, so the owning group's copy wins
    // over the lowest-index group's.
    expect(output.items.map(({ key }) => key)).toEqual(["g1-u-1"]);
    expect(output.questions).toEqual([]);
  });

  it("keeps cross-group updates to different fields of the same task", async () => {
    const ctx = context(5);
    const taskId = ctx.tasks[0].id;
    const update = (groupKey: string, field: string, value: string) => ({
      ...flatItem("update", ctx.source.id, "Shared line.", {
        key: groupKey,
      }),
      taskId,
      field,
      value,
    });
    const fetch = vi.fn((url, init?: RequestInit) => {
      const sent = JSON.parse(String(init?.body));
      const input = JSON.parse(sent.instructions);
      if (sent.model === reconcileId) {
        const index = input.changedPassages.length === 8 ? 0 : 1;
        return Promise.resolve(
          apiResponse({
            items: [
              update(
                `u-${index}`,
                index === 0 ? "status" : "dueDate",
                index === 0 ? "done" : "2027-01-29",
              ),
            ],
            questions: [],
            preserved: [],
            passages: [],
          }),
        );
      }
      return Promise.resolve(apiResponse({ classifications: [] }));
    });
    vi.stubGlobal("fetch", fetch);
    const result = await callServGraphAnalysis(
      servGraphAnalysisRequest(ctx),
      ctx,
    );
    const output = result.output as {
      items: { key: string }[];
      questions: string[];
    };
    expect(output.items.map(({ key }) => key).sort()).toEqual([
      "g0-u-0",
      "g1-u-1",
    ]);
    expect(output.questions).toEqual([]);
  });

  it("keeps a task out of preserved when only one group lists it or an item touches it", async () => {
    const ctx = context(5);
    const taskId = ctx.tasks[0].id;
    const fetch = vi.fn((url, init?: RequestInit) => {
      const sent = JSON.parse(String(init?.body));
      const input = JSON.parse(sent.instructions);
      if (sent.model === reconcileId) {
        const index = input.changedPassages.length === 8 ? 0 : 1;
        return Promise.resolve(
          apiResponse({
            items:
              index === 0
                ? [
                    {
                      ...flatItem("update", ctx.source.id, "Shared line.", {
                        key: "u-0",
                      }),
                      taskId,
                    },
                  ]
                : [],
            questions: [],
            preserved: index === 0 ? ["Old task"] : ["Old task"],
            passages: [],
          }),
        );
      }
      return Promise.resolve(
        apiResponse({
          classifications: input.passages.map((passage: { id: string }) => ({
            passageId: passage.id,
            status: "uncovered",
            reason: "Recorded by the mock.",
            proposalKeys: [],
            taskIds: [],
          })),
        }),
      );
    });
    vi.stubGlobal("fetch", fetch);
    const result = await callServGraphAnalysis(
      servGraphAnalysisRequest(ctx),
      ctx,
    );
    const output = result.output as { preserved: string[] };
    // Group 1 preserved the task but group 0's surviving update touches it.
    expect(output.preserved).toEqual([]);
  });

  // Graph A mocks keyed by which group each call carries, so outputs can
  // differ per passage group.
  const groupedFetch = (
    passages: { id: string }[],
    perGroup: (
      index: number,
      input: { changedPassages: { id: string }[] },
    ) => unknown,
  ) =>
    vi.fn((url, init?: RequestInit) => {
      const sent = JSON.parse(String(init?.body));
      const input = JSON.parse(sent.instructions);
      if (sent.model === reconcileId) {
        const first = passages.findIndex(
          (passage) => passage.id === input.changedPassages[0].id,
        );
        return Promise.resolve(
          apiResponse(perGroup(Math.floor(first / 8), input)),
        );
      }
      return Promise.resolve(
        apiResponse({
          classifications: input.passages.map((passage: { id: string }) => ({
            passageId: passage.id,
            status: "no_task_change",
            reason: "Recorded by the mock.",
            proposalKeys: [],
            taskIds: [],
          })),
        }),
      );
    });

  it("dedupes creates whose titles share a token set across groups", async () => {
    // The drill's real case: "Restore reporting server snapshot from 18 July"
    // vs "Restore reporting server from 18 July snapshot" — the same task.
    const ctx = context(5); // 10 passages → reconcile groups 8 + 2
    const request = servGraphAnalysisRequest(ctx);
    const shared = request.passages[9]; // the last passage, owned by group 1
    const create = (key: string, title: string, citation: object) =>
      flatItem("create", ctx.source.id, "Shared line.", {
        key,
        title,
        citations: [
          {
            sourceVersionId: ctx.source.id,
            quote: "Shared line.",
            ...citation,
          },
        ],
      });
    const fetch = groupedFetch(request.passages, (index) => ({
      items: [
        index === 0
          ? // Group 0 cites it by quote; the passage is not in its list.
            create(
              "server_snapshot",
              "Restore reporting server snapshot from 18 July",
              { passageId: null, quote: shared.text.trim() },
            )
          : // The owning group cites it by passage id.
            create(
              "restore-reporting-snapshot",
              "Restore reporting server from 18 July snapshot",
              { passageId: shared.id },
            ),
      ],
      questions: [],
      preserved: ["Old task"],
      passages: [],
    }));
    vi.stubGlobal("fetch", fetch);
    const result = await callServGraphAnalysis(request, ctx);
    const output = result.output as {
      items: { key: string }[];
      questions: string[];
    };
    expect(output.items.map((item) => item.key)).toEqual([
      "g1-restore-reporting-snapshot",
    ]);
    expect(output.questions).toEqual([]);
  });

  it("drops cross-group creates with different titles and asks which to add", async () => {
    const ctx = context(5);
    const request = servGraphAnalysisRequest(ctx);
    const shared = request.passages[9];
    const fetch = groupedFetch(request.passages, (index) => ({
      items: [
        flatItem("create", ctx.source.id, "Shared line.", {
          key: `variant-${index}`,
          title:
            index === 0
              ? "Rebuild the reporting server"
              : "Restore the reporting server snapshot",
          citations: [
            {
              sourceVersionId: ctx.source.id,
              passageId: shared.id,
              quote: "Shared line.",
            },
          ],
        }),
      ],
      questions: [],
      preserved: ["Old task"],
      passages: [],
    }));
    vi.stubGlobal("fetch", fetch);
    const result = await callServGraphAnalysis(request, ctx);
    const output = result.output as {
      items: { key: string }[];
      questions: string[];
    };
    expect(output.items).toEqual([]);
    expect(output.questions).toEqual([
      `These passages led to different new tasks: “Rebuild the reporting server”, “Restore the reporting server snapshot”. Which should be added — one, several, or none? Passage: “${shared.text.trim()}”`,
    ]);
  });

  it("resolves same-task and different-task creates across three groups", async () => {
    const ctx = context(9); // 18 passages → reconcile groups 8 + 8 + 2
    const request = servGraphAnalysisRequest(ctx);
    const shared = request.passages[17]; // owned by group 2
    const citing = (key: string, title: string, passageId: string) =>
      flatItem("create", ctx.source.id, "Shared line.", {
        key,
        title,
        citations: [
          {
            sourceVersionId: ctx.source.id,
            passageId,
            quote: "Shared line.",
          },
        ],
      });
    const fetch = groupedFetch(request.passages, (index) => ({
      items:
        index === 0
          ? [
              citing(
                "dupe-0",
                "Restore reporting server snapshot from 18 July",
                shared.id,
              ),
            ]
          : index === 1
            ? [
                citing(
                  "dupe-1",
                  "Restore reporting server from 18 July snapshot",
                  shared.id,
                ),
                citing(
                  "solo-1",
                  "Confirm the Falcon cloud tenant",
                  request.passages[10].id,
                ),
              ]
            : [
                citing(
                  "conflict-2",
                  "Rebuild the reporting server from scratch",
                  shared.id,
                ),
              ],
      questions: [],
      preserved: ["Old task"],
      passages: [],
    }));
    vi.stubGlobal("fetch", fetch);
    const result = await callServGraphAnalysis(request, ctx);
    const output = result.output as {
      items: { key: string }[];
      questions: string[];
    };
    // g0 and g1 name the same task but g2's differs, so the token sets are
    // not all equal: every cross-group create for the passage drops.
    expect(output.items.map((item) => item.key)).toEqual(["g1-solo-1"]);
    expect(output.questions).toEqual([
      `These passages led to different new tasks: “Restore reporting server snapshot from 18 July”, “Restore reporting server from 18 July snapshot”, “Rebuild the reporting server from scratch”. Which should be added — one, several, or none? Passage: “${shared.text.trim()}”`,
    ]);
  });

  it("keeps the lowest-index group's create when the owning group proposed none", async () => {
    const ctx = context(9); // 18 passages → reconcile groups 8 + 8 + 2
    const request = servGraphAnalysisRequest(ctx);
    const shared = request.passages[17]; // owned by group 2
    const fetch = groupedFetch(request.passages, (index) => ({
      items:
        index < 2
          ? [
              flatItem("create", ctx.source.id, "Shared line.", {
                key: `dupe-${index}`,
                citations: [
                  {
                    sourceVersionId: ctx.source.id,
                    passageId: shared.id,
                    quote: "Shared line.",
                  },
                ],
              }),
            ]
          : [],
      questions: [],
      preserved: ["Old task"],
      passages: [],
    }));
    vi.stubGlobal("fetch", fetch);
    const result = await callServGraphAnalysis(request, ctx);
    const output = result.output as { items: { key: string }[] };
    expect(output.items.map((item) => item.key)).toEqual(["g0-dupe-0"]);
  });

  it("never dedupes creates inside one group", async () => {
    const ctx = context(1); // 2 passages → one reconcile group
    const request = servGraphAnalysisRequest(ctx);
    const shared = request.passages[0];
    const fetch = groupedFetch(request.passages, () => ({
      items: ["first", "second"].map((key) =>
        flatItem("create", ctx.source.id, "Shared line.", {
          key,
          citations: [
            {
              sourceVersionId: ctx.source.id,
              passageId: shared.id,
              quote: "Shared line.",
            },
          ],
        }),
      ),
      questions: [],
      preserved: ["Old task"],
      passages: [],
    }));
    vi.stubGlobal("fetch", fetch);
    const result = await callServGraphAnalysis(request, ctx);
    const output = result.output as { items: { key: string }[] };
    expect(output.items.map((item) => item.key).sort()).toEqual([
      "g0-first",
      "g0-second",
    ]);
  });

  it("records every group's trace when one reconcile group fails", async () => {
    const ctx = context(5);
    const fetch = vi.fn((url, init?: RequestInit) => {
      const sent = JSON.parse(String(init?.body));
      const input = JSON.parse(sent.instructions);
      if (input.changedPassages.length === 8)
        return Promise.resolve(
          Response.json(
            {
              error: { message: "Graph run failed.", type: "server_error" },
            },
            { status: 502 },
          ),
        );
      return Promise.resolve(
        apiResponse({
          items: [
            flatItem("decision", ctx.source.id, "Shared line.", {
              key: "d-1",
            }),
          ],
          questions: [],
          preserved: ["Old task"],
          passages: [],
        }),
      );
    });
    vi.stubGlobal("fetch", fetch);
    const error = await callServGraphAnalysis(
      servGraphAnalysisRequest(ctx),
      ctx,
    ).catch((cause: unknown) => cause);
    expect(error).toMatchObject({ code: "PROVIDER_FAILED" });
    const trace = (error as { graphTrace: { graphs: unknown[] } }).graphTrace;
    expect(graphTrace.parse(trace)).toEqual(trace);
    const graphs = trace.graphs as {
      role: string;
      group: { index: number };
      run: { status: string; errorCode: string | null };
    }[];
    expect(graphs).toHaveLength(2);
    expect(graphs.find((g) => g.group.index === 0)?.run).toMatchObject({
      status: "failed",
      errorCode: "PROVIDER_FAILED",
    });
    // The parallel group still completed and is recorded.
    expect(graphs.find((g) => g.group.index === 1)?.run.status).toBe(
      "completed",
    );
    // No coverage calls were made once the reconcile step failed.
    expect(graphs.every((graph) => graph.role === "reconcile")).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("rejects a forged editedBy attribution in graph output", async () => {
    const ctx = context();
    vi.stubGlobal(
      "fetch",
      graphFetch({
        items: [
          {
            ...flatItem("create", ctx.source.id, "Add the new review 0."),
            editedBy: "forged-attribution",
          },
        ],
        questions: [],
        preserved: [],
        passages: [],
      }),
    );
    const error = await callServGraphAnalysis(
      servGraphAnalysisRequest(ctx),
      ctx,
    ).catch((cause: unknown) => cause);
    expect(error).toMatchObject({ code: "INVALID_OUTPUT" });
    expect(
      (error as { graphTrace: { graphs: { run: { status: string } }[] } })
        .graphTrace.graphs[0].run.status,
    ).toBe("failed");
  });

  it("asks which task should change when an affects_task passage is unbacked", async () => {
    const ctx = context();
    vi.stubGlobal(
      "fetch",
      graphFetch({
        items: [flatItem("decision", ctx.source.id, "Add the new review 0.")],
        questions: [],
        preserved: [],
        passages: [{ passageId: "selected:0", label: "affects_task" }],
      }),
    );
    const result = await callServGraphAnalysis(
      servGraphAnalysisRequest(ctx),
      ctx,
    );
    const output = result.output as { questions: string[] };
    expect(output.questions).toContainEqual(
      expect.stringContaining("no change was proposed"),
    );
    expect(output.questions).toContainEqual(
      expect.stringContaining("Add the new review 0."),
    );
  });

  it("keeps the proposal when the Coverage graph fails and marks it failed", async () => {
    const ctx = context();
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(apiResponse(graphOutput(ctx)))
      .mockResolvedValueOnce(
        Response.json(
          { error: { message: "Graph run failed.", type: "server_error" } },
          { status: 502 },
        ),
      );
    vi.stubGlobal("fetch", fetch);
    const result = await callServGraphAnalysis(
      servGraphAnalysisRequest(ctx),
      ctx,
    );
    const [a, b] = result.trace.graphs;
    expect(a.run.status).toBe("completed");
    expect(b).toMatchObject({
      role: "coverage",
      runId: null,
      group: { index: 0, count: 1, passageCount: 2 },
      run: {
        status: "failed",
        errorCode: "PROVIDER_FAILED",
        usage: null,
      },
    });
    expect(result.coverage).toBeNull();
    expect(graphTrace.parse(result.trace)).toEqual(result.trace);
  });

  it("skips the Coverage graph when too little of the route budget is left", async () => {
    const ctx = context();
    vi.stubGlobal("fetch", graphFetch(graphOutput(ctx)));
    const now = vi.spyOn(Date, "now");
    now.mockReturnValueOnce(0).mockReturnValue(40_000);
    const result = await callServGraphAnalysis(
      servGraphAnalysisRequest(ctx),
      ctx,
    );
    const [a, b] = result.trace.graphs;
    expect(a.run.status).toBe("completed");
    expect(b).toMatchObject({
      role: "coverage",
      run: { status: "skipped", errorCode: "TIME_BUDGET" },
    });
    expect(result.coverage).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("records the reconcile failure in the trace when Graph A fails", async () => {
    const ctx = context();
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          Response.json(
            { error: { message: "Graph run failed.", type: "server_error" } },
            { status: 502 },
          ),
        ),
    );
    const error = await callServGraphAnalysis(
      servGraphAnalysisRequest(ctx),
      ctx,
    ).catch((cause: unknown) => cause);
    expect(error).toMatchObject({ code: "PROVIDER_FAILED" });
    const trace = (error as { graphTrace: unknown }).graphTrace;
    expect(graphTrace.parse(trace)).toEqual(trace);
    expect(
      (trace as { graphs: { role: string; run: { status: string } }[] }).graphs,
    ).toEqual([
      expect.objectContaining({
        role: "reconcile",
        runId: null,
        run: expect.objectContaining({
          status: "failed",
          errorCode: "PROVIDER_FAILED",
        }),
      }),
    ]);
  });
});

describe("raw response capture and harness entry points", () => {
  it("captures every group response with role, index and run id", async () => {
    const ctx = context(5); // 10 passages → 2 reconcile + 1 coverage groups
    vi.stubGlobal("fetch", graphFetch(graphOutput(ctx)));
    const captured: {
      role: string;
      groupIndex: number;
      runId: string | null;
      raw: string;
    }[] = [];
    await callServGraphAnalysis(
      servGraphAnalysisRequest(ctx),
      ctx,
      undefined,
      async (entry) => {
        captured.push(entry);
      },
    );
    expect(captured).toHaveLength(3);
    expect(captured.map(({ role }) => role)).toEqual([
      "reconcile",
      "reconcile",
      "coverage",
    ]);
    expect(captured.map(({ groupIndex }) => groupIndex)).toEqual([0, 1, 0]);
    for (const entry of captured) {
      expect(entry.runId).toMatch(/^[0-9a-f-]{36}$/);
      expect(JSON.parse(entry.raw).status).toBe("completed");
    }
  });

  it("runReconcileGraph returns the app's resolved output and trace", async () => {
    const ctx = context(5);
    vi.stubGlobal("fetch", graphFetch(graphOutput(ctx)));
    const result = await runReconcileGraph(ctx);
    expect(result.resolved.items).toHaveLength(1);
    expect(result.resolved.questions).toEqual(["Who owns the review?"]);
    expect(result.trace).toHaveLength(2);
    for (const entry of result.trace) {
      expect(entry.role).toBe("reconcile");
      expect(entry.run.status).toBe("completed");
    }
    expect(result.wallMs).toBeGreaterThanOrEqual(0);
  });

  it("runReconcileGraph fails the whole step when one group fails", async () => {
    const ctx = context(5);
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(() => {
        calls += 1;
        return Promise.resolve(
          calls === 1
            ? Response.json(
                {
                  error: { message: "Graph run failed.", type: "server_error" },
                },
                { status: 502 },
              )
            : apiResponse(graphOutput(ctx)),
        );
      }),
    );
    const error = await runReconcileGraph(ctx).catch((cause: unknown) => cause);
    expect(error).toMatchObject({ code: "PROVIDER_FAILED" });
    const trace = (
      error as { graphTrace: { graphs: { run: { status: string } }[] } }
    ).graphTrace;
    expect(trace.graphs).toHaveLength(2);
    expect(trace.graphs.map((graph) => graph.run.status)).toEqual([
      "failed",
      "completed",
    ]);
  });

  it("runCoverageGraph validates merged groups and survives group failure", async () => {
    const ctx = context(2);
    const passages = servGraphAnalysisRequest(ctx).passages;
    const proposals = [{ key: "p1", text: "{}" }];
    const tasks = [{ id: ctx.tasks[0].id, text: "{}" }];
    vi.stubGlobal("fetch", graphFetch({}));
    const result = await runCoverageGraph(passages, proposals, tasks);
    expect(result.classifications).toHaveLength(passages.length);
    expect(result.trace).toHaveLength(1);
    expect(result.trace[0].role).toBe("coverage");

    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          Response.json(
            { error: { message: "Graph run failed.", type: "server_error" } },
            { status: 502 },
          ),
        ),
      ),
    );
    const failed = await runCoverageGraph(passages, proposals, tasks);
    expect(failed.classifications).toBeNull();
    expect(failed.trace[0].run).toMatchObject({
      status: "failed",
      errorCode: "PROVIDER_FAILED",
    });
  });
});
