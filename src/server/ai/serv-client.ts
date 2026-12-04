import "server-only";
import { z } from "@/domain/zod";
import { DomainError, requireCondition } from "@/domain/errors";

export const servEndpoint =
  "https://inference-api.openserv.ai/v1/chat/completions";
export const servGraphsEndpoint =
  "https://inference-api.openserv.ai/v1/responses";
const maxResponseBytes = 250_000;

const tokenCount = z.number().int().nonnegative();
const completion = z.object({
  choices: z
    .array(
      z.object({
        finish_reason: z.string().nullable().optional(),
        message: z
          .object({
            content: z.string().nullable().optional(),
            refusal: z.string().nullable().optional(),
          })
          .optional(),
      }),
    )
    .default([]),
  usage: z
    .object({
      prompt_tokens: tokenCount.optional(),
      completion_tokens: tokenCount.optional(),
      total_tokens: tokenCount.optional(),
      completion_tokens_details: z
        .object({ reasoning_tokens: tokenCount.optional() })
        .optional(),
    })
    .optional(),
});

export class ServHttpError extends DomainError {
  constructor(
    readonly httpStatus: number,
    readonly providerCode: string,
  ) {
    super(
      httpStatus === 429 ? "QUOTA_EXHAUSTED" : "PROVIDER_FAILED",
      `SERV rejected the request (HTTP ${httpStatus}, ${providerCode}). No automatic retry was made.`,
    );
    this.name = "ServHttpError";
  }
}

const upstreamError = z.object({
  error: z
    .object({
      code: z.union([z.string(), z.number()]).optional(),
      type: z.string().optional(),
    })
    .optional(),
});

// Only an allowlisted uppercase code is kept; upstream message text is never stored.
function providerCode(raw: string) {
  try {
    const error = upstreamError.parse(JSON.parse(raw)).error;
    const code = String(error?.code ?? error?.type ?? "").toUpperCase();
    return /^[A-Z_]{1,40}$/.test(code) ? code : "HTTP_ERROR";
  } catch {
    return "HTTP_ERROR";
  }
}

async function boundedResponse(response: Response) {
  const reader = response.body?.getReader();
  requireCondition(
    reader,
    "INVALID_OUTPUT",
    "SERV returned an empty response.",
  );
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      requireCondition(
        size <= maxResponseBytes,
        "INVALID_OUTPUT",
        "SERV response exceeded the allowed size.",
      );
      chunks.push(next.value);
    }
    return Buffer.concat(chunks).toString("utf8");
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

async function servPost(
  endpoint: string,
  body: string,
  apiKey: string,
  opts: {
    signal?: AbortSignal;
    timeoutMs: number;
    captureResponse?: (raw: string) => Promise<void>;
  },
) {
  const started = Date.now();
  try {
    const cancellation = AbortSignal.any([
      AbortSignal.timeout(opts.timeoutMs),
      ...(opts.signal ? [opts.signal] : []),
    ]);
    cancellation.throwIfAborted();
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body,
      signal: cancellation,
      redirect: "error",
    });
    if (!response.ok) {
      let raw = "";
      try {
        raw = await boundedResponse(response);
      } catch {
        /* Preserve HTTP status even if the body is unusable. */
      }
      throw new ServHttpError(response.status, providerCode(raw));
    }
    const rawResponse = await boundedResponse(response);
    await opts.captureResponse?.(rawResponse);
    cancellation.throwIfAborted();
    return {
      rawResponse,
      requestId: response.headers.get("x-openserv-request-id"),
      durationMs: Date.now() - started,
      aborted: () => cancellation.throwIfAborted(),
    };
  } catch (error) {
    if (error instanceof DomainError) throw error;
    if (opts.signal?.aborted)
      throw new DomainError(
        "PROVIDER_FAILED",
        "The request was cancelled. Nothing was saved; check this run before retrying.",
        { cause: error },
      );
    if (error instanceof SyntaxError || error instanceof z.ZodError)
      throw new DomainError(
        "INVALID_OUTPUT",
        "SERV returned malformed JSON or unsupported fields. Nothing was saved and no repair call was made.",
        { cause: error },
      );
    const timedOut =
      error instanceof Error &&
      ["TimeoutError", "AbortError"].includes(error.name);
    throw new DomainError(
      "PROVIDER_FAILED",
      timedOut
        ? "SERV timed out. No automatic retry was made."
        : "SERV returned an unusable response or could not be reached. Nothing was saved.",
      { cause: error },
    );
  }
}

const runIdPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const toRunId = (requestId: string | null) =>
  requestId && runIdPattern.test(requestId) ? requestId : null;

