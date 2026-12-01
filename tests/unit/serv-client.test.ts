import { afterEach, describe, expect, it, vi } from "vitest";
import { ServHttpError, servChatCompletion } from "@/server/ai/serv-client";

const call = (
  body = "{}",
  opts?: {
    signal?: AbortSignal;
    timeoutMs?: number;
    captureResponse?: (raw: string) => Promise<void>;
  },
) =>
  servChatCompletion(body, "mock-serv-key-never-sent", {
    timeoutMs: 55_000,
    ...opts,
  });

const completion = (content: unknown = { ok: true }) =>
  Response.json({
    choices: [
      {
        finish_reason: "stop",
        message: { content: JSON.stringify(content), refusal: null },
      },
    ],
    usage: {
      prompt_tokens: 15,
      completion_tokens: 12,
      total_tokens: 27,
      completion_tokens_details: { reasoning_tokens: 3 },
      secretOrTranscript: "must not persist",
    },
  });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("SERV chat client with mocked HTTP only", () => {
  it("posts the body to the inference endpoint with bearer auth and no retry", async () => {
    const fetch = vi.fn().mockResolvedValue(completion());
    vi.stubGlobal("fetch", fetch);
    const result = await call('{"synthetic":true}');
    expect(result.content).toBe('{"ok":true}');
    expect(result.usage).toEqual({
      prompt_tokens: 15,
      completion_tokens: 12,
      total_tokens: 27,
      reasoning_tokens: 3,
    });
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
    const [url, init] = fetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://inference-api.openserv.ai/v1/chat/completions");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>).Authorization).toBe(
      "Bearer mock-serv-key-never-sent",
    );
    expect(init.redirect).toBe("error");
    expect(init.body).toBe('{"synthetic":true}');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("maps 429 to the quota error and other HTTP failures to provider failure, without retrying or echoing the body", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    for (const status of [429, 400, 401, 403, 404, 503]) {
      fetch.mockResolvedValue(
        Response.json(
          { error: { message: "secret source text and key" } },
          { status },
        ),
      );
      const error = await call("{}").catch((error: Error) => error);
      expect(error).toBeInstanceOf(ServHttpError);
      expect(error).toMatchObject({
        code: status === 429 ? "QUOTA_EXHAUSTED" : "PROVIDER_FAILED",
        httpStatus: status,
      });
      expect((error as Error).message).toContain(String(status));
      expect((error as Error).message).not.toContain("secret source");
    }
    expect(fetch).toHaveBeenCalledTimes(6);
  });

  it("keeps only an allowlisted upstream code, never message text", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    for (const [upstream, code] of [
      [{ code: "rate_limited" }, "RATE_LIMITED"],
      [{ type: "invalid_request" }, "INVALID_REQUEST"],
      [{ code: 400 }, "HTTP_ERROR"],
      [{ message: "PrivatePerson leaked this" }, "HTTP_ERROR"],
      [null, "HTTP_ERROR"],
    ] as const) {
      fetch.mockResolvedValue(
        Response.json({ error: upstream }, { status: 400 }),
      );
      const error = (await call("{}").catch((cause: unknown) => cause)) as
        ServHttpError | Error;
      expect(error).toMatchObject({
        httpStatus: 400,
        providerCode: code,
      });
      expect(error.message).not.toContain("PrivatePerson");
    }
    fetch.mockResolvedValue(
      new Response("<html>not json</html>", { status: 503 }),
    );
    await expect(call("{}")).rejects.toMatchObject({
      httpStatus: 503,
      providerCode: "HTTP_ERROR",
    });
  });

  it("rejects multiple choices, a non-stop finish, a refusal and absent content", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    for (const [value, code] of [
      [
        {
          choices: [
            {
              finish_reason: "length",
              message: { content: "{}" },
            },
          ],
        },
        "INVALID_OUTPUT",
      ],
      [{ choices: [] }, "INVALID_OUTPUT"],
      [
        {
          choices: [
            { finish_reason: "stop", message: { content: "{}" } },
            { finish_reason: "stop", message: { content: "{}" } },
          ],
        },
        "INVALID_OUTPUT",
      ],
      [
        {
          choices: [
            {
              finish_reason: "stop",
              message: { content: "{}", refusal: "cannot" },
            },
          ],
        },
        "PROVIDER_FAILED",
      ],
      [
        {
          choices: [{ finish_reason: "stop", message: { content: null } }],
        },
        "INVALID_OUTPUT",
      ],
    ] as const) {
      fetch.mockResolvedValue(Response.json(value));
      await expect(call("{}")).rejects.toMatchObject({ code });
    }
    expect(fetch).toHaveBeenCalledTimes(5);
  });

  it("captures the exact bounded response before malformed-output rejection", async () => {
    const raw = '{ "choices": [';
    const capture = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(raw)));
    await expect(
      call("{}", { captureResponse: capture }),
    ).rejects.toMatchObject({
      code: "INVALID_OUTPUT",
    });
    expect(capture).toHaveBeenCalledExactlyOnceWith(raw);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("cancels before HTTP, reports timeout, and bounds the response body", async () => {
    const controller = new AbortController();
    controller.abort();
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await expect(call("{}", { signal: controller.signal })).rejects.toThrow(
      "cancelled",
    );
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockRejectedValue(new DOMException("timeout", "TimeoutError"));
    await expect(call("{}")).rejects.toMatchObject({
      code: "PROVIDER_FAILED",
      message: expect.stringContaining("timed out"),
    });
    fetch.mockResolvedValue(new Response("x".repeat(250_001)));
    await expect(call("{}")).rejects.toMatchObject({
      code: "INVALID_OUTPUT",
      message: expect.stringContaining("exceeded"),
    });
  });
});
