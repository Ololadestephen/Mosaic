# AI and limits

The model proposes; it never writes. Server code validates every proposal and performs every change only after a person selects it.

## What is sent

Analysis sends the selected source revision, its explicit predecessor, the visible tasks and workspace member IDs and names to SERV, the configured provider. The analysis screen says this before you request it.

## How output is checked

- Source text is treated as untrusted data; instructions inside it carry no authority.
- The server validates task IDs, dates, fields, revisions and human-edit attribution, and rejects updates to completed or archived tasks.
- SERV returns citations as a revision ID and an exact quotation. The server searches only the authorized revision, rejects missing or ambiguous matches, derives UTF-16 offsets and runs the strict citation validator. A valid citation proves the passage exists, not that the interpretation is right, so review stays mandatory.
- Entries in "What stays as it is" that name a task the same proposal changes or creates are dropped.
- The prompt (`mosaic-reconcile-11`) proposes Done only for work the source says is finished. A task the source cancels, stops or replaces gets no update at all; its replacement is proposed as a new task and archiving it becomes a question.
- Blocked, incomplete, token-limited or invalid responses cannot create drafts. There are no automatic retries, repairs or provider fallbacks.

## Configuration

Use `AI_PROVIDER=serv`, the server-only `SERV_API_KEY` and `SERV_ANALYSIS_MODEL` (default `gpt-5.4-mini`). Analysis stays off unless `AI_ENABLED=true`, `AI_DAILY_BUDGET_USD` is above zero and both token prices are set — see `.env.example` for the documented `gpt-5.4-mini` prices, which include SERV Reasoning.

Requests use `reasoning_effort: "low"`, a strict `mosaic_proposal` JSON schema and at most two complete proposals. Bounded raw responses are stored on the protected analysis run for audit and never appear in API views or logs.

## Caps

Every hosted attempt is reserved atomically in PostgreSQL, only one SERV analysis runs at a time, and counts include failures and persist across restarts.

| Setting                       | Meaning                                           |
| ----------------------------- | ------------------------------------------------- |
| `AI_ALLOWED_ACCOUNT_IDS`      | Production allowlist of accounts that may analyze |
| `AI_ACCOUNT_TOTAL_CALL_LIMIT` | Lifetime attempts per account (at most 10)        |
| `AI_DAILY_CALL_LIMIT`         | Attempts per account per UTC day                  |
| `AI_HOSTED_ATTEMPT_LIMIT`     | Total hosted attempts (default 0, at most 100)    |

Raise a cap only under an explicit additional allowance. Set `AI_ENABLED=false` and redeploy to stop new analyses; requests already running stay bounded and counted.
