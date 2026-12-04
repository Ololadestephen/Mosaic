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
import { createSource } from "@/server/sources";
import { analyzeSource } from "@/server/ai/analyze";
import { getProposal } from "@/server/reconciliation";
import { createTask } from "@/server/tasks";

beforeAll(prepareDatabase);
afterAll(closeDatabase);
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function enableServ(allowlist: string[] = []) {
  vi.stubEnv("AI_ENABLED", "true");
  vi.stubEnv("AI_PROVIDER", "serv");
  vi.stubEnv("SERV_API_KEY", "mock-key-never-sent");
  vi.stubEnv("AI_ALLOWED_ACCOUNT_IDS", allowlist.join(","));
  vi.stubEnv("AI_ACCOUNT_TOTAL_CALL_LIMIT", "1");
  vi.stubEnv("AI_DAILY_CALL_LIMIT", "10");
  vi.stubEnv("AI_DAILY_BUDGET_USD", "10");
  vi.stubEnv("AI_INPUT_USD_PER_MILLION", "1");
  vi.stubEnv("AI_OUTPUT_USD_PER_MILLION", "6");
}
async function source() {
  const owner = await workspace();
  const saved = await createSource(owner.actor, owner.workspaceId, {
    title: "Synthetic SERV test",
    text: "Which task should change?",
  });
  return { ...owner, ...saved };
}
function completion(
  output: unknown = {
    items: [],
    questions: ["Which task should change?"],
    preserved: [],
  },
  finishReason = "stop",
) {
  return Response.json({
    choices: [
      {
        finish_reason: finishReason,
        message: { content: JSON.stringify(output), refusal: null },
      },
    ],
    usage: {
      prompt_tokens: 10,
      completion_tokens: 15,
      total_tokens: 25,
    },
  });
}
const citation = (sourceVersionId: string, quote: string, extra = {}) => ({
  sourceVersionId,
  passageId: null,
  quote,
  ...extra,
});
const item = (fields: Record<string, unknown>) => ({
  ...fields,
});

