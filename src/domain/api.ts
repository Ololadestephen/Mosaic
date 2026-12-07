import { z } from "@/domain/zod";
import { proposalItem } from "@/domain/contracts";
import { graphTrace } from "@/domain/graph-trace";
import { coverageReview } from "@/domain/sources/coverage-result";

const idValue = z.string().min(1);
const taskFields = {
  id: idValue,
  title: z.string(),
  status: z.enum(["todo", "in_progress", "done"]),
  assigneeId: idValue.nullable(),
  dueDate: z.string().nullable(),
  revision: z.number().int().positive(),
  restrictedTo: idValue.nullable(),
  archived: z.boolean(),
};
const fieldChange = z.object({
  taskId: idValue,
  field: z.enum(["status", "assigneeId", "dueDate", "created"]),
  before: z.string().nullable(),
  after: z.string().nullable(),
  mutationId: idValue,
});
const undoOutcome = z.object({
  taskId: idValue,
  field: z.enum(["status", "assigneeId", "dueDate", "created"]),
  outcome: z.enum(["restored", "conflict"]),
  detail: z.string(),
});

export const account = z.object({
  id: idValue,
  email: z.string(),
  name: z.string(),
});
export const batchResult = z.object({
  batchId: idValue,
  taskIds: z.array(idValue),
  count: z.number().int().nonnegative(),
  verification: z.enum(["verified", "pending"]),
  outcomes: z.array(undoOutcome).optional(),
});
export const workspaceList = z.array(
  z.object({
    id: idValue,
    name: z.string(),
    role: z.enum(["owner", "editor", "viewer"]),
  }),
);
export const workspacePayload = z.object({
  tasks: z.array(
    z.object({
      ...taskFields,
      workspaceId: idValue,
      lineage: z.record(z.string(), z.string()),
    }),
  ),
  sources: z.array(
    z.object({
      id: idValue,
      title: z.string(),
      visibility: z.enum(["workspace", "private"]),
      ownerId: idValue,
      versionCount: z.number().int().positive(),
      latestVersionId: idValue,
    }),
  ),
  members: z.array(
    z.object({
      id: idValue,
      name: z.string(),
      email: z.string(),
      role: z.enum(["owner", "editor", "viewer"]),
    }),
  ),
  workspaces: workspaceList,
  drafts: z.array(
    z.object({
      id: idValue,
      sourceVersionId: idValue,
      state: z.enum(["draft", "applied"]),
      revision: z.number().int().positive(),
    }),
  ),
  activity: z.array(
    z.object({
      id: idValue,
      operation: z.string(),
      actorName: z.string(),
      createdAt: z.string(),
      result: batchResult,
      changes: z.array(fieldChange),
      targetBatchId: idValue.nullable(),
      changeSetId: idValue.nullable(),
    }),
  ),
  decisions: z.array(
    z.object({
      id: idValue,
      statement: z.string(),
      needsReview: z.boolean(),
      sourceVersionId: idValue,
    }),
  ),
  passageReviewTaskIds: z.array(idValue),
  taskTitles: z.record(z.string(), z.string()).default({}),
  aiEnabled: z.boolean(),
  aiProvider: z.enum(["SERV", "SERV graphs"]),
  aiModel: z.string(),
});
export const taskDetail = z.object({
  ...taskFields,
  workspaceId: idValue,
  lineage: z.record(z.string(), z.string()),
  evidence: z.array(
    z.object({
      sourceId: idValue,
      sourceTitle: z.string(),
      version: z.number().int().positive(),
      sourceVersionId: idValue,
      start: z.number().int().nonnegative(),
      end: z.number().int().positive(),
      quote: z.string(),
      passageChange: z.enum(["edited", "removed"]).nullable(),
      laterVersionNumber: z.number().int().positive().nullable(),
    }),
  ),
  history: z.array(
    z.object({
      field: z.string(),
      before: z.string().nullable(),
      after: z.string().nullable(),
      actorName: z.string(),
      operation: z.string(),
      createdAt: z.string(),
    }),
  ),
});
export const sourceDetail = z.object({
  coverageAvailable: z.boolean().default(false),
  id: idValue,
  title: z.string(),
  visibility: z.enum(["workspace", "private"]),
  ownerId: idValue,
  versionCount: z.number().int().positive(),
  latestVersionId: idValue,
  versions: z.array(
    z.object({
      id: idValue,
      sourceId: idValue,
      text: z.string(),
      number: z.number().int().positive(),
      predecessorId: idValue.nullable(),
    }),
  ),
  changes: z.array(
    z.object({
      id: idValue,
      sourceVersionId: idValue,
      state: z.string(),
    }),
  ),
  analysisRuns: z.array(
    z.object({
      sourceVersionId: idValue,
      status: z.string(),
      startedAt: z.string(),
      errorCode: z.string().nullable(),
      provider: z.string(),
      model: z.string(),
      providerHttpStatus: z.number().int().nullable(),
      providerErrorCode: z.string().nullable(),
    }),
  ),
  passageReviews: z.array(
    z.object({
      taskId: idValue,
      taskTitle: z.string(),
      sourceId: idValue,
      citedVersionId: idValue,
      laterVersionId: idValue,
      laterNumber: z.number().int().positive(),
      start: z.number().int().nonnegative(),
      end: z.number().int().positive(),
      quote: z.string(),
      change: z.enum(["edited", "removed"]),
    }),
  ),
});
export const proposalDetail = z.object({
  id: idValue,
  workspaceId: idValue,
  sourceVersionId: idValue,
  restrictedTo: idValue.nullable(),
  revision: z.number().int().positive(),
  state: z.enum(["draft", "applied"]),
  items: z.array(proposalItem),
  questions: z.array(z.string()),
  preserved: z.array(z.string()),
  tasks: z.array(
    z.object(taskFields).extend({
      workspaceId: idValue,
      lineage: z.record(z.string(), z.string()),
    }),
  ),
  versions: z.array(
    z.object({
      id: idValue,
      sourceId: idValue,
      text: z.string(),
      number: z.number().int().positive(),
      predecessorId: idValue.nullable(),
    }),
  ),
  members: z.array(z.object({ id: idValue, name: z.string() })),
  receipt: z.array(fieldChange),
  coverageAvailable: z.boolean().default(false),
  analysis: z
    .object({
      provider: z.string(),
      model: z.string(),
      // Stored label copy + API run totals for SERV graph providers; null elsewhere.
      graphTrace: graphTrace.nullable().default(null),
      // Coverage graph classifications from analysis, shown only while the
      // stored fingerprint still matches the current draft and tasks.
      graphCoverage: coverageReview.nullable().default(null),
    })
    .nullable(),
});

// History can hold retired providers; unknown values stay as stored.
export function providerLabel(provider: string) {
  if (provider === "serv") return "SERV";
  if (provider === "serv-graph") return "SERV graphs";
  return provider;
}
export const undoPreview = z.object({
  alreadyUndone: z.boolean(),
  outcomes: z.array(undoOutcome),
});

export type Account = z.infer<typeof account>;
export type BatchResult = z.infer<typeof batchResult>;
export type WorkspaceData = z.infer<typeof workspacePayload>;
export type TaskDetail = z.infer<typeof taskDetail>;
export type SourceDetail = z.infer<typeof sourceDetail>;
export type Proposal = z.infer<typeof proposalDetail>;
export type UndoPreview = z.infer<typeof undoPreview>;
