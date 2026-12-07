import { z } from "./zod";

// Stored, labelled record of one SERV graph run inside an analysis.
// Per-step data exists only in the SERV console; the API returns totals only.
export const graphTraceStep = z.object({
  id: z.string().max(60),
  label: z.string().max(200),
  kind: z.enum(["script", "decision", "agent"]),
  model: z.string().max(100).nullable(),
  repeats: z.enum(["once", "per_passage", "per_proposal"]),
});
export const graphTrace = z.object({
  version: z.literal(1),
  graphs: z.array(
    z.object({
      role: z.enum(["reconcile", "coverage"]),
      graphId: z.string().max(40),
      consoleUrl: z.string().max(300),
      runId: z.uuid().nullable(),
      // Passage groups: Reconcile visits 2n + 2p + 6 steps and Coverage 2n + 4
      // of maxSteps=50, so each graph is called once per bounded passage group.
      group: z.object({
        index: z.number().int().nonnegative(),
        count: z.number().int().positive(),
        passageCount: z.number().int().nonnegative(),
      }),
      layout: z
        .object({
          source: z.literal("stored-layout"),
          recordedAt: z.string().max(40),
          steps: z.array(graphTraceStep).max(40),
        })
        .nullable(),
      run: z.object({
        source: z.literal("api-totals"),
        status: z.enum(["completed", "failed", "skipped"]),
        durationMs: z.number().nonnegative().nullable(),
        usage: z
          .object({
            inputTokens: z.number().nonnegative(),
            outputTokens: z.number().nonnegative(),
            totalTokens: z.number().nonnegative(),
            reasoningTokens: z.number().nonnegative().nullable(),
            cachedTokens: z.number().nonnegative().nullable(),
          })
          .nullable(),
        errorCode: z.string().max(60).nullable(),
      }),
    }),
  ),
});
export type GraphTrace = z.infer<typeof graphTrace>;
