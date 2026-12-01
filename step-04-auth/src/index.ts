import * as zodV4 from "zod/v4";
void zodV4;
import { McpServer, ResourceTemplate } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { AsyncLocalStorage } from "node:async_hooks";
import { z } from "zod";
import { auth, mcpResource, runMigrations } from "./auth";
import { requireMcpAuth } from "@better-auth/mcp";

const NOTE_PREFIX = "note:";
const NoteKind = z.enum(["call", "meeting", "follow_up", "other"]);
const NoteId = z.string().min(1).max(64).describe("ID of an existing note");
type NoteKind = z.infer<typeof NoteKind>;

const NoteSchema = z.object({
  id: NoteId,
  text: z.string().min(1).max(500),
  customer: z.string().max(80).optional(),
  kind: NoteKind,
  createdAt: z.string(),
});
type Note = z.infer<typeof NoteSchema>;

/** Infrastructure hook, not request state: set once after the handler exists. */
let notifyResourcesChanged: () => void = () => {};

type AppEnv = {
  DB: D1Database;
  NOTES: KVNamespace;
  BETTER_AUTH_SECRET: string;
  BETTER_AUTH_URL?: string;
  MIGRATE_SECRET?: string;
};

function appEnv(): AppEnv {
  return env as unknown as AppEnv;
}

function notesKv(): KVNamespace {
  return appEnv().NOTES;
}

function noteKey(orgId: string, userId: string, id: string): string {
  return `org:${orgId}:user:${userId}:note:${id}`;
}

function notePrefix(orgId: string, userId: string): string {
  return `org:${orgId}:user:${userId}:note:`;
}

async function readNote(orgId: string, userId: string, id: string): Promise<Note | null> {
  const raw = await notesKv().get(noteKey(orgId, userId, id));
  return raw ? (JSON.parse(raw) as Note) : null;
}

async function writeNote(orgId: string, userId: string, note: Note): Promise<void> {
  await notesKv().put(noteKey(orgId, userId, note.id), JSON.stringify(note));
}

