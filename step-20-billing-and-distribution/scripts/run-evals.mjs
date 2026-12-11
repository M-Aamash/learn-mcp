#!/usr/bin/env node
// Step 17: run the eval set through the Claude API with the MCP server attached.
//
// Requires (never commit them):
//   ANTHROPIC_API_KEY   - the Claude API key
//   EVAL_MCP_URL        - the deployed /mcp URL (staging)
//   EVAL_MCP_TOKEN      - an OAuth access token for the test account
// Optional: EVAL_MODEL (default claude-sonnet-4-5), EVAL_LIMIT.
//
// This script spends money on API calls, so it refuses to run without the key.
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");

async function loadEnv() {
  const out = {};
  try {
    const content = await readFile(path.resolve(root, ".dev.vars"), "utf8");
    for (const line of content.split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*"?([^"]*)"?\s*$/);
      if (m) out[m[1]] = m[2];
    }
  } catch {}
  return { ...out, ...process.env };
}

const env = await loadEnv();
const apiKey = env.ANTHROPIC_API_KEY;
const mcpUrl = env.EVAL_MCP_URL;
const mcpToken = env.EVAL_MCP_TOKEN;

if (!apiKey) {
  console.error("ANTHROPIC_API_KEY is not set. Add it to .dev.vars or the environment; the eval run costs a little per run.");
  process.exit(1);
}
if (!mcpUrl || !mcpToken) {
  console.error("EVAL_MCP_URL and EVAL_MCP_TOKEN are required (the deployed server and a test access token).");
  process.exit(1);
}

const promptsFile = process.argv[2] ?? "prompts.json";
const prompts = JSON.parse(await readFile(path.resolve(root, "evals", promptsFile), "utf8"));
const limit = Number(env.EVAL_LIMIT || prompts.length);
const model = env.EVAL_MODEL || "claude-sonnet-4-5";

const results = [];
for (const item of prompts.slice(0, limit)) {
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model,
      max_tokens: 1024,
      messages: [{ role: "user", content: item.prompt }],
      mcp_servers: [{ type: "url", url: mcpUrl, name: "stockroom", authorization_token: mcpToken }],
    }),
  });
  const body = await res.json();
  if (!res.ok) {
    results.push({ id: item.id, pass: false, error: body?.error?.message ?? `HTTP ${res.status}` });
    continue;
  }
  const toolUses = (body.content ?? []).filter((c) => c.type === "tool_use");
  const first = toolUses[0]?.name ?? null;
  const expected = item.expected_tool ?? (item.expected_tools ?? [])[0] ?? null;
  results.push({ id: item.id, prompt: item.prompt, expected_tool: expected, actual_tool: first, pass: first === expected });
  console.log(`${first === expected ? "PASS" : "FAIL"} ${item.id}: expected ${expected}, got ${first}`);
}

const passed = results.filter((r) => r.pass).length;
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
await writeFile(path.resolve(root, "evals", `results-${stamp}.json`), JSON.stringify(results, null, 2));
const table = ["| id | expected | actual | result |", "| --- | --- | --- | --- |", ...results.map((r) => `| ${r.id} | ${r.expected_tool} | ${r.actual_tool} | ${r.pass ? "PASS" : "FAIL"} |`)].join("\n");
await writeFile(path.resolve(root, "evals", `results-${stamp}.md`), `# Eval run ${stamp}\n\n${passed}/${results.length} passed\n\n${table}\n`);
console.log(`\n${passed}/${results.length} passed. Results written to evals/results-${stamp}.md`);
