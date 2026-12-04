import "server-only";
import type { GraphTrace } from "@/domain/graph-trace";

// Stored copy of each graph's real step list, read from the SERV console.
// Per-step data is never available over the API; this is a labelled static copy.
type Steps = NonNullable<GraphTrace["graphs"][number]["layout"]>["steps"];
// Labels are derived from the ids in graphLayout, so the map stores ids only.
type RawStep = Omit<Steps[number], "label">;
const layouts: Record<
  string,
  { consoleId: string; recordedAt: string; steps: RawStep[] }
> = {
  gr_069340c11c09c8d5: {
    consoleId: "6b0fdfbfe160a7cb115e42ca",
    recordedAt: "2026-12-04",
    steps: [
      { id: "parse_input", kind: "script", model: null, repeats: "once" },
      {
        id: "manage_passage_cursor",
        kind: "script",
        model: null,
        repeats: "per_passage",
      },
      {
        id: "classify_passage",
        kind: "decision",
        model: "jev-latest",
        repeats: "per_passage",
      },
      {
        id: "draft_proposals_and_questions",
        kind: "agent",
        model: "gpt-6-luna",
        repeats: "once",
      },
      {
        id: "validate_proposals",
        kind: "script",
        model: null,
        repeats: "once",
      },
      {
        id: "manage_proposal_cursor",
        kind: "script",
        model: null,
        repeats: "per_proposal",
      },
      {
        id: "judge_proposal_support",
        kind: "decision",
        model: "jev-latest",
        repeats: "per_proposal",
      },
      { id: "assemble_output", kind: "script", model: null, repeats: "once" },
    ],
  },
  gr_35684395572c8d04: {
    consoleId: "6b0fdf45e160a7cb115e42c6",
    recordedAt: "2026-12-04",
    steps: [
      {
        id: "parse_classification_input",
        kind: "script",
        model: null,
        repeats: "once",
      },
      {
        id: "advance_classification_cursor",
        kind: "script",
        model: null,
        repeats: "per_passage",
      },
      {
        id: "classify_passage",
        kind: "decision",
        model: "jev-latest",
        repeats: "per_passage",
      },
      {
        id: "write_all_reasons_and_references",
        kind: "agent",
        model: "gpt-6-luna",
        repeats: "once",
      },
      {
        id: "validate_and_assemble_classifications",
        kind: "script",
        model: null,
        repeats: "once",
      },
    ],
  },
  // Coverage v4 (2026-12-04): v3 plus the shared stale-value rule; same split.
  gr_d446ee2dd2b87ed3: {
    consoleId: "6b12b0dde160a7cb115e4a05",
    recordedAt: "2026-12-04",
    steps: [
      {
        id: "parse_classification_input",
        kind: "script",
        model: null,
        repeats: "once",
      },
      {
        id: "advance_classification_cursor",
        kind: "script",
        model: null,
        repeats: "per_passage",
      },
      {
        id: "classify_passage",
        kind: "decision",
        model: "jev-latest",
        repeats: "per_passage",
      },
      {
        id: "write_all_reasons_and_references",
        kind: "agent",
        model: "gpt-6-luna",
        repeats: "once",
      },
      {
        id: "validate_and_assemble_classifications",
        kind: "script",
        model: null,
        repeats: "once",
      },
    ],
  },
};

// The stored trace keeps human labels; they are derived once from the step ids.
const label = (id: string) =>
  id.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

export function graphLayout(graphId: string) {
  const layout = layouts[graphId];
  return layout
    ? {
        source: "stored-layout" as const,
        recordedAt: layout.recordedAt,
        steps: layout.steps.map((step) => ({ ...step, label: label(step.id) })),
      }
    : null;
}

// Run deep-link format confirmed in the console; unknown ids or a missing run
// fall back to the graphs list.
export function graphRunConsoleUrl(graphId: string, runId: string | null) {
  const consoleId = layouts[graphId]?.consoleId;
  if (!consoleId || !runId) return "https://console.openserv.ai/graphs";
  return `https://console.openserv.ai/graphs?graph=${encodeURIComponent(consoleId)}&run=${encodeURIComponent(runId)}`;
}
