import { describe, expect, it } from "vitest";
import prompts from "../evals/prompts.json";

const WIDGETS = new Set([null, "OrdersTable", "SalesChart", "OrderForm", "TaskStatus"]);

describe("Step 17 eval set", () => {
  it("has 30 prompts with unique ids", () => {
    expect(prompts.length).toBe(30);
    expect(new Set(prompts.map((p) => p.id)).size).toBe(30);
  });

  it("every prompt names a tool and a valid widget", () => {
    for (const p of prompts) {
      expect(p.prompt.length).toBeGreaterThan(5);
      expect(typeof p.expected_tool).toBe("string");
      expect(p.expected_tool.length).toBeGreaterThan(0);
      expect(WIDGETS.has(p.expected_widget)).toBe(true);
      expect(p.expected_arguments).toBeTypeOf("object");
    }
  });

  it("covers reads, writes, tasks and events", () => {
    const tools = new Set(prompts.map((p) => p.expected_tool));
    for (const required of ["list_orders", "get_sales_summary", "create_order", "start_sales_report", "get_report_status", "subscribe_events", "list_recent_events"]) {
      expect(tools.has(required)).toBe(true);
    }
  });
});
