"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import {
  checkCoverage,
  type CoverageTarget,
  loadCoverageFingerprint,
} from "@/client/commands";
import type { Proposal } from "@/client/types";

type Result = Awaited<ReturnType<typeof checkCoverage>>;

export function CoverageReview({
  draft,
  workspaceId,
  target = `changes/${draft?.id}`,
}: {
  workspaceId: string;
} & (
  | { draft: Proposal; target?: undefined }
  | { draft?: undefined; target: CoverageTarget }
)) {
  // Stored coverage from the analysis's Coverage graph prefills the review
  // while its fingerprint still matches; a fresh check replaces it.
  const [graphChecked, setGraphChecked] = useState(
    Boolean(draft?.analysis?.graphCoverage),
  );
  const [result, setResult] = useState<Result | undefined>(
    draft?.analysis?.graphCoverage ?? undefined,
  );
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!result) return;
    let active = true;
    async function verify() {
      try {
        const current = await loadCoverageFingerprint(workspaceId, target);
        if (current.fingerprint === result?.fingerprint) return;
      } catch {
        // Hide a result if its freshness cannot be established.
      }
      if (active) {
        setResult(undefined);
        setError(
          "Coverage is no longer current. Check again after reviewing the latest changes.",
        );
      }
    }
    const timer = window.setInterval(() => {
      void verify();
    }, 10_000);
    window.addEventListener("focus", verify);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", verify);
    };
  }, [result, workspaceId, target]);

  async function run() {
    setPending(true);
    setError("");
    setResult(undefined);
    setGraphChecked(false);
    try {
      setResult(await checkCoverage(workspaceId, target));
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "The coverage check failed.",
      );
    } finally {
      setPending(false);
    }
  }

  const uncovered =
    result?.entries.filter(({ status }) => status === "uncovered") ?? [];
  const ordered = result && [
    ...uncovered,
    ...result.entries.filter(({ status }) => status !== "uncovered"),
  ];
  return (
    <section className="question-panel" aria-label="Revision coverage">
      <h3>Revision coverage</h3>
      <p>
        {draft
          ? "Check whether changed passages are addressed by existing tasks or proposals. This sends the revision changes and review context to OpenServ."
          : "Check whether each changed passage is addressed by an existing task. This sends the revision changes and the visible tasks to OpenServ."}
      </p>
      {/* Stored graph coverage is read-only and shows regardless; the live
          check stays gated on the account's coverage allowance. */}
      {(!draft || draft.coverageAvailable) && (
        <button disabled={pending} onClick={run}>
          {pending ? "Checking coverage…" : "Check coverage"}
        </button>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {result && (
        <>
          <p role="status">
            <b>
              {result.entries.length} classified · {uncovered.length} uncovered
            </b>
          </p>
          <p>
            SERV’s classifications are suggestions. Review the source before
            acting. This result is visible only in this review session.
          </p>
          {graphChecked && (
            <p>
              Checked by the Coverage graph during analysis — needs human
              review.
            </p>
          )}
          <ol>
            {ordered?.map((entry) => (
              <li key={entry.passage.id}>
                <b>
                  {entry.status === "uncovered"
                    ? "Uncovered"
                    : entry.status === "no_task_change"
                      ? "No task change"
                      : "Covered"}
                </b>
                <blockquote>“{entry.passage.text.trim()}”</blockquote>
                <p>{entry.reason}</p>
                <Link
                  href={`/app/sources/${entry.sourceId}?version=${entry.versionId}&start=${entry.passage.start}&end=${entry.passage.end}`}
                >
                  Source passage · v{entry.versionNumber}
                </Link>
                {entry.taskTitles.length > 0 && (
                  <p>Existing tasks · {entry.taskTitles.join(", ")}</p>
                )}
                {draft?.items &&
                  entry.proposalKeys.map((key) => (
                    <p key={key}>
                      <a
                        href={`#proposal-item-${draft.items.findIndex((item) => item.key === key)}`}
                      >
                        Proposed item{" "}
                        {draft.items.findIndex((item) => item.key === key) + 1}
                      </a>
                    </p>
                  ))}
              </li>
            ))}
          </ol>
        </>
      )}
    </section>
  );
}
