import { z } from "@/domain/zod";
import { graphTrace } from "@/domain/graph-trace";

const text = z.string();

export const benchmark = z
  .object({
    recordedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    cases: z.string(),
    runsPerCase: z.number().int().positive(),
    scoredRunsCostUsd: z.number(),
    rows: z
      .array(
        z.object({
          job: z.string(),
          approach: z.string(),
          costUsd: z.number(),
          medianSeconds: z.number(),
          accuracy: z.string(),
          forbidden: z.string(),
          rejected: z.string(),
        }),
      )
      .min(1),
    cisa: z.object({
      title: z.string(),
      summary: z.string(),
      graph: z.object({ requiredFound: z.string(), costUsd: z.number() }),
      plain: z.object({ requiredFound: z.string(), costUsd: z.number() }),
    }),
  })
  .strict();

const drillItem = z
  .object({
    kind: z.enum(["create", "update", "decision"]),
    title: text.nullable(),
    taskTitle: text.nullable(),
    field: z.enum(["status", "assigneeId", "dueDate"]).nullable(),
    from: text.nullable(),
    to: text.nullable(),
    statement: text.nullable(),
    reason: text,
    impact: text,
    quote: text,
  })
  .strict();

export const drillRun = z
  .object({
    recordedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    label: z.string(),
    source: z.object({
      title: z.string(),
      previousText: z.string(),
      selectedText: z.string(),
    }),
    tasks: z.array(
      z.object({
        title: z.string(),
        status: z.string(),
        dueDate: text.nullable(),
        assignee: text.nullable(),
      }),
    ),
    proposal: z.object({
      items: z.array(drillItem),
      questions: z.array(z.string().min(1).max(1000)),
    }),
    coverage: z.array(
      z.object({
        side: z.enum(["previous", "selected"]),
        passage: z.string(),
        status: z.enum(["covered", "uncovered", "no_task_change"]),
        reason: z.string(),
        taskTitles: z.array(z.string()),
      }),
    ),
    trace: graphTrace,
    wallSeconds: z.number(),
  })
  .strict();

export type Benchmark = z.infer<typeof benchmark>;
export type DrillRun = z.infer<typeof drillRun>;
