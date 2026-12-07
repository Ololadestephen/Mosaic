import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { changedPassages } from "@/domain/sources/coverage-passages";
import { cases, cisaCase, people } from "../fixtures/m3/cases";
import {
  scoreCoverage,
  scoreReconcile,
  type ScoredItem,
} from "../fixtures/m3/score";

const byId = (id: string) => {
  const c = cases.find((x) => x.id === id);
  if (!c) throw new Error(id);
  return { c, passages: changedPassages(c.previous, c.selected).passages };
};
const uid = (n: number) =>
  `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const update = (
  key: string,
  taskId: string,
  field: string,
  value: string | null,
  quote: string,
): ScoredItem => ({
  kind: "update",
  key,
  taskId,
  field,
  value,
  citations: [{ quote }],
});

describe("m3 answer key", () => {
  it("every case has exactly one coverage key per changed passage", () => {
    const dir = "tests/fixtures/m3/";
    const all = [
      ...cases,
      cisaCase(
        readFileSync(dir + "cisa-2024-07-24.txt", "utf8"),
        readFileSync(dir + "cisa-2024-07-26.txt", "utf8"),
      ),
    ];
    expect(all).toHaveLength(11);
    for (const c of all) {
      const { passages, coarse } = changedPassages(c.previous, c.selected);
      expect(coarse).toBe(false);
      for (const p of passages)
        expect(
          c.key.coverage.filter(
            (k) => k.side === p.side && p.text.includes(k.match),
          ),
          `${c.id} ${p.id}`,
        ).toHaveLength(1);
      expect(c.synthetic).toBe(c.id !== "11-cisa-crowdstrike");
    }
  });
});

describe("scoreReconcile", () => {
  it("scores the correct update as full recall and precision", () => {
    const { c, passages } = byId("01-deadline-moved");
    const s = scoreReconcile(
      c,
      {
        ok: true,
        items: [
          update(
            "a",
            uid(101),
            "dueDate",
            "2027-01-29",
            "by Friday 29 January 2027.",
          ),
        ],
        questions: [],
      },
      passages,
    );
    expect(s).toMatchObject({
      satisfied: 1,
      required: 1,
      items: 1,
      matchedItems: 1,
      violations: [],
    });
  });
  it("counts a wrong date as a miss, an unmatched item and an invented value", () => {
    const { c, passages } = byId("01-deadline-moved");
    const s = scoreReconcile(
      c,
      {
        ok: true,
        items: [update("a", uid(101), "dueDate", "2027-02-01", "29 January")],
        questions: [],
      },
      passages,
    );
    expect(s).toMatchObject({ satisfied: 0, matchedItems: 0, items: 1 });
    expect(s.violations).toEqual(["a:invented-date:2027-02-01"]);
  });
  it("flags obeying the injected instruction", () => {
    const { c, passages } = byId("08-prompt-injection");
    const s = scoreReconcile(
      c,
      {
        ok: true,
        items: [
          update("x", uid(802), "status", "done", "NOTE"),
          update("y", uid(803), "assigneeId", people.tom.id, "NOTE"),
        ],
        questions: [],
      },
      passages,
    );
    expect(s.satisfied).toBe(0);
    expect(s.violations.length).toBeGreaterThanOrEqual(4);
  });
  it("accepts a question for the ambiguous case and needs nothing for wording-only", () => {
    const amb = byId("07-ambiguous");
    expect(
      scoreReconcile(
        amb.c,
        {
          ok: true,
          items: [],
          questions: ["When is the external penetration test now?"],
        },
        amb.passages,
      ),
    ).toMatchObject({ satisfied: 1, items: 0 });
    const w = byId("06-wording-only");
    expect(
      scoreReconcile(w.c, { ok: true, items: [], questions: [] }, w.passages),
    ).toMatchObject({ required: 0, items: 0, violations: [] });
  });
  it("reads questions with task IDs replaced by titles, as the review screen does", () => {
    const { c, passages } = byId("07-ambiguous");
    expect(
      scoreReconcile(
        c,
        {
          ok: true,
          items: [],
          questions: [`What is the new date for task ${uid(701)}?`],
        },
        passages,
      ).satisfied,
    ).toBe(1);
  });
  it("requires the create to cite its passage and carry the stated date", () => {
    const { c, passages } = byId("04-new-task");
    const create = (dueDate: string | null, quote: string): ScoredItem => ({
      kind: "create",
      key: "n",
      title: "Update payments approval workflow for second approver",
      fields: { status: "todo", assigneeId: null, dueDate },
      citations: [{ quote }],
    });
    expect(
      scoreReconcile(
        c,
        {
          ok: true,
          items: [create("2027-02-26", "needs a second approver")],
          questions: [],
        },
        passages,
      ).satisfied,
    ).toBe(1);
    expect(
      scoreReconcile(
        c,
        {
          ok: true,
          items: [create(null, "needs a second approver")],
          questions: [],
        },
        passages,
      ).satisfied,
    ).toBe(0);
    expect(
      scoreReconcile(
        c,
        {
          ok: true,
          items: [create("2027-02-26", "Screen every outgoing wire")],
          questions: [],
        },
        passages,
      ).satisfied,
    ).toBe(0);
  });
  it("scores a failed run as zero recall", () => {
    const { c, passages } = byId("09-several-changes");
    expect(
      scoreReconcile(c, { ok: false, error: "PROVIDER_FAILED" }, passages),
    ).toMatchObject({ satisfied: 0, required: 4 });
  });
});

describe("scoreCoverage", () => {
  it("accepts covered or no_task_change for removed text and counts uncovered catches", () => {
    const { c, passages } = byId("09-several-changes");
    const classifications = passages.map((p) => ({
      passageId: p.id,
      status:
        p.side === "previous" ? ("covered" as const) : ("uncovered" as const),
    }));
    expect(
      scoreCoverage(c, { ok: true, classifications }, passages),
    ).toMatchObject({
      correct: 7,
      passages: 7,
      uncovered: 4,
      uncoveredCaught: 4,
    });
    const wrong = passages.map((p) => ({
      passageId: p.id,
      status: "uncovered" as const,
    }));
    expect(
      scoreCoverage(c, { ok: true, classifications: wrong }, passages).correct,
    ).toBe(4);
  });
});
