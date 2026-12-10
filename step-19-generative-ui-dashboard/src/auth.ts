import { betterAuth } from "better-auth";
import { jwt } from "better-auth/plugins";
import { organization } from "better-auth/plugins";
import { mcp } from "@better-auth/mcp";
import { cimd } from "@better-auth/cimd";
import { getMigrations } from "better-auth/db/migration";
import { env } from "cloudflare:workers";
import { authPool, authQuery, findFirstOrganizationId, ownerPool } from "./auth-db";
import { Kysely, PostgresDialect } from "kysely";

// Workers cannot reuse a connection across requests. Transactions hold a
// WebSocket open across the request, so the adapter runs without them; each
// statement goes over Neon HTTP instead.
function authKysely(pool: ReturnType<typeof authPool>) {
  // The HTTP pool implements the pg surface Kysely uses (connect/query/release).
  return new Kysely({ dialect: new PostgresDialect({ pool: pool as never }) });
}

export type AppEnv = {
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
  database: { db: authKysely(authPool()), type: "postgres", transaction: false },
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
      scopes: ["openid", "profile", "offline_access", "mcp:read", "mcp:write"],
      allowDynamicClientRegistration: true,
      allowUnauthenticatedClientRegistration: true,
      customAccessTokenClaims: async ({ user }) => {
        if (!user?.id) return {};
        const activeOrgId =
          (user as { activeOrganizationId?: string | null }).activeOrganizationId ??
          null;
        let orgId = activeOrgId;
        if (!orgId) {
          orgId = await findFirstOrganizationId(user.id);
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
            const slug = `personal-${user.id}`;
            await authQuery(
              `INSERT INTO organization (id, name, slug, "createdAt") VALUES ($1, $2, $3, now())`,
              [organizationId, `${user.name}'s workspace`, slug],
            );
            await authQuery(
              `INSERT INTO member (id, "organizationId", "userId", role, "createdAt") VALUES ($1, $2, $3, $4, now())`,
              [crypto.randomUUID(), organizationId, user.id, "admin"],
            );
            await authQuery(`UPDATE "user" SET "activeOrganizationId" = $1 WHERE id = $2`, [organizationId, user.id]);
          } catch (error) {
            console.error("personal organization creation failed", error);
          }
        },
      },
    },
  },
});

export async function runMigrations() {
  // Schema changes run as the database owner; runtime queries use the
  // least-privilege connector role.
  const { toBeCreated, toBeAdded, runMigrations: migrate } =
    await getMigrations({ ...auth.options, database: { db: authKysely(ownerPool()), type: "postgres", transaction: false } });
  await migrate();
  // Better Auth creates the tables as owner; the runtime role needs access.
  await ownerPool().query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO step06_connector`);
  await ownerPool().query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO step06_connector`);
  return {
    created: toBeCreated.map((table) => table.table),
    added: toBeAdded.map((table) => table.table),
  };
}


