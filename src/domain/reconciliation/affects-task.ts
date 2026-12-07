// A passage the reconcile graph labels affects_task must be backed by an item
// that cites it; otherwise a human has to reconcile the conflict. This rule
// only removes items or adds questions — it never invents a change.
import { stemmedTokenSet } from "./questions";

type Item = {
  key: string;
  kind: "create" | "update" | "decision";
  taskId?: string | null;
  citations: { passageId: string | null; quote: string }[];
};
type LabelledPassage = {
  id: string;
  text: string;
  label: string;
  side?: "previous" | "selected";
  hunk?: number;
};

export const clip = (text: string) => text.trim().slice(0, 300);

export function cites(
  citation: { passageId: string | null; quote: string },
  passage: { id: string; text: string },
) {
  if (citation.passageId !== null) return citation.passageId === passage.id;
  return (
    passage.text.includes(citation.quote) ||
    citation.quote.includes(passage.text.trim())
  );
}

export function enforceAffectedPassageBacking<T extends Item>(input: {
  items: T[];
  questions: string[];
  ruleQuestions: string[];
  preserved: string[];
  passages: LabelledPassage[];
  // The full changed-passage diff: the selected-side counterpart the graph
  // never labelled can still back a previous-side affects_task passage.
  allPassages?: { id: string; text: string; side: string; hunk: number }[];
  tasks: { id: string; title: string }[];
}) {
  const tasks = new Map(input.tasks.map((task) => [task.id, task]));
  const preservedTitles = new Set(input.preserved);
  const items: T[] = [...input.items];
  const ruleQuestions = [...input.ruleQuestions];
  const siblings = input.allPassages ?? input.passages;
  const updateCites = (passage: LabelledPassage) => (item: T) =>
    item.kind === "update" &&
    item.citations.some((citation) => cites(citation, passage));
  // The removed half of a modified line is backed when the change cites its
  // selected-side counterpart — the same hunk and enough shared wording that
  // an unrelated removal in a coarse hunk does not count.
  const siblingOverlap = (
    removed: LabelledPassage,
    sibling: { text: string },
  ) => {
    const removedTokens = stemmedTokenSet(removed.text);
    if (!removedTokens.size) return false;
    const siblingTokens = stemmedTokenSet(sibling.text);
    const shared = [...removedTokens].filter((token) =>
      siblingTokens.has(token),
    ).length;
    return shared / removedTokens.size >= 0.3;
  };
  const backingPassages = (passage: LabelledPassage) =>
    passage.side === "previous" && passage.hunk !== undefined
      ? [
          passage,
          ...siblings.filter(
            (other) =>
              other.hunk === passage.hunk &&
              other.side === "selected" &&
              siblingOverlap(passage, other),
          ),
        ]
      : [passage];
  const anyCites = (passage: LabelledPassage) => (item: T) =>
    (item.kind === "create" || item.kind === "update") &&
    item.citations.some((citation) =>
      backingPassages(passage).some((backed) => cites(citation, backed)),
    );

  for (const passage of input.passages.filter(
    ({ label }) => label === "affects_task",
  )) {
    for (const item of items.filter(updateCites(passage))) {
      const task = item.taskId ? tasks.get(item.taskId) : undefined;
      if (task && preservedTitles.has(task.title)) {
        items.splice(items.indexOf(item), 1);
        ruleQuestions.push(
          `This passage changes “${task.title}”, but the task was also listed as unchanged: “${clip(passage.text)}”. Should the task change?`,
        );
      }
    }
    if (!items.some(anyCites(passage)))
      ruleQuestions.push(
        `This passage may change an existing task, but no change was proposed: “${clip(passage.text)}”. Which task should change?`,
      );
  }
  return { ...input, items, ruleQuestions };
}
