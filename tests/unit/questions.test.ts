import { describe, expect, it } from "vitest";
import {
  orderQuestions,
  sameTitleTokens,
  titleTokenSet,
} from "@/domain/reconciliation/questions";

const tasks = [
  { title: "Fix front-desk kiosks by hand (Safe Mode, delete channel file)" },
  { title: "Rebuild reporting server VM from scratch" },
  { title: "Collect BitLocker recovery keys for clinic laptops" },
];

describe("title token comparison", () => {
  it("treats reordered and stopword-varied titles as the same task", () => {
    expect(
      sameTitleTokens(
        "Restore reporting server snapshot from 18 July",
        "Restore reporting server from 18 July snapshot",
      ),
    ).toBe(true);
    expect(sameTitleTokens("Restore the server", "Restore server")).toBe(true);
  });

  it("distinguishes titles that differ by a real token", () => {
    expect(
      sameTitleTokens(
        "Restore reporting server snapshot",
        "Rebuild reporting server",
      ),
    ).toBe(false);
    expect(sameTitleTokens("Kiosk recovery", "Cloud VM recovery")).toBe(false);
  });

  it("splits on non-alphanumerics and drops stopwords", () => {
    expect(titleTokenSet("The rebuild of a VM, for now")).toEqual(
      new Set(["rebuild", "vm", "now"]),
    );
  });
});

describe("question ordering and grouping", () => {
  it("puts rule questions first, then the grouped question, then the rest", () => {
    const result = orderQuestions({
      rule: ["Rule A?", "Rule B?"],
      model: [
        "Who owns the review?",
        `Should the task “${tasks[0].title}” be archived?`,
        "General question?",
        `Should “${tasks[1].title}” be archived because the plan changed?`,
      ],
      tasks,
    });
    expect(result).toEqual([
      "Rule A?",
      "Rule B?",
      `Should these existing tasks be archived or reviewed? “${tasks[0].title}”; “${tasks[1].title}”`,
      "Who owns the review?",
      "General question?",
    ]);
  });

  it("groups a single matching question into the grouped form anyway", () => {
    const result = orderQuestions({
      rule: [],
      model: [`Should the task “${tasks[1].title}” be archived?`],
      tasks,
    });
    expect(result).toEqual([
      `Should these existing tasks be archived or reviewed? “${tasks[1].title}”`,
    ]);
  });

  it("leaves archive wording that names no existing task title verbatim", () => {
    const result = orderQuestions({
      rule: [],
      model: [
        "Should the cancelled manual kiosk-fix task be archived?",
        "Should all obsolete tasks be removed?",
      ],
      tasks,
    });
    expect(result).toEqual([
      "Should the cancelled manual kiosk-fix task be archived?",
      "Should all obsolete tasks be removed?",
    ]);
  });

  it("does not group a question that names two existing task titles", () => {
    const result = orderQuestions({
      rule: [],
      model: [`Archive “${tasks[0].title}” or “${tasks[1].title}”?`],
      tasks,
    });
    expect(result).toEqual([
      `Archive “${tasks[0].title}” or “${tasks[1].title}”?`,
    ]);
  });

  it("dedupes the grouped titles and exact-duplicate questions", () => {
    const result = orderQuestions({
      rule: ["Rule?", "Rule?"],
      model: [
        `Should the task “${tasks[0].title}” be archived?`,
        `Retire “${tasks[0].title}”?`,
        "Same?",
        "Same?",
      ],
      tasks,
    });
    expect(result).toEqual([
      "Rule?",
      `Should these existing tasks be archived or reviewed? “${tasks[0].title}”`,
      "Same?",
    ]);
  });
});
