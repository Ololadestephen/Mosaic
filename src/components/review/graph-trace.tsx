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
  const roles = [...new Set(trace.graphs.map((graph) => graph.role))];
  return (
    <section className="question-panel" aria-label="SERV graph trace">
      <h3>SERV graph trace</h3>
      {roles.map((role) => {
        const graphs = trace.graphs.filter((graph) => graph.role === role);
        const layout = graphs.find((graph) => graph.layout)?.layout ?? null;
        return (
          <section key={role}>
            <h4>{roleLabels[role] ?? role} graph</h4>
            <h5>Graph layout — stored copy, not measured on this run</h5>
            {layout ? (
              <ol>
                {layout.steps.map((step) => (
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
            <ul>
              {graphs.map((graph) => (
                <li key={`${graph.role}-${graph.group.index}`}>
                  {graph.group.count > 1 &&
                    `Passage group ${graph.group.index + 1} of ${graph.group.count} · `}
                  {runStatus(graph)}
                  {graph.run.durationMs != null &&
                    ` · ${(graph.run.durationMs / 1000).toFixed(1)} s`}
                  {graph.run.usage &&
                    ` · ${graph.run.usage.inputTokens.toLocaleString()} input · ${graph.run.usage.outputTokens.toLocaleString()} output${
                      graph.run.usage.reasoningTokens != null
                        ? ` · ${graph.run.usage.reasoningTokens.toLocaleString()} reasoning`
                        : ""
                    }`}{" "}
                  ·{" "}
                  <a
                    href={graph.consoleUrl}
                    rel="noopener noreferrer"
                    target="_blank"
                  >
                    Open in SERV console
                  </a>
                </li>
              ))}
            </ul>
            <p>
              Cost: not returned by the SERV API — see the run in the console.
              Per-step time and cost are shown only in the SERV console.
            </p>
          </section>
        );
      })}
    </section>
  );
}
