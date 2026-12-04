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
