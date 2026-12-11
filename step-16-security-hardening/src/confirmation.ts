// Step 16: sealed confirmation tokens for destructive tools.
// The token is HMAC-signed and bound to the company, user, tool and exact
// arguments, with a short expiry. It is the `requestState` of a form elicitation
// and the fallback token for clients without elicitation. A retry whose state is
// missing, changed, expired or from another user/company is refused.
export const CONFIRMATION_TTL_MS = 5 * 60 * 1000;

export type ConfirmationBinding = {
  orgId: string;
  userId: string;
  tool: string;
  // SHA-256 hex of the canonical arguments.
  argsHash: string;
  expiresAt: number;
};

type SealedPayload = ConfirmationBinding & { v: 1 };

function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64url(text: string): Uint8Array {
  const padded = text.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (text.length % 4)) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

async function hmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

async function hmac(secret: string, text: string): Promise<Uint8Array> {
  const key = await hmacKey(secret);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(text)));
}

// Stable JSON: object keys sorted, so the same arguments always hash the same.
export function canonicalArgs(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonicalArgs).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalArgs(v)}`).join(",")}}`;
}

export async function hashArgs(args: unknown): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonicalArgs(args)));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function sealConfirmation(binding: ConfirmationBinding, secret: string): Promise<string> {
  const payload: SealedPayload = { v: 1, ...binding };
  const encoded = base64url(new TextEncoder().encode(JSON.stringify(payload)));
  const signature = base64url(await hmac(secret, encoded));
  return `${encoded}.${signature}`;
}

export type VerifyResult = { ok: true } | { ok: false; reason: string };

export async function verifyConfirmation(
  token: string | undefined,
  expected: { orgId: string; userId: string; tool: string; args: unknown },
  secret: string,
  now: number = Date.now(),
): Promise<VerifyResult> {
  if (!token || typeof token !== "string") return { ok: false, reason: "A confirmation token is required." };
  const [encoded, signature] = token.split(".");
  if (!encoded || !signature) return { ok: false, reason: "The confirmation token is malformed." };
  const expectedSig = base64url(await hmac(secret, encoded));
  // Compare the full strings; the signature is already fixed-length.
  if (signature.length !== expectedSig.length) return { ok: false, reason: "The confirmation token was tampered with." };
  let diff = 0;
  for (let i = 0; i < signature.length; i++) diff |= signature.charCodeAt(i) ^ expectedSig.charCodeAt(i);
  if (diff !== 0) return { ok: false, reason: "The confirmation token was tampered with." };

  let payload: SealedPayload;
  try {
    payload = JSON.parse(new TextDecoder().decode(fromBase64url(encoded))) as SealedPayload;
  } catch {
    return { ok: false, reason: "The confirmation token is malformed." };
  }
  if (payload.v !== 1) return { ok: false, reason: "The confirmation token version is not supported." };
  if (payload.expiresAt <= now) return { ok: false, reason: "The confirmation expired; request a new one." };
  if (payload.orgId !== expected.orgId) return { ok: false, reason: "The confirmation belongs to another company." };
  if (payload.userId !== expected.userId) return { ok: false, reason: "The confirmation belongs to another user." };
  if (payload.tool !== expected.tool) return { ok: false, reason: "The confirmation is for a different tool." };
  if (payload.argsHash !== (await hashArgs(expected.args))) return { ok: false, reason: "The arguments changed since the confirmation was issued." };
  return { ok: true };
}
