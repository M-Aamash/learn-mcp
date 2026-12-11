// Step 21: pure helpers for Stockroom Inventory.
export type StockRow = {
  product_id: string;
  name?: string;
  supplier_id?: string | null;
  supplier_name?: string | null;
  on_hand: number;
  reorder_at: number;
  unit_cost: number;
};

export type StockStatus = "out" | "low" | "ok";

export function stockStatus(item: Pick<StockRow, "on_hand" | "reorder_at">): StockStatus {
  if (item.on_hand <= 0) return "out";
  if (item.on_hand <= item.reorder_at) return "low";
  return "ok";
}

export function needsReorder(item: Pick<StockRow, "on_hand" | "reorder_at">): boolean {
  return stockStatus(item) !== "ok";
}

// Suggested order quantity: bring stock back to twice the reorder point.
export function suggestedQuantity(item: Pick<StockRow, "on_hand" | "reorder_at">): number {
  const target = Math.max(item.reorder_at * 2, item.reorder_at + 1);
  return Math.max(0, target - item.on_hand);
}

export function purchaseOrderTotal(lines: Array<{ quantity: number; unit_cost: number }>): number {
  return Math.round(lines.reduce((sum, l) => sum + l.quantity * l.unit_cost, 0) * 100) / 100;
}

export function canApprovePo(role: string): boolean {
  return role === "owner" || role === "admin" || role === "manager";
}

export function poTransitions(): Record<string, string[]> {
  return {
    draft: ["pending_approval", "cancelled"],
    pending_approval: ["approved", "cancelled"],
    approved: ["sent", "cancelled"],
    sent: ["received", "cancelled"],
    received: [],
    cancelled: [],
  };
}

export function canTransitionPo(from: string, to: string): boolean {
  return (poTransitions()[from] ?? []).includes(to);
}
