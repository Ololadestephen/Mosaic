import type { Proposal } from "@/client/types";

type Trace = NonNullable<NonNullable<Proposal["analysis"]>["graphTrace"]>;
type TraceGraph = Trace["graphs"][number];

const kindLabels: Record<string, string> = {
  script: "Code",
  decision: "Jev decision",
  agent: "Agent",
};
const repeatLabels: Record<string, string> = {
  once: "once",
  per_passage: "per passage",
  per_proposal: "per proposal",
};
const roleLabels: Record<string, string> = {
  reconcile: "Reconcile",
  coverage: "Coverage",
};

function runStatus(graph: TraceGraph) {
  if (graph.run.status === "skipped")
    return "Skipped — not enough time left in this analysis.";
  if (graph.run.status === "failed")
    return `Failed${graph.run.errorCode ? ` · ${graph.run.errorCode}` : ""}`;
  return "Completed";
}

export function GraphTracePanel({ trace }: { trace: Trace }) {
  return (
    <section className="question-panel" aria-label="SERV graph trace">
      <h3>SERV graph trace</h3>
      {trace.graphs.map((graph) => (
        <section key={graph.role}>
          <h4>{roleLabels[graph.role] ?? graph.role} graph</h4>
          <h5>Graph layout — stored copy, not measured on this run</h5>
          {graph.layout ? (
            <ol>
              {graph.layout.steps.map((step) => (
                <li key={step.id}>
                  <span className="pill">{kindLabels[step.kind]}</span>{" "}
                  {step.label}
                  {step.model ? ` · ${step.model}` : ""} ·{" "}
                  {repeatLabels[step.repeats]}
                </li>
              ))}
            </ol>
          ) : (
            <p>No stored layout for this graph id.</p>
          )}
          <h5>This run — totals from the SERV API</h5>
          <p>
            {runStatus(graph)}
            {graph.run.durationMs != null &&
              ` · ${(graph.run.durationMs / 1000).toFixed(1)} s`}
          </p>
          {graph.run.usage && (
            <p>
              {graph.run.usage.inputTokens.toLocaleString()} input ·{" "}
              {graph.run.usage.outputTokens.toLocaleString()} output
              {graph.run.usage.reasoningTokens != null &&
                ` · ${graph.run.usage.reasoningTokens.toLocaleString()} reasoning`}
            </p>
          )}
          {graph.run.costUpperBoundUsd != null && (
            <p>
              Up to ${graph.run.costUpperBoundUsd.toFixed(6)} (upper-bound
              estimate; exact cost in the SERV console)
            </p>
          )}
          <p>
            <a
              href={graph.consoleUrl}
              rel="noopener noreferrer"
              target="_blank"
            >
              Open in SERV console
            </a>
          </p>
          <p>Per-step time and cost are shown only in the SERV console.</p>
        </section>
      ))}
    </section>
  );
}
