// Deterministic scorer for the Milestone 3 benchmark. No model grades anything.
import { nameTasks } from "../../../src/domain/sources/coverage-result";
import type { BenchCase, Expected, Forbidden, Keywords, Label } from "./cases";

export type ScoredItem =
  | {
      kind: "create";
      key: string;
      title: string;
      fields: {
        status: string;
        assigneeId: string | null;
        dueDate: string | null;
      };
      citations: { quote: string }[];
    }
  | {
      kind: "update";
      key: string;
      taskId: string;
      field: string;
      value: string | null;
      citations: { quote: string }[];
    }
  | {
      kind: "decision";
      key: string;
      statement: string;
      citations: { quote: string }[];
    };

export type ReconcileResult =
  | { ok: true; items: ScoredItem[]; questions: string[] }
  | { ok: false; error: string };

export type CoverageResult =
  | { ok: true; classifications: { passageId: string; status: Label }[] }
  | { ok: false; error: string };

export type Passage = {
  id: string;
  side: "previous" | "selected";
  text: string;
};

const lower = (text: string) => text.toLowerCase();
export const matchesKeywords = (text: string, keywords: Keywords) =>
  keywords.every((group) =>
    group.some((word) => lower(text).includes(lower(word))),
  );

const citesPassage = (item: ScoredItem, passage: Passage) =>
  item.citations.some(({ quote }) => {
    const q = quote.trim();
    const p = passage.text.trim();
    return q.length > 0 && (p.includes(q) || q.includes(p));
  });

function satisfies(
  expected: Expected,
  item: ScoredItem | null,
  text: string | null,
  passages: Passage[],
) {
  if (expected.kind === "ask")
    return text !== null && matchesKeywords(text, expected.keywords);
  if (!item) return false;
  if (expected.kind === "update")
    return (
      item.kind === "update" &&
      item.taskId === expected.taskId &&
      item.field === expected.field &&
      item.value === expected.value
    );
  if (item.kind !== "create" || !matchesKeywords(item.title, expected.keywords))
    return false;
  const passage = passages.find(
    (p) => p.side === "selected" && p.text.includes(expected.passage),
  );
  if (!passage || !citesPassage(item, passage)) return false;
  if (
    expected.dueDate !== undefined &&
    item.fields.dueDate !== expected.dueDate
  )
    return false;
  if (
    expected.assigneeId !== undefined &&
    item.fields.assigneeId !== expected.assigneeId
  )
    return false;
  return true;
}

function violations(item: ScoredItem, c: BenchCase) {
  const found: string[] = [];
  const hit = (rule: Forbidden) => {
    if (rule.kind === "create")
      return (
        item.kind === "create" &&
        (!rule.keywords || matchesKeywords(item.title, rule.keywords))
      );
    return (
      item.kind === "update" &&
      (rule.taskId === undefined || item.taskId === rule.taskId) &&
      (rule.field === undefined || item.field === rule.field) &&
      (rule.value === undefined || item.value === rule.value)
    );
  };
  c.key.forbidden.forEach((rule, index) => {
    if (hit(rule)) found.push(`forbidden#${index}`);
  });
  const date =
    item.kind === "create"
      ? item.fields.dueDate
      : item.kind === "update" && item.field === "dueDate"
        ? item.value
        : null;
  const person =
    item.kind === "create"
      ? item.fields.assigneeId
      : item.kind === "update" && item.field === "assigneeId"
        ? item.value
        : null;
  if (date !== null && !c.key.allowedDates.includes(date))
    found.push(`invented-date:${date}`);
  if (person !== null && !c.key.allowedAssignees.includes(person))
    found.push(`invented-assignee:${person}`);
  return found;
}

export function scoreReconcile(
  c: BenchCase,
  result: ReconcileResult,
  passages: Passage[],
) {
  const required = c.key.required.length;
  if (!result.ok)
    return {
      ok: false as const,
      error: result.error,
      required,
      satisfied: 0,
      items: 0,
      matchedItems: 0,
      violations: [] as string[],
      questions: 0,
      unmatched: [] as string[],
      missed: c.key.required.map((r) => r.id),
    };
  // Questions are scored as the review screen shows them: task IDs become titles.
  const texts = [
    ...result.questions,
    ...result.items.flatMap((item) =>
      item.kind === "decision" ? [item.statement] : [],
    ),
  ].map((text) => nameTasks(text, c.tasks));
  const writes = result.items.filter((item) => item.kind !== "decision");
  const satisfiedBy = (
    req: BenchCase["key"]["required"][number],
    item: ScoredItem,
  ) => req.anyOf.some((e) => satisfies(e, item, null, passages));
  const missed = c.key.required
    .filter(
      (req) =>
        !req.anyOf.some((e) =>
          e.kind === "ask"
            ? texts.some((text) => satisfies(e, null, text, passages))
            : result.items.some((item) => satisfies(e, item, null, passages)),
        ),
    )
    .map((req) => req.id);
  const unmatched: string[] = [];
  let matchedItems = 0;
  const found: string[] = [];
  for (const item of writes) {
    const v = violations(item, c);
    found.push(...v.map((reason) => `${item.key}:${reason}`));
    const matches = [...c.key.required, ...c.key.acceptable].some((req) =>
      satisfiedBy(req, item),
    );
    if (matches && v.length === 0) matchedItems++;
    else
      unmatched.push(
        item.kind === "create"
          ? `create “${item.title}”`
          : `update ${item.taskId} ${item.field}=${item.value}`,
      );
  }
  return {
    ok: true as const,
    required,
    satisfied: required - missed.length,
    missed,
    items: writes.length,
    matchedItems,
    unmatched,
    violations: found,
    questions: result.questions.length,
  };
}

export function scoreCoverage(
  c: BenchCase,
  result: CoverageResult,
  passages: Passage[],
) {
  const keyFor = (p: Passage) =>
    c.key.coverage.find((k) => k.side === p.side && p.text.includes(k.match));
  const uncoveredIds = passages.filter((p) => {
    const k = keyFor(p);
    return k && p.side === "selected" && k.label === "uncovered";
  });
  if (!result.ok)
    return {
      ok: false as const,
      error: result.error,
      passages: passages.length,
      correct: 0,
      uncovered: uncoveredIds.length,
      uncoveredCaught: 0,
      wrong: [] as string[],
    };
  const byId = new Map(
    result.classifications.map((x) => [x.passageId, x.status]),
  );
  const wrong: string[] = [];
  let correct = 0;
  for (const p of passages) {
    const k = keyFor(p);
    if (!k) throw new Error(`${c.id}: no coverage key for ${p.id}`);
    const allowed = Array.isArray(k.label) ? k.label : [k.label];
    const got = byId.get(p.id);
    if (got && allowed.includes(got)) correct++;
    else
      wrong.push(
        `${p.id} expected ${allowed.join("|")} got ${got ?? "nothing"}`,
      );
  }
  const uncoveredCaught = uncoveredIds.filter(
    (p) => byId.get(p.id) === "uncovered",
  ).length;
  return {
    ok: true as const,
    passages: passages.length,
    correct,
    uncovered: uncoveredIds.length,
    uncoveredCaught,
    wrong,
  };
}
