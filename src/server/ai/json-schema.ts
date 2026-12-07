import "server-only";

// SERV's strict response_format accepts anyOf but rejects oneOf. Zod emits
// oneOf for discriminated unions, so generated schemas are rewritten after
// generation; server-side zod validation of the response is unchanged.
export function rewriteOneOfToAnyOf(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(rewriteOneOfToAnyOf);
  if (!schema || typeof schema !== "object") return schema;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema)) {
    if (key === "oneOf" && Array.isArray(value)) {
      out.anyOf = value.map(rewriteOneOfToAnyOf);
      continue;
    }
    out[key] = rewriteOneOfToAnyOf(value);
  }
  return out;
}
