import "server-only";
import { randomUUID } from "node:crypto";
import { z } from "@/domain/zod";
import { id, type Actor } from "@/domain/contracts";
import { DomainError, requireCondition } from "@/domain/errors";
import { inWorkspace } from "../auth/authorization";
import { analysisContext, saveProposal } from "../reconciliation";
import { env } from "../env";
import {
  callProvider,
  prepareAnalysis,
  providerFailureDetails,
  type ProviderResult,
} from "./provider";
import { reportError } from "../diagnostics";
import { promptVersion } from "./prompt";
import { analysisAccessAllowed } from "./analysis-access";
import { coverageFingerprint } from "./coverage";

export async function analyzeSource(
  actor: Actor,
  workspaceId: string,
  raw: unknown,
  signal?: AbortSignal,
) {
  const input = z.object({ sourceVersionId: id }).strict().parse(raw);
  const prepared = await inWorkspace(
    actor,
    workspaceId,
    "write",
    async (tx) => {
      const context = await analysisContext(
        tx,
        actor,
        workspaceId,
        input.sourceVersionId,
      );
      const [existing] = await tx<
        { id: string }[]
      >`SELECT id FROM change_sets WHERE workspace_id = ${workspaceId} AND source_version_id = ${input.sourceVersionId}`;
      if (existing) return { existing };
      const [latest] = await tx<
        { id: string }[]
      >`SELECT id FROM source_versions WHERE workspace_id = ${workspaceId} AND source_id = ${context.source.sourceId} ORDER BY number DESC LIMIT 1`;
      requireCondition(
        latest?.id === context.source.id,
        "CONFLICT",
        "Only the latest revision can be analyzed. Select the latest revision before trying again.",
      );
      const config = env();
      requireCondition(
        analysisAccessAllowed(actor, config),
        "FORBIDDEN",
        "Live analysis is restricted to approved accounts. Your source is saved.",
      );
      const request = prepareAnalysis(context);
      // Global provider budget reservation and per-account frequency checks are serialized.
      await tx`SELECT pg_advisory_xact_lock(682051007)`;
      await tx`UPDATE analysis_runs SET status = 'failed', error_code = 'INTERRUPTED', completed_at = now() WHERE status = 'running' AND started_at < now() - interval '2 minutes'`;
      const [running] =
        await tx`SELECT id FROM analysis_runs WHERE workspace_id = ${workspaceId} AND source_version_id = ${input.sourceVersionId} AND status = 'running'`;
      requireCondition(
        !running,
        "CONFLICT",
        "This revision is already being analyzed. Check back before trying again.",
      );
      const [usage] = await tx<
        { calls: number; total: string }[]
      >`SELECT count(*) FILTER (WHERE actor_id = ${actor.userId})::int AS calls, coalesce(sum(reserved_usd), 0)::text AS total FROM analysis_runs WHERE provider = ${request.provider} AND started_at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'`;
      requireCondition(
        usage.calls < config.AI_DAILY_CALL_LIMIT,
        "RATE_LIMITED",
        "Your daily analysis call limit has been reached.",
      );
      requireCondition(
        Number(usage.total) + request.reservedUsd <= config.AI_DAILY_BUDGET_USD,
        "RATE_LIMITED",
        "The approved daily analysis budget cannot cover this request.",
      );
      const [recent] =
        await tx`SELECT id FROM analysis_runs WHERE actor_id = ${actor.userId} AND started_at > now() - interval '15 seconds'`;
      requireCondition(
        !recent,
        "RATE_LIMITED",
        "Wait a moment before starting another analysis.",
      );
      const hosted = process.env.VERCEL_ENV === "production";
      const [releaseUsage] = await tx<
        { total: number; account: number; running: number }[]
      >`
        SELECT count(*)::int AS total,
          count(*) FILTER (WHERE actor_id = ${actor.userId})::int AS account,
          count(*) FILTER (WHERE status = 'running')::int AS running
        FROM analysis_runs WHERE provider IN ('serv','serv-graph')`;
      if (hosted)
        requireCondition(
          releaseUsage.total < config.AI_HOSTED_ATTEMPT_LIMIT,
          "QUOTA_EXHAUSTED",
          "The approved hosted attempt allowance is exhausted. No generation was sent.",
        );
      if (hosted || config.AI_ALLOWED_ACCOUNT_IDS.length)
        requireCondition(
          releaseUsage.account < config.AI_ACCOUNT_TOTAL_CALL_LIMIT,
          "QUOTA_EXHAUSTED",
          "This account's total analysis allowance is exhausted. No generation was sent.",
        );
      requireCondition(
        releaseUsage.running === 0,
        "CONFLICT",
        "Another analysis is running. No generation was sent; try later.",
      );
      if (
        config.SERV_COVERAGE_ATTEMPT_LIMIT > 0 &&
        config.AI_ALLOWED_ACCOUNT_IDS.includes(actor.userId)
      ) {
        const [usage] = await tx<{ calls: number }[]>`
          SELECT ((SELECT count(*) FROM analysis_runs WHERE actor_id = ${actor.userId}) +
            (SELECT count(*) FROM serv_coverage_attempts WHERE actor_id = ${actor.userId}))::int AS calls`;
        requireCondition(
          usage.calls < config.AI_ACCOUNT_TOTAL_CALL_LIMIT,
          "QUOTA_EXHAUSTED",
          "This account's total analysis allowance is exhausted. No generation was sent.",
        );
      }
      const runId = randomUUID();
      await tx`INSERT INTO analysis_runs (id, workspace_id, source_version_id, actor_id, restricted_to, status, provider, validation_id, model, prompt_version, reserved_usd) VALUES (${runId}, ${workspaceId}, ${input.sourceVersionId}, ${actor.userId}, ${context.restrictedTo}, 'running', ${request.provider}, ${null}, ${request.model}, ${promptVersion}, ${request.reservedUsd})`;
      return { context, request, runId };
    },
  );
  if (prepared.existing) return prepared.existing;
  const { context, request, runId } = prepared;
  let response: Pick<ProviderResult, "usage" | "durationMs"> | undefined;
  const started = Date.now();
  try {
    // Network calls happen outside every database write transaction.
    const generation = await callProvider(
      request,
      context.source,
      signal,
      async (entry) => {
        // Keep exact raw HTTP bodies separate from the resolved proposal,
        // including invalid output. Graph runs append one entry per group;
        // each append is one UPDATE so parallel captures cannot clobber.
        // Persist only after rechecking the original workspace/private-source permission.
        await inWorkspace(actor, workspaceId, "write", async (tx) => {
          const rows =
            "role" in entry
              ? await tx`UPDATE analysis_runs SET graph_raw_responses = coalesce(graph_raw_responses, '[]'::jsonb) || jsonb_build_array(${tx.json({ role: entry.role, groupIndex: entry.groupIndex, runId: entry.runId, raw: entry.raw })}) WHERE id=${runId} AND workspace_id=${workspaceId} AND status='running' RETURNING id`
              : await tx`UPDATE analysis_runs SET raw_provider_response=${entry.raw} WHERE id=${runId} AND workspace_id=${workspaceId} AND status='running' RETURNING id`;
          requireCondition(
            rows.length === 1,
            "CONFLICT",
            "The analysis run was interrupted. No proposal was saved.",
          );
        });
      },
      (metadata) => {
        response = metadata;
      },
    );
    response = generation;
    requireCondition(
      !signal?.aborted,
      "PROVIDER_FAILED",
      "Analysis was cancelled. No proposal was saved.",
    );
    return await inWorkspace(actor, workspaceId, "write", async (tx) => {
      const [run] = await tx<
        { status: string }[]
      >`SELECT status FROM analysis_runs WHERE workspace_id = ${workspaceId} AND id = ${runId}`;
      requireCondition(
        run?.status === "running",
        "CONFLICT",
        "The analysis run was interrupted. No work was changed.",
      );
      const result = await saveProposal(
        tx,
        actor,
        workspaceId,
        context,
        generation.output,
      );
      let coverageFingerprintValue: string | null = null;
      if (generation.coverage) {
        // The fingerprint must hash the stored jsonb form of the items, which
        // is what coverageSnapshot sees when it re-reads the draft.
        const [draft] = await tx<
          { revision: number; items: unknown }[]
        >`SELECT revision, items FROM change_sets WHERE workspace_id = ${workspaceId} AND id = ${result.id}`;
        const previous = context.versions.find(
          ({ id }) => id === context.source.predecessorId,
        );
        if (draft && previous) {
          coverageFingerprintValue = coverageFingerprint(
            previous.id,
            context.source.id,
            draft.revision,
            draft.items,
            context.tasks.map(
              ({
                id,
                title,
                status,
                assigneeId,
                dueDate,
                revision,
                archived,
              }) => ({
                id,
                title,
                status,
                assigneeId,
                dueDate,
                revision,
                archived,
              }),
            ),
          );
        }
      }
      await tx`UPDATE analysis_runs SET status = 'completed', token_usage = ${generation.usage ? tx.json(generation.usage) : null}, duration_ms = ${generation.durationMs}, graph_trace = ${generation.trace ? tx.json(generation.trace) : null}, graph_coverage = ${generation.coverage ? tx.json(generation.coverage.classifications) : null}, graph_coverage_fingerprint = ${coverageFingerprintValue}, completed_at = now() WHERE workspace_id = ${workspaceId} AND id = ${runId}`;
      return result;
    });
  } catch (error) {
    // A permission change may block draft creation, but must not strand the run state.
    const { db } = await import("../db/client");
    const failure = analysisFailure(error);
    const diagnostic = providerFailureDetails(failure);
    const graphTrace = (error as { graphTrace?: unknown }).graphTrace ?? null;
    await recordAnalysisFailure(failure, async () => {
      const sql = db();
      await sql`UPDATE analysis_runs SET status = 'failed', error_code = ${failure.code}, provider_http_status = ${diagnostic?.httpStatus ?? null}, provider_error_code = ${diagnostic?.code ?? null}, provider_error_details = ${diagnostic ? sql.json(diagnostic.details) : null}, graph_trace = ${graphTrace ? sql.json(graphTrace as never) : null}, token_usage = ${response?.usage ? sql.json(response.usage) : null}, duration_ms = ${Date.now() - started}, completed_at = now() WHERE id = ${runId} AND workspace_id = ${workspaceId} AND status = 'running'`;
    });
    throw failure;
  }
}

export function analysisFailure(error: unknown): DomainError {
  if (error instanceof DomainError && error.code !== "INVALID_INPUT")
    return error;
  if (
    error instanceof z.ZodError ||
    (error instanceof DomainError && error.code === "INVALID_INPUT")
  )
    return new DomainError(
      "INVALID_OUTPUT",
      "The model returned unsupported proposals or invalid citations. No work was changed.",
      { cause: error },
    );
  return new DomainError(
    "UNAVAILABLE",
    "Analysis could not be saved. Check this run before trying again.",
    { cause: error },
  );
}

export async function recordAnalysisFailure(
  primary: DomainError,
  record: () => Promise<void>,
) {
  try {
    await record();
  } catch (secondary) {
    reportError("analysis-failure-record", secondary);
    reportError("analysis-primary-failure", primary);
  }
}
