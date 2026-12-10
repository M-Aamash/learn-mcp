import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { neonConfig, Pool } from "@neondatabase/serverless";
import ws from "ws";

neonConfig.webSocketConstructor = ws;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.resolve(__dirname, "..", "db", "migrations");

async function loadEnvFile(file) {
  try {
    const content = await readFile(path.resolve(__dirname, "..", file), "utf8");
    const out = {};
    for (const line of content.split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*"?(.*)"?\s*$/);
      if (m) out[m[1]] = m[2];
    }
    return out;
  } catch {
    return {};
  }
}

async function loadAllEnv() {
  const files = [".dev.vars", ".env.local", ".env"];
  const merged = {};
  for (const f of files) Object.assign(merged, await loadEnvFile(f));
  return { ...merged, ...process.env };
}

function collectDatabaseUrls(env) {
  const urls = [];
  const add = (v) => {
    if (!v || typeof v !== "string") return;
    const trimmed = v.trim();
    if (!trimmed) return;
    if (!urls.includes(trimmed)) urls.push(trimmed);
  };
  // Primary migration target
  add(env.MIGRATION_DATABASE_URL || env.DATABASE_URL);
  // Enterprise/dedicated targets
  add(env.ENTERPRISE_MIGRATION_DATABASE_URL || env.ENTERPRISE_DATABASE_URL);
  // Optional explicit list: comma or newline separated
  const list = env.TENANT_DATABASE_URLS;
  if (list) {
    for (const part of list.split(/[,\n]/)) add(part.trim());
  }
  // TENANT_DATABASE_URL_<NAME>
  for (const [k, v] of Object.entries(env)) {
    if (k.startsWith("TENANT_DATABASE_URL_")) add(v);
  }
  if (urls.length === 0) {
    throw new Error(
      "No database URL found. Set MIGRATION_DATABASE_URL/DATABASE_URL (and ENTERPRISE_* for dedicated tenants).",
    );
  }
  return urls;
}

async function ensureMigrationsTable(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS _migrations (
      id serial PRIMARY KEY,
      filename text NOT NULL UNIQUE,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `);
}

async function appliedFilenames(pool) {
  const result = await pool.query("SELECT filename FROM _migrations ORDER BY filename ASC");
  return new Set(result.rows.map((r) => r.filename));
}

async function migrateOne(databaseUrl, label) {
  const pool = new Pool({ connectionString: databaseUrl });
  try {
    await ensureMigrationsTable(pool);
    const applied = await appliedFilenames(pool);
    const files = (await readdir(migrationsDir)).filter((f) => f.endsWith(".sql")).sort();
    const pending = files.filter((f) => !applied.has(f));
    if (pending.length === 0) {
      console.log(`[${label}] No pending migrations.`);
      return { label, applied: 0 };
    }
    for (const file of pending) {
      const sql = await readFile(path.join(migrationsDir, file), "utf8");
      console.log(`[${label}] Applying ${file}...`);
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(sql);
        await client.query("INSERT INTO _migrations (filename) VALUES ($1)", [file]);
        await client.query("COMMIT");
        console.log(`[${label}] Applied ${file}`);
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }
    }
    console.log(`[${label}] Applied ${pending.length} migration(s).`);
    return { label, applied: pending.length };
  } finally {
    await pool.end();
  }
}

async function main() {
  const env = await loadAllEnv();
  const urls = collectDatabaseUrls(env);
  const onlyPrimary = process.argv.includes("--primary");
  const targets = onlyPrimary ? [urls[0]] : urls;
  console.log(`Migrating ${targets.length} database(s)...`);
  for (let i = 0; i < targets.length; i++) {
    const label = i === 0 ? "shared" : `tenant-${i}`;
    await migrateOne(targets[i], label);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