async function listNotes(orgId: string, userId: string): Promise<Note[]> {
  const listed = await notesKv().list({ prefix: notePrefix(orgId, userId) });
  const notes = await Promise.all(
    listed.keys.map((key) =>
      readNote(orgId, userId, key.name.slice(notePrefix(orgId, userId).length)),
    ),
  );
  return notes
    .filter((note): note is Note => note !== null)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

function noteUri(id: string): string {
  return `note://${id}`;
}

function tokenClaims(token?: string): { sub?: string; orgId?: string } {
  if (!token) return {};
  const parts = token.split(".");
  if (parts.length !== 3) return {};
  try {
    const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
    return JSON.parse(atob(padded)) as { sub?: string; orgId?: string };
  } catch {
    return {};
  }
}

type Tenant = { userId: string; orgId: string; role: string };
const tenantAls = new AsyncLocalStorage<{ token?: string }>();

async function tenantFrom(extra: unknown): Promise<
  | { ok: true; tenant: Tenant }
  | { ok: false; message: string; forbidden?: boolean }
> {
  const authInfo = (extra as { authInfo?: { token?: string } })?.authInfo;
  const token = authInfo?.token ?? tenantAls.getStore()?.token;
  const claims = tokenClaims(token);
  const userId = claims.sub;
  let orgId = claims.orgId;
  if (!userId) {
    return {
      ok: false,
      message:
        "Sign in is required before using notes. Connect the server again and complete sign-in.",
    };
  }
  if (!orgId) {
    // Fallback for tokens that predate the orgId claim: resolve from the
    // authenticated user's active org or first membership.
    const user = await appEnv()
      .DB.prepare("SELECT activeOrganizationId FROM user WHERE id = ?")
      .bind(userId)
      .first<{ activeOrganizationId: string | null }>();
    orgId = user?.activeOrganizationId ?? undefined;
    if (!orgId) {
      const member = await appEnv()
        .DB.prepare(
          "SELECT organizationId FROM member WHERE userId = ? ORDER BY createdAt ASC LIMIT 1",
        )
        .bind(userId)
        .first<{ organizationId: string }>();
      orgId = member?.organizationId;
    }
  }
  if (!orgId) {
    return {
      ok: false,
      message:
        "Sign in is required before using notes. Connect the server again and complete sign-in.",
    };
  }
  const member = await appEnv()
    .DB.prepare("SELECT role FROM member WHERE userId = ? AND organizationId = ?")
    .bind(userId, orgId)
    .first<{ role: string }>();
  if (!member) {
    return {
      ok: false,
      forbidden: true,
      message: "You are not a member of this company, so this call is refused.",
    };
  }
  return { ok: true, tenant: { userId, orgId, role: member.role } };
}

function authErrorResult(message: string, forbidden = false) {
  return {
    content: [{ type: "text" as const, text: message }],
    structuredContent: { error: message },
    isError: true,
    ...(forbidden ? {} : {}),
  };
}

function createServer(): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-04",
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
      try {
        const time = new Intl.DateTimeFormat("en-GB", {
          timeZone: timezone ?? "UTC",
          dateStyle: "full",
          timeStyle: "long",
        }).format(new Date());
        const where = timezone ? ` in ${timezone}` : " in UTC";
        return {
          content: [
            { type: "text" as const, text: `Current time${where}: ${time}` },
          ],
        };
      } catch {
        return {
          content: [
            {
              type: "text" as const,
              text: `Invalid timezone "${timezone}". Use an IANA timezone like "UTC", "Asia/Karachi", or "America/New_York".`,
            },
          ],
          isError: true,
        };
      }
    },
  );

  server.registerResource(
    "note_resource",
    new ResourceTemplate("note://{id}", {
      list: async (ctx) => {
        const tenant = await tenantFrom(ctx as { authInfo?: { token?: string } });
        if (!tenant.ok) return { resources: [] };
        const notes = await listNotes(tenant.tenant.orgId, tenant.tenant.userId);
        return {
          resources: notes.map((note) => ({
            uri: noteUri(note.id),
            name: note.customer ?? note.id,
            description: `${note.kind}: ${note.text.slice(0, 80)}`,
            mimeType: "text/plain",
          })),
        };
      },
    }),
    {
      title: "Sales note",
      description: "The full text of one saved sales note",
      mimeType: "text/plain",
    },
    async (uri, variables, ctx) => {
      const tenant = await tenantFrom(ctx as { authInfo?: { token?: string } });
      if (!tenant.ok) {
        return {
          contents: [{ uri: uri.href, mimeType: "text/plain", text: tenant.message }],
        };
      }
      const id = Array.isArray(variables.id)
        ? variables.id[0] ?? ""
        : (variables.id ?? "");
      const note = await readNote(tenant.tenant.orgId, tenant.tenant.userId, id);
      const text = note
        ? note.text
        : `No note found with id "${id}". Call list_notes to see valid IDs.`;
      return {
        contents: [{ uri: uri.href, mimeType: "text/plain", text }],
      };
    },
  );

  server.registerPrompt(
    "summarize_notes",
    {
      title: "Summarize my notes",
      description:
        "Prepare a summary of the week's sales notes, optionally limited to one tag.",
      argsSchema: z.object({
        tag: z
          .string()
          .min(1)
          .optional()
          .describe("Optional tag to filter notes, e.g. follow_up"),
      }),
    },
    ({ tag }) => ({
      messages: [
        {
          role: "user" as const,
          content: {
            type: "text" as const,
            text: [
              "Summarize my sales notes for this week.",
              tag ? `Only include notes tagged "${tag}".` : "Include all notes.",
              "Use list_notes to find note IDs, then read note://{id} as a resource for the full text before summarizing.",
              "If there are no notes, say so plainly. Never invent a note.",
            ].join("\n"),
          },
        },
      ],
    }),
  );

  server.registerTool(
    "list_notes",
    {
      description:
        "List all saved sales notes for the signed-in user, newest first, with their IDs. Use when the user asks what notes exist or wants to see recent notes.",
      inputSchema: z.object({}),
      outputSchema: z.object({ notes: z.array(NoteSchema), count: z.number() }),
      annotations: {
        title: "List notes",
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (_args, extra) => {
      const tenant = await tenantFrom(extra);
      if (!tenant.ok) return authErrorResult(tenant.message, tenant.forbidden);
      const notes = await listNotes(tenant.tenant.orgId, tenant.tenant.userId);
      return {
        content: [
          {
            type: "text" as const,
            text: notes.length
              ? notes.map((note) => `${note.id}: ${note.text}`).join("\n")
              : "No notes saved yet. Use create_note to add one.",
          },
        ],
        structuredContent: { notes, count: notes.length },
      };
    },
  );

  server.registerTool(
    "get_note",
    {
      description:
        "Fetch one sales note by its ID. Use when the user asks for the full text of a specific note. Call list_notes first if you do not have the ID.",
      inputSchema: z.object({ id: NoteId }),
      outputSchema: z.object({
        note: NoteSchema.nullable(),
        error: z.string().optional(),
      }),
      annotations: {
        title: "Get one note",
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ id }, extra) => {
      const tenant = await tenantFrom(extra);
      if (!tenant.ok) return authErrorResult(tenant.message, tenant.forbidden);
      const note = await readNote(tenant.tenant.orgId, tenant.tenant.userId, id);
      if (!note) {
        return {
          content: [
            {
              type: "text" as const,
              text: `No note found with id "${id}". Call list_notes to see valid IDs, then try again.`,
            },
          ],
          structuredContent: {
            note: null,
            error: `No note found with id "${id}".`,
          },
          isError: true,
        };
      }
      return {
        content: [{ type: "text" as const, text: `${note.id}: ${note.text}` }],
        structuredContent: { note },
      };
    },
  );

  server.registerTool(
    "create_note",
    {
      description:
        "Save a new sales note, for example 'called Ali at Karachi Foods, wants a price list on Friday'. Use when the user asks you to remember or record something. Returns the new note's ID.",
      inputSchema: z.object({
        text: z
          .string()
          .min(1)
          .max(500)
          .describe("The note text to save, 1 to 500 characters"),
        customer: z
          .string()
          .min(1)
          .max(80)
          .optional()
          .describe("Customer name, such as Karachi Foods"),
        kind: NoteKind.optional().describe("Type of note; defaults to other"),
      }),
      outputSchema: z.object({ note: NoteSchema }),
      annotations: {
        title: "Create a note",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ text, customer, kind }, extra) => {
      const tenant = await tenantFrom(extra);
      if (!tenant.ok) return authErrorResult(tenant.message, tenant.forbidden);
      const note: Note = {
        id: crypto.randomUUID(),
        text,
        customer,
        kind: kind ?? "other",
        createdAt: new Date().toISOString(),
      };
      await writeNote(tenant.tenant.orgId, tenant.tenant.userId, note);
      notifyResourcesChanged();
      return {
        content: [
          { type: "text" as const, text: `Saved note ${note.id}: ${note.text}` },
        ],
        structuredContent: { note },
      };
    },
  );

  server.registerTool(
    "delete_note",
    {
      description:
        "Permanently delete one sales note by its ID. Use only when the user clearly asks to remove a note. Call list_notes first if you do not have the ID.",
      inputSchema: z.object({ id: NoteId }),
      outputSchema: z.object({
        deleted: z.boolean(),
        id: z.string(),
        error: z.string().optional(),
      }),
      annotations: {
        title: "Delete a note",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ id }, extra) => {
      const tenant = await tenantFrom(extra);
      if (!tenant.ok) return authErrorResult(tenant.message, tenant.forbidden);
      const existing = await readNote(tenant.tenant.orgId, tenant.tenant.userId, id);
      if (!existing) {
        return {
          content: [
            {
              type: "text" as const,
              text: `No note found with id "${id}", so nothing was deleted. Call list_notes to see valid IDs.`,
            },
          ],
          structuredContent: {
            deleted: false,
            id,
            error: `No note found with id "${id}".`,
          },
          isError: true,
        };
      }
      await notesKv().delete(noteKey(tenant.tenant.orgId, tenant.tenant.userId, id));
      notifyResourcesChanged();
      return {
        content: [{ type: "text" as const, text: `Deleted note ${id}.` }],
        structuredContent: { deleted: true, id },
      };
    },
  );

  server.registerTool(
    "list_company_members",
    {
      description:
        "Admin only: list the members of the signed-in user's company with their roles. Members receive a clear refusal.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        members: z.array(
          z.object({
            userId: z.string(),
            name: z.string().nullable(),
            email: z.string(),
            role: z.string(),
          }),
        ),
        error: z.string().optional(),
      }),
      annotations: {
        title: "List company members",
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (_args, extra) => {
      const tenant = await tenantFrom(extra);
      if (!tenant.ok) return authErrorResult(tenant.message, tenant.forbidden);
      if (tenant.tenant.role !== "admin") {
        return authErrorResult(
          "This tool is admin-only. Your role in this company is member, so the call is refused.",
          true,
        );
      }
      const result = await appEnv()
        .DB.prepare(
          "SELECT m.userId, m.role, u.name, u.email FROM member m JOIN user u ON u.id = m.userId WHERE m.organizationId = ?",
        )
        .bind(tenant.tenant.orgId)
        .all<{ userId: string; role: string; name: string | null; email: string }>();
      return {
        content: [
          {
            type: "text" as const,
            text: (result.results ?? [])
              .map((row) => `${row.userId} (${row.role}): ${row.email}`)
              .join("\n") || "No members found.",
          },
        ],
        structuredContent: {
          members: (result.results ?? []).map((row) => ({
            userId: row.userId,
            name: row.name,
            email: row.email,
            role: row.role,
          })),
        },
      };
    },
  );

  return server;
}

