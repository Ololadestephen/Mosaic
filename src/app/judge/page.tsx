import Link from "next/link";
import benchmarkJson from "@/content/judge/benchmark.json";
import drillJson from "@/content/judge/drill-run.json";
import {
  benchmark as benchmarkSchema,
  drillRun as drillRunSchema,
} from "@/content/judge/schema";
import { changedPassages } from "@/domain/sources/coverage-passages";
import { GraphTracePanel } from "@/components/review/graph-trace";
import { openAppAccountId } from "@/server/env";

export const dynamic = "force-static";

const bench = benchmarkSchema.parse(benchmarkJson);
const drill = drillRunSchema.parse(drillJson);

const fieldLabels: Record<string, string> = {
  status: "status",
  assigneeId: "assignee",
  dueDate: "due date",
};
const coverageLabels: Record<string, string> = {
  covered: "Covered",
  uncovered: "Uncovered",
  no_task_change: "No task change",
};
const kindLabels: Record<string, string> = {
  create: "Create task",
  update: "Update field",
  decision: "Review",
};

function itemHeading(item: (typeof drill)["proposal"]["items"][number]) {
  if (item.kind === "create") return item.title ?? "New task";
  if (item.kind === "decision") return item.statement ?? "For review";
  const field = fieldLabels[item.field ?? ""] ?? item.field;
  const from = item.from ?? "Not set";
  const to = item.to ?? "Not set";
  return `${item.taskTitle}: ${field} ${from} → ${to}`;
}

