import {
  McpServer,
  ResourceTemplate,
} from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { z } from "zod";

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

function notesKv(): KVNamespace {
  return (env as unknown as { NOTES: KVNamespace }).NOTES;
}

async function readNote(id: string): Promise<Note | null> {
  const raw = await notesKv().get(`${NOTE_PREFIX}${id}`);
  return raw ? (JSON.parse(raw) as Note) : null;
}

async function writeNote(note: Note): Promise<void> {
  await notesKv().put(`${NOTE_PREFIX}${note.id}`, JSON.stringify(note));
}

async function listNotes(): Promise<Note[]> {
  const listed = await notesKv().list({ prefix: NOTE_PREFIX });
  const notes = await Promise.all(
    listed.keys.map((key) => readNote(key.name.slice(NOTE_PREFIX.length))),
  );
  return notes
    .filter((note): note is Note => note !== null)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

function noteUri(id: string): string {
  return `note://${id}`;
}

function createServer(): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-03",
    version: "1.0.0",
  });

  // A resource is read by the host, not called by the model. The template
  // covers every note, and the list callback makes them browsable.
  server.registerResource(
    "note_resource",
    new ResourceTemplate("note://{id}", {
      list: async () => ({
        resources: (await listNotes()).map((note) => ({
          uri: noteUri(note.id),
          name: note.customer ?? note.id,
          description: `${note.kind}: ${note.text.slice(0, 80)}`,
          mimeType: "text/plain",
        })),
      }),
    }),
    {
      title: "Sales note",
      description: "The full text of one saved sales note",
      mimeType: "text/plain",
    },
    async (uri, variables) => {
      const id = Array.isArray(variables.id)
        ? variables.id[0] ?? ""
        : (variables.id ?? "");
      const note = await readNote(id);
      const text = note
        ? note.text
        : `No note found with id "${id}". Call list_notes to see valid IDs.`;
      return {
        contents: [{ uri: uri.href, mimeType: "text/plain", text }],
      };
    },
  );

  // A prompt is picked by the user. It only builds messages; it has no
  // side effects and does not read data itself.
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
              tag
                ? `Only include notes tagged "${tag}".`
                : "Include all notes.",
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
        "List all saved sales notes, newest first, with their IDs. Use when the user asks what notes exist, wants to see recent notes, or needs an ID for get_note or delete_note.",
      inputSchema: z.object({}),
      outputSchema: z.object({ notes: z.array(NoteSchema), count: z.number() }),
      annotations: {
        title: "List notes",
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      const notes = await listNotes();
      const structuredContent = { notes, count: notes.length };
      const summary = notes.length
        ? notes.map((note) => `${note.id}: ${note.text}`).join("\n")
        : "No notes saved yet. Use create_note to add one.";
      return {
        content: [{ type: "text" as const, text: summary }],
        structuredContent,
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
    async ({ id }) => {
      const note = await readNote(id);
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
    async ({ text, customer, kind }) => {
      const note: Note = {
        id: crypto.randomUUID(),
        text,
        customer,
        kind: kind ?? "other",
        createdAt: new Date().toISOString(),
      };
      await writeNote(note);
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
    async ({ id }) => {
      const existing = await readNote(id);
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
      await notesKv().delete(`${NOTE_PREFIX}${id}`);
      notifyResourcesChanged();
      return {
        content: [{ type: "text" as const, text: `Deleted note ${id}.` }],
        structuredContent: { deleted: true, id },
      };
    },
  );

  return server;
}

const handler = createMcpHandler(createServer);
notifyResourcesChanged = () => handler.notify.resourcesChanged();

export default {
  fetch(request: Request, env: unknown, ctx: ExecutionContext) {
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
