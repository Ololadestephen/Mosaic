import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { benchmark, drillRun } from "@/content/judge/schema";

const read = (name: string) =>
  JSON.parse(
    readFileSync(
      new URL(`../../src/content/judge/${name}`, import.meta.url),
      "utf8",
    ),
  );

const uuid =
  /[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/;

function* strings(value: unknown): Generator<string> {
  if (typeof value === "string") yield value;
  else if (Array.isArray(value)) for (const item of value) yield* strings(item);
  else if (value && typeof value === "object")
    for (const item of Object.values(value)) yield* strings(item);
}

describe("judge content", () => {
  const bench = benchmark.parse(read("benchmark.json"));
  const drill = drillRun.parse(read("drill-run.json"));

  it("benchmark.json matches the settled shape", () => {
    expect(bench.rows.length).toBe(4);
    expect(bench.cisa.summary).toContain("proposed no change at all");
  });

  it("drill-run.json matches the recorded-run shape", () => {
    expect(drill.proposal.items.length).toBeGreaterThan(0);
    expect(drill.coverage.length).toBeGreaterThan(0);
    expect(drill.trace.graphs.length).toBeGreaterThan(0);
    for (const question of drill.proposal.questions)
      expect(question.length).toBeLessThanOrEqual(1000);
  });

  it("shows no internal IDs outside the trace", () => {
    const displayed: Record<string, unknown> = { ...drill };
    delete displayed.trace;
    for (const value of strings(displayed)) expect(value).not.toMatch(uuid);
  });
});