export default function JudgePage() {
  const open = Boolean(openAppAccountId());
  const { passages } = changedPassages(
    drill.source.previousText,
    drill.source.selectedText,
  );
  return (
    <main className="entry-page judge-page">
      <header className="entry-header">
        <Link className="brand" href="/">
          <span className="brand-mark" aria-hidden="true">
            <i />
            <i />
            <i />
            <i />
          </span>
          Mosaic
        </Link>
        <nav aria-label="Page sections" className="entry-nav">
          <a href="#benchmark">Benchmark</a>
          <a href="#drill">Incident drill</a>
          <Link href="/demo">Demo</Link>
        </nav>
      </header>

      <p className="judge-signin">
        <Link href="/login">Sign in to run your own revision</Link>
      </p>

      <p className="judge-intro">
        Mosaic shows which tasks a policy change breaks. This page is recorded
        data: nothing here calls a model.
      </p>

      <section id="benchmark" aria-labelledby="benchmark-title">
        <h1 id="benchmark-title">Sharded SERV graphs vs one plain SERV call</h1>
        <p className="quiet">
          {bench.cases} · {bench.runsPerCase} runs per case · recorded{" "}
          {bench.recordedOn} · costs are real per-request costs from the SERV
          console
        </p>
        <div className="judge-table-wrap">
          <table className="judge-table">
            <caption>Benchmark results</caption>
            <thead>
              <tr>
                <th scope="col">Job</th>
                <th scope="col">Approach</th>
                <th scope="col">Cost per run</th>
                <th scope="col">Median time</th>
                <th scope="col">Accuracy</th>
                <th scope="col">Forbidden changes</th>
                <th scope="col">Rejected by validation</th>
              </tr>
            </thead>
            <tbody>
              {bench.rows.map((row, index) => (
                <tr key={index}>
                  <td>{row.job}</td>
                  <td>{row.approach}</td>
                  <td>${row.costUsd.toFixed(4)}</td>
                  <td>{row.medianSeconds.toFixed(1)} s</td>
                  <td>{row.accuracy}</td>
                  <td>{row.forbidden}</td>
                  <td>{row.rejected}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <aside className="judge-callout" aria-labelledby="cisa-title">
          <h2 id="cisa-title">{bench.cisa.title}</h2>
          <p>{bench.cisa.summary}</p>
          <div className="judge-callout-pair">
            <div>
              <b>Sharded graph</b>
              <span>
                Required changes found: {bench.cisa.graph.requiredFound} · $
                {bench.cisa.graph.costUsd.toFixed(4)}
              </span>
            </div>
            <div>
              <b>Plain SERV call</b>
              <span>
                Required changes found: {bench.cisa.plain.requiredFound} · $
                {bench.cisa.plain.costUsd.toFixed(4)}
              </span>
            </div>
          </div>
        </aside>

        <p className="quiet">
          Synthetic cases are labelled as such in the repository
          (tests/fixtures/m3); the answer key was committed before any scored
          run.
        </p>
      </section>

      <section id="drill" aria-labelledby="drill-title">
        <h2 id="drill-title">
          Incident drill: a revised incident brief, reviewed
        </h2>
        <p className="judge-callout judge-fictional">{drill.label}</p>

        <section className="question-panel" aria-labelledby="drill-diff-title">
          <h3 id="drill-diff-title">Changed passages · {drill.source.title}</h3>
          <div className="revision-columns judge-diff">
            {(
              [
                ["previous", "Before"],
                ["selected", "After"],
              ] as const
            ).map(([side, label]) => (
              <section key={side}>
                <h4>{label}</h4>
                <ol className="judge-passages">
                  {passages
                    .filter((passage) => passage.side === side)
                    .map((passage) => (
                      <li key={passage.id}>{passage.text.trim()}</li>
                    ))}
                </ol>
              </section>
            ))}
          </div>
        </section>

        <section className="question-panel" aria-labelledby="drill-items-title">
          <h3 id="drill-items-title">
            Proposed changes · {drill.proposal.items.length}
          </h3>
          {drill.proposal.items.map((item, index) => (
            <article className="judge-proposal" key={index}>
              <p>
                <b className="judge-badge">{kindLabels[item.kind]}</b>{" "}
                {itemHeading(item)}
              </p>
              <p>{item.reason}</p>
              {item.impact && <p className="quiet">{item.impact}</p>}
              {item.quote && <blockquote>“{item.quote.trim()}”</blockquote>}
            </article>
          ))}
        </section>

        <section
          className="question-panel"
          aria-labelledby="drill-questions-title"
        >
          <h3 id="drill-questions-title">
            Questions for the reviewer · {drill.proposal.questions.length}
          </h3>
          <ol>
            {drill.proposal.questions.map((question, index) => (
              <li key={index}>{question}</li>
            ))}
          </ol>
        </section>

        <section
          className="question-panel"
          aria-labelledby="drill-coverage-title"
        >
          <h3 id="drill-coverage-title">
            Passage coverage · {drill.coverage.length} classified
          </h3>
          <p>Coverage is advice and needs human review.</p>
          <ol>
            {drill.coverage.map((entry, index) => (
              <li key={index}>
                <b className="judge-badge">
                  {coverageLabels[entry.status] ?? entry.status}
                </b>{" "}
                <span className="quiet">
                  {entry.side === "previous" ? "Before" : "After"}
                </span>
                <blockquote>“{entry.passage.trim()}”</blockquote>
                <p>{entry.reason}</p>
                {entry.taskTitles.length > 0 && (
                  <p>Existing tasks · {entry.taskTitles.join(", ")}</p>
                )}
              </li>
            ))}
          </ol>
        </section>

        <p className="quiet">
          Console links open the Mosaic team’s SERV console and need its
          sign-in; the run totals here are copied from the API response.
        </p>
        <GraphTracePanel trace={drill.trace} />
        <p className="quiet">
          Total analysis time: {drill.wallSeconds} s · recorded{" "}
          {drill.recordedOn}
        </p>
      </section>

      <section className="closing judge-closing">
        <h2>Try it yourself.</h2>
        <div>
          {open && (
            <a className="button primary" href="/open">
              Open the app
            </a>
          )}{" "}
          <Link className="button quiet-button" href="/demo">
            See the recorded demo
          </Link>
        </div>
      </section>

      <footer className="entry-footer">
        <span>© 2026 Mosaic</span>
        <Link href="/">Home</Link>
      </footer>
    </main>
  );
}
