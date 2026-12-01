# Mosaic on SERV Graph Sharding: build plan

SERV Hackathon 02 Expansion Round, 1–15 December 2026. Everything below is planned work. A milestone counts as done only when its gate has been met and recorded.

## Pitch

When a policy changes, Mosaic shows which tasks the change breaks, and every step of the ruling can be replayed and priced.

Default target use (confirmed at the pitch review before Milestone 4): regulated change management. A policy, regulation or incident brief is revised, and the compliance task list has to follow it. The product loop stays the same: source → cited proposal → human review → authorised execution → verification → conflict-aware undo.

## Architecture: two sharded SERV graphs

SERV compiles a system prompt into a graph made of Script nodes (code, no model), Decision nodes (Jev, a typed classifier) and Agent nodes (a constrained LLM call, each node with its own model). Mosaic calls each graph by its `gr_` id.

**Graph A: Reconcile (revision → proposals).** The default proposal path.

| Step                                                                  | Node     | Model        |
| --------------------------------------------------------------------- | -------- | ------------ |
| Diff revisions into changed passages                                  | Script   | none         |
| Classify each passage: no change / affects task / new task / question | Decision | Jev          |
| Draft the task proposal with an exact quote                           | Agent    | larger model |
| Check the quote exists, IDs are valid, no Done for cancelled work     | Script   | none         |
| Quality check: does the proposal follow the passage                   | Agent    | small model  |

**Graph B: Coverage (is every changed passage handled?).** The existing SERV coverage check, now sharded.

| Step                                   | Node     | Model       |
| -------------------------------------- | -------- | ----------- |
| Pair passages with tasks and proposals | Script   | none        |
| covered / uncovered / no_task_change   | Decision | Jev         |
| Describe the missing follow-up         | Agent    | small model |

Graph A's output feeds Graph B. These invariants still hold:

- Mosaic's server code validates every graph output again: quotes, IDs, one classification per passage. Model output never grants authority.
- Human approval, execution and conflict-aware undo stay in deterministic server code.
- A coverage result is advice. It never selects, applies or blocks anything.
- Every model call in Mosaic goes through OpenServ. There is no Gemini, OpenRouter or other outside model path. If a step can't run on SERV, that is raised before any outside call is kept.
- A plain single-model SERV call (`serv` provider) does the same reconcile and coverage jobs without graphs. It is the Milestone 3 baseline.

## Budget

$10 of SERV credit for this round. Spend is logged at every gate, and work stops for approval at $8.

## Milestones and gates

Each milestone ends with a local commit and a report at its gate. Nothing is deployed, pushed or posted without explicit approval.

### Milestone 0: plan

Write this plan and its gates into the repo.
**Gate:** this file is committed and sent for review before any code is written.

### Milestone 1: `serv-graph` provider

Remove Gemini and OpenRouter completely: code, configuration, keys and tests. Add the plain `serv` provider. Paste the reconcile and coverage prompts into the SERV console, record both `gr_` ids, and add a `serv-graph` provider that calls them. Endpoint, request shape, trace format and pricing are taken from the console or docs and never guessed.
**Gate:** one real end-to-end run on the incident drill.

### Milestone 2: chained graphs and trace panel

Feed Graph A's output into Graph B. For every step, store node type, model, time and cost on the analysis run, and show them in a trace panel on the review screen.
**Gate:** tests pass and the trace panel renders.

### Milestone 3: performance per dollar and judge page

Run the two sharded graphs and one plain SERV model call doing the same job on the same inputs: 10 synthetic revisions (test fixtures with expected outcomes written in advance, labelled as synthetic wherever reported) plus the real CISA CrowdStrike case. Report cost per run, time per run and accuracy for both paths in the README. Build a judge page on the incident drill that needs no login.
**Gate:** the judge page works without an account.

### Pitch review (before Milestone 4)

Re-read OpenServ's judging rules and founders' posts, and propose the pitch that fits them best. Regulated change management is the default unless a stronger fit is found, such as an audit trail or a payment guard.
**Gate:** the pitch is approved before the README is rewritten.

### Milestone 4: README

Rewrite the README around the approved pitch, with a Graph Sharding section and the cost table.
**Gate:** the README is approved.

### Milestone 5: X post draft

Draft the X post: a console screenshot, both graphs, the node split, the cost difference, and tags for @openservai and @open_founder.
**Gate:** the draft is handed over. The maintainer posts it and submits the form.

## Rules for the build

- Commit locally after every working change. Never leave uncommitted work at the end of a session. Commits are signed.
- Private notes, planning files, credentials and evidence never enter Git.
- Count every live SERV call against an agreed budget. CI never calls SERV.
- Run the desloppify scan on the application before nontrivial changes, and run the project checks before each commit.
