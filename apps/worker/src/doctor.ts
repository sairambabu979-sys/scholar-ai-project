/** CLI entry for `npm run doctor`. Exits non-zero when something must be fixed. */
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadEnvFiles } from "@scholar/config/load-env";
import { createPrismaClient } from "@scholar/db";
import { formatChecks, runDoctorChecks } from "./doctor-checks.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../../..");
loadEnvFiles(root);

const migrationsDir = path.join(root, "packages/db/prisma/migrations");
const migrationNames = readdirSync(migrationsDir, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name)
  .sort();

const checks = await runDoctorChecks({
  raw: process.env,
  migrationNames,
  probeDatabase: async (env) => {
    const db = createPrismaClient(env.databaseUrl);
    try {
      const rows = await db.$queryRaw<Array<{ migration_name: string }>>`
        SELECT migration_name FROM _prisma_migrations
        WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`;
      return { reachable: true, appliedMigrations: rows.map((r) => r.migration_name) };
    } catch (e) {
      // A reachable database without the migrations table has simply not been migrated.
      if (e instanceof Error && /_prisma_migrations/.test(e.message)) {
        return { reachable: true, appliedMigrations: [] };
      }
      return { reachable: false, appliedMigrations: [] };
    } finally {
      await db.$disconnect();
    }
  },
});

console.log(formatChecks(checks));
process.exit(checks.some((c) => c.status === "fail") ? 1 : 0);
