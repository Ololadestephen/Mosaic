import { revisionRows } from "./passage-change";

export type CoveragePassage = {
  id: string;
  side: "previous" | "selected";
  start: number;
  end: number;
  text: string;
  // Index of the diff hunk the passage sits in: a maximal run of changed
  // lines framed by the same pair of unchanged anchor lines on both sides.
  hunk: number;
};

export function changedPassages(previous: string, selected: string) {
  const { before, after, coarse, matches } = revisionRows(previous, selected);
  const passages: CoveragePassage[] = [];

  // Walk the matched anchors in order; the changed rows between two
  // consecutive anchors on each side belong to the same hunk.
  const beforeHunk = new Array<number>(before.length).fill(-1);
  const afterHunk = new Array<number>(after.length).fill(-1);
  let hunk = 0;
  let beforeIndex = 0;
  let afterIndex = 0;
  for (const [anchorBefore, anchorAfter] of [...matches].sort(
    ([left], [right]) => left - right,
  )) {
    for (let index = beforeIndex; index < anchorBefore; index += 1)
      beforeHunk[index] = hunk;
    for (let index = afterIndex; index < anchorAfter; index += 1)
      afterHunk[index] = hunk;
    if (anchorBefore > beforeIndex || anchorAfter > afterIndex) hunk += 1;
    beforeIndex = anchorBefore + 1;
    afterIndex = anchorAfter + 1;
  }
  for (let index = beforeIndex; index < before.length; index += 1)
    beforeHunk[index] = hunk;
  for (let index = afterIndex; index < after.length; index += 1)
    afterHunk[index] = hunk;

  for (const [side, rows, hunks] of [
    ["previous", before, beforeHunk],
    ["selected", after, afterHunk],
  ] as const) {
    for (const [index, row] of rows.entries()) {
      if (!row.changed || !row.text.trim()) continue;
      passages.push({
        id: `${side}:${row.start}`,
        side,
        start: row.start,
        end: row.start + row.text.length,
        text: row.text,
        hunk: hunks[index],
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

// Reconcile groups must keep a modified line's removed and added halves
// together: changedPassages lists every previous-side passage before every
// selected-side one, so plain slices split pairs across groups and the same
// change gets proposed twice. Groups pack whole hunks in hunk order (each
// hunk's previous passages before its selected ones) up to the size bound.
export function chunkPassagesByHunk<T extends { hunk: number }>(
  passages: T[],
  size: number,
) {
  const byHunk = new Map<number, T[]>();
  for (const passage of passages) {
    const bucket = byHunk.get(passage.hunk) ?? [];
    bucket.push(passage);
    byHunk.set(passage.hunk, bucket);
  }
  const groups: T[][] = [];
  let current: T[] = [];
  for (const [, bucket] of [...byHunk].sort(
    ([left], [right]) => left - right,
  )) {
    if (current.length && current.length + bucket.length > size) {
      groups.push(current);
      current = [];
    }
    if (bucket.length > size) {
      // A hunk wider than a group has to split; consecutive chunks keep the
      // halves as close together as the bound allows.
      for (let index = 0; index < bucket.length; index += size)
        groups.push(bucket.slice(index, index + size));
      continue;
    }
    current.push(...bucket);
  }
  if (current.length) groups.push(current);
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
