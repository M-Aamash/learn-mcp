import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

const names = Array.from({ length: 20 }, (_, index) => `Learner ${index + 1}`);

async function callGreet(name: string, id: number): Promise<unknown> {
  const response = await SELF.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      host: "localhost",
      "MCP-Protocol-Version": "2026-07-28",
      "Mcp-Method": "tools/call",
      "Mcp-Name": "greet",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: {
        name: "greet",
        arguments: { name },
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientInfo": {
            name: "step-01-test",
            version: "1.0.0",
          },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });

  if (response.status !== 200) {
    throw new Error(`status ${response.status}: ${await response.text()}`);
  }
  return response.json();
}

describe("stateless greet tool", () => {
  it("gives each of 20 concurrent callers its own name back", async () => {
    const results = await Promise.all(
      names.map((name, index) => callGreet(name, index + 1)),
    );

    results.forEach((result, index) => {
      const body = result as {
        result?: { content?: Array<{ text?: string }> };
      };
      expect(body.result?.content?.[0]?.text).toContain(names[index]);
    });
  });
});
