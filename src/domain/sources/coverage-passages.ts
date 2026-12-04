import { revisionRows } from "./passage-change";

export type CoveragePassage = {
  id: string;
  side: "previous" | "selected";
  start: number;
  end: number;
  text: string;
};

export function changedPassages(previous: string, selected: string) {
  const { before, after, coarse } = revisionRows(previous, selected);
  const passages: CoveragePassage[] = [];

  for (const [side, rows] of [
    ["previous", before],
    ["selected", after],
  ] as const) {
    for (const row of rows) {
      if (!row.changed || !row.text.trim()) continue;
      passages.push({
        id: `${side}:${row.start}`,
        side,
        start: row.start,
        end: row.start + row.text.length,
        text: row.text,
      });
    }
  }
  return { passages, coarse };
}

// One chunk helper for both SERV graphs: Reconcile visits 2n + 2p + 6 steps and
// Coverage 2n + 4 of the graphs' maxSteps=50 budget, so passages are grouped in
// bounded slices and each group gets its own graph call.
export function chunkPassages<T>(items: T[], size: number) {
  const groups: T[][] = [];
  for (let index = 0; index < items.length; index += size)
    groups.push(items.slice(index, index + size));
  return groups;
}

// Headings and blank lines never reach a coverage graph: they ask for no work,
// and a fixed no_task_change entry marks the skip instead. A line is
// structural when it is blank, a markdown heading, or a short heading-like
// phrase with no digits and no sentence punctuation.
const markdownHeading = /^#{1,6}\s/;
const sentenceEnd = /[.!?;:,]$/;
export function isStructuralLine(text: string) {
  const trimmed = text.trim();
  if (!trimmed) return true;
  if (markdownHeading.test(trimmed)) return true;
  return (
    trimmed.length <= 60 &&
    trimmed.split(/\s+/).length <= 6 &&
    !/\d/.test(trimmed) &&
    !sentenceEnd.test(trimmed) &&
    /^[A-Z]/.test(trimmed)
  );
}

const structuralReason =
  "Heading or blank line — skipped in code, no model call. Review it if it asks for work.";

export function structuralClassifications(passages: { id: string }[]) {
  return passages.map(({ id }) => ({
    passageId: id,
    status: "no_task_change" as const,
    reason: structuralReason,
    proposalKeys: [] as string[],
    taskIds: [] as string[],
  }));
}

export function splitStructuralPassages<T extends { id: string; text: string }>(
  passages: T[],
) {
  const model = passages.filter(({ text }) => !isStructuralLine(text));
  const structural = structuralClassifications(
    passages.filter(({ text }) => isStructuralLine(text)),
  );
  return { model, structural };
}
