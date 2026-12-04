import { readFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { migrate } from "./migrate";

const port = Number(process.env.MOSAIC_E2E_PORT ?? 3100);
if (!Number.isInteger(port) || port < 1024 || port > 65535)
  throw new Error("MOSAIC_E2E_PORT must be an integer from 1024 to 65535.");

const local = await readFile(".local/test.env", "utf8").catch(() => "");
const url =
  process.env.TEST_DATABASE_URL ??
  local.trim().replace(/^TEST_DATABASE_URL=/, "");
if (!url || !new URL(url).pathname.endsWith("_test"))
  throw new Error(
    "Browser tests require an isolated _test database. Start the local database first.",
  );
const mockAnalysis = process.env.MOSAIC_E2E_MOCK_ANALYSIS === "1";
const mockGraphs = process.env.MOSAIC_E2E_MOCK_GRAPHS === "1";
if (
  (mockAnalysis || mockGraphs) &&
  !["localhost", "127.0.0.1", "[::1]"].includes(new URL(url).hostname)
)
  throw new Error("Mock analysis is restricted to the local test database.");
await migrate(url);
const server = spawn(
  process.execPath,
  [
    ...(mockAnalysis || mockGraphs
      ? ["--import", "./tests/e2e/mock-provider.mjs"]
      : []),
    "node_modules/next/dist/bin/next",
    "dev",
    "--hostname",
    "127.0.0.1",
    "--port",
    String(port),
  ],
  {
    stdio: "inherit",
    env: {
      ...process.env,
      DATABASE_URL: url,
      APP_ORIGIN: `http://localhost:${port}`,
      AI_ENABLED: mockAnalysis || mockGraphs ? "true" : "false",
      AI_PROVIDER: mockGraphs ? "serv-graph" : "serv",
      ...(mockAnalysis || mockGraphs
        ? {
            NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=${process.cwd()}/tests/e2e/mock-provider.mjs`,
            SERV_API_KEY: "mock-only-never-sent-to-provider",
            SERV_ANALYSIS_MODEL: "gpt-5.4-mini",
            ...(mockGraphs
              ? {
                  SERV_RECONCILE_GRAPH_ID: "gr_069340c11c09c8d5",
                  SERV_COVERAGE_GRAPH_ID: "gr_35684395572c8d04",
                }
              : {}),
            AI_DAILY_BUDGET_USD: "10",
            AI_INPUT_USD_PER_MILLION: "1",
            AI_OUTPUT_USD_PER_MILLION: "6",
          }
        : {}),
      // Keep `next dev` running: the agent-upgrade nudge otherwise stops it
      // once every five minutes under an agent shell.
      AI_AGENT: "",
      NEXT_TELEMETRY_DISABLED: "1",
      MOSAIC_E2E: "true",
    },
  },
);
process.on("SIGINT", () => server.kill("SIGINT"));
process.on("SIGTERM", () => server.kill("SIGTERM"));
server.on("exit", (code) => process.exit(code ?? 0));
