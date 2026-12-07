// Explicit local test-process HTTP fixture. Never loaded by a deployment or normal app startup.
import { readFile, appendFile } from "node:fs/promises";
const database = new URL(process.env.DATABASE_URL ?? "http://invalid");
const mockAnalysis = process.env.MOSAIC_E2E_MOCK_ANALYSIS === "1";
const mockGraphs = process.env.MOSAIC_E2E_MOCK_GRAPHS === "1";
if (
  (!mockAnalysis && !mockGraphs) ||
  process.env.NODE_ENV === "production" ||
  !["127.0.0.1", "localhost", "[::1]"].includes(database.hostname) ||
  !database.pathname.endsWith("_test")
)
  throw new Error(
    "Mock provider requires the explicit isolated local browser lane.",
  );
const original = globalThis.fetch;

// The transport fixture keeps the analysisOutput shape; a reconcile-graph
// request gets the flattened per-kind copy the real graph returns.
const flatten = (item) => ({
  key: item.key,
  kind: item.kind,
  reason: item.reason,
  impact: item.impact ?? "",
  citations: item.citations,
  title: item.title ?? null,
  fields: item.fields ?? null,
  taskId: item.taskId ?? null,
  expectedRevision: item.expectedRevision ?? null,
  field: item.field ?? null,
  value: item.value ?? null,
  statement: item.statement ?? null,
  needsReview: item.needsReview ?? null,
});

const graphResponse = (output, runId) =>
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

globalThis.fetch = async function (input, init) {
  const url = new URL(
    typeof input === "string" || input instanceof URL ? input : input.url,
  );
  if (url.hostname !== "inference-api.openserv.ai")
    return original(input, init);
  // All SERV requests terminate here, including invalid requests. No network fallback.
  if (init?.method !== "POST")
    throw new Error("Unexpected mocked provider request.");
  const payload = JSON.parse(String(init.body));

  if (mockGraphs) {
    if (url.pathname !== "/v1/responses")
      throw new Error("Unexpected mocked provider request.");
    const fixture = JSON.parse(
      await readFile(".local/evidence/browser-analysis-fixture.json", "utf8"),
    );
    if (!init.body.includes(fixture.sourceVersionId))
      throw new Error("Mock source revision mismatch.");
    const graphInput = JSON.parse(payload.instructions);
    await appendFile(
      ".local/evidence/browser-analysis-attempts.jsonl",
      JSON.stringify({
        sourceVersionId: fixture.sourceVersionId,
        mocked: true,
        graph: payload.model,
      }) + "\n",
    );
    if (payload.model === process.env.SERV_RECONCILE_GRAPH_ID)
      return graphResponse(
        {
          items: fixture.output.items.map(flatten),
          questions: fixture.output.questions,
          preserved: fixture.output.preserved,
          passages: graphInput.changedPassages.map((passage) => ({
            passageId: passage.id,
            label: "no_change",
          })),
        },
        "d0ae0d3f-0709-4ef4-a772-bd7323566a00",
      );
    if (payload.model === process.env.SERV_COVERAGE_GRAPH_ID)
      return graphResponse(
        {
          classifications: graphInput.passages.map((passage, index) => ({
            passageId: passage.id,
            status: index === 0 ? "covered" : "no_task_change",
            reason: "Recorded by the browser mock.",
            proposalKeys:
              index === 0
                ? graphInput.proposals.map((proposal) => proposal.key)
                : [],
            taskIds: [],
          })),
        },
        "a1b2c3d4-1234-4abc-8def-0000000000b1",
      );
    throw new Error("Unexpected mocked provider request.");
  }

  if (url.pathname !== "/v1/chat/completions")
    throw new Error("Unexpected mocked provider request.");
  if (payload.response_format?.json_schema?.name !== "mosaic_proposal")
    throw new Error("Unexpected mocked provider request.");
  const fixture = JSON.parse(
    await readFile(".local/evidence/browser-analysis-fixture.json", "utf8"),
  );
  if (!init.body.includes(fixture.sourceVersionId))
    throw new Error("Mock source revision mismatch.");
  await appendFile(
    ".local/evidence/browser-analysis-attempts.jsonl",
    JSON.stringify({ sourceVersionId: fixture.sourceVersionId, mocked: true }) +
      "\n",
  );
  return Response.json({
    choices: [
      {
        finish_reason: "stop",
        message: { content: JSON.stringify(fixture.output), refusal: null },
      },
    ],
    usage: {
      prompt_tokens: 10,
      completion_tokens: 30,
      total_tokens: 40,
    },
  });
};
