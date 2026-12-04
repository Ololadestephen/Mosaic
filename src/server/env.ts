import "server-only";
import { z } from "@/domain/zod";
import { DomainError } from "@/domain/errors";

const environment = z.object({
  DATABASE_URL: z.string().refine((value) => {
    try {
      return ["postgres:", "postgresql:"].includes(new URL(value).protocol);
    } catch {
      return false;
    }
  }, "Use a postgres database URL."),
  APP_ORIGIN: z.url().default("http://localhost:3000"),
  ALLOW_REGISTRATION: z.enum(["true", "false"]).default("true"),
  AI_ENABLED: z.enum(["true", "false"]).default("false"),
  // Empty allowlist denies all hosted production analysis; UUIDs are server-only.
  AI_ALLOWED_ACCOUNT_IDS: z
    .string()
    .default("")
    .transform((value) => (value ? value.split(",") : []))
    .pipe(z.array(z.uuid())),
  AI_ACCOUNT_TOTAL_CALL_LIMIT: z.coerce
    .number()
    .int()
    .min(1)
    .max(10)
    .default(1),
  // Hosted production attempt allowance for SERV analysis; defaults to zero.
  AI_HOSTED_ATTEMPT_LIMIT: z.coerce.number().int().min(0).max(100).default(0),
  SERV_API_KEY: z.string().default(""),
  SERV_ANALYSIS_MODEL: z.string().min(1).max(100).default("gpt-5.4-mini"),
  SERV_RECONCILE_GRAPH_ID: z
    .string()
    .regex(/^gr_[a-z0-9]{16}$|^$/)
    .default(""),
  SERV_COVERAGE_GRAPH_ID: z
    .string()
    .regex(/^gr_[a-z0-9]{16}$|^$/)
    .default(""),
  SERV_COVERAGE_ATTEMPT_LIMIT: z.coerce
    .number()
    .int()
    .min(0)
    .max(100)
    .default(0),
  AI_PROVIDER: z.enum(["serv", "serv-graph"]).default("serv"),
  AI_DAILY_CALL_LIMIT: z.coerce.number().int().min(1).max(100).default(5),
  AI_DAILY_BUDGET_USD: z.coerce.number().min(0).max(100).default(0),
  AI_INPUT_USD_PER_MILLION: z.coerce.number().min(0).max(1000).default(0),
  AI_OUTPUT_USD_PER_MILLION: z.coerce.number().min(0).max(1000).default(0),
});

export function publicDemoToken() {
  if (process.env.VERCEL_ENV === "preview") return undefined;
  const token = process.env.PUBLIC_DEMO_LOBBY_TOKEN;
  return token && /^[A-Za-z0-9_-]{43,100}$/.test(token) ? token : undefined;
}

// The account every visitor uses in the sign-in-free app. It must be an editor of exactly one workspace.
export function openAppAccountId() {
  if (process.env.VERCEL_ENV === "preview") return undefined;
  const parsed = z.uuid().safeParse(process.env.OPEN_APP_ACCOUNT_ID);
  return parsed.success ? parsed.data : undefined;
}

export function registrationOpen() {
  const parsed = z
    .enum(["true", "false"])
    .safeParse(process.env.ALLOW_REGISTRATION ?? "true");
  return (
    process.env.VERCEL_ENV !== "preview" &&
    parsed.success &&
    parsed.data === "true"
  );
}

export function env() {
  const origin =
    process.env.APP_ORIGIN ??
    (process.env.VERCEL_URL && /^[a-z0-9.-]+$/i.test(process.env.VERCEL_URL)
      ? `https://${process.env.VERCEL_URL}`
      : undefined);
  const preview = process.env.VERCEL_ENV === "preview";
  if (preview && (!origin || !origin.startsWith("https://")))
    throw new DomainError(
      "UNAVAILABLE",
      "Preview deployments require their exact HTTPS origin.",
    );
  if (
    preview &&
    (process.env.AI_ENABLED === "true" ||
      process.env.SERV_API_KEY ||
      process.env.ALLOW_REGISTRATION === "true")
  )
    throw new DomainError(
      "UNAVAILABLE",
      "Preview deployments require closed registration and no live AI credentials.",
    );
  const parsed = environment.safeParse({
    ...process.env,
    APP_ORIGIN: origin,
    ...(preview ? { AI_ENABLED: "false", ALLOW_REGISTRATION: "false" } : {}),
  });
  if (!parsed.success)
    throw new DomainError(
      "UNAVAILABLE",
      "Server configuration is incomplete. Configure the local environment.",
    );
  return parsed.data;
}
