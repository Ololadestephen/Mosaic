# Mosaic on SERV Graph Sharding: build plan

SERV Hackathon 02 Expansion Round, 1–15 December 2026. Everything below is planned work. A milestone counts as done only when its gate has been met and recorded.

## Pitch

When a policy changes, Mosaic shows which tasks the change breaks, and every step of the ruling can be replayed and priced.

Target use: regulated change management. A policy, regulation or incident brief is revised, and the compliance task list has to follow it. The product loop stays the same: source → cited proposal → human review → authorised execution → verification → conflict-aware undo.

## Architecture: two sharded SERV graphs

SERV compiles a system prompt into a graph made of Script nodes (code, no model), Decision nodes (Jev, a typed classifier) and Agent nodes (a constrained LLM call, each node with its own model). Mosaic calls each graph by its `gr_` id.

**Graph A: Reconcile (revision → proposals).** Replaces Gemini as the default proposal path.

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
- Gemini stays available as a fallback provider, off by default.

## Milestones and gates

Each milestone ends with a local commit and a report at its gate. Nothing is deployed, pushed or posted without explicit approval.

### Milestone 0: plan

Write this plan and its gates into the repo.
**Gate:** this file is committed and sent for review before any code is written.

### Milestone 1: `serv-graph` provider

Paste the reconcile and coverage prompts into the SERV console and record both `gr_` ids. Add a `serv-graph` provider that calls them, with Gemini as a fallback that is off by default. Endpoint, request shape, trace format and pricing are taken from the console or docs and never guessed.
**Gate:** one real end-to-end run on the incident drill.

### Milestone 2: chained graphs and trace panel

Feed Graph A's output into Graph B. For every step, store node type, model, time and cost on the analysis run, and show them in a trace panel on the review screen.
**Gate:** tests pass and the trace panel renders.

### Milestone 3: cost measurement and judge page

Measure the cost of the graph path against the current Gemini path on 10 synthetic revisions (test fixtures, labelled as synthetic wherever they are reported) and record the numbers in the README. Build a judge page on the incident drill that needs no login.
**Gate:** the judge page works without an account.

### Milestone 4: README

Rewrite the README around regulated change management, with a Graph Sharding section and the cost table.
**Gate:** the README is approved.

### Milestone 5: X post draft

Draft the X post: a console screenshot, both graphs, the node split, the cost difference, and tags for @openservai and @open_founder.
**Gate:** the draft is handed over. The maintainer posts it and submits the form.

## Rules for the build

- Commit locally after every working change. Never leave uncommitted work at the end of a session. Commits are signed.
- Private notes, planning files, credentials and evidence never enter Git.
- Count every live SERV call against an agreed budget. CI never calls SERV.
- Run the desloppify scan on the application before nontrivial changes, and run the project checks before each commit.