const handler = createMcpHandler(createServer);
notifyResourcesChanged = () => handler.notify.resourcesChanged();

const protectedMcp = requireMcpAuth(
  auth,
  async (request, claims) => {
    const token =
      request.headers.get("Authorization")?.replace(/^Bearer\s+/i, "") ?? "";
    return tenantAls.run({ token }, () =>
      handler.fetch(request, {
        authInfo: {
          token,
          clientId: String(claims?.azp ?? claims?.client_id ?? "unknown"),
          scopes: String(claims?.scope ?? "")
            .split(/\s+/)
            .filter(Boolean),
          expiresAt: typeof claims?.exp === "number" ? claims.exp : undefined,
        },
      }),
    );
  },
  { resource: mcpResource, requiredScopes: ["mcp:read"] },
);

function htmlPage(title: string, body: string): Response {
  return new Response(
    `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>`,
    { headers: { "content-type": "text/html; charset=utf-8" } },
  );
}

function signInPage(): Response {
  return htmlPage(
    "Sign in",
    `<h1>Stockroom Notes</h1>
   <div id="tabs">
     <button id="tab-signin" class="active">Sign in</button>
     <button id="tab-signup">Create account</button>
   </div>
   <form id="signin">
     <label>Email <input name="email" type="email" required></label><br>
     <label>Password <input name="password" type="password" required></label><br>
     <button type="submit">Sign in</button>
   </form>
   <form id="signup" style="display:none">
     <label>Name <input name="name" type="text" required></label><br>
     <label>Email <input name="email" type="email" required></label><br>
     <label>Password <input name="password" type="password" required minlength="8"></label><br>
     <button type="submit">Create account</button>
   </form>
   <p id="status"></p>
   <script type="module">
     import { createAuthClient } from "https://esm.sh/better-auth@1.7.29/client";
     const client = createAuthClient();
     const params = new URLSearchParams(location.search);
     // After sign-in, redirect back to the OAuth authorize endpoint with the
     // original query params so the authorization flow can complete.
     const callbackURL = params.has("response_type")
       ? "/api/auth/oauth2/authorize" + location.search
       : (params.get("callbackURL") || "/");
     const signinForm = document.getElementById("signin");
     const signupForm = document.getElementById("signup");
     const status = document.getElementById("status");
     document.getElementById("tab-signin").addEventListener("click", () => {
       signinForm.style.display = "block";
       signupForm.style.display = "none";
       status.textContent = "";
     });
     document.getElementById("tab-signup").addEventListener("click", () => {
       signinForm.style.display = "none";
       signupForm.style.display = "block";
       status.textContent = "";
     });
     signinForm.addEventListener("submit", async (event) => {
       event.preventDefault();
       const form = event.currentTarget;
       const result = await client.signIn.email({
         email: form.email.value,
         password: form.password.value,
         callbackURL,
       });
       if (result.error) {
         status.textContent = result.error.message;
       } else {
         // Manually redirect after successful sign-in
         window.location.href = callbackURL;
       }
     });
     signupForm.addEventListener("submit", async (event) => {
       event.preventDefault();
       const form = event.currentTarget;
       const result = await client.signUp.email({
         name: form.name.value,
         email: form.email.value,
         password: form.password.value,
         callbackURL,
       });
       if (result.error) {
         status.textContent = result.error.message;
       } else {
         // Manually redirect after successful sign-up
         window.location.href = callbackURL;
       }
     });
   </script>`,
  );
}

