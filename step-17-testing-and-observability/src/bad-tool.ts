import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

/**
 * Deliberately bad design, kept only for the comparison in
 * TOOL_DESIGN_COMPARISON.md. Do not register this tool in the real server.
 */
export function registerBadTool(server: McpServer): void {
  server.registerTool(
    "do",
    {
      inputSchema: z.object({ x: z.unknown().optional() }),
    },
    async ({ x }) => ({
      content: [{ type: "text" as const, text: String(x ?? "") }],
    }),
  );
}
