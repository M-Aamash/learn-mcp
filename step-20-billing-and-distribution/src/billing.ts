// Step 20: plans, usage limits and Stripe.
// The server, never the model or a widget, decides whether a call is allowed.
export type Plan = {
  plan_id: string;
  name: string;
  monthly_limit: number;
  price_cents: number;
  stripe_price_id: string | null;
};

export type BillingClient = {
  query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>;
};

export const DEFAULT_PLAN = "free";
export const PLAN_IDS = ["free", "pro", "team"] as const;

export function currentPeriod(now: Date = new Date()): string {
  return now.toISOString().slice(0, 7);
}

export type UsageDecision =
  | { ok: true; plan: string; used: number; limit: number; period: string }
  | { ok: false; plan: string; used: number; limit: number; period: string; reason: string; upgrade_url: string };

// Pure decision so the limit rules are unit tested.
export function evaluateUsage(input: { plan: string; limit: number; used: number; period: string; status?: string }): UsageDecision {
  if (input.status === "cancelled") {
    return {
      ok: false, plan: input.plan, used: input.used, limit: input.limit, period: input.period,
      reason: "This company's subscription was cancelled. Upgrade to keep using the server.",
      upgrade_url: "/upgrade",
    };
  }
  if (input.used >= input.limit) {
    return {
      ok: false, plan: input.plan, used: input.used, limit: input.limit, period: input.period,
      reason: `Monthly limit reached for the ${input.plan} plan (${input.used}/${input.limit} calls in ${input.period}). Upgrade to continue.`,
      upgrade_url: "/upgrade",
    };
  }
  return { ok: true, plan: input.plan, used: input.used, limit: input.limit, period: input.period };
}

// ---------------------------------------------------------------------------
// Stripe signature verification (Web Crypto, Workers-safe)
// ---------------------------------------------------------------------------

export type StripeEvent = {
  id: string;
  type: string;
  created: number;
  data: { object: Record<string, unknown> };
};

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function hmacHex(secret: string, text: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(text));
  return toHex(new Uint8Array(sig));
}

export async function verifyStripeSignature(
  payload: string,
  header: string | null,
  secret: string,
  nowSeconds: number,
  toleranceSeconds = 300,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (!header) return { ok: false, reason: "Missing Stripe-Signature header." };
  const parts = header.split(",").map((p) => p.trim());
  const timestamp = parts.find((p) => p.startsWith("t="))?.slice(2);
  const signatures = parts.filter((p) => p.startsWith("v1=")).map((p) => p.slice(3));
  if (!timestamp || signatures.length === 0) return { ok: false, reason: "Malformed Stripe-Signature header." };
  const t = Number(timestamp);
  if (!Number.isFinite(t) || Math.abs(nowSeconds - t) > toleranceSeconds) {
    return { ok: false, reason: "The Stripe event timestamp is outside the tolerance." };
  }
  const expected = await hmacHex(secret, `${timestamp}.${payload}`);
  const match = signatures.some((sig) => {
    if (sig.length !== expected.length) return false;
    let diff = 0;
    for (let i = 0; i < sig.length; i++) diff |= sig.charCodeAt(i) ^ expected.charCodeAt(i);
    return diff === 0;
  });
  return match ? { ok: true } : { ok: false, reason: "The Stripe signature does not match." };
}

// ---------------------------------------------------------------------------
// Applying a Stripe event
// ---------------------------------------------------------------------------

export type ApplyResult = { applied: boolean; reason?: string };

// Each event is processed once (stripe_events), a Checkout Session only ever
// changes the company recorded for it, and an older event never undoes a newer one.
export async function applyStripeEvent(client: BillingClient, event: StripeEvent): Promise<ApplyResult> {
  const claimed = await client.query(
    `INSERT INTO stripe_events (event_id, event_created) VALUES ($1, $2) ON CONFLICT (event_id) DO NOTHING RETURNING event_id`,
    [event.id, event.created],
  );
  if (claimed.rows.length === 0) return { applied: false, reason: "duplicate event" };

  if (event.type === "checkout.session.completed") {
    const sessionId = String(event.data.object.id ?? "");
    if (!sessionId) return { applied: false, reason: "event has no session id" };
    const session = await client.query(
      `SELECT org_id, plan_id FROM checkout_sessions WHERE session_id = $1`,
      [sessionId],
    );
    const row = session.rows[0] as { org_id: string; plan_id: string } | undefined;
    if (!row) return { applied: false, reason: "unknown checkout session" };
    // The company comes from the stored session, never from event metadata.
    const updated = await client.query(
      `UPDATE company_plans SET plan_id = $2, status = 'active', plan_updated_epoch = $3, updated_at = now()
       WHERE org_id = $1 AND plan_updated_epoch < $3 RETURNING org_id`,
      [row.org_id, row.plan_id, event.created],
    );
    await client.query(`UPDATE checkout_sessions SET completed_at = now() WHERE session_id = $1`, [sessionId]);
    return updated.rows.length > 0 ? { applied: true } : { applied: false, reason: "older than the applied plan change" };
  }

  if (event.type === "customer.subscription.deleted") {
    const subscriptionId = String(event.data.object.id ?? "");
    const updated = await client.query(
      `UPDATE company_plans SET plan_id = 'free', status = 'cancelled', plan_updated_epoch = $2, updated_at = now()
       WHERE stripe_subscription_id = $1 AND plan_updated_epoch < $2 RETURNING org_id`,
      [subscriptionId, event.created],
    );
    return updated.rows.length > 0 ? { applied: true } : { applied: false, reason: "unknown subscription or older event" };
  }

  return { applied: false, reason: `ignored event type ${event.type}` };
}

// Used by background work: a cancelled plan stops the job at its next check.
export async function assertPlanActive(lookup: () => Promise<{ plan_id: string; status: string } | null>): Promise<{ ok: true } | { ok: false; reason: string }> {
  const row = await lookup();
  if (!row) return { ok: true };
  if (row.status === "cancelled") return { ok: false, reason: "The company's subscription was cancelled; the job stopped at its next check." };
  return { ok: true };
}
