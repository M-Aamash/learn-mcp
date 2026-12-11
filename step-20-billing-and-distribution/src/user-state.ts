import { DurableObject } from "cloudflare:workers";
import { EVENT_TYPES } from "./events";

export type DraftItem = { product_id: string; quantity: number };
export type DraftOrder = {
  order_id: string;
  customer_id: string;
  order_date: string;
  items: DraftItem[];
  updatedAt: number;
};

type RateState = { windowStart: number; count: number };

const DRAFT_KEY = "draft";
const SUBSCRIPTIONS_KEY = "event-subscriptions";
const THRESHOLD_KEY = "threshold-state";
const USAGE_KEY = "plan-usage";
const RATE_KEY = "rate";
const NOW_KEY = "__test_now_ms";
const DAY_MS = 24 * 60 * 60 * 1000;
export const RATE_LIMIT_MAX = 20;
export const RATE_LIMIT_WINDOW_MS = 60 * 1000;
export const DRAFT_TTL_MS = DAY_MS;

function isDraft(v: unknown): v is DraftOrder {
  if (!v || typeof v !== "object") return false;
  const d = v as Record<string, unknown>;
  return typeof d.order_id === "string" && typeof d.customer_id === "string" && typeof d.order_date === "string"
    && Array.isArray(d.items) && typeof d.updatedAt === "number";
}

export class UserState extends DurableObject<Cloudflare.Env> {
  private async nowMs(): Promise<number> {
    const override = await this.ctx.storage.get<number>(NOW_KEY);
    return typeof override === "number" ? override : Date.now();
  }

  async __test_setNow(ms: number | null): Promise<void> {
    if (ms === null) await this.ctx.storage.delete(NOW_KEY);
    else await this.ctx.storage.put(NOW_KEY, ms);
  }

  async __test_getAlarm(): Promise<number | null> {
    const alarm = await this.ctx.storage.getAlarm();
    return alarm ?? null;
  }

  async getDraft(): Promise<DraftOrder | null> {
    const draft = await this.ctx.storage.get<DraftOrder>(DRAFT_KEY);
    return isDraft(draft) ? draft : null;
  }

  async addToDraft(input: { order_id: string; customer_id: string; order_date: string; item: DraftItem }): Promise<DraftOrder> {
    const now = await this.nowMs();
    const existing = await this.getDraft();
    let draft: DraftOrder;
    if (!existing) {
      draft = { order_id: input.order_id, customer_id: input.customer_id, order_date: input.order_date, items: [input.item], updatedAt: now };
    } else {
      if (existing.order_id !== input.order_id || existing.customer_id !== input.customer_id || existing.order_date !== input.order_date) {
        throw new Error("DRAFT_CONFLICT: Draft already exists for a different order. View or clear the draft before starting a new one.");
      }
      const items = existing.items.map((i) => ({ ...i }));
      const idx = items.findIndex((i) => i.product_id === input.item.product_id);
      if (idx >= 0) items[idx] = { product_id: items[idx].product_id, quantity: items[idx].quantity + input.item.quantity };
      else items.push(input.item);
      draft = { ...existing, items, updatedAt: now };
    }
    await this.ctx.storage.put(DRAFT_KEY, draft);
    await this.ctx.storage.setAlarm(now + DRAFT_TTL_MS);
    return draft;
  }

  async clearDraft(): Promise<{ cleared: boolean; hadDraft: boolean }> {
    const hadDraft = (await this.getDraft()) !== null;
    await this.ctx.storage.delete(DRAFT_KEY);
    await this.ctx.storage.deleteAlarm();
    return { cleared: true, hadDraft };
  }

  async clearDraftIfMatches(orderId: string): Promise<{ cleared: boolean }> {
    const draft = await this.getDraft();
    if (!draft) return { cleared: false };
    if (draft.order_id !== orderId) return { cleared: false };
    await this.ctx.storage.delete(DRAFT_KEY);
    await this.ctx.storage.deleteAlarm();
    return { cleared: true };
  }

