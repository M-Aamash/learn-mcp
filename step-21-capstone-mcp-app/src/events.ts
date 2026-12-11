// Step 15: MCP Events helpers.
// Events are small, durable notifications about business changes. Each one has
// a unique ID so a client that receives it twice can ignore the copy, and none
// carries full personal data.
export const EVENTS_EXTENSION = "io.modelcontextprotocol/events";

export const EVENT_TYPES = ["order.created", "sales.threshold_reached"] as const;
export type EventType = (typeof EVENT_TYPES)[number];

export type EventEnvelope = {
  eventId: string;
  type: EventType;
  orgId: string;
  createdAt: string;
  payload: Record<string, unknown>;
};

// One queue message carries the event plus the step 7 tenant envelope. The
// consumer trusts only this envelope for identity.
export type EventMessage = {
  orgId: string;
  userId: string;
  requestId: string;
  event: EventEnvelope;
};

export function isEventType(value: unknown): value is EventType {
  return typeof value === "string" && (EVENT_TYPES as readonly string[]).includes(value);
}

export function createEvent(type: EventType, orgId: string, payload: Record<string, unknown>, now: Date = new Date()): EventEnvelope {
  if (!isEventType(type)) throw new Error(`Unknown event type: ${String(type)}`);
  if (!orgId || typeof orgId !== "string") throw new Error("createEvent requires orgId");
  return {
    eventId: `evt-${crypto.randomUUID()}`,
    type,
    orgId,
    createdAt: now.toISOString(),
    payload,
  };
}

// Order events carry IDs and totals, never the customer's contact details.
export function orderCreatedPayload(input: {
  orderId: string;
  customerId: string;
  customerName: string;
  total: number;
  itemCount: number;
}): Record<string, unknown> {
  return {
    order_id: input.orderId,
    customer_id: input.customerId,
    customer_name: input.customerName,
    total: Math.round(input.total * 100) / 100,
    item_count: input.itemCount,
  };
}

export function thresholdReachedPayload(input: { month: string; total: number; threshold: number }): Record<string, unknown> {
  return {
    month: input.month,
    total: Math.round(input.total * 100) / 100,
    threshold: Math.round(input.threshold * 100) / 100,
  };
}

// A client that receives a duplicate can compare IDs; the server also uses the
// same key to make storage idempotent.
export function eventKey(event: Pick<EventEnvelope, "orgId" | "eventId">): string {
  return `${event.orgId}:${event.eventId}`;
}

export function isEventMessage(value: unknown): value is EventMessage {
  if (!value || typeof value !== "object") return false;
  const m = value as Record<string, unknown>;
  const e = m.event as Record<string, unknown> | undefined;
  return (
    typeof m.orgId === "string" && m.orgId.length > 0 &&
    typeof m.userId === "string" && m.userId.length > 0 &&
    typeof m.requestId === "string" &&
    !!e &&
    typeof e.eventId === "string" &&
    isEventType(e.type) &&
    e.orgId === m.orgId &&
    typeof e.payload === "object" && e.payload !== null
  );
}

// Subscriptions are per company and stored in the user's Durable Object.
export function normalizeSubscriptions(input: string[]): EventType[] {
  const set = new Set(input.filter(isEventType));
  return EVENT_TYPES.filter((t) => set.has(t));
}
