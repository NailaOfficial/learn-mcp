/**
 * The data matrix (book lesson 19.12): act as one company against every table
 * and try to read, change or create another company's rows. Each probe runs
 * as mcp_connector in its own transaction and is always rolled back.
 *
 * It returns findings instead of throwing, so the tests can show it catching
 * planted bugs as well as passing on the real setup.
 */
import { beginAsConnector } from "./pg-service.ts";
import type { SqlClient } from "../scripts/db.ts";

export const BUSINESS_TABLES = ["customers", "categories", "products", "orders", "order_items", "company_settings", "company_playbook", "imports", "import_rows", "sales_reports", "event_outbox", "audit_log", "company_billing", "stripe_events", "tenants", "staging.flat_sales"] as const;
const WRITABLE = new Set(["customers", "categories", "products", "orders", "order_items", "company_settings", "company_playbook", "imports", "import_rows", "sales_reports", "event_outbox", "audit_log", "company_billing", "stripe_events"]);

export type Finding = { table: string; kind: "read-leak" | "write-leak" | "sees-nothing"; detail: string };

/** Runs one probe as the connector, for `orgId` (null: no company set), and rolls back. */
async function probe<T>(db: SqlClient, orgId: string | null, work: () => Promise<T>): Promise<T | Error> {
  await beginAsConnector(db, orgId, "write");
  try {
    return await work();
  } catch (error) {
    return error as Error;
  } finally {
    await db.exec("ROLLBACK");
  }
}

const count = async (db: SqlClient, sql: string, params: unknown[] = []) =>
  ((await db.query<{ n: number }>(sql, params))[0]?.n ?? 0);

/**
 * me: the company we act as; other: a company that has rows. queryOrg is the
 * company the probes set with set_config: normally `me`; null plays "a query
 * outside forTenant".
 */
export async function dataMatrix(db: SqlClient, me: string, other: string, queryOrg: string | null = me): Promise<Finding[]> {
  const findings: Finding[] = [];
  for (const table of BUSINESS_TABLES) {
    // 1. Reading with no WHERE clause at all: only my rows may come back.
    const seen = await probe(db, queryOrg, () =>
      db.query<{ org_id: string; n: number }>(`SELECT org_id, count(*)::int AS n FROM ${table} GROUP BY org_id`),
    );
    if (seen instanceof Error) {
      findings.push({ table, kind: "sees-nothing", detail: `read failed: ${seen.message}` });
    } else {
      const foreign = seen.filter((r) => r.org_id !== me);
      if (foreign.length) findings.push({ table, kind: "read-leak", detail: `saw rows of ${foreign.map((r) => r.org_id).join(", ")}` });
      if (!seen.some((r) => r.org_id === me)) findings.push({ table, kind: "sees-nothing", detail: "my own rows are not visible" });
    }

    if (!WRITABLE.has(table)) continue;

    // 2. Changing another company's rows: must touch nothing.
    const touched = await probe(db, queryOrg, () =>
      count(db, `WITH u AS (UPDATE ${table} SET org_id = org_id WHERE org_id = $1 RETURNING 1) SELECT count(*)::int AS n FROM u`, [other]),
    );
    if (typeof touched === "number" && touched > 0) findings.push({ table, kind: "write-leak", detail: `updated ${touched} rows of ${other}` });
    const removed = await probe(db, queryOrg, () =>
      count(db, `WITH d AS (DELETE FROM ${table} WHERE org_id = $1 RETURNING 1) SELECT count(*)::int AS n FROM d`, [other]),
    );
    if (typeof removed === "number" && removed > 0) findings.push({ table, kind: "write-leak", detail: `deleted ${removed} rows of ${other}` });

    // 3. Writing a row for the other company: WITH CHECK must refuse it.
    //    An INSERT (copy of one of my rows, with the other company's org_id),
    //    without RETURNING: then only WITH CHECK guards it. (An UPDATE wouldn't
    //    do: its WHERE makes Postgres check the read policy on the new row too,
    //    which would hide a WITH CHECK bug.) Postgres checks the policy before
    //    keys, so any error other than the policy's means the policy let it in.
    const moved = await probe(db, queryOrg, async () => {
      const mine = await count(db, `SELECT count(*)::int AS n FROM ${table} WHERE org_id = $1`, [me]);
      if (mine === 0) return 0;
      await db.query(
        `INSERT INTO ${table}
         SELECT (jsonb_populate_record(NULL::${table}, to_jsonb(x) || jsonb_build_object('org_id', $1::text))).*
         FROM ${table} AS x WHERE x.org_id = $2 LIMIT 1`,
        [other, me],
      );
      return 1;
    });
    const leaked = typeof moved === "number" ? moved > 0 : !/row-level security/.test(moved.message);
    if (leaked) {
      findings.push({ table, kind: "write-leak", detail: moved instanceof Error ? `got past the policy: ${moved.message}` : `wrote a row as ${other}` });
    }
  }
  return findings;
}
