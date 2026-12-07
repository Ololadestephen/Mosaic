// Milestone 3 benchmark runner: the sharded graphs against one plain SERV call,
// per job (Reconcile, Coverage), on tests/fixtures/m3. Makes LIVE paid SERV calls.
// Usage: node --env-file=.env.local --conditions=react-server --import tsx \
//   scripts/m3-bench.ts <out.jsonl> <reps> [caseIdPrefix]
// Records already present in <out.jsonl> are skipped, so a crash never re-spends.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { changedPassages } from "../src/domain/sources/coverage-passages";
import type { AnalysisContext } from "../src/server/reconciliation";
import { env } from "../src/server/env";
import {
  callServAnalysis,
  servAnalysisRequest,
} from "../src/server/ai/serv-analysis";
import { classifyWithStructuralSkip } from "../src/server/ai/serv-coverage";
import {
  runCoverageGraph,
  runReconcileGraph,
} from "../src/server/ai/serv-graph-analysis";
import { cases, cisaCase, type BenchCase } from "../tests/fixtures/m3/cases";
import {
  scoreCoverage,
  scoreReconcile,
  type ScoredItem,
} from "../tests/fixtures/m3/score";

const [out, repsArg, only = ""] = process.argv.slice(2);
if (!out || !repsArg)
  throw new Error("usage: m3-bench.ts <out.jsonl> <reps> [caseIdPrefix]");
const reps = Number(repsArg);
const dir = "tests/fixtures/m3/";
const all = [
  ...cases,
  cisaCase(
    readFileSync(dir + "cisa-2024-07-24.txt", "utf8"),
    readFileSync(dir + "cisa-2024-07-26.txt", "utf8"),
  ),
].filter((c) => c.id.startsWith(only));

const done = new Set(
  existsSync(out)
    ? readFileSync(out, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => {
          const r = JSON.parse(line) as {
            caseId: string;
            rep: number;
            approach: string;
            job: string;
          };
          return `${r.caseId}|${r.rep}|${r.approach}|${r.job}`;
        })
    : [],
);

const workspaceId = "00000000-0000-4000-8000-00000000f000";
function context(c: BenchCase): AnalysisContext {
  const n = Number(c.id.slice(0, 2));
  const prevId = `00000000-0000-4000-8000-0000000e${String(n).padStart(2, "0")}01`;
  const selId = `00000000-0000-4000-8000-0000000e${String(n).padStart(2, "0")}02`;
  const sourceId = `00000000-0000-4000-8000-0000000e${String(n).padStart(2, "0")}00`;
  const previous = {
    id: prevId,
    sourceId,
    text: c.previous,
    number: 1,
    predecessorId: null,
  };
  const selected = {
    id: selId,
    sourceId,
    text: c.selected,
    number: 2,
    predecessorId: prevId,
  };
  return {
    source: selected,
    versions: [previous, selected],
    tasks: c.tasks.map((t) => ({
      ...t,
      workspaceId,
      revision: 1,
      restrictedTo: null,
      archived: false,
      lineage: {},
    })),
    memberIds: c.members.map((m) => m.id),
    members: c.members,
    restrictedTo: null,
  };
}

const errorCode = (error: unknown) =>
  error && typeof error === "object" && "code" in error
    ? String((error as { code: unknown }).code)
    : "UNKNOWN";
const traceIds = (error: unknown) =>
  (
    (error as { graphTrace?: { graphs: { runId: string | null }[] } })
      ?.graphTrace?.graphs ?? []
  ).map((g) => g.runId);

