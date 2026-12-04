import "server-only";
import type { GraphTrace } from "@/domain/graph-trace";

// Stored copy of each graph's intended step list (from the v3 graph design).
// Per-step data is never available over the API; this is a labelled static copy.
type Steps = NonNullable<
  GraphTrace["graphs"][number]["layout"]
>["steps"];
const layouts: Record<string, { recordedAt: string; steps: Steps }> = {
  gr_069340c11c09c8d5: {
    recordedAt: "2026-12-02",
    steps: [
      {
        id: "parse",
        label: "Parse input; drop whitespace-only passages",
        kind: "script",
        model: null,
        repeats: "once",
      },
      {
        id: "classify",
        label:
          "Label each passage: no_change / affects_task / new_task / question",
        kind: "decision",
        model: null,
        repeats: "per_passage",
      },
      {
        id: "draft",
        label: "Draft all proposals and questions in one call",
        kind: "agent",
        model: "gpt-5.4-mini",
        repeats: "once",
      },
      {
        id: "validate",
        label: "Reject proposals failing quote, ID, revision or date checks",
        kind: "script",
        model: null,
        repeats: "once",
      },
      {
        id: "confirm",
        label: "Confirm each proposal follows its cited passage",
        kind: "decision",
        model: null,
        repeats: "per_proposal",
      },
      {
        id: "assemble",
        label: "Assemble output JSON",
        kind: "script",
        model: null,
        repeats: "once",
      },
    ],
  },
  gr_35684395572c8d04: {
    recordedAt: "2026-12-02",
    steps: [
      {
        id: "parse",
        label: "Parse input; build the passage classification list",
        kind: "script",
        model: null,
        repeats: "once",
      },
      {
        id: "classify",
        label: "Classify each passage: covered / no_task_change / uncovered",
        kind: "decision",
        model: null,
        repeats: "per_passage",
      },
      {
        id: "reasons",
        label: "Write one plain-sentence reason per passage in one call",
        kind: "agent",
        model: "gpt-5.4-mini",
        repeats: "once",
      },
      {
        id: "assemble",
        label: "Validate references and assemble output",
        kind: "script",
        model: null,
        repeats: "once",
      },
    ],
  },
};

export function graphLayout(graphId: string) {
  const layout = layouts[graphId];
  return layout
    ? { source: "stored-layout" as const, ...layout }
    : null;
}

// One place to change once the console's run deep-link format is confirmed.
export function graphRunConsoleUrl(graphId: string, _runId: string | null) {
  return `https://console.openserv.ai/graphs/${graphId}`;
}
