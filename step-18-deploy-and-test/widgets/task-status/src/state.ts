// Pure state mapping for the TaskStatus widget, kept free of React so it can be
// tested without a DOM.

export type ReportSummary = {
  totals?: { orders?: number; revenue?: number };
  by_month?: Array<{ month: string; orders: number; revenue: number }>;
  by_product?: Array<{ product_id: string; units: number; revenue: number }>;
  by_customer?: Array<{ customer_id: string; orders: number; revenue: number }>;
};

export type InputRequest = { key?: string; method?: string; message?: string };

export type ReportState = {
  report_id?: string;
  year?: number;
  status?: string;
  current_step?: string | null;
  finished?: boolean;
  reason?: string | null;
  error?: string | null;
  instance_status?: string | null;
  input_request?: InputRequest | null;
  summary?: ReportSummary | null;
};

export type TaskTone = "working" | "input_required" | "completed" | "failed" | "cancelled";

export type TaskView = {
  tone: TaskTone;
  label: string;
  detail: string;
  // 1-based stage reached, for the progress list.
  stage: number;
};

export const STAGES = ["Reading orders", "Computing totals", "Waiting for approval", "Published"] as const;

// Maps the server's report status to the five task states the widget shows.
export function taskViewOf(report: ReportState): TaskView {
  const status = report.status ?? "running";
  if (status === "input_required") {
    return {
      tone: "input_required",
      label: "Input required",
      detail: report.input_request?.message ?? "The report needs your confirmation before it can continue.",
      stage: 1,
    };
  }
  if (status === "published") {
    return { tone: "completed", label: "Completed", detail: "The report is finished and published.", stage: 4 };
  }
  if (status === "cancelled") {
    return { tone: "cancelled", label: "Cancelled", detail: report.reason ?? "The report was cancelled.", stage: 1 };
  }
  if (status === "failed" || status === "refused" || status === "expired") {
    return { tone: "failed", label: "Failed", detail: report.reason ?? report.error ?? "The report did not complete.", stage: 1 };
  }
  if (status === "awaiting_approval") {
    return { tone: "working", label: "Working", detail: "Waiting for a manager to approve the report.", stage: 3 };
  }
  return { tone: "working", label: "Working", detail: report.current_step ?? "Reading orders.", stage: 2 };
}

export function formatMoney(value: number | undefined): string {
  return `$${Number(value ?? 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
