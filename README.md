# Mosaic

**When a policy changes, Mosaic shows which tasks it breaks: every ruling cited, priced and replayable, and nothing changes until a person approves.**

[![Checks](https://github.com/Ololadestephen/Mosaic/actions/workflows/checks.yml/badge.svg)](https://github.com/Ololadestephen/Mosaic/actions/workflows/checks.yml)

**Live:** [trymosaic.vercel.app/judge](https://trymosaic.vercel.app/judge) (no sign-in) · [Results](#results) · [Graph Sharding](#graph-sharding-in-mosaic) · [Audit trail](#audit-trail) · [Benchmark method](#benchmark-method-and-fairness) · [Limits](#limits)

![Mosaic landing page](docs/images/landing.png)

## The problem

Banks, government teams and incident responders run work against documents that keep changing: a regulation, an internal policy, a security advisory. When the document is revised, someone has to work out which tasks it now contradicts, and has to be able to show later that every change was handled. Today that is done from memory and a diff. Tasks go stale, cancelled work gets marked done, and nobody can say why a date moved.

Mosaic keeps every revision of a source, works out what changed, and proposes the task changes the new wording implies. Each proposal quotes the exact words it relies on. A second check reports which changed passages are still not handled by any task or proposal. A person approves what applies, and every applied change can be undone without overwriting later work.

## Results

On SERV, Mosaic runs two sharded graphs: **Reconcile** (revision → cited task proposals) and **Coverage** (changed passages → covered, uncovered or no task change). Each was compared with one plain `gpt-5.4-mini` call on SERV doing the same job, on 11 cases × 3 runs:

| Job       | Approach        | Cost per run | Time (median) | Accuracy                                  | Forbidden changes | Rejected by validation |
| --------- | --------------- | ------------ | ------------- | ----------------------------------------- | ----------------- | ---------------------- |
| Reconcile | Sharded graph   | $0.0017      | 6.2 s         | F1 0.94; recall 92%, precision 97%        | 1 of 33 runs      | 0 of 33                |
| Reconcile | Plain SERV call | $0.0038      | 3.9 s         | F1 0.88; recall 79%, precision 100%       | 0                 | 1 of 33                |
| Coverage  | Sharded graph   | $0.0010      | 4.0 s         | 92% of passages; 100% of uncovered caught | –                 | 0 of 33                |
| Coverage  | Plain SERV call | $0.0039      | 3.6 s         | 70% of passages; 77% of uncovered caught  | –                 | 4 of 33                |

Per dollar, the graphs win both jobs: Reconcile is 2.2× cheaper and finds more of the required changes, and Coverage is 3.9× cheaper and more accurate. The cost of that is time: graph Reconcile takes about 2.2 s longer in median.

**The real case.** On the CISA alert about the CrowdStrike outage (snapshots of 24 and 26 July 2024), the 26 July update added "Block malicious domains" and "Follow CrowdStrike's recommendations to protect against the outage-related phishing activity". In all 3 runs the plain call proposed no change at all (0 of 6 required changes found). The sharded graph proposed "Block malicious domains" and raised the phishing guidance for review in all 3 runs (6 of 6), at $0.0021 per run against $0.0033.

Costs are real per-request costs from the SERV console usage log. Ten of the eleven cases are synthetic and labelled as such; how accuracy is scored is under [Benchmark method](#benchmark-method-and-fairness).

## Graph Sharding in Mosaic

Graph Sharding splits a workflow into steps that each run as code, as a Jev decision, or as an agent call with its own model. Mosaic uses two graphs, and the output of the first feeds the second.

![Reconcile graph in the SERV console](docs/images/reconcile-graph.png)

**Graph A, Reconcile** (`gr_069340c11c09c8d5`)

| Step                          | Kind         | Runs         | Why it is this kind                                                          |
| ----------------------------- | ------------ | ------------ | ---------------------------------------------------------------------------- |
| Parse input                   | Code         | once         | Splitting and labelling blank passages needs no judgement                    |
| Passage cursor                | Code         | per passage  | Bookkeeping                                                                  |
| Classify passage              | Jev decision | per passage  | A fixed choice: no change, affects a task, new task, or question             |
| Draft proposals and questions | Agent        | once         | Writing cited proposals takes reasoning; one call sees every passage at once |
| Validate proposals            | Code         | once         | Exact quotes, known task IDs, revisions, owners and dates are checkable      |
| Proposal cursor               | Code         | per proposal | Bookkeeping                                                                  |
| Judge proposal support        | Jev decision | per proposal | Yes or no: does this proposal follow from its cited passage?                 |
| Assemble output               | Code         | once         | Formatting                                                                   |

**Graph B, Coverage** (`gr_d446ee2dd2b87ed3`)

| Step                         | Kind         | Runs        | Why it is this kind                                                                                   |
| ---------------------------- | ------------ | ----------- | ----------------------------------------------------------------------------------------------------- |
| Parse input                  | Code         | once        | Bookkeeping                                                                                           |
| Classification cursor        | Code         | per passage | Bookkeeping                                                                                           |
| Classify passage             | Jev decision | per passage | A fixed choice: covered, uncovered or no task change                                                  |
| Write reasons and references | Agent        | once        | One plain sentence per passage, naming the tasks that cover it                                        |
| Validate and assemble        | Code         | once        | Unknown IDs, duplicates and missing references are checkable; a record that fails becomes "uncovered" |

![Coverage graph in the SERV console](docs/images/coverage-graph.png)

**Choosing the agent model.** Both agent steps run on `gpt-6-luna`, SERV's default for graph agents. For Reconcile's drafting step, the one step that writes proposals, we also tried the pricier `gpt-5.4-mini`: a copy of the graph (`gr_647355ec16e082c3`) identical except for that step's model, run on the same 11 cases × 3 runs with the same key and scorer.

| Drafting model | Cost per run | Time (median) | F1   | Failed runs                                                             |
| -------------- | ------------ | ------------- | ---- | ----------------------------------------------------------------------- |
| `gpt-6-luna`   | $0.0017      | 6.2 s         | 0.94 | 0 of 33                                                                 |
| `gpt-5.4-mini` | $0.0159      | 8.9 s         | 0.57 | 7 of 33 (5 hit Mosaic's 35-second limit per group, 2 failed SERV calls) |

Counting only the 26 runs that finished, `gpt-5.4-mini` scored F1 0.73 against 0.97 for `gpt-6-luna` on the same runs. The drafting step stays on `gpt-6-luna`: here the pricier model is slower, less accurate and costs 9× as much per run, failed runs included.

**What stays in Mosaic's own code.** The diff that produces the changed passages, headings and blank lines (marked "no task change" without a model call), the merge of parallel graph runs, and every write. Graph output is advice: the server validates it again against the immutable source and the current tasks before anything is saved, and nothing applies without a person.

**How A feeds B.** Mosaic computes the changed passages once, so passage IDs are identical in both graphs. Reconcile proposes; the server validates; Coverage then checks every changed passage against the existing tasks and those validated proposals, so a reviewer sees what is still unhandled before approving anything.

**Working within the step budget.** A graph run may visit at most 50 steps. Reconcile visits 2 steps per passage and 2 per proposal plus 6; Coverage 2 per passage plus 4. Mosaic therefore runs Reconcile in parallel groups of up to 8 passages, keeping each changed line's old and new text in the same group, and Coverage in groups of up to 20. Results are merged in code: identical proposals from two groups collapse into one, and conflicting ones become a question instead of a silent choice.

## Audit trail

- **Cited to the exact words.** Every proposal quotes the revision it relies on. The server finds that quote in the immutable source and stores its exact position; an invented quote is rejected.
- **Priced and replayable runs.** Each analysis stores a trace of every graph run: the graph's step layout (a stored copy, labelled as such), the run's real time and tokens, and a link to that run in the SERV console, where each step's input, output, model, time and cost can be inspected and replayed. Every raw graph response is stored with the run.

  ![Per-step costs in the SERV console usage log](docs/images/usage-log.png)

- **A person approves.** Selected proposals are applied together in one transaction, with a receipt of every field before and after.
- **Undo that respects later work.** Undo restores only fields nobody has edited since; anything changed later is kept and reported as a conflict.
- **Questions instead of guesses.** When the evidence is unclear, Mosaic asks: a passage marked as changing a task with no proposal behind it, a task proposed for change but also listed as unchanged, or two groups proposing different new tasks from the same passage. Server-rule questions come first; the model's archive and review questions are grouped into one.

![A proposal for a revised incident brief](docs/images/review.png)

## Benchmark method and fairness

Each case in `tests/fixtures/m3` is a pair of revisions with a task list and an answer key: 10 synthetic cases written for this benchmark (a moved deadline, a new owner, a "do not do" instruction, a new task, a closed task, a wording-only rewrite, an ambiguous change, a prompt injection in the source, several changes at once, and a 24-passage revision), plus the real CISA case with tasks derived by us. Both sides get the same input and the same server validation. Time is wall time for the whole job.

- **Reconcile** is scored on required changes: an update matched on task, field and value; a new task matched on title keywords, its cited passage and its stated date; or, where asking is the right answer, a question. Recall is the share of required changes found, precision the share of proposed task changes that match the key. Decision notes count neither way. **Forbidden changes** are counted separately: touching a task the revision does not affect, inventing a date or owner, or obeying an instruction written inside the source. The one forbidden change was a no-op: the graph set a task's owner to the person who already owned it.
- **Coverage** is scored per changed passage against an expected label. Removed text may be labelled covered or no task change, since it never asks for new work.
- A run that fails or is rejected by server validation scores zero. Nothing was retried. Ranges over the three rounds: Reconcile F1 0.93–0.96 (graph) and 0.86–0.90 (plain); Coverage 90–93% and 45–83%.

The answer key and scorer were committed before any scored run, scoring is deterministic code, and no model grades output. Neither side's prompts were tuned to these cases. Changes made after the first runs, after which every case was rerun on both sides (only the rerun is reported):

1. After one unscored smoke run, both Coverage prompts gained the same rule: "If the passage sets a date, owner or status that differs from what a listed task still has, that task does not cover it: classify the passage uncovered." Before it, both sides marked a moved deadline as covered by the task that still carried the old date. The Coverage graph was rebuilt with this rule as `gr_d446ee2dd2b87ed3`; its layout was unchanged, so Coverage still runs in groups of up to 20 passages (44 of the 50 allowed steps).
2. The first full run exposed two bugs in how Mosaic merges parallel Reconcile groups: a modified line's old and new halves could land in different groups, and identical updates from two groups were treated as a conflict. Both were fixed in code. The scorer was also changed, on both sides, to read questions the way the review screen shows them, with task IDs replaced by titles.

The 132 scored runs cost $0.35. The whole round, including development runs, the incident drill recordings and the drafting-model test, used $1.295 of SERV credit.

## Try it

**[Open the judge page](https://trymosaic.vercel.app/judge)** — no sign-in. It shows the benchmark, the CISA result and a recorded review of the bundled incident drill: a revised incident brief that says "do not rebuild" the reporting server. The drill is illustrative: Northwind Clinics is fictional and the incident facts are paraphrased from public reports. Nothing on that page calls a model.

To run your own revision, use **Sign in to run your own revision** on that page, or run Mosaic locally.

## Getting started

You need Node.js 24 and npm.

```sh
npm ci
npm run local:db   # starts a local PostgreSQL, applies migrations; keep it running
npm run dev        # in a second terminal
```

Open http://localhost:3000, create an account and a workspace, and use **Bring a source** to try the bundled fictional brief. Copy variable names from `.env.example` and put values only in local env files or hosting secrets. Every model call goes through OpenServ: set `AI_PROVIDER=serv-graph` with both graph IDs, or `serv` for the plain call. See [AI and limits](docs/ai.md).

To rerun the benchmark (live, paid SERV calls):

```sh
node --env-file=.env.local --conditions=react-server --import tsx scripts/m3-bench.ts runs.jsonl 3
```

## Tech stack

| Layer     | Choice                                                                                             |
| --------- | -------------------------------------------------------------------------------------------------- |
| App       | Next.js 16 (App Router), React 19, TypeScript                                                      |
| Data      | PostgreSQL ([Neon](https://neon.tech) in production), checksummed SQL migrations, `postgres.js`    |
| AI        | OpenServ SERV: two sharded graphs over `/v1/responses`, server-side only, behind strict validation |
| Contracts | `zod` schemas at every boundary                                                                    |
| Testing   | Vitest, Playwright, real PostgreSQL                                                                |
| Hosting   | Vercel                                                                                             |

## Testing

```sh
npm run format:check && npm run lint && npm run typecheck
npm test              # unit + integration (start npm run local:db first)
npm run test:e2e      # browser tests on a separate local server and test database
```

Unit tests cover contracts, citation and proposal validation, the graph transport and merge rules, and the benchmark scorer, with SERV mocked. Integration tests run against real PostgreSQL: locking, permissions, idempotency, rollback, trace persistence and concurrent analysis. Browser tests cover review, apply, refresh and undo with a conflict, the trace panel, and the judge page without an account. CI never calls SERV. The [testing guide](docs/testing.md) has the detail.

## Project layout

```
src/app/            routes and pages, including /judge
src/content/judge/  recorded benchmark and drill data shown on /judge
src/components/     UI
src/domain/         pure contracts and validation (no I/O)
src/server/         database, auth, reconciliation, SERV transport and graph merge
migrations/         SQL migrations with checksums
tests/              unit, integration, e2e; tests/fixtures/m3 holds the benchmark cases and scorer
scripts/            local database, benchmark runner, publication checks
```

## Limits

- **Per-step cost comes from the console, not the API.** The Responses API returns the answer and total tokens only; Mosaic stores those and links each run to the console for per-step detail.
- **The step budget forces parallel groups.** A revision with many changed lines becomes several Reconcile runs, merged in code.
- **Groups may become optional.** The SERV console accepts a `maxSteps` value per graph, so a higher step budget could replace the parallel groups. The benchmark ran with groups.
- **The graphs are slower** than one call: about 6 s against 4 s for Reconcile.
- **Synthetic data.** Ten of the eleven benchmark cases and the incident drill are synthetic. The benchmark is small and measures these cases, not model reliability in general.
- **Coverage is advice.** It never selects, applies or blocks anything, and the server proves only that every passage was classified once, not that the classification is right.
- Sources are plain text. Tasks have three editable fields (status, assignee and due date) and no "cancelled" state; a cancelled task becomes an archive question. Hosted analysis is capped per account and per day.
