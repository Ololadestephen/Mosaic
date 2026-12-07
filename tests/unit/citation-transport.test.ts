import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { SourceVersion } from "@/domain/contracts";
import { normalizeSource } from "@/domain/sources/citations";
import {
  citationPassages,
  transportOutput,
  resolveQuotedCitation,
  resolveQuotedOutput,
} from "@/server/ai/citation-transport";

const revision = (text: string): SourceVersion => ({
  id: randomUUID(),
  sourceId: randomUUID(),
  number: 1,
  predecessorId: null,
  text,
});
const citation = (
  source: SourceVersion,
  quote: string,
  passageId?: string,
) => ({
  sourceVersionId: source.id,
  quote,
  ...(passageId === undefined ? {} : { passageId }),
});
const proposal = (cite: unknown) => ({
  items: [
    {
      key: "d",
      kind: "decision",
      reason: "Synthetic",
      impact: "",
      statement: "Review interpretation",
      needsReview: true,
      citations: [cite],
    },
  ],
  questions: [],
  preserved: [],
});

describe("Quoted transport resolution (offline)", () => {
  it("resolves exact text without changing the raw transport or its quote", () => {
    const source = revision("Before. Exact quotation. After.");
    const raw = proposal(citation(source, "Exact quotation."));
    const before = JSON.stringify(raw);
    const output = resolveQuotedOutput(raw, source);
    expect(JSON.stringify(raw)).toBe(before);
    expect(output.items[0].citations).toEqual([
      {
        sourceVersionId: source.id,
        start: 8,
        end: 24,
        quote: "Exact quotation.",
      },
    ]);
  });
  it("rejects missing/absent quotes without trimming, case folding or fuzzy matching", () => {
    const source = revision("Exact quotation");
    for (const quote of [
      "",
      " Exact quotation",
      "Exact quotation ",
      "exact quotation",
      "Exact quotations",
    ]) {
      expect(() =>
        resolveQuotedCitation(citation(source, quote), source),
      ).toThrow();
    }
    expect(() =>
      resolveQuotedCitation({ sourceVersionId: source.id }, source),
    ).toThrow();
  });
  it("rejects repeated matches unless a supplied passage identifies exactly one", () => {
    const source = revision("Repeat\nRepeat\n");
    expect(() =>
      resolveQuotedCitation(citation(source, "Repeat"), source),
    ).toThrow("multiple exact matches");
    const passages = citationPassages(source);
    expect(passages.map((p) => p.text)).toEqual(["Repeat\n", "Repeat\n"]);
    expect(
      resolveQuotedCitation(citation(source, "Repeat", passages[1].id), source),
    ).toMatchObject({ start: 7, end: 13 });
    const sameLine = revision("Repeat Repeat");
    expect(() =>
      resolveQuotedCitation(
        citation(sameLine, "Repeat", citationPassages(sameLine)[0].id),
        sameLine,
      ),
    ).toThrow("multiple exact matches");
    const overlapping = revision("aaa");
    expect(() =>
      resolveQuotedCitation(citation(overlapping, "aa"), overlapping),
    ).toThrow("multiple exact matches");
  });
  it("rejects wrong sources, predecessor revisions, invented passage IDs and text outside a passage", () => {
    const source = revision("First\nSecond");
    const other = revision(source.text);
    const predecessor = { ...source, id: randomUUID(), number: 0 };
    for (const wrong of [other, predecessor]) {
      expect(() =>
        resolveQuotedCitation(citation(wrong, "First"), source),
      ).toThrow("selected authorized");
      expect(() =>
        resolveQuotedCitation(
          citation(source, "First", citationPassages(wrong)[0].id),
          source,
        ),
      ).toThrow("passage");
    }
    expect(() =>
      resolveQuotedCitation(
        citation(source, "First", `${source.id}:line:999`),
        source,
      ),
    ).toThrow("passage");
    expect(() =>
      resolveQuotedCitation(
        citation(source, "Second", citationPassages(source)[0].id),
        source,
      ),
    ).toThrow("absent");
  });
  it("derives UTF-16 offsets and preserves Unicode without canonical normalization", () => {
    const source = revision("A😀B\né\ne\u0301");
    expect(
      resolveQuotedCitation(citation(source, "😀B"), source),
    ).toMatchObject({ start: 1, end: 4, quote: "😀B" });
    expect(resolveQuotedCitation(citation(source, "é"), source)).toMatchObject({
      start: 5,
      end: 6,
    });
    expect(
      resolveQuotedCitation(citation(source, "e\u0301"), source),
    ).toMatchObject({ start: 7, end: 9 });
    const composed = revision("é");
    expect(() =>
      resolveQuotedCitation(citation(composed, "e\u0301"), composed),
    ).toThrow("absent");
    for (const quote of ["\ud83d", "\ude00"])
      expect(() =>
        resolveQuotedCitation(citation(source, quote), source),
      ).toThrow("Unicode");
  });
  it("uses stored newlines exactly, including cross-line quotes and trailing LF", () => {
    const source = revision(normalizeSource("A\r\nB\rC\n"));
    expect(
      resolveQuotedCitation(citation(source, "A\nB"), source),
    ).toMatchObject({ start: 0, end: 3 });
    expect(
      resolveQuotedCitation(
        citation(source, "C\n", citationPassages(source)[2].id),
        source,
      ),
    ).toMatchObject({ start: 4, end: 6 });
    expect(() =>
      resolveQuotedCitation(citation(source, "A\r\nB"), source),
    ).toThrow("absent");
    expect(() =>
      resolveQuotedCitation(
        citation(source, "A\nB", citationPassages(source)[0].id),
        source,
      ),
    ).toThrow("absent");
  });
  it("rejects legacy offsets and keeps kind-specific domain fields strict", () => {
    const source = revision("Exact");
    expect(() =>
      resolveQuotedOutput(
        proposal({ ...citation(source, "Exact"), start: 0, end: 5 }),
        source,
      ),
    ).toThrow();
    const raw = proposal(citation(source, "Exact"));
    expect(() =>
      transportOutput.parse({
        ...raw,
        items: [{ ...raw.items[0], taskId: randomUUID() }],
      }),
    ).toThrow();
    expect(() =>
      transportOutput.parse({
        ...raw,
        items: [{ ...raw.items[0], statement: undefined }],
      }),
    ).toThrow();
  });
});
