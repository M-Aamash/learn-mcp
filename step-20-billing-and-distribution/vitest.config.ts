import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import { readFileSync } from "node:fs";

function devVar(name: string): string | undefined {
  try {
    const content = readFileSync(".dev.vars", "utf8");
    for (const line of content.split(/\r?\n/)) {
      const m = line.match(new RegExp(`^\\s*${name}\\s*=\\s*"?([^"]*)"?\\s*$`));
      if (m) return m[1];
    }
  } catch {}
  // CI provides the same values as environment variables.
  return process.env[name];
}

const localHyperdrive =
  process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE ||
  devVar("CONNECTOR_DATABASE_URL") ||
  devVar("DATABASE_URL");
if (localHyperdrive) {
  process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE = localHyperdrive;
}

const localEnterpriseHyperdrive =
  process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE ||
  devVar("ENTERPRISE_CONNECTOR_DATABASE_URL") ||
  devVar("ENTERPRISE_DATABASE_URL") ||
  localHyperdrive;
if (localEnterpriseHyperdrive) {
  process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE = localEnterpriseHyperdrive;
}

const bindings: Record<string, string> = { EMBEDDING_MODE: devVar("EMBEDDING_MODE") || "test", RETRIEVAL_THRESHOLD: "0.25" };
for (const key of ["BETTER_AUTH_SECRET", "BETTER_AUTH_URL", "DATABASE_URL", "CONNECTOR_DATABASE_URL", "MIGRATE_SECRET", "CONFIRMATION_SECRET", "ENTERPRISE_DATABASE_URL", "ENTERPRISE_CONNECTOR_DATABASE_URL", "EMBEDDING_MODE"]) {
  const v = devVar(key);
  if (v) bindings[key] = v;
}
// Test-only fallbacks so protocol tests can run without a local .dev.vars.
// These are fake literals, never production secrets.
if (!bindings.BETTER_AUTH_SECRET) bindings.BETTER_AUTH_SECRET = "test-only-better-auth-secret";
if (!bindings.MIGRATE_SECRET) bindings.MIGRATE_SECRET = "dev-only-migrate-secret";
if (!bindings.CONFIRMATION_SECRET) bindings.CONFIRMATION_SECRET = "test-only-confirmation-secret";
if (!bindings.STRIPE_WEBHOOK_SECRET) bindings.STRIPE_WEBHOOK_SECRET = "test-only-stripe-webhook-secret";

export default defineConfig({
  // Neon round trips from the test runtime are slow; give each test room.
  // Migration DDL is not safe when many files call /migrate at once, so run
  // files sequentially.
  test: { testTimeout: 60000, hookTimeout: 120000, fileParallelism: false },
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.toml" },
      miniflare: { bindings },
      remoteBindings: false,
    }),
  ],
  resolve: {
    alias: {
      pg: "@neondatabase/serverless",
    },
  },
});



