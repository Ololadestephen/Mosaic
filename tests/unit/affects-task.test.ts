import { describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { enforceAffectedPassageBacking } from "@/domain/reconciliation/affects-task";

const updateItem = (
  taskId: string,
  citations: { passageId: string | null; quote: string }[],
) => ({
  key: randomUUID(),
  kind: "update" as const,
  taskId,
  citations,
});

const passage = (id: string, text: string, label = "affects_task") => ({
  id,
  text,
  label,
});

const task = (title: string) => ({ id: randomUUID(), title });

describe("affected-passage backing rule", () => {
  it("asks which task should change when an affects_task passage is unbacked", () => {
    // The real failing case from the CISA drill.
    const server = task("Rebuild reporting server VM from scratch");
    const result = enforceAffectedPassageBacking({
      items: [],
      questions: [],
      ruleQuestions: [],
      preserved: [server.title],
      passages: [
        passage(
          "previous:1116",
          "Rebuild the reporting server, a cloud VM, from scratch on Monday 22 July.",
        ),
      ],
      tasks: [server],
    });
    expect(result.items).toEqual([]);
    expect(result.ruleQuestions).toEqual([
      "This passage may change an existing task, but no change was proposed: “Rebuild the reporting server, a cloud VM, from scratch on Monday 22 July.”. Which task should change?",
    ]);
  });

  it("counts a create item citing the passage as backing", () => {
    // The drill's real outcome: creates proposing the revised work must not
    // also produce "no change was proposed" questions.
    const text =
      "Reporting server: do not rebuild it. Restore the snapshot from 18 July by the end of today, Tuesday 23 July.";
    const create = {
      key: "g2-restore-reporting-snapshot",
      kind: "create" as const,
      taskId: null,
      citations: [{ passageId: "selected:1630", quote: text }],
    };
    const result = enforceAffectedPassageBacking({
      items: [create],
      questions: [],
      ruleQuestions: [],
      preserved: [],
      passages: [passage("selected:1630", text)],
      tasks: [],
    });
    expect(result.items).toEqual([create]);
    expect(result.ruleQuestions).toEqual([]);
  });

  it("rejects an update whose task was also listed as preserved", () => {
    const server = task("Rebuild reporting server VM from scratch");
    const text =
      "Rebuild the reporting server, a cloud VM, from scratch on Monday 22 July.";
    const item = updateItem(server.id, [
      { passageId: "previous:1116", quote: "Rebuild the reporting server" },
    ]);
    const result = enforceAffectedPassageBacking({
      items: [item],
      questions: [],
      ruleQuestions: [],
      preserved: [server.title],
      passages: [passage("previous:1116", text)],
      tasks: [server],
    });
    // Rejecting the only citing item leaves the passage unbacked too.
    expect(result.items).toEqual([]);
    expect(result.ruleQuestions).toEqual([
      `This passage changes “${server.title}”, but the task was also listed as unchanged: “${text}”. Should the task change?`,
      `This passage may change an existing task, but no change was proposed: “${text}”. Which task should change?`,
    ]);
  });

  it("accepts a passage cited by passage id or by contained quote", () => {
    const server = task("Rebuild reporting server VM from scratch");
    const text =
      "Rebuild the reporting server, a cloud VM, from scratch on Monday 22 July.";
    const byId = updateItem(server.id, [
      { passageId: "previous:1116", quote: "unrelated quote" },
    ]);
    const byQuote = updateItem(server.id, [
      { passageId: null, quote: `Extended note: ${text}` },
    ]);
    for (const item of [byId, byQuote]) {
      const result = enforceAffectedPassageBacking({
        items: [item],
        questions: [],
        ruleQuestions: [],
        preserved: [],
        passages: [passage("previous:1116", text)],
        tasks: [server],
      });
      expect(result.items).toEqual([item]);
      expect(result.ruleQuestions).toEqual([]);
    }
  });

  it("does not count a citation whose passageId names a different passage", () => {
    const server = task("Rebuild reporting server VM from scratch");
    const text = "Rebuild the reporting server from scratch.";
    const item = updateItem(server.id, [
      { passageId: "previous:999", quote: text },
    ]);
    const result = enforceAffectedPassageBacking({
      items: [item],
      questions: [],
      ruleQuestions: [],
      preserved: [],
      passages: [passage("previous:1116", text)],
      tasks: [server],
    });
    expect(result.ruleQuestions).toEqual([
      expect.stringContaining("no change was proposed"),
    ]);
  });

  it("backs a removed line when an update cites its selected-side counterpart", () => {
    // The real case: "deadline moved" — the previous-side line is labelled
    // affects_task and the update cites the selected side of the same hunk.
    const server = task("Complete the migration");
    const item = updateItem(server.id, [
      {
        passageId: "selected:44",
        quote: "Complete the migration by Friday 29 January 2027.",
      },
    ]);
    const result = enforceAffectedPassageBacking({
      items: [item],
      questions: [],
      ruleQuestions: [],
      preserved: [],
      passages: [
        {
          id: "previous:0",
          text: "Complete the migration by Friday 15 January 2027.",
          label: "affects_task",
          side: "previous",
          hunk: 0,
        },
      ],
      allPassages: [
        {
          id: "previous:0",
          text: "Complete the migration by Friday 15 January 2027.",
          side: "previous",
          hunk: 0,
        },
        {
          id: "selected:44",
          text: "Complete the migration by Friday 29 January 2027.",
          side: "selected",
          hunk: 0,
        },
      ],
      tasks: [server],
    });
    expect(result.items).toEqual([item]);
    expect(result.ruleQuestions).toEqual([]);
  });

  it("still asks for a pure deletion whose hunk has no selected side", () => {
    const result = enforceAffectedPassageBacking({
      items: [],
      questions: [],
      ruleQuestions: [],
      preserved: [],
      passages: [
        {
          id: "previous:0",
          text: "Removed line.",
          label: "affects_task",
          side: "previous",
          hunk: 0,
        },
      ],
      allPassages: [
        { id: "previous:0", text: "Removed line.", side: "previous", hunk: 0 },
      ],
      tasks: [],
    });
    expect(result.ruleQuestions).toEqual([
      "This passage may change an existing task, but no change was proposed: “Removed line.”. Which task should change?",
    ]);
  });

  it("backs the drill's rebuild removal via its hunk sibling (4/9 tokens)", () => {
    const removed =
      "Rebuild the reporting server, a cloud VM, from scratch on Monday 22 July.\n";
    const replacement =
      "Reporting server: do not rebuild it. Restore the snapshot from 18 July by the end of today, Tuesday 23 July.\n";
    const create = {
      key: "g2-restore-reporting-snapshot",
      kind: "create" as const,
      taskId: null,
      citations: [{ passageId: "selected:1630", quote: replacement }],
    };
    const result = enforceAffectedPassageBacking({
      items: [create],
      questions: [],
      ruleQuestions: [],
      preserved: [],
      passages: [
        {
          id: "previous:1116",
          text: removed,
          label: "affects_task",
          side: "previous",
          hunk: 4,
        },
      ],
      allPassages: [
        { id: "previous:1116", text: removed, side: "previous", hunk: 4 },
        { id: "selected:1630", text: replacement, side: "selected", hunk: 4 },
      ],
      tasks: [],
    });
    expect(result.ruleQuestions).toEqual([]);
  });

  it("does not back an unrelated removal in the same coarse hunk", () => {
    // The drill's hunk 3 bundles several topics: reboot instructions (0.15
    // token overlap) are not backed by the cloud-VM sibling passage.
    const removed =
      "Reboot affected hosts, on a wired network if possible, so they can download the reverted file. If a host keeps crashing, boot into Safe Mode or the Windows Recovery Environment, delete files matching C-00000291*.sys in the CrowdStrike driver folder, then restart normally. BitLocker-encrypted hosts may ask for a recovery key.\n";
    const sibling =
      "For cloud VMs, the published options are: detach the OS disk, snapshot it, attach it to a repair VM, delete the C-00000291*.sys files and reattach it; or roll back to a snapshot taken before 04:09 UTC on 19 July.\n";
    const create = {
      key: "g1-cloud-vm",
      kind: "create" as const,
      taskId: null,
      citations: [{ passageId: "selected:991", quote: sibling }],
    };
    const result = enforceAffectedPassageBacking({
      items: [create],
      questions: [],
      ruleQuestions: [],
      preserved: [],
      passages: [
        {
          id: "previous:738",
          text: removed,
          label: "affects_task",
          side: "previous",
          hunk: 3,
        },
      ],
      allPassages: [
        { id: "previous:738", text: removed, side: "previous", hunk: 3 },
        { id: "selected:991", text: sibling, side: "selected", hunk: 3 },
      ],
      tasks: [],
    });
    expect(result.ruleQuestions).toEqual([
      expect.stringContaining("no change was proposed"),
    ]);
  });

  it("does not widen backing to a different hunk's selected passage", () => {
    const server = task("Complete the migration");
    const item = updateItem(server.id, [
      { passageId: "selected:44", quote: "Selected text." },
    ]);
    const result = enforceAffectedPassageBacking({
      items: [item],
      questions: [],
      ruleQuestions: [],
      preserved: [],
      passages: [
        {
          id: "previous:0",
          text: "Removed line.",
          label: "affects_task",
          side: "previous",
          hunk: 0,
        },
      ],
      allPassages: [
        { id: "previous:0", text: "Removed line.", side: "previous", hunk: 0 },
        {
          id: "selected:44",
          text: "Selected text.",
          side: "selected",
          hunk: 1,
        },
      ],
      tasks: [server],
    });
    expect(result.ruleQuestions).toEqual([
      "This passage may change an existing task, but no change was proposed: “Removed line.”. Which task should change?",
    ]);
  });

  it("leaves other passage labels and backed updates alone", () => {
    const server = task("Rebuild reporting server VM from scratch");
    const item = updateItem(server.id, [
      { passageId: null, quote: "a quote from the passage" },
    ]);
    const result = enforceAffectedPassageBacking({
      items: [item],
      questions: ["Existing question?"],
      ruleQuestions: [],
      preserved: [server.title],
      passages: [
        passage("selected:0", "a quote from the passage", "affects_task"),
        passage("previous:5", "unrelated text", "no_change"),
      ],
      tasks: [server],
    });
    // The citing item targets a preserved task, so it is rejected and the
    // unbacked-passage question follows for the same passage.
    expect(result.items).toEqual([]);
    expect(result.questions).toEqual(["Existing question?"]);
    expect(result.ruleQuestions).toEqual([
      `This passage changes “${server.title}”, but the task was also listed as unchanged: “a quote from the passage”. Should the task change?`,
      `This passage may change an existing task, but no change was proposed: “a quote from the passage”. Which task should change?`,
    ]);
  });
});
