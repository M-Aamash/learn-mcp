export type TenantTier = "shared" | "enterprise";

export type TenantContext = {
  orgId: string;
  userId: string;
  role: string;
  tier: TenantTier;
};

export type TenantEnvelope = {
  orgId: string;
  userId: string;
  requestId: string;
};

export function tenantKey(ctx: Pick<TenantContext, "orgId">, ...parts: string[]): string {
  if (!ctx?.orgId || typeof ctx.orgId !== "string" || !ctx.orgId.trim()) {
    throw new Error("tenantKey requires a non-empty orgId");
  }
  const cleanParts = parts.map((p, i) => {
    if (typeof p !== "string" || !p.trim()) throw new Error(`tenantKey part ${i} must be a non-empty string`);
    return p;
  });
  return `org:${ctx.orgId}:${cleanParts.join(":")}`;
}

export function tenantObjectName(ctx: Pick<TenantContext, "orgId">): string {
  if (!ctx?.orgId || typeof ctx.orgId !== "string" || !ctx.orgId.trim()) {
    throw new Error("tenantObjectName requires a non-empty orgId");
  }
  return `org:${ctx.orgId}`;
}

export function tenantEnvelope(ctx: Pick<TenantContext, "orgId" | "userId">, requestId: string): TenantEnvelope {
  if (!ctx?.orgId || !ctx.orgId.trim()) throw new Error("tenantEnvelope requires orgId");
  if (!ctx?.userId || !ctx.userId.trim()) throw new Error("tenantEnvelope requires userId");
  if (!requestId || typeof requestId !== "string" || !requestId.trim()) throw new Error("tenantEnvelope requires requestId");
  return { orgId: ctx.orgId, userId: ctx.userId, requestId };
}