  async checkAndConsumeWrite(limit = RATE_LIMIT_MAX, windowMs = RATE_LIMIT_WINDOW_MS): Promise<
    | { ok: true; remaining: number; limit: number; windowMs: number }
    | { ok: false; retryAfterMs: number; retryAt: number; limit: number; windowMs: number }
  > {
    const now = await this.nowMs();
    const current = (await this.ctx.storage.get<RateState>(RATE_KEY)) ?? { windowStart: now, count: 0 };
    let state = current;
    if (now - state.windowStart >= windowMs) {
      state = { windowStart: now, count: 0 };
    }
    if (state.count >= limit) {
      const retryAfterMs = Math.max(1, state.windowStart + windowMs - now);
      return { ok: false, retryAfterMs, retryAt: now + retryAfterMs, limit, windowMs };
    }
    state = { windowStart: state.windowStart, count: state.count + 1 };
    await this.ctx.storage.put(RATE_KEY, state);
    return { ok: true, remaining: Math.max(0, limit - state.count), limit, windowMs };
  }


  // Step 15: per-user event subscriptions and threshold state, scoped to the
  // company by the object name (org:<orgId>:user:<userId>).
  async getSubscriptions(): Promise<string[]> {
    const stored = await this.ctx.storage.get<string[]>(SUBSCRIPTIONS_KEY);
    return Array.isArray(stored) ? stored : [];
  }

  async setSubscriptions(types: string[]): Promise<string[]> {
    const clean = Array.from(new Set(types.filter((t) => (EVENT_TYPES as readonly string[]).includes(t))));
    await this.ctx.storage.put(SUBSCRIPTIONS_KEY, clean);
    return clean;
  }

  // Last threshold total sent per month, so a month's threshold fires once.
  async getThresholdSent(month: string): Promise<number | null> {
    const stored = (await this.ctx.storage.get<Record<string, number>>(THRESHOLD_KEY)) ?? {};
    const value = stored[month];
    return typeof value === "number" ? value : null;
  }

  async setThresholdSent(month: string, total: number): Promise<void> {
    const stored = (await this.ctx.storage.get<Record<string, number>>(THRESHOLD_KEY)) ?? {};
    stored[month] = total;
    await this.ctx.storage.put(THRESHOLD_KEY, stored);
  }

  // Step 20: monthly usage for the company. The DO serializes requests, so
  // concurrent calls are counted one at a time and cannot pass the limit.
  async checkAndConsumeUsage(limit: number, period: string): Promise<{ ok: boolean; used: number; limit: number; period: string }> {
    const state = (await this.ctx.storage.get<{ period: string; used: number }>(USAGE_KEY)) ?? { period, used: 0 };
    const current = state.period === period ? state : { period, used: 0 };
    if (current.used >= limit) return { ok: false, used: current.used, limit, period };
    current.used += 1;
    await this.ctx.storage.put(USAGE_KEY, current);
    return { ok: true, used: current.used, limit, period };
  }

  async getUsage(period: string): Promise<{ used: number; period: string }> {
    const state = (await this.ctx.storage.get<{ period: string; used: number }>(USAGE_KEY)) ?? { period, used: 0 };
    return { used: state.period === period ? state.used : 0, period };
  }

  async __test_resetUsage(): Promise<void> {
    await this.ctx.storage.delete(USAGE_KEY);
  }

  async alarm(): Promise<void> {
    const draft = await this.getDraft();
    if (!draft) {
      await this.ctx.storage.deleteAlarm();
      return;
    }
    const now = await this.nowMs();
    if (draft.updatedAt + DRAFT_TTL_MS <= now) {
      await this.ctx.storage.delete(DRAFT_KEY);
      await this.ctx.storage.deleteAlarm();
      return;
    }
    // Draft was touched; reschedule for remaining TTL.
    await this.ctx.storage.setAlarm(draft.updatedAt + DRAFT_TTL_MS);
  }
}