function consentPage(): Response {
  return htmlPage(
    "Consent",
    `<h1>Authorize this MCP client</h1>
   <p>This client is asking to access your Stockroom notes.</p>
   <button id="approve">Approve</button>
   <button id="deny">Deny</button>
   <p id="status"></p>
   <script type="module">
     import { createAuthClient } from "https://esm.sh/better-auth@1.7.29/client";
     import { oauthProviderClient } from "https://esm.sh/@better-auth/oauth-provider@1.7.29/client";
     const client = createAuthClient({ plugins: [oauthProviderClient()] });
     async function finish(accept) {
       const result = await client.oauth2.consent({ accept });
       if (result.error) {
         document.getElementById("status").textContent = result.error.message;
         return;
       }
       const target = result.data?.url ?? result.data?.redirectTo;
       if (target) {
         location.href = target;
       } else {
         document.getElementById("status").textContent = "Consent could not be completed. Please try again.";
       }
     }
     document.getElementById("approve").addEventListener("click", () => finish(true));
     document.getElementById("deny").addEventListener("click", () => finish(false));
   </script>`,
  );
}

export default {
  async fetch(request: Request, env: unknown, ctx: ExecutionContext) {
    const url = new URL(request.url);

    if (url.pathname === "/migrate") {
      const secret = appEnv().MIGRATE_SECRET || appEnv().BETTER_AUTH_SECRET;
      if (request.headers.get("Authorization") !== `Bearer ${secret}`) {
        return new Response("Unauthorized", { status: 401 });
      }
      const result = await runMigrations();
      return Response.json({ ok: true, ...result });
    }

    if (url.pathname === "/sign-in") return signInPage();
    if (url.pathname === "/consent") return consentPage();
    if (url.pathname === "/favicon.ico") return new Response(null, { status: 204 });
    if (url.pathname === "/" ) return new Response("Stockroom Notes MCP server. Connect via /mcp", { status: 200, headers: { "content-type": "text/plain" } });
    if (url.pathname === "/api/auth" || url.pathname.startsWith("/api/auth/")) {
      return auth.handler(request);
    }
    if (url.pathname === "/.well-known" || url.pathname.startsWith("/.well-known/")) {
      return auth.handler(request);
    }

    return protectedMcp(request);
  },
} satisfies ExportedHandler<Env>;
