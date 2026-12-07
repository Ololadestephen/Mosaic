import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { randomUUID } from "node:crypto";
import { prepareDatabase, workspace } from "./helpers";
import { closeDatabase, db } from "@/server/db/client";
import { addRevision, createSource } from "@/server/sources";
import { analyzeSource } from "@/server/ai/analyze";
import { editProposal, getProposal } from "@/server/reconciliation";
import { createTask } from "@/server/tasks";

beforeAll(prepareDatabase);
afterAll(closeDatabase);
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const reconcileId = "gr_069340c11c09c8d5";
const coverageId = "gr_35684395572c8d04";

function enableServGraph(allowlist: string[] = []) {
  vi.stubEnv("AI_ENABLED", "true");
  vi.stubEnv("AI_PROVIDER", "serv-graph");
  vi.stubEnv("SERV_API_KEY", "mock-key-never-sent");
  vi.stubEnv("SERV_RECONCILE_GRAPH_ID", reconcileId);
  vi.stubEnv("SERV_COVERAGE_GRAPH_ID", coverageId);
  vi.stubEnv("AI_ALLOWED_ACCOUNT_IDS", allowlist.join(","));
  vi.stubEnv("AI_ACCOUNT_TOTAL_CALL_LIMIT", "5");
  vi.stubEnv("AI_DAILY_CALL_LIMIT", "10");
  vi.stubEnv("AI_DAILY_BUDGET_USD", "10");
  vi.stubEnv("AI_INPUT_USD_PER_MILLION", "1");
  vi.stubEnv("AI_OUTPUT_USD_PER_MILLION", "6");
}

async function sourcePair() {
  const owner = await workspace();
  const saved = await createSource(owner.actor, owner.workspaceId, {
    title: "Synthetic SERV graph test",
    text: "Keep the old task.\nShared line.\n",
  });
  const { versionId } = await addRevision(
    owner.actor,
    owner.workspaceId,
    saved.sourceId,
    {
      predecessorId: saved.versionId,
      text: "Add the new review.\nShared line.\n",
    },
  );
  return { ...owner, sourceId: saved.sourceId, versionId };
}

const updateItem = (versionId: string, taskId: string) => ({
  key: "upd-1",
  kind: "update",
  reason: "The new review makes the task done.",
  impact: "",
  citations: [
    {
      sourceVersionId: versionId,
      passageId: null,
      quote: "Add the new review.",
    },
  ],
  title: null,
  fields: null,
  taskId,
  expectedRevision: 1,
  field: "status",
  value: "done",
  statement: null,
  needsReview: null,
});

