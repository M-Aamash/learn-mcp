import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { neonConfig, Pool } from "@neondatabase/serverless";
import ws from "ws";

neonConfig.webSocketConstructor = ws;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.resolve(__dirname, "..", "db", "migrations");

async function loadDatabaseUrl() {
  const keys = ["MIGRATION_DATABASE_URL", "DATABASE_URL"];
  for (const key of keys) {
    if (process.env[key]) return process.env[key];
  }
  for (const file of [".dev.vars", ".env.local", ".env"]) {
    try {
      const content = await readFile(path.resolve(__dirname, "..", file), "utf8");
      for (const key of keys) {
        for (const line of content.split(/\r?\n/)) {
          const m = line.match(new RegExp(`^\\s*${key}\\s*=\\s*"?(.*)"?\\s*$`));
          if (m && m[1]) return m[1];
        }
      }
    } catch {
      // ignore missing file
    }
  }
  throw new Error(
    "MIGRATION_DATABASE_URL or DATABASE_URL is not set. Add it to .dev.vars or export it before running migrations.",
  );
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
  const result = await pool.query(
    "SELECT filename FROM _migrations ORDER BY filename ASC",
  );
  return new Set(result.rows.map((r) => r.filename));
}

async function main() {
  const databaseUrl = await loadDatabaseUrl();
  const pool = new Pool({ connectionString: databaseUrl });
  try {
    await ensureMigrationsTable(pool);
    const applied = await appliedFilenames(pool);
    const files = (await readdir(migrationsDir))
      .filter((f) => f.endsWith(".sql"))
      .sort();

    const pending = files.filter((f) => !applied.has(f));
    if (pending.length === 0) {
      console.log("No pending migrations.");
      return;
    }

    for (const file of pending) {
      const sql = await readFile(path.join(migrationsDir, file), "utf8");
      console.log(`Applying ${file}...`);
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(sql);
        await client.query(
          "INSERT INTO _migrations (filename) VALUES ($1)",
          [file],
        );
        await client.query("COMMIT");
        console.log(`Applied ${file}`);
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }
    }

    console.log(`Applied ${pending.length} migration(s).`);
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
