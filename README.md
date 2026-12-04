# Mosaic

**When a brief changes, Mosaic shows exactly which tasks it changes, cites the words that justify each change, and applies only what you approve.**

[![Checks](https://github.com/Ololadestephen/Mosaic/actions/workflows/checks.yml/badge.svg)](https://github.com/Ololadestephen/Mosaic/actions/workflows/checks.yml)
[![TestSprite PR preview](https://github.com/Ololadestephen/Mosaic/actions/workflows/testsprite-pr.yml/badge.svg)](https://github.com/Ololadestephen/Mosaic/actions/workflows/testsprite-pr.yml)
[![TestSprite API](https://github.com/Ololadestephen/Mosaic/actions/workflows/testsprite-api.yml/badge.svg)](https://github.com/Ololadestephen/Mosaic/actions/workflows/testsprite-api.yml)

`31 TestSprite App checks on every PR` · `4 pinned strict TestSprite cases (required)` · `4 TestSprite API tests against production` · `179 unit` · `73 PostgreSQL` · `23 browser`

[Live app](https://trymosaic.vercel.app) · [How it works](#how-it-works) · [Testing](docs/testing.md) · [AI and limits](docs/ai.md) · [Operations](docs/operations.md)

![Mosaic landing page](docs/images/landing.png)

## Why

Plans are written against a brief, a policy or an incident report. When that source is revised, someone has to work out which tasks it now contradicts, and that work is usually done from memory. Tasks quietly go stale, cancelled work gets marked done, and nobody can say why a date moved.

Mosaic keeps every revision of a source, compares it with the one before, and proposes the task changes the new wording implies. Each proposal quotes the exact passage it relies on. Nothing changes until a person selects it, and every applied change can be undone without overwriting work done since.

## How it works

1. **Bring a source.** Paste a brief and keep adding revisions. Each revision is immutable, and a revision names the one it replaces.
2. **Review the change.** Compare the two versions side by side and read the proposals: status, assignee and due-date updates, new tasks, and open questions. Each one links to the exact quoted passage.
3. **Apply what you choose.** Selected proposals are applied together in one transaction, and a receipt records every field before and after.
4. **Undo safely.** Undo restores only the fields nobody has edited since. Anything changed later is kept and reported as a conflict.

![A proposal for a revised incident brief](docs/images/review.png)

_From the bundled incident drill: the revised brief says "do not rebuild" the reporting server. Mosaic proposes the replacement task, asks whether to archive the cancelled one, and does not mark it done._

## Features

- **Cited proposals.** The server checks that every quotation exists in the selected revision and derives its exact offsets; an invented quote is rejected.
- **Human approval.** The model can only propose. Deterministic server code validates and performs every write.
- **Conflict-aware undo.** Field-level lineage means undo never overwrites a later edit.
- **Source history.** Immutable revisions with side-by-side comparison, and evidence links from each task.
- **Workspaces and roles.** Isolated workspaces with owner, editor and viewer access and private sources.
- **Durable activity.** An execution journal with idempotent apply and undo that survive refreshes and retries.

![Task board](docs/images/board.png)

## Try it

The hosted app is at **[trymosaic.vercel.app](https://trymosaic.vercel.app)**. Registration there is closed. Hackathon judges receive a private lobby link: picking a seat signs you into that seat's synthetic workspaces, including the incident drill shown above, with a small allowance of live analyses. [Operations](docs/operations.md#judge-access) explains how access works.

To run it yourself, see [Getting started](#getting-started).

## Tech stack

| Layer     | Choice                                                                                                   |
| --------- | -------------------------------------------------------------------------------------------------------- |
| App       | Next.js 16 (App Router), React 19, TypeScript                                                            |
| Data      | PostgreSQL ([Neon](https://neon.tech) in production), checksummed SQL migrations, `postgres.js`          |
| AI        | OpenServ (SERV) inference, server-side only, behind strict validation                                    |
| Contracts | `zod` schemas at every boundary                                                                          |
| UI        | Hand-written CSS, `lucide-react` icons, `motion`, adapted [React Bits](https://reactbits.dev) components |
| Testing   | Vitest, Playwright, real PostgreSQL, [TestSprite](https://www.testsprite.com) (UI, API and GitHub App)   |
| Hosting   | Vercel; deploys only `main` and one provisioned preview branch                                           |

## Getting started

You need Node.js 24 and npm.

```sh
npm ci
npm run local:db   # starts a local PostgreSQL, applies migrations; keep it running
npm run dev        # in a second terminal
```

Open http://localhost:3000, create an account and a workspace, and use **Bring a source** to try the bundled fictional brief. Collaborators register their own accounts; an owner can then add them by email as editors or viewers.

Copy variable names from `.env.example` and put values only in local env files or hosting secrets. Live analysis is off unless you configure a provider; see [AI and limits](docs/ai.md).

## What the test suite covers

Every pull request runs the whole suite before it can merge, and production is tested after every merge and nightly.

- **Sign-in and access:** unknown credentials are refused, registration stays closed, repeated failed sign-ins lock sign-in for up to 15 minutes, signed-out visitors are sent to sign-in, and judge lobby and access links are refused when made up and removed from the address bar.
- **Permissions and isolation:** each workspace sees only its own work, viewers cannot edit tasks or apply proposals, and every state-changing request must come from the app's own origin.
- **Sources:** revisions are immutable, two versions can be compared side by side, and citation links open the exact passage.
- **AI proposals:** every quotation must exist word for word in the selected revision, completed tasks are never changed, cancelled work is not marked done, and the preview never calls live AI.
- **Review and apply:** only the selected changes are applied, in one step, with a before-and-after receipt that survives a refresh and a retried request.
- **Undo:** untouched fields are restored and anything edited since is kept and reported as a conflict.
- **Data integrity:** real PostgreSQL tests cover locking, rollback, simultaneous seat claims and the production database role's limited permissions.

### By layer

| Layer                                   | What it covers                                                                                                                  | Where it runs                       |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| Unit                                    | Contracts, citation and proposal validation, prompts, provider failure handling (mocked HTTP)                                   | Every PR                            |
| Integration                             | Real PostgreSQL: locking, permissions, idempotency, rollback, the production runtime role's privileges                          | Every PR                            |
| Browser                                 | Full lifecycle with labelled fixtures: review → apply → refresh → undo with a conflict                                          | Every PR                            |
| TestSprite strict suite (required)      | Four pinned scripts against the exact PR preview, including the stateful apply/undo fixture                                     | Every PR, blocks merge              |
| TestSprite GitHub App (`TestSprite V3`) | 31 checks: public pages and access boundaries, plus signed-in board, sources, review and viewer limits (not pinned to a commit) | Every PR preview deployment         |
| TestSprite API                          | Health and headers, origin guard, signed-out rejection, sign-in validation and rate limits                                      | Production, every merge and nightly |

`main` is protected: five required checks, including `TestSprite V3` and the strict TestSprite suite, must pass and admins cannot bypass them. The [testing guide](docs/testing.md) explains how each suite proves it ran the reviewed code against the right commit.

### Run it locally

```sh
npm run format:check && npm run lint && npm run typecheck
npm test              # unit + integration (start npm run local:db first)
npm run test:e2e      # browser tests on a separate local server and test database
npm run build && npm run check:package
```

## Project layout

```
src/app/            routes and pages
src/components/     UI, including adapted React Bits components in components/bits
src/domain/         pure contracts and validation (no I/O)
src/server/         database, auth, reconciliation, AI providers
migrations/         SQL migrations with checksums
tests/              unit, integration, e2e and TestSprite API tests
scripts/            local database, access links, publication checks, TestSprite tooling
```

## Benchmark: sharded graphs vs one plain SERV call

Each job was run 3 times on each of 11 cases (`tests/fixtures/m3`): 10 synthetic revisions written for this benchmark, plus the real CISA CrowdStrike alert (24 → 26 July 2024 snapshots, with tasks derived by us). "Graph" is Mosaic's Reconcile or Coverage graph on SERV; "plain" is one `gpt-5.4-mini` call on SERV doing the same job, with Mosaic's existing prompt. Both sides get the same input and the same server validation. Cost is the real per-request cost from the SERV console usage log, not a token estimate. Time is wall time for the whole job.

| Job       | Approach | Cost per run | Time per run (median) | Accuracy (range over the 3 rounds)                                  | Forbidden changes | Rejected by validation |
| --------- | -------- | ------------ | --------------------- | ------------------------------------------------------------------- | ----------------- | ---------------------- |
| Reconcile | Graph    | $0.0017      | 6.2 s                 | F1 0.94 (0.93–0.96); recall 92%, precision 97%                      | 1 of 33 runs      | 0 of 33                |
| Reconcile | Plain    | $0.0038      | 3.9 s                 | F1 0.88 (0.86–0.90); recall 79%, precision 100%                     | 0                 | 1 of 33                |
| Coverage  | Graph    | $0.0010      | 4.0 s                 | 92% of passages correct (90–93%); 100% of uncovered passages caught | –                 | 0 of 33                |
| Coverage  | Plain    | $0.0039      | 3.6 s                 | 70% of passages correct (45–83%); 77% of uncovered passages caught  | –                 | 4 of 33                |

Per dollar, Reconcile on graphs costs 2.2× less than the plain call and finds more of the required changes; Coverage on graphs costs 3.9× less and is more accurate. The graphs are slower: Reconcile takes about 2.2 s longer in median, Coverage about 0.4 s. The 132 scored runs cost $0.35 in total.

How accuracy is scored:

- Reconcile: each case lists required changes (an update matched on task, field and value; a new task matched on title keywords, its cited passage and stated date; or, where the right answer is to ask, a question). Recall is the share of required changes found, and precision the share of proposed task changes that match the key. Decision notes are not counted either way. Forbidden changes are listed separately: touching a task the revision does not affect, an invented date or owner, or obeying an instruction written inside the source. The one forbidden change was a no-op: the graph set a task's owner to the person who already owned it.
- Coverage: every changed passage has an expected label. Removed text may be labelled covered or no task change, since it never asks for new work.
- A run that fails or is rejected by server validation scores zero; nothing was retried.

### Fairness

The answer key and scorer were committed before any scored run, and scoring is deterministic code; no model grades output. Neither side's prompts were tuned to these cases. Two kinds of change were made after the first runs, and every case was rerun on both sides afterwards; only the rerun is reported:

1. After one unscored smoke run, both Coverage prompts gained the same rule: "If the passage sets a date, owner or status that differs from what a listed task still has, that task does not cover it: classify the passage uncovered." Before it, both sides marked a moved deadline as covered by the task that still carried the old date. The Coverage graph was rebuilt with this rule as `gr_d446ee2dd2b87ed3`; its layout and step budget were unchanged, so Coverage still runs in groups of up to 20 passages (2 × 20 + 4 = 44 of the 50 allowed steps).
2. The first full run exposed two bugs in how Mosaic merges parallel Reconcile groups, both on the graph side: a modified line's removed and added halves could land in different groups, and identical updates from two groups were treated as a conflict. Groups now keep whole diff hunks together (up to 8 passages), and identical updates are merged. The scorer was also changed, on both sides, to read questions the way the review screen shows them, with task IDs replaced by task titles.

## Limitations

- Live AI quality has been checked on a few real runs of one scenario; that is not evidence of broad model reliability. Fixtures and mocks test the application, not the model.
- Sources are plain text. There is no email verification, password recovery or invitation email.
- Tasks have three editable fields (status, assignee and due date) and no "cancelled" state; a cancelled task becomes an archive question.
- Hosted analysis is deliberately capped per account and per day.