const graphOutput = (versionId: string, taskId: string) => ({
  items: [updateItem(versionId, taskId)],
  questions: ["Who reviews the change?"],
  preserved: [],
  passages: [{ passageId: "selected:0", label: "affects_task" }],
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

const coverageAnswer = (init?: RequestInit) => {
  const input = JSON.parse(JSON.parse(String(init?.body)).instructions);
  return apiResponse({
    classifications: input.passages.map(
      (passage: { id: string }, index: number) => ({
        passageId: passage.id,
        status: index === 0 ? "covered" : "no_task_change",
        reason: "Recorded by the mock.",
        proposalKeys: index === 0 ? ["g0-upd-1"] : [],
        taskIds: [],
      }),
    ),
  });
};

describe("SERV graph orchestration with real PostgreSQL and mocked HTTP", () => {
  it("persists the trace and stored coverage, exposing both on the proposal", async () => {
    enableServGraph();
    const owner = await sourcePair();
    const created = await createTask(
      owner.actor,
      owner.workspaceId,
      { title: "Old task", status: "todo", assigneeId: null, dueDate: null },
      randomUUID(),
    );
    const taskId = created.taskIds[0];
    const runA = randomUUID();
    const fetch = vi
      .fn()
      .mockImplementationOnce(() =>
        Promise.resolve(
          apiResponse(graphOutput(owner.versionId, taskId), runA),
        ),
      )
      .mockImplementation((url, init?: RequestInit) => {
        const sent = JSON.parse(String(init?.body));
        expect(sent.model).toBe(coverageId);
        return Promise.resolve(coverageAnswer(init));
      });
    vi.stubGlobal("fetch", fetch);

    const proposal = await analyzeSource(owner.actor, owner.workspaceId, {
      sourceVersionId: owner.versionId,
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    const [sentA] = fetch.mock.calls[0] as [string, RequestInit];
    expect(sentA).toBe("https://inference-api.openserv.ai/v1/responses");

    const [run] =
      await db()`SELECT status, provider, model, graph_trace, graph_coverage, graph_coverage_fingerprint FROM analysis_runs WHERE workspace_id = ${owner.workspaceId}`;
    expect(run.status).toBe("completed");
    expect(run.provider).toBe("serv-graph");
    expect(run.model).toBe(reconcileId);
    expect(run.graph_coverage).toHaveLength(2);
    expect(run.graph_coverage_fingerprint).toMatch(/^[0-9a-f]{64}$/);
    const storedTrace = run.graph_trace;
    expect(storedTrace.graphs).toHaveLength(2);
    expect(storedTrace.graphs[0]).toMatchObject({
      role: "reconcile",
      graphId: reconcileId,
      runId: runA,
      run: { status: "completed" },
    });
    expect(storedTrace.graphs[1]).toMatchObject({
      role: "coverage",
      graphId: coverageId,
      run: { status: "completed" },
    });

    const draft = await getProposal(
      owner.actor,
      owner.workspaceId,
      proposal.id,
    );
    expect(draft.analysis?.provider).toBe("serv-graph");
    expect(draft.analysis?.model).toBe(reconcileId);
    expect(draft.analysis?.graphTrace?.graphs.map((g) => g.role)).toEqual([
      "reconcile",
      "coverage",
    ]);
    expect(
      draft.analysis?.graphTrace?.graphs[0].layout?.steps.length,
    ).toBeGreaterThan(0);
    // Never expose the raw provider body.
    expect(draft.analysis).not.toHaveProperty("raw_provider_response");

    const coverage = draft.analysis?.graphCoverage;
    expect(coverage?.fingerprint).toBe(run.graph_coverage_fingerprint);
    expect(coverage?.entries).toHaveLength(2);
    const covered = coverage?.entries.find(
      (entry) => entry.status === "covered",
    );
    expect(covered?.passage.text).toContain("Keep the old task.");
    expect(covered?.proposalKeys).toEqual(["g0-upd-1"]);
    expect(covered?.versionId).toBeTruthy();
  });

  it("keeps the proposal when the Coverage graph fails and marks it failed", async () => {
    enableServGraph();
    const owner = await sourcePair();
    const created = await createTask(
      owner.actor,
      owner.workspaceId,
      { title: "Old task", status: "todo", assigneeId: null, dueDate: null },
      randomUUID(),
    );
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        apiResponse(graphOutput(owner.versionId, created.taskIds[0])),
      )
      .mockResolvedValueOnce(
        Response.json(
          { error: { message: "Graph run failed.", type: "server_error" } },
          { status: 502 },
        ),
      );
    vi.stubGlobal("fetch", fetch);
    const proposal = await analyzeSource(owner.actor, owner.workspaceId, {
      sourceVersionId: owner.versionId,
    });
    const [run] =
      await db()`SELECT status, graph_trace, graph_coverage FROM analysis_runs WHERE workspace_id = ${owner.workspaceId}`;
    expect(run.status).toBe("completed");
    expect(run.graph_coverage).toBeNull();
    expect(run.graph_trace.graphs[0].run.status).toBe("completed");
    expect(run.graph_trace.graphs[1]).toMatchObject({
      role: "coverage",
      runId: null,
      run: { status: "failed", errorCode: "PROVIDER_FAILED" },
    });
    const draft = await getProposal(
      owner.actor,
      owner.workspaceId,
      proposal.id,
    );
    expect(draft.items).toHaveLength(1);
    expect(draft.analysis?.graphCoverage).toBeNull();
    expect(draft.analysis?.graphTrace?.graphs[1].run.status).toBe("failed");
  });

  it("stores every group run's raw response and leaves raw_provider_response empty", async () => {
    enableServGraph();
    const owner = await workspace();
    // Nine scattered changed lines → 18 passages → 3 reconcile + 1 coverage groups.
    const lines = (word: string) =>
      Array.from({ length: 25 }, (_, index) =>
        index % 3 === 0 ? `${word} ${index}` : `Shared ${index}`,
      ).join("\n") + "\n";
    const saved = await createSource(owner.actor, owner.workspaceId, {
      title: "Synthetic SERV graph raw capture",
      text: lines("Old line"),
    });
    const { versionId } = await addRevision(
      owner.actor,
      owner.workspaceId,
      saved.sourceId,
      { predecessorId: saved.versionId, text: lines("New line") },
    );
    const fetch = vi.fn((url, init?: RequestInit) => {
      const sent = JSON.parse(String(init?.body));
      const input = JSON.parse(sent.instructions);
      if (sent.model === reconcileId)
        return Promise.resolve(
          apiResponse({
            items: [],
            questions: [],
            preserved: [],
            passages: input.changedPassages.map((passage: { id: string }) => ({
              passageId: passage.id,
              label: "no_change",
            })),
          }),
        );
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
    await analyzeSource(owner.actor, owner.workspaceId, {
      sourceVersionId: versionId,
    });
    expect(fetch).toHaveBeenCalledTimes(4);
    const [run] =
      await db()`SELECT status, raw_provider_response, graph_raw_responses FROM analysis_runs WHERE workspace_id = ${owner.workspaceId}`;
    expect(run.status).toBe("completed");
    expect(run.raw_provider_response).toBeNull();
    const raws = run.graph_raw_responses as {
      role: string;
      groupIndex: number;
      runId: string;
      raw: string;
    }[];
    expect(raws).toHaveLength(4);
    expect(raws.map((entry) => entry.role)).toEqual([
      "reconcile",
      "reconcile",
      "reconcile",
      "coverage",
    ]);
    expect(raws.map((entry) => entry.groupIndex)).toEqual([0, 1, 2, 0]);
    for (const entry of raws) {
      expect(entry.runId).toMatch(/^[0-9a-f-]{36}$/);
      expect(JSON.parse(entry.raw).status).toBe("completed");
    }
  });

  it("fails the run with Graph A's trace recorded when the reconcile graph fails", async () => {
    enableServGraph();
    const owner = await sourcePair();
    const fetch = vi
      .fn()
      .mockResolvedValue(
        Response.json(
          { error: { message: "Graph run failed.", type: "server_error" } },
          { status: 502 },
        ),
      );
    vi.stubGlobal("fetch", fetch);
    await expect(
      analyzeSource(owner.actor, owner.workspaceId, {
        sourceVersionId: owner.versionId,
      }),
    ).rejects.toMatchObject({ code: "PROVIDER_FAILED" });
    const [run] =
      await db()`SELECT status, error_code, graph_trace FROM analysis_runs WHERE workspace_id = ${owner.workspaceId}`;
    expect(run.status).toBe("failed");
    expect(run.error_code).toBe("PROVIDER_FAILED");
    expect(run.graph_trace.graphs).toEqual([
      expect.objectContaining({
        role: "reconcile",
        graphId: reconcileId,
        run: expect.objectContaining({
          status: "failed",
          errorCode: "PROVIDER_FAILED",
        }),
      }),
    ]);
  });

  it("hides stored coverage once the draft no longer matches its fingerprint", async () => {
    enableServGraph();
    const owner = await sourcePair();
    const created = await createTask(
      owner.actor,
      owner.workspaceId,
      { title: "Old task", status: "todo", assigneeId: null, dueDate: null },
      randomUUID(),
    );
    const fetch = vi
      .fn()
      .mockImplementationOnce(() =>
        Promise.resolve(
          apiResponse(graphOutput(owner.versionId, created.taskIds[0])),
        ),
      )
      .mockImplementation((url, init?: RequestInit) =>
        Promise.resolve(coverageAnswer(init)),
      );
    vi.stubGlobal("fetch", fetch);
    const proposal = await analyzeSource(owner.actor, owner.workspaceId, {
      sourceVersionId: owner.versionId,
    });
    const before = await getProposal(
      owner.actor,
      owner.workspaceId,
      proposal.id,
    );
    expect(before.analysis?.graphCoverage?.entries).toHaveLength(2);

    // A human edit bumps the draft revision and its items; the stored
    // classification no longer matches the current fingerprint.
    await editProposal(owner.actor, owner.workspaceId, proposal.id, {
      expectedRevision: 1,
      key: "g0-upd-1",
      value: "in_progress",
    });
    const after = await getProposal(
      owner.actor,
      owner.workspaceId,
      proposal.id,
    );
    expect(after.analysis?.graphTrace).not.toBeNull();
    expect(after.analysis?.graphCoverage).toBeNull();
  });

  it("dedupes cross-group creates and lets a create back an affects_task passage", async () => {
    enableServGraph();
    const owner = await workspace();
    const saved = await createSource(owner.actor, owner.workspaceId, {
      title: "Synthetic SERV graph dedupe test",
      text: "Old 0.\nOld 1.\nOld 2.\nOld 3.\nOld 4.\nShared line.\n",
    });
    const { versionId } = await addRevision(
      owner.actor,
      owner.workspaceId,
      saved.sourceId,
      {
        predecessorId: saved.versionId,
        text: "New 0.\nNew 1.\nNew 2.\nNew 3.\nNew 4.\nShared line.\n",
      },
    );
    // 10 changed passages → reconcile groups of 8 + 2; the last selected
    // passage ("New 4.") belongs to group 1 and both groups' creates cite it.
    const create = (index: number) => ({
      key: `restore-${index}`,
      kind: "create",
      reason: "The revised plan replaces the rebuild with a restore.",
      impact: "",
      citations: [
        { sourceVersionId: versionId, passageId: null, quote: "New 4." },
      ],
      title: "Restore reporting server snapshot from 18 July",
      fields: { status: "todo", assigneeId: null, dueDate: "2024-07-23" },
      taskId: null,
      expectedRevision: null,
      field: null,
      value: null,
      statement: null,
      needsReview: null,
    });
    const fetch = vi.fn((url, init?: RequestInit) => {
      const sent = JSON.parse(String(init?.body));
      const input = JSON.parse(sent.instructions);
      if (sent.model === reconcileId) {
        const index = input.changedPassages.length === 8 ? 0 : 1;
        return Promise.resolve(
          apiResponse({
            items: [create(index)],
            questions: [],
            preserved: ["Old task"],
            passages:
              index === 1
                ? [
                    {
                      passageId: input.changedPassages.at(-1).id,
                      label: "affects_task",
                    },
                  ]
                : [],
          }),
        );
      }
      return Promise.resolve(coverageAnswer(init));
    });
    vi.stubGlobal("fetch", fetch);

    const proposal = await analyzeSource(owner.actor, owner.workspaceId, {
      sourceVersionId: versionId,
    });
    const draft = await getProposal(
      owner.actor,
      owner.workspaceId,
      proposal.id,
    );
    // Only the owning group's create survives the dedupe…
    expect(draft.items.map((item) => item.key)).toEqual(["g1-restore-1"]);
    // …and it backs the affects_task passage, so rule B adds no question.
    expect(draft.questions).toEqual([]);
  });

  it("orders the merged questions rule-first with archive prompts grouped", async () => {
    enableServGraph();
    const owner = await sourcePair();
    await createTask(
      owner.actor,
      owner.workspaceId,
      { title: "Old task", status: "todo", assigneeId: null, dueDate: null },
      randomUUID(),
    );
    const fetch = vi
      .fn()
      .mockImplementationOnce(() =>
        Promise.resolve(
          apiResponse({
            items: [],
            questions: [
              "Who reviews the change?",
              `Should the task “Old task” be archived?`,
            ],
            preserved: ["Old task"],
            passages: [{ passageId: "selected:0", label: "affects_task" }],
          }),
        ),
      )
      .mockImplementation((url, init?: RequestInit) =>
        Promise.resolve(coverageAnswer(init)),
      );
    vi.stubGlobal("fetch", fetch);
    const proposal = await analyzeSource(owner.actor, owner.workspaceId, {
      sourceVersionId: owner.versionId,
    });
    const draft = await getProposal(
      owner.actor,
      owner.workspaceId,
      proposal.id,
    );
    // Rule B's unbacked-passage question leads in grouped form; the model's
    // archive prompt collapses too; other model questions keep their order.
    expect(draft.questions).toEqual([
      "These passages may change existing tasks, but no change was proposed. Which tasks should change? 1) “Add the new review.”",
      "Should these existing tasks be archived or reviewed? “Old task”",
      "Who reviews the change?",
    ]);
  });
});
