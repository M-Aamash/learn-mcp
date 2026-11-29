import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

/**
 * A new server is built for every request. Nothing about a request is kept in
 * module scope, which is why any number of Worker copies can answer calls.
 */
function createServer(): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-01",
    version: "1.0.0",
  });

  server.registerTool(
    "greet",
    {
      description: "Return a friendly greeting for the named person.",
      inputSchema: z.object({
        name: z.string().min(1).describe("The name of the person to greet"),
      }),
    },
    async ({ name }) => ({
      content: [{ type: "text" as const, text: `Hello, ${name}!` }],
    }),
  );

  server.registerTool(
    "get_time",
    {
      description:
        "Return the current date and time, optionally in an IANA timezone.",
      inputSchema: z.object({
        timezone: z
          .string()
          .min(1)
          .optional()
          .describe("IANA timezone, for example Asia/Karachi"),
      }),
    },
    async ({ timezone }) => {
      const time = new Intl.DateTimeFormat("en-GB", {
        timeZone: timezone ?? "UTC",
        dateStyle: "full",
        timeStyle: "long",
      }).format(new Date());
      const where = timezone ? ` in ${timezone}` : " in UTC";
      return {
        content: [{ type: "text" as const, text: `Current time${where}: ${time}` }],
      };
    },
  );

  return server;
}

// The handler is created once at module level; the factory inside it builds a
// fresh McpServer for each request.
const handler = createMcpHandler(createServer);

export default {
  fetch(request: Request, env: unknown, ctx: ExecutionContext) {
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler;