export async function servChatCompletion(
  body: string,
  apiKey: string,
  opts: {
    signal?: AbortSignal;
    timeoutMs: number;
    captureResponse?: (raw: string) => Promise<void>;
  },
) {
  const started = Date.now();
  try {
    const { rawResponse, requestId } = await servPost(
      servEndpoint,
      body,
      apiKey,
      opts,
    );
    const parsed = completion.parse(JSON.parse(rawResponse));
    const choice = parsed.choices[0];
    requireCondition(
      parsed.choices.length === 1 && choice?.finish_reason === "stop",
      "INVALID_OUTPUT",
      choice?.finish_reason === "length"
        ? "SERV exhausted the output token limit (length). The incomplete response was rejected; nothing was saved and no repair call was made."
        : "SERV returned blocked or incomplete output. Nothing was saved and no repair call was made.",
    );
    requireCondition(
      !choice.message?.refusal,
      "PROVIDER_FAILED",
      "SERV declined the request. Nothing was saved.",
    );
    requireCondition(
      typeof choice.message?.content === "string",
      "INVALID_OUTPUT",
      "SERV returned no message content. Nothing was saved.",
    );
    const usage = parsed.usage;
    return {
      content: choice.message.content,
      usage: usage
        ? {
            prompt_tokens: usage.prompt_tokens,
            completion_tokens: usage.completion_tokens,
            total_tokens: usage.total_tokens,
            reasoning_tokens: usage.completion_tokens_details?.reasoning_tokens,
          }
        : null,
      durationMs: Date.now() - started,
      runId: toRunId(requestId),
    };
  } catch (error) {
    if (error instanceof DomainError) throw error;
    if (opts.signal?.aborted)
      throw new DomainError(
        "PROVIDER_FAILED",
        "The request was cancelled. Nothing was saved; check this run before retrying.",
        { cause: error },
      );
    if (error instanceof SyntaxError || error instanceof z.ZodError)
      throw new DomainError(
        "INVALID_OUTPUT",
        "SERV returned malformed JSON or unsupported fields. Nothing was saved and no repair call was made.",
        { cause: error },
      );
    const timedOut =
      error instanceof Error &&
      ["TimeoutError", "AbortError"].includes(error.name);
    throw new DomainError(
      "PROVIDER_FAILED",
      timedOut
        ? "SERV timed out. No automatic retry was made."
        : "SERV returned an unusable response or could not be reached. Nothing was saved.",
      { cause: error },
    );
  }
}

const graphResponse = z.object({
  status: z.string(),
  output_text: z.string().nullable().optional(),
  usage: z
    .object({
      input_tokens: tokenCount.optional(),
      output_tokens: tokenCount.optional(),
      total_tokens: tokenCount.optional(),
      input_tokens_details: z
        .object({ cached_tokens: tokenCount.optional() })
        .optional(),
      output_tokens_details: z
        .object({ reasoning_tokens: tokenCount.optional() })
        .optional(),
    })
    .optional(),
});

export async function servGraphResponse(
  graphId: string,
  input: unknown,
  apiKey: string,
  opts: {
    signal?: AbortSignal;
    timeoutMs: number;
    captureResponse?: (raw: string) => Promise<void>;
  },
) {
  const started = Date.now();
  try {
    const body = JSON.stringify({
      model: graphId,
      instructions: JSON.stringify(input),
    });
    const { rawResponse, requestId } = await servPost(
      servGraphsEndpoint,
      body,
      apiKey,
      opts,
    );
    const parsed = graphResponse.parse(JSON.parse(rawResponse));
    requireCondition(
      parsed.status === "completed",
      "PROVIDER_FAILED",
      `SERV graph run did not complete (status ${parsed.status}). Nothing was saved and no retry was made.`,
    );
    requireCondition(
      typeof parsed.output_text === "string",
      "INVALID_OUTPUT",
      "SERV graph returned no output text. Nothing was saved.",
    );
    const usage = parsed.usage;
    return {
      content: parsed.output_text,
      raw: rawResponse,
      usage: usage
        ? {
            input_tokens: usage.input_tokens,
            output_tokens: usage.output_tokens,
            total_tokens: usage.total_tokens,
            reasoning_tokens: usage.output_tokens_details?.reasoning_tokens,
            cached_tokens: usage.input_tokens_details?.cached_tokens,
          }
        : null,
      durationMs: Date.now() - started,
      runId: toRunId(requestId),
    };
  } catch (error) {
    if (error instanceof DomainError) throw error;
    if (error instanceof SyntaxError || error instanceof z.ZodError)
      throw new DomainError(
        "INVALID_OUTPUT",
        "SERV graph returned malformed JSON or unsupported fields. Nothing was saved.",
        { cause: error },
      );
    throw new DomainError(
      "PROVIDER_FAILED",
      "SERV graph returned an unusable response. Nothing was saved.",
      { cause: error },
    );
  }
}
