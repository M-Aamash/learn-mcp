import { betterAuth } from "better-auth";
import { jwt } from "better-auth/plugins";
import { organization } from "better-auth/plugins";
import { mcp } from "@better-auth/mcp";
import { cimd } from "@better-auth/cimd";
import { getMigrations } from "better-auth/db/migration";
import { env } from "cloudflare:workers";

export type AppEnv = {
  DB: D1Database;
  CACHE?: KVNamespace;
  BETTER_AUTH_SECRET: string;
  BETTER_AUTH_URL?: string;
  MIGRATE_SECRET?: string;
};

const appEnv = env as unknown as AppEnv;
const baseUrl = appEnv.BETTER_AUTH_URL || "http://localhost:8787";
export const mcpResource = `${baseUrl}/mcp`;

// Workers-compatible CIMD fetch: the @better-auth/cimd/node transport uses
// Node-only APIs (dns, https, net) that are unavailable in Cloudflare Workers.
const fetchClientMetadataResource = async (
  input: string | URL | Request,
  init?: RequestInit,
): Promise<Response> => {
  return fetch(input, init);
};

export const auth = betterAuth({
  baseURL: baseUrl,
  secret: appEnv.BETTER_AUTH_SECRET,
  database: appEnv.DB,
  disabledPaths: ["/token"],
  emailAndPassword: {
    enabled: true,
  },
  user: {
    additionalFields: {
      activeOrganizationId: {
        type: "string",
        required: false,
        input: false,
        returned: true,
      },
    },
  },
  plugins: [
    jwt({
      disableSettingJwtHeader: true,
      jwks: {
        disablePrivateKeyEncryption: true,
      },
      jwt: {
        definePayload: ({ user }) => ({
          userId: user.id,
          orgId:
            (user as { activeOrganizationId?: string | null })
              .activeOrganizationId ?? null,
          email: user.email,
        }),
      },
    }),
    organization(),
    mcp({
      loginPage: "/sign-in",
      consentPage: "/consent",
      resource: mcpResource,
      scopes: ["openid", "profile", "offline_access", "mcp:read"],
      allowDynamicClientRegistration: true,
      allowUnauthenticatedClientRegistration: true,
      customAccessTokenClaims: async ({ user }) => {
        if (!user?.id) return {};
        const activeOrgId =
          (user as { activeOrganizationId?: string | null }).activeOrganizationId ??
          null;
        let orgId = activeOrgId;
        if (!orgId) {
          const row = await appEnv.DB.prepare(
            "SELECT organizationId FROM member WHERE userId = ? ORDER BY createdAt ASC LIMIT 1",
          )
            .bind(user.id)
            .first<{ organizationId: string }>();
          orgId = row?.organizationId ?? null;
        }
        return {
          userId: user.id,
          orgId,
          email: user.email,
        };
      },
    }),
    cimd({
      fetchClientMetadataResource,
      metadataProfile: "mcp-2026-07-28",
    }),
  ],
  databaseHooks: {
    user: {
      create: {
        after: async (user) => {
          try {
            const organizationId = crypto.randomUUID();
            const now = new Date().toISOString();
            const slug = `personal-${user.id}`;
            await appEnv.DB.prepare(
              "INSERT INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)",
            )
              .bind(organizationId, `${user.name}'s workspace`, slug, now)
              .run();
            await appEnv.DB.prepare(
              "INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)",
            )
              .bind(crypto.randomUUID(), organizationId, user.id, "admin", now)
              .run();
            await appEnv.DB.prepare(
              "UPDATE user SET activeOrganizationId = ? WHERE id = ?",
            )
              .bind(organizationId, user.id)
              .run();
          } catch (error) {
            console.error("personal organization creation failed", error);
          }
        },
      },
    },
  },
});

export async function runMigrations() {
  const { toBeCreated, toBeAdded, runMigrations: migrate } =
    await getMigrations(auth.options);
  await migrate();
  return {
    created: toBeCreated.map((table) => table.table),
    added: toBeAdded.map((table) => table.table),
  };
}
