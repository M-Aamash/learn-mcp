// Step 12: pure helpers for bulk order imports over Cloudflare Queues.
// The queue consumer itself lives in src/index.ts because it needs the tenant router.

export const IMPORT_HEADER = ["order_id", "customer_id", "order_date", "product_id", "quantity"] as const;
export const IMPORT_MAX_ROWS = 500;
export const IMPORT_MAX_BYTES = 200_000;
export const IMPORT_BATCH_SIZE = 50;
// Roles allowed to start and keep an import running. Re-checked from D1 on every batch.
export const IMPORT_ALLOWED_ROLES = new Set(["owner", "admin", "member"]);

export type ImportRowLine = {
  rowNumber: number;
  raw: string;
  orderId: string;
  customerId: string;
  orderDate: string;
  productId: string;
  quantity: number;
};

export type ImportRowError = { rowNumber: number; reason: string };

export type ParsedImport = {
  header: string[];
  rows: ImportRowLine[];
  errors: ImportRowError[];
};

// One queue message holds one batch of raw CSV rows plus the step 7 tenant envelope.
// The envelope is what the consumer trusts for identity; rows are untrusted data.
export type ImportMessage = {
  importId: string;
  batchIndex: number;
  orgId: string;
  userId: string;
  requestId: string;
  rows: Array<{ rowNumber: number; raw: string }>;
};

const ORDER_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isValidDate(value: string): boolean {
  if (!DATE_RE.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

// Validate one CSV data row. Used by the tool (early feedback) and by the queue
// consumer (the message body is untrusted, a retry may arrive after a deploy).
export function parseImportRow(raw: string, rowNumber: number): { ok: true; row: ImportRowLine } | { ok: false; reason: string } {
  const fields = raw.split(",").map((f) => f.trim());
  if (fields.length !== 5) {
    return { ok: false, reason: "Expected 5 columns: order_id,customer_id,order_date,product_id,quantity." };
  }
  const [orderId, customerId, orderDate, productId, quantityRaw] = fields;
  if (!ORDER_ID_RE.test(orderId)) {
    return { ok: false, reason: "order_id must be 1-64 characters of letters, digits, _ or -." };
  }
  if (!customerId) return { ok: false, reason: "customer_id is required." };
  if (!isValidDate(orderDate)) return { ok: false, reason: "order_date must be a real date in YYYY-MM-DD form." };
  if (!productId) return { ok: false, reason: "product_id is required." };
  const quantity = Number(quantityRaw);
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 10000) {
    return { ok: false, reason: "quantity must be a whole number from 1 to 10000." };
  }
  return { ok: true, row: { rowNumber, raw, orderId, customerId, orderDate, productId, quantity } };
}

export function parseImportCsv(csv: string): { ok: true; parsed: ParsedImport } | { ok: false; error: string } {
  if (typeof csv !== "string" || !csv.trim()) return { ok: false, error: "CSV text is required." };
  if (new TextEncoder().encode(csv).length > IMPORT_MAX_BYTES) {
    return { ok: false, error: `CSV is too large. The limit is ${IMPORT_MAX_BYTES} bytes (about 500 rows).` };
  }
  const text = csv.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const lines = text.split("\n");
  while (lines.length > 0 && !lines[lines.length - 1].trim()) lines.pop();
  if (lines.length === 0) return { ok: false, error: "CSV text is required." };

  const header = lines[0].split(",").map((h) => h.trim().toLowerCase());
  const expected = [...IMPORT_HEADER];
  if (header.length !== expected.length || header.some((h, i) => h !== expected[i])) {
    return {
      ok: false,
      error: `Invalid CSV header. Expected exactly: ${expected.join(",")}`,
    };
  }
  const dataLines = lines.slice(1);
  if (dataLines.length === 0) return { ok: false, error: "CSV has a header but no rows." };
  if (dataLines.length > IMPORT_MAX_ROWS) {
    return { ok: false, error: `CSV has too many rows (${dataLines.length}). The limit is ${IMPORT_MAX_ROWS}.` };
  }

  const rows: ImportRowLine[] = [];
  const errors: ImportRowError[] = [];
  dataLines.forEach((raw, index) => {
    const rowNumber = index + 1;
    const parsedRow = parseImportRow(raw, rowNumber);
    if (parsedRow.ok) rows.push(parsedRow.row);
    else errors.push({ rowNumber, reason: parsedRow.reason });
  });

  return { ok: true, parsed: { header, rows, errors } };
}

export function isImportMessage(value: unknown): value is ImportMessage {
  if (!value || typeof value !== "object") return false;
  const m = value as Record<string, unknown>;
  return (
    typeof m.importId === "string" && m.importId.length > 0 &&
    typeof m.batchIndex === "number" && Number.isInteger(m.batchIndex) && m.batchIndex >= 0 &&
    typeof m.orgId === "string" && m.orgId.length > 0 &&
    typeof m.userId === "string" && m.userId.length > 0 &&
    typeof m.requestId === "string" && m.requestId.length > 0 &&
    Array.isArray(m.rows) &&
    m.rows.every((r) => r && typeof r === "object" && typeof (r as Record<string, unknown>).rowNumber === "number" && typeof (r as Record<string, unknown>).raw === "string")
  );
}
