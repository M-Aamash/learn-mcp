import { describe, expect, it } from "vitest";
import { tenantKey, tenantObjectName, tenantEnvelope } from "../src/tenant";

describe("tenant helpers", () => {
  it("tenantKey builds org-scoped keys", () => {
    expect(tenantKey({ orgId: "org_1" }, "settings")).toBe("org:org_1:settings");
    expect(tenantKey({ orgId: "org_1" }, "cache", "orders", "42")).toBe("org:org_1:cache:orders:42");
  });

  it("tenantKey rejects empty org or parts", () => {
    expect(() => tenantKey({ orgId: "" } as any, "settings")).toThrow();
    expect(() => tenantKey({ orgId: "org_1" }, "")).toThrow();
  });

  it("tenantObjectName builds org-scoped DO name", () => {
    expect(tenantObjectName({ orgId: "org_1" })).toBe("org:org_1");
  });

  it("tenantObjectName rejects empty org", () => {
    expect(() => tenantObjectName({ orgId: " " } as any)).toThrow();
  });

  it("tenantEnvelope carries org, user, requestId", () => {
    expect(tenantEnvelope({ orgId: "org_1", userId: "u1" }, "req-1")).toEqual({
      orgId: "org_1",
      userId: "u1",
      requestId: "req-1",
    });
  });

  it("tenantEnvelope rejects missing fields", () => {
    expect(() => tenantEnvelope({ orgId: "", userId: "u1" } as any, "r")).toThrow();
    expect(() => tenantEnvelope({ orgId: "o", userId: "" } as any, "r")).toThrow();
    expect(() => tenantEnvelope({ orgId: "o", userId: "u" }, "")).toThrow();
  });
});
