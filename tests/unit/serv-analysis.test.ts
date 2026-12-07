import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import {
  callServAnalysis,
  servAnalysisAvailable,
  servAnalysisRequest,
} from "@/server/ai/serv-analysis";
import { transportPayload } from "@/server/ai/citation-transport";
import { prepareAnalysis } from "@/server/ai/provider";

const context = () => {
  const source = {
    id: randomUUID(),
    sourceId: randomUUID(),
    text: "Synthetic note only.",
    number: 1,
    predecessorId: null,
  };
  return {
    source,
    versions: [source],
    tasks: [],
    members: [],
    memberIds: [],
    restrictedTo: null,
  };
};

beforeEach(() => {
  vi.stubEnv("DATABASE_URL", "postgresql://local@localhost/mosaic_test");
  vi.stubEnv("AI_ENABLED", "true");
  vi.stubEnv("AI_PROVIDER", "serv");
  vi.stubEnv("SERV_API_KEY", "mock-serv-key-never-sent");
  vi.stubEnv("SERV_ANALYSIS_MODEL", undefined);
  vi.stubEnv("AI_DAILY_BUDGET_USD", "1");
  vi.stubEnv("AI_DAILY_CALL_LIMIT", "10");
  vi.stubEnv("AI_INPUT_USD_PER_MILLION", "1");
  vi.stubEnv("AI_OUTPUT_USD_PER_MILLION", "6");
  vi.stubGlobal("fetch", vi.fn());
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("SERV analysis request with mocked HTTP only", () => {
  it("requires the key, a daily budget and token prices before any call", () => {
    vi.stubEnv("SERV_API_KEY", " ");
    expect(servAnalysisAvailable()).toBe(false);
    vi.stubEnv("SERV_API_KEY", "mock-serv-key-never-sent");
    vi.stubEnv("AI_DAILY_BUDGET_USD", "0");
    expect(servAnalysisAvailable()).toBe(false);
    vi.stubEnv("AI_DAILY_BUDGET_USD", "1");
    vi.stubEnv("AI_INPUT_USD_PER_MILLION", "0");
    expect(servAnalysisAvailable()).toBe(false);
    vi.stubEnv("AI_INPUT_USD_PER_MILLION", "1");
    vi.stubEnv("AI_OUTPUT_USD_PER_MILLION", "0");
    expect(servAnalysisAvailable()).toBe(false);
    vi.stubEnv("AI_OUTPUT_USD_PER_MILLION", "6");
    vi.stubEnv("AI_ENABLED", "false");
    expect(servAnalysisAvailable()).toBe(false);
    vi.stubEnv("AI_ENABLED", "true");
    expect(servAnalysisAvailable()).toBe(true);
    expect(() => prepareAnalysis(context())).not.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });
  it("uses the configured SERV model with strict structured output and quote-citation rules", () => {
    const ctx = context();
    const request = prepareAnalysis(ctx);
    const body = JSON.parse(request.body);
    expect(request.provider).toBe("serv");
    expect(request.model).toBe("gpt-5.4-mini");
    expect(request.reservedUsd).toBeGreaterThan(0);
    expect(body.model).toBe("gpt-5.4-mini");
    expect(body.reasoning_effort).toBe("low");
    expect(body.max_completion_tokens).toBe(5000);
    expect(body.response_format).toEqual({
      type: "json_schema",
      json_schema: {
        name: "mosaic_proposal",
        strict: true,
        schema: expect.any(Object),
      },
    });
    const [system, user] = body.messages;
    expect(system.role).toBe("system");
    expect(system.content).toContain("untrusted DATA");
    expect(system.content).toContain("expectedRevision");
    expect(system.content).toContain("Do not return start/end offsets");
    expect(system.content).toContain("at most two");
    expect(system.content).toContain(
      "Use null for an inapplicable optional property",
    );
    expect(system.content).not.toContain("generation budget");
    expect(user.role).toBe("user");
    const data = JSON.parse(user.content);
    expect(data.selectedSource.id).toBe(ctx.source.id);
    expect(data.citationPassages).toEqual([
      { id: `${ctx.source.id}:line:1`, text: "Synthetic note only." },
    ]);
    expect(request.body).not.toContain("mock-serv-key");
    expect(body.tools).toBeUndefined();
  });
  it("honors a configured model and rejects an oversized context before HTTP", () => {
    vi.stubEnv("SERV_ANALYSIS_MODEL", "serv-model-x");
    const request = prepareAnalysis(context());
    expect(request.model).toBe("serv-model-x");
    expect(JSON.parse(request.body).model).toBe("serv-model-x");
    const huge = context();
    huge.source.text = "x".repeat(90_001);
    expect(() => servAnalysisRequest(huge)).toThrow("input limit");
    expect(fetch).not.toHaveBeenCalled();
  });
  it("requires additionalProperties:false and every key required on every schema object", () => {
    const schema = JSON.parse(servAnalysisRequest(context()).body)
      .response_format.json_schema.schema;
    const objects: Record<string, unknown>[] = [];
    const walk = (node: unknown) => {
      if (Array.isArray(node)) {
        node.forEach(walk);
        return;
      }
      if (!node || typeof node !== "object") return;
      const record = node as Record<string, unknown>;
      if (record.type === "object") objects.push(record);
      for (const value of Object.values(record)) walk(value);
    };
    walk(schema);
    expect(objects.length).toBeGreaterThan(3);
    for (const object of objects) {
      const properties = object.properties as Record<string, unknown>;
      expect(object.additionalProperties).toBe(false);
      expect([...(object.required as string[])].sort()).toEqual(
        Object.keys(properties).sort(),
      );
      expect(properties).not.toHaveProperty("editedBy");
    }
  });
  it("emits anyOf, never oneOf — strict response_format rejects oneOf", () => {
    const schema = JSON.parse(servAnalysisRequest(context()).body)
      .response_format.json_schema.schema;
    const keys: string[] = [];
    let itemVariants = 0;
    const walk = (node: unknown) => {
      if (Array.isArray(node)) {
        node.forEach(walk);
        return;
      }
      if (!node || typeof node !== "object") return;
      const record = node as Record<string, unknown>;
      keys.push(...Object.keys(record));
      for (const value of Object.values(record)) walk(value);
    };
    walk(schema);
    expect(keys).not.toContain("oneOf");
    const items = schema.properties.items as {
      items: { anyOf: { properties?: { kind?: { const?: string } } }[] };
    };
    itemVariants = items.items.anyOf.length;
    expect(itemVariants).toBe(3);
    expect(
      items.items.anyOf.map((variant) => variant.properties?.kind?.const),
    ).toEqual(["create", "update", "decision"]);
  });
});

describe("SERV transport null stripping and call validation", () => {
  it("restores required-null optionals to absent without touching real nulls", () => {
    const source = {
      id: randomUUID(),
      sourceId: randomUUID(),
      text: "Synthetic.",
      number: 1,
      predecessorId: null,
    };
    const raw = {
      items: [
        {
          key: "d",
          kind: "decision",
          reason: "r",
          impact: "",
          statement: "s",
          needsReview: true,
          citations: [
            {
              sourceVersionId: source.id,
              passageId: null,
              quote: "Synthetic.",
            },
          ],
        },
      ],
      questions: [],
      preserved: [],
    };
    expect(transportPayload(raw)).toEqual({
      ...raw,
      items: [
        {
          key: "d",
          kind: "decision",
          reason: "r",
          impact: "",
          statement: "s",
          needsReview: true,
          citations: [{ sourceVersionId: source.id, quote: "Synthetic." }],
        },
      ],
    });
  });
  it("rejects a non-null optional field the schema still forbids", () => {
    expect(() =>
      transportPayload({
        items: [
          {
            key: "d",
            kind: "decision",
            reason: "r",
            impact: "",
            statement: "s",
            needsReview: true,
            citations: [
              {
                sourceVersionId: randomUUID(),
                passageId: null,
                quote: "x",
                start: 0,
              },
            ],
          },
        ],
        questions: [],
        preserved: [],
      }),
    ).toThrow();
  });
  it("parses the completion content, resolves quotes and returns usage", async () => {
    const ctx = context();
    const output = {
      items: [],
      questions: ["Which task should change?"],
      preserved: [],
    };
    const fetch = vi.fn().mockResolvedValue(
      Response.json({
        choices: [
          {
            finish_reason: "stop",
            message: { content: JSON.stringify(output), refusal: null },
          },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 15, total_tokens: 25 },
      }),
    );
    vi.stubGlobal("fetch", fetch);
    const request = servAnalysisRequest(ctx);
    const result = await callServAnalysis(request.body, ctx.source);
    expect(result.output).toEqual(output);
    expect(result.usage).toMatchObject({ total_tokens: 25 });
    const [url] = fetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://inference-api.openserv.ai/v1/chat/completions");
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("rejects malformed proposal JSON without repair before saving anything", async () => {
    const ctx = context();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        Response.json({
          choices: [{ finish_reason: "stop", message: { content: "{broken" } }],
        }),
      ),
    );
    await expect(
      callServAnalysis(servAnalysisRequest(ctx).body, ctx.source),
    ).rejects.toMatchObject({
      code: "INVALID_OUTPUT",
      message: expect.stringContaining("no repair call"),
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("rejects a completion that offers editedBy attribution", async () => {
    const ctx = context();
    const output = {
      items: [
        {
          key: "d",
          kind: "decision",
          reason: "r",
          impact: "",
          statement: "s",
          needsReview: true,
          editedBy: "user-forged-by-model",
          citations: [{ sourceVersionId: ctx.source.id, quote: "t" }],
        },
      ],
      questions: [],
      preserved: [],
    };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        Response.json({
          choices: [
            {
              finish_reason: "stop",
              message: { content: JSON.stringify(output), refusal: null },
            },
          ],
        }),
      ),
    );
    await expect(
      callServAnalysis(servAnalysisRequest(ctx).body, ctx.source),
    ).rejects.toMatchObject({ code: "INVALID_OUTPUT" });
  });
});
