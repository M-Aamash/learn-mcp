# Tool design: bad vs good

The model never reads the server's code. It sees only a tool's name, description, input schema and annotations. Those four things are the interface.

## Bad version (`src/bad-tool.ts`)

```ts
server.registerTool(
  "do",
  { inputSchema: z.object({ x: z.unknown().optional() }) },
  async ({ x }) => ({ content: [{ type: "text", text: String(x ?? "") }] }),
);
```

Problems:

- **`do` says nothing.** The model cannot tell whether it saves, reads or deletes anything.
- **No description.** Nothing tells the model when to call it, so it may call it for any request.
- **Loose schema.** `x` accepts any value and is optional, so invalid calls reach the code instead of failing early.
- **No structured content or annotations.** The host cannot tell that a write or delete happened, so it cannot ask for confirmation.
- **Opaque result.** Returning `String(x)` gives the model no ID and no next step.

## Good version (`src/index.ts`, `create_note`)

- **`create_note` names the action** and the noun, so the model knows what it does.
- **The description tells the model when to use it** and what it returns (the new note's ID).
- **The schema is tight:** `text` is required and limited to 1–500 characters, `customer` is limited to 80, and `kind` is an enum of four valid values. Bad calls fail before any KV write.
- **Structured content** returns the full note object for the model and any future UI, alongside a short text summary for the user.
- **Annotations** declare `readOnlyHint: false`, `destructiveHint: false` and `idempotentHint: false`, so a host can treat this as a non-destructive write.
- **Errors are recoverable:** `get_note` and `delete_note` say "Call list_notes to see valid IDs" instead of throwing an opaque exception.

Result: the good tool is chosen for the right reason, called with the right arguments, and its result can be checked. The bad tool is a guess every time.
