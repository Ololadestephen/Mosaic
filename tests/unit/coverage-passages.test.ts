import { describe, expect, it } from "vitest";
import {
  isStructuralLine,
  structuralClassifications,
} from "@/domain/sources/coverage-passages";

describe("structural lines", () => {
  it("flags blanks, markdown headings and short heading-like lines", () => {
    for (const text of [
      "\n",
      "   \n",
      "# What to do now",
      "## Plan",
      "What to do now",
      "What changed since Friday",
      "Our plan",
      "Who is affected",
    ])
      expect(isStructuralLine(text), JSON.stringify(text)).toBe(true);
  });

  it("leaves work sentences, dates and long or lowercase text alone", () => {
    for (const text of [
      "Fix the front-desk kiosks by hand today.",
      "Updated Tuesday 23 July 2024.",
      "Written Friday 19 July 2024, morning.",
      "Reporting server: do not rebuild it. Restore the snapshot from 18 July by the end of today, Tuesday 23 July.",
      "the plan",
      "Check the Mac and Linux fleet for crashes before the end of today.",
    ])
      expect(isStructuralLine(text), JSON.stringify(text)).toBe(false);
  });

  it("builds the fixed no_task_change entry for a skipped passage", () => {
    expect(structuralClassifications([{ id: "previous:723" }])).toEqual([
      {
        passageId: "previous:723",
        status: "no_task_change",
        reason:
          "Heading or blank line — skipped in code, no model call. Review it if it asks for work.",
        proposalKeys: [],
        taskIds: [],
      },
    ]);
  });
});
