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

  it("matches a task by stemmed token overlap, not exact substring", () => {
    const result = orderQuestions({
      rule: [],
      model: ["Archive the reporting-server rebuild?"],
      tasks,
    });
    // 3 of 5 title tokens (reporting, server, rebuild) appear in the question.
    expect(result).toEqual([
      `Should these existing tasks be archived or reviewed? “${tasks[1].title}”`,
    ]);
  });

  it("rejects a weak overlap even with two shared tokens", () => {
    // {kiosk, fix} of 10 title tokens is 0.2, under the 0.6 threshold.
    const result = orderQuestions({
      rule: [],
      model: ["Should the cancelled manual kiosk-fix be archived?"],
      tasks,
    });
    expect(result).toEqual([
      "Should the cancelled manual kiosk-fix be archived?",
    ]);
  });

  it("groups when only one task clears the overlap threshold", () => {
    // reporting+server+rebuild hit title 2 (3/5); kiosk alone is 1/10 for
    // title 1, under both the >=2 and >=0.6 bounds — one match, so it groups.
    const result = orderQuestions({
      rule: [],
      model: ["Archive the reporting-server kiosk rebuild?"],
      tasks,
    });
    expect(result).toEqual([
      `Should these existing tasks be archived or reviewed? “${tasks[1].title}”`,
    ]);
  });

  it("collapses no-change rule questions into one numbered group", () => {
    const result = orderQuestions({
      rule: [
        "Several passages propose changes to “Check the fleet”. Which change should apply?",
        "This passage may change an existing task, but no change was proposed: “First passage text”. Which task should change?",
        "This passage may change an existing task, but no change was proposed: “Second passage text”. Which task should change?",
      ],
      model: [],
      tasks,
    });
    expect(result).toEqual([
      "Several passages propose changes to “Check the fleet”. Which change should apply?",
      "These passages may change existing tasks, but no change was proposed. Which tasks should change? 1) “First passage text”; 2) “Second passage text”",
    ]);
  });

  it("keeps the grouped wording for a single no-change passage", () => {
    const result = orderQuestions({
      rule: [
        "This passage may change an existing task, but no change was proposed: “Only passage”. Which task should change?",
      ],
      model: [],
      tasks,
    });
    expect(result).toEqual([
      "These passages may change existing tasks, but no change was proposed. Which tasks should change? 1) “Only passage”",
    ]);
  });

  it("starts a new grouped question before the 1000-character limit and keeps numbering", () => {
    const passage = (index: number) => `${"x".repeat(120)}${index}`;
    const rule = Array.from(
      { length: 9 },
      (_, index) =>
        `This passage may change an existing task, but no change was proposed: “${passage(index)}”. Which task should change?`,
    );
    const result = orderQuestions({ rule, model: [], tasks });
    expect(result).toHaveLength(2);
    expect(result[0]).toMatch(/^These passages may change existing tasks/);
    expect(result[0]).toContain("7) ");
    expect(result[0]).not.toContain("8) ");
    expect(result[1]).toContain("8) ");
    expect(result[1]).toContain("9) ");
    for (const question of result)
      expect(question.length).toBeLessThanOrEqual(1000);
  });

  it("keeps preserved-conflict rule questions individual and puts the group at the first no-change slot", () => {
    const result = orderQuestions({
      rule: [
        "This passage changes “Old task”, but the task was also listed as unchanged: “Passage A”. Should the task change?",
        "This passage may change an existing task, but no change was proposed: “Passage B”. Which task should change?",
        "This passage changes “Old task”, but the task was also listed as unchanged: “Passage C”. Should the task change?",
        "This passage may change an existing task, but no change was proposed: “Passage D”. Which task should change?",
      ],
      model: [],
      tasks,
    });
    expect(result).toEqual([
      "This passage changes “Old task”, but the task was also listed as unchanged: “Passage A”. Should the task change?",
      "These passages may change existing tasks, but no change was proposed. Which tasks should change? 1) “Passage B”; 2) “Passage D”",
      "This passage changes “Old task”, but the task was also listed as unchanged: “Passage C”. Should the task change?",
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