describe("SERV orchestration with real PostgreSQL and mocked HTTP", () => {
  it("persists safe usage and provenance, and reuses a completed proposal without a second call", async () => {
    enableServ();
    const owner = await source();
    const fetch = vi.fn().mockResolvedValue(completion());
    vi.stubGlobal("fetch", fetch);
    const input = { sourceVersionId: owner.versionId };
    const proposal = await analyzeSource(owner.actor, owner.workspaceId, input);
    expect(await analyzeSource(owner.actor, owner.workspaceId, input)).toEqual(
      proposal,
    );
    expect(fetch).toHaveBeenCalledTimes(1);
    const draft = await getProposal(
      owner.actor,
      owner.workspaceId,
      proposal.id,
    );
    expect(draft.analysis).toEqual({
      provider: "serv",
      model: "gpt-5.4-mini",
      graphTrace: null,
      graphCoverage: null,
    });
    expect(draft.items).toEqual([]);
    const [run] =
      await db()`SELECT status, provider, reserved_usd, token_usage, duration_ms FROM analysis_runs WHERE workspace_id = ${owner.workspaceId}`;
    expect(run.status).toBe("completed");
    expect(run.provider).toBe("serv");
    expect(Number(run.reserved_usd)).toBeGreaterThan(0);
    expect(run.token_usage.total_tokens).toBe(25);
    expect(run.duration_ms).toBeGreaterThanOrEqual(0);
  });
  it("blocks on a recently started run but not on a run orphaned minutes ago", async () => {
    const running = async (age: string) => {
      const other = await source();
      await db()`INSERT INTO analysis_runs (id, workspace_id, source_version_id, actor_id, status, provider, model, prompt_version, reserved_usd, started_at) VALUES (${randomUUID()}, ${other.workspaceId}, ${other.versionId}, ${other.actor.userId}, 'running', 'serv', 'gpt-5.4-mini', 'mosaic-reconcile-11', 0, now() - ${age}::interval)`;
      return other;
    };
    enableServ();
    const owner = await source();
    const recent = await running("30 seconds");
    const blockedFetch = vi.fn();
    vi.stubGlobal("fetch", blockedFetch);
    await expect(
      analyzeSource(owner.actor, owner.workspaceId, {
        sourceVersionId: owner.versionId,
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(blockedFetch).not.toHaveBeenCalled();
    await db()`UPDATE analysis_runs SET started_at = now() - interval '10 minutes' WHERE workspace_id = ${recent.workspaceId}`;
    await running("10 minutes");
    const fetch = vi.fn().mockResolvedValue(completion());
    vi.stubGlobal("fetch", fetch);
    const proposal = await analyzeSource(owner.actor, owner.workspaceId, {
      sourceVersionId: owner.versionId,
    });
    expect(proposal.id).toBeTruthy();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("serializes concurrent analyses and counts attempts against the account allowance", async () => {
    const a = await source();
    const b = await source();
    enableServ([a.actor.userId, b.actor.userId]);
    let release: (value: Response) => void = () => {};
    const gate = new Promise<Response>((resolve) => {
      release = resolve;
    });
    const fetch = vi.fn().mockImplementation(async () => await gate);
    vi.stubGlobal("fetch", fetch);
    const first = analyzeSource(a.actor, a.workspaceId, {
      sourceVersionId: a.versionId,
    });
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    await expect(
      analyzeSource(b.actor, b.workspaceId, {
        sourceVersionId: b.versionId,
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    release(completion());
    await first;
    await db()`UPDATE analysis_runs SET started_at = now() - interval '20 seconds' WHERE workspace_id = ${a.workspaceId}`;
    const second = await createSource(a.actor, a.workspaceId, {
      title: "Second",
      text: "More work",
    });
    await expect(
      analyzeSource(a.actor, a.workspaceId, {
        sourceVersionId: second.versionId,
      }),
    ).rejects.toMatchObject({ code: "QUOTA_EXHAUSTED" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("rejects schema-valid output with forged evidence before saving a proposal", async () => {
    enableServ();
    const owner = await source();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        completion({
          items: [
            item({
              kind: "create",
              key: "forged",
              title: "Unsupported task",
              fields: { status: "todo", assigneeId: null, dueDate: null },
              reason: "Unsupported",
              impact: "Creation",
              citations: [citation(owner.versionId, "Wrong")],
            }),
          ],
          questions: [],
          preserved: [],
        }),
      ),
    );
    await expect(
      analyzeSource(owner.actor, owner.workspaceId, {
        sourceVersionId: owner.versionId,
      }),
    ).rejects.toMatchObject({ code: "INVALID_OUTPUT" });
    expect(
      await db()`SELECT id FROM change_sets WHERE workspace_id = ${owner.workspaceId}`,
    ).toHaveLength(0);
    expect(
      await db()`SELECT id FROM tasks WHERE workspace_id = ${owner.workspaceId}`,
    ).toHaveLength(0);
    const [run] =
      await db()`SELECT status, error_code, token_usage FROM analysis_runs WHERE workspace_id = ${owner.workspaceId}`;
    expect(run).toMatchObject({
      status: "failed",
      error_code: "INVALID_OUTPUT",
      token_usage: {
        prompt_tokens: 10,
        completion_tokens: 15,
        total_tokens: 25,
      },
    });
  });
  it("retains failures against the cap and never saves refused or truncated drafts", async () => {
    enableServ();
    for (const failure of [
      Response.json({
        choices: [
          {
            finish_reason: "stop",
            message: { content: "{}", refusal: "declined" },
          },
        ],
      }),
      completion(undefined, "length"),
      new Response("", { status: 429 }),
    ]) {
      const owner = await source();
      const fetch = vi.fn().mockResolvedValue(failure);
      vi.stubGlobal("fetch", fetch);
      await expect(
        analyzeSource(owner.actor, owner.workspaceId, {
          sourceVersionId: owner.versionId,
        }),
      ).rejects.toThrow();
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(
        await db()`SELECT id FROM change_sets WHERE workspace_id = ${owner.workspaceId}`,
      ).toHaveLength(0);
      const [run] =
        await db()`SELECT status FROM analysis_runs WHERE workspace_id = ${owner.workspaceId}`;
      expect(run.status).toBe("failed");
    }
  });
  it("rejects token-limited output at the configured budget without a proposal or task writes, even for complete JSON", async () => {
    enableServ();
    const owner = await source();
    const created = await createTask(
      owner.actor,
      owner.workspaceId,
      {
        title: "Synthetic task",
        status: "todo",
        assigneeId: null,
        dueDate: null,
      },
      randomUUID(),
    );
    const taskId = created.taskIds[0];
    const beforeTasks =
      await db()`SELECT * FROM tasks WHERE workspace_id=${owner.workspaceId}`;
    const beforeBatches =
      await db()`SELECT id FROM execution_batches WHERE workspace_id=${owner.workspaceId}`;
    const fetch = vi.fn().mockResolvedValue(
      completion(
        {
          items: [
            item({
              kind: "update",
              key: "date",
              taskId,
              expectedRevision: 1,
              field: "dueDate",
              value: "2026-10-22",
              reason: "Synthetic",
              impact: "Schedule",
              citations: [
                citation(owner.versionId, "Which task should change?"),
              ],
            }),
          ],
          questions: [],
          preserved: [],
        },
        "length",
      ),
    );
    vi.stubGlobal("fetch", fetch);
    await expect(
      analyzeSource(owner.actor, owner.workspaceId, {
        sourceVersionId: owner.versionId,
      }),
    ).rejects.toMatchObject({
      code: "INVALID_OUTPUT",
      message: expect.stringContaining("length"),
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    const body = JSON.parse(fetch.mock.calls[0][1].body);
    expect(body.max_completion_tokens).toBe(5000);
    expect(body.reasoning_effort).toBe("low");
    expect(
      await db()`SELECT * FROM tasks WHERE workspace_id=${owner.workspaceId}`,
    ).toEqual(beforeTasks);
    expect(
      await db()`SELECT id FROM execution_batches WHERE workspace_id=${owner.workspaceId}`,
    ).toEqual(beforeBatches);
    expect(
      await db()`SELECT id FROM change_sets WHERE workspace_id=${owner.workspaceId}`,
    ).toHaveLength(0);
    const runs =
      await db()`SELECT status,error_code FROM analysis_runs WHERE workspace_id=${owner.workspaceId}`;
    expect(runs).toEqual([{ status: "failed", error_code: "INVALID_OUTPUT" }]);
  });
  it("rejects malformed JSON, missing fields and mixed kinds before saving or writing work", async () => {
    enableServ();
    for (const raw of [
      "{broken",
      '{"items":[{"citations":[{"start":0,..."quote":"Synthetic"}]}],"questions":[],"preserved":[]}',
      JSON.stringify({ items: [], preserved: [] }),
      JSON.stringify({
        items: [
          {
            kind: "decision",
            key: "d",
            statement: "s",
            needsReview: true,
            taskId: randomUUID(),
            reason: "r",
            impact: "",
            citations: [
              {
                sourceVersionId: randomUUID(),
                passageId: null,
                start: 0,
                end: 1,
                quote: "A",
              },
            ],
          },
        ],
        questions: [],
        preserved: [],
      }),
    ]) {
      const owner = await source();
      const fetch = vi.fn().mockResolvedValue(
        Response.json({
          choices: [
            {
              finish_reason: "stop",
              message: { content: raw, refusal: null },
            },
          ],
        }),
      );
      vi.stubGlobal("fetch", fetch);
      await expect(
        analyzeSource(owner.actor, owner.workspaceId, {
          sourceVersionId: owner.versionId,
        }),
      ).rejects.toMatchObject({ code: "INVALID_OUTPUT" });
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(
        await db()`SELECT id FROM change_sets WHERE workspace_id=${owner.workspaceId}`,
      ).toHaveLength(0);
      expect(
        await db()`SELECT id FROM tasks WHERE workspace_id=${owner.workspaceId}`,
      ).toHaveLength(0);
      const [run] =
        await db()`SELECT status,error_code FROM analysis_runs WHERE workspace_id=${owner.workspaceId}`;
      expect(run).toMatchObject({
        status: "failed",
        error_code: "INVALID_OUTPUT",
      });
    }
  });
  it("validates a cited update but rejects a stale task revision without a second generation", async () => {
    for (const stale of [false, true]) {
      enableServ();
      const owner = await source();
      const created = await createTask(
        owner.actor,
        owner.workspaceId,
        {
          title: "Synthetic task",
          status: "todo",
          assigneeId: null,
          dueDate: null,
        },
        randomUUID(),
      );
      const taskId = created.taskIds[0];
      const fetch = vi.fn().mockResolvedValue(
        completion({
          items: [
            item({
              kind: "update",
              key: "date",
              taskId,
              expectedRevision: stale ? 2 : 1,
              field: "dueDate",
              value: "2026-10-22",
              reason: "Synthetic review",
              impact: "Schedule",
              citations: [
                citation(owner.versionId, "Which task should change?"),
              ],
            }),
          ],
          questions: [],
          preserved: [],
        }),
      );
      vi.stubGlobal("fetch", fetch);
      const analysis = analyzeSource(owner.actor, owner.workspaceId, {
        sourceVersionId: owner.versionId,
      });
      if (stale)
        await expect(analysis).rejects.toMatchObject({ code: "CONFLICT" });
      else expect((await analysis).id).toBeTruthy();
      expect(fetch).toHaveBeenCalledTimes(1);
      const drafts =
        await db()`SELECT id FROM change_sets WHERE workspace_id=${owner.workspaceId}`;
      expect(drafts).toHaveLength(stale ? 0 : 1);
      const [task] =
        await db()`SELECT revision,due_date FROM tasks WHERE id=${taskId}`;
      expect(task).toMatchObject({ revision: 1, due_date: null });
    }
  });
  it("keeps raw SERV transport separate from resolved citations and existing task receipts", async () => {
    enableServ();
    const owner = await source();
    await createTask(
      owner.actor,
      owner.workspaceId,
      {
        title: "Existing manual task",
        status: "todo",
        assigneeId: null,
        dueDate: null,
      },
      randomUUID(),
    );
    const beforeTasks =
      await db()`SELECT * FROM tasks WHERE workspace_id=${owner.workspaceId}`;
    const beforeBatches =
      await db()`SELECT * FROM execution_batches WHERE workspace_id=${owner.workspaceId}`;
    expect(beforeBatches).toHaveLength(1);
    expect(beforeBatches[0].operation).toBe("create");
    const transport = {
      items: [
        {
          kind: "decision",
          key: "d",
          reason: "Synthetic",
          impact: "",
          statement: "Human interpretation required",
          needsReview: true,
          citations: [
            {
              sourceVersionId: owner.versionId,
              passageId: null,
              quote: "Which task should change?",
            },
          ],
        },
      ],
      questions: [],
      preserved: [],
    };
    const raw = JSON.stringify({
      providerAuditMarker: "raw-only-synthetic-marker",
      choices: [
        {
          finish_reason: "stop",
          message: { content: JSON.stringify(transport), refusal: null },
        },
      ],
    });
    const fetch = vi.fn().mockResolvedValue(new Response(raw));
    vi.stubGlobal("fetch", fetch);
    const result = await analyzeSource(owner.actor, owner.workspaceId, {
      sourceVersionId: owner.versionId,
    });
    const draft = await getProposal(owner.actor, owner.workspaceId, result.id);
    expect(draft.items[0].citations[0]).toEqual({
      sourceVersionId: owner.versionId,
      start: 0,
      end: 25,
      quote: "Which task should change?",
    });
    const [run] =
      await db()`SELECT raw_provider_response FROM analysis_runs WHERE workspace_id=${owner.workspaceId}`;
    expect(run.raw_provider_response).toBe(raw);
    expect(
      JSON.parse(
        JSON.parse(run.raw_provider_response).choices[0].message.content,
      ),
    ).toEqual(transport);
    expect(JSON.stringify(draft)).not.toContain("raw-only-synthetic-marker");
    expect(JSON.stringify(draft)).not.toContain("raw_provider_response");
    expect(
      await db()`SELECT * FROM tasks WHERE workspace_id=${owner.workspaceId}`,
    ).toEqual(beforeTasks);
    expect(
      await db()`SELECT * FROM execution_batches WHERE workspace_id=${owner.workspaceId}`,
    ).toEqual(beforeBatches);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("retains rejected raw responses without saving proposals or changing pre-existing task receipts", async () => {
    for (const failure of [
      "absent",
      "ambiguous",
      "wrong-revision",
      "legacy-offsets",
      "malformed",
    ] as const) {
      enableServ();
      const owner = await workspace();
      const saved = await createSource(owner.actor, owner.workspaceId, {
        title: "Synthetic exact quotes",
        text: "Repeat\nRepeat",
      });
      await createTask(
        owner.actor,
        owner.workspaceId,
        {
          title: "Existing manual task",
          status: "todo",
          assigneeId: null,
          dueDate: null,
        },
        randomUUID(),
      );
      const beforeTasks =
        await db()`SELECT * FROM tasks WHERE workspace_id=${owner.workspaceId}`;
      const beforeBatches =
        await db()`SELECT * FROM execution_batches WHERE workspace_id=${owner.workspaceId}`;
      expect(beforeBatches).toHaveLength(1);
      const cite = {
        sourceVersionId:
          failure === "wrong-revision" ? randomUUID() : saved.versionId,
        passageId: null,
        quote: failure === "absent" ? "Missing" : "Repeat",
        ...(failure === "legacy-offsets" ? { start: 0, end: 6 } : {}),
      };
      const text =
        failure === "malformed"
          ? "{broken"
          : JSON.stringify({
              items: [
                {
                  kind: "decision",
                  key: "d",
                  reason: "Synthetic",
                  impact: "",
                  statement: "Review",
                  needsReview: true,
                  citations: [cite],
                },
              ],
              questions: [],
              preserved: [],
            });
      const raw = JSON.stringify({
        choices: [
          { finish_reason: "stop", message: { content: text, refusal: null } },
        ],
      });
      const fetch = vi.fn().mockResolvedValue(new Response(raw));
      vi.stubGlobal("fetch", fetch);
      await expect(
        analyzeSource(owner.actor, owner.workspaceId, {
          sourceVersionId: saved.versionId,
        }),
      ).rejects.toMatchObject({ code: "INVALID_OUTPUT" });
      const [run] =
        await db()`SELECT status,raw_provider_response FROM analysis_runs WHERE workspace_id=${owner.workspaceId}`;
      expect(run).toEqual({ status: "failed", raw_provider_response: raw });
      expect(
        await db()`SELECT id FROM change_sets WHERE workspace_id=${owner.workspaceId}`,
      ).toHaveLength(0);
      expect(
        await db()`SELECT * FROM tasks WHERE workspace_id=${owner.workspaceId}`,
      ).toEqual(beforeTasks);
      expect(
        await db()`SELECT * FROM execution_batches WHERE workspace_id=${owner.workspaceId}`,
      ).toEqual(beforeBatches);
      expect(fetch).toHaveBeenCalledTimes(1);
    }
  });
  it("does not persist a proposal after caller cancellation", async () => {
    enableServ();
    const owner = await source();
    const controller = new AbortController();
    let release: (value: Response) => void = () => {};
    const pending = new Promise<Response>((resolve) => {
      release = resolve;
    });
    const fetch = vi.fn().mockReturnValue(pending);
    vi.stubGlobal("fetch", fetch);
    const run = analyzeSource(
      owner.actor,
      owner.workspaceId,
      { sourceVersionId: owner.versionId },
      controller.signal,
    );
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    controller.abort();
    release(completion());
    await expect(run).rejects.toThrow("cancelled");
    expect(
      await db()`SELECT id FROM change_sets WHERE workspace_id = ${owner.workspaceId}`,
    ).toHaveLength(0);
    const [saved] =
      await db()`SELECT status FROM analysis_runs WHERE workspace_id = ${owner.workspaceId}`;
    expect(saved.status).toBe("failed");
  });
  it("retains only safe HTTP failure metadata for inspection after refresh", async () => {
    enableServ();
    const owner = await source();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        Response.json(
          {
            error: {
              code: "invalid_json",
              message:
                "Invalid value: Which task should change? mock-key-never-sent",
            },
          },
          { status: 400 },
        ),
      ),
    );
    await expect(
      analyzeSource(owner.actor, owner.workspaceId, {
        sourceVersionId: owner.versionId,
      }),
    ).rejects.toMatchObject({
      code: "PROVIDER_FAILED",
      httpStatus: 400,
      providerCode: "INVALID_JSON",
    });
    const [run] =
      await db()`SELECT status, provider_http_status, provider_error_code, provider_error_details FROM analysis_runs WHERE workspace_id = ${owner.workspaceId}`;
    expect(run).toMatchObject({
      status: "failed",
      provider_http_status: 400,
      provider_error_code: "INVALID_JSON",
      provider_error_details: { status: 400, code: "INVALID_JSON" },
    });
    expect(JSON.stringify(run.provider_error_details)).not.toContain(
      "Which task should change?",
    );
    expect(JSON.stringify(run.provider_error_details)).not.toContain(
      "mock-key-never-sent",
    );
    expect(
      await db()`SELECT id FROM change_sets WHERE workspace_id = ${owner.workspaceId}`,
    ).toHaveLength(0);
  });
});