async function main() {
  const config = env();
  if (
    config.SERV_RECONCILE_GRAPH_ID === "" ||
    config.SERV_COVERAGE_GRAPH_ID === ""
  )
    throw new Error("graph ids missing");
  for (const c of all) {
    const ctx = context(c);
    const passages = changedPassages(c.previous, c.selected).passages;
    const tasks = ctx.tasks.map(
      ({ id, title, status, assigneeId, dueDate, revision, archived }) => ({
        id,
        text: JSON.stringify({
          id,
          title,
          status,
          assigneeId,
          dueDate,
          revision,
          archived,
        }),
      }),
    );
    for (let rep = 1; rep <= reps; rep++) {
      const jobs: [
        string,
        string,
        () => Promise<
          { wallMs: number; score: unknown } & Record<string, unknown>
        >,
      ][] = [
        [
          "graph",
          "reconcile",
          async () => {
            const started = Date.now();
            try {
              const r = await runReconcileGraph(ctx);
              const result = {
                ok: true as const,
                items: r.resolved.items as ScoredItem[],
                questions: r.resolved.questions,
              };
              return {
                wallMs: Date.now() - started,
                runIds: r.trace.map((g) => g.runId),
                usage: r.trace.map((g) => g.run.usage),
                output: result,
                score: scoreReconcile(c, result, passages),
              };
            } catch (error) {
              const result = { ok: false as const, error: errorCode(error) };
              return {
                wallMs: Date.now() - started,
                runIds: traceIds(error),
                output: result,
                score: scoreReconcile(c, result, passages),
              };
            }
          },
        ],
        [
          "plain",
          "reconcile",
          async () => {
            const started = Date.now();
            try {
              const request = servAnalysisRequest(ctx);
              const r = await callServAnalysis(request.body, ctx.source);
              const output = r.output as {
                items: ScoredItem[];
                questions: string[];
              };
              const result = {
                ok: true as const,
                items: output.items,
                questions: output.questions,
              };
              return {
                wallMs: Date.now() - started,
                runIds: [r.runId],
                usage: [r.usage],
                output: result,
                score: scoreReconcile(c, result, passages),
              };
            } catch (error) {
              const result = { ok: false as const, error: errorCode(error) };
              return {
                wallMs: Date.now() - started,
                runIds: [],
                output: result,
                score: scoreReconcile(c, result, passages),
              };
            }
          },
        ],
        [
          "graph",
          "coverage",
          async () => {
            const started = Date.now();
            const r = await runCoverageGraph(passages, [], tasks);
            const result = r.classifications
              ? { ok: true as const, classifications: r.classifications }
              : {
                  ok: false as const,
                  error:
                    r.trace.find((g) => g.run.errorCode)?.run.errorCode ??
                    "FAILED",
                };
            return {
              wallMs: Date.now() - started,
              runIds: r.trace.map((g) => g.runId),
              usage: r.trace.map((g) => g.run.usage),
              output: result,
              score: scoreCoverage(c, result, passages),
            };
          },
        ],
        [
          "plain",
          "coverage",
          async () => {
            const started = Date.now();
            try {
              const r = await classifyWithStructuralSkip(
                { passages, proposals: [], tasks },
                { apiKey: config.SERV_API_KEY, model: "gpt-5.4-mini" },
              );
              const result = {
                ok: true as const,
                classifications: r.classifications,
              };
              return {
                wallMs: Date.now() - started,
                runIds: [r.runId],
                usage: [r.usage],
                output: result,
                score: scoreCoverage(c, result, passages),
              };
            } catch (error) {
              const result = { ok: false as const, error: errorCode(error) };
              return {
                wallMs: Date.now() - started,
                runIds: [],
                output: result,
                score: scoreCoverage(c, result, passages),
              };
            }
          },
        ],
      ];
      // Optional filter, e.g. M3_JOBS=graph:reconcile, to rerun one job only.
      const only = process.env.M3_JOBS?.split(",") ?? null;
      for (const [approach, job, run] of jobs) {
        if (only && !only.includes(`${approach}:${job}`)) continue;
        const id = `${c.id}|${rep}|${approach}|${job}`;
        if (done.has(id)) continue;
        const record = {
          caseId: c.id,
          rep,
          approach,
          job,
          at: new Date().toISOString(),
          ...(await run()),
        };
        appendFileSync(out, JSON.stringify(record) + "\n");
        const s = record.score as Record<string, unknown>;
        console.log(
          id,
          `${record.wallMs}ms`,
          JSON.stringify({
            ok: s.ok,
            satisfied: s.satisfied,
            required: s.required,
            items: s.items,
            matched: s.matchedItems,
            violations: (s.violations as unknown[] | undefined)?.length,
            correct: s.correct,
            passages: s.passages,
          }),
        );
      }
    }
  }
}
await main();
