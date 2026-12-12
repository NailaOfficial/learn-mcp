import type { Db } from "./db";
import type { TenantContext } from "./tenant";

/**
 * The company playbook (Skills over MCP): free text the company's admins write about
 * how their weekly stock reviews should look. Stored in Neon under row-level security
 * like any business row, so only this company can ever read it.
 */
export type Playbook = { body: string; updated_at: string; updated_by: string };

const SELECT = `SELECT body, to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS updated_at, updated_by
                FROM company_playbook WHERE org_id = $1`;

export async function getPlaybook(ctx: TenantContext, db: Db): Promise<Playbook | undefined> {
  const [row] = await db.forTenant(ctx.orgId, "read", (tx) => tx.query<Playbook>(SELECT, [ctx.orgId]));
  return row;
}

export async function savePlaybook(ctx: TenantContext, db: Db, body: string): Promise<Playbook> {
  const [row] = await db.forTenant(ctx.orgId, "write", async (tx) => {
    await tx.query(
      `INSERT INTO company_playbook (org_id, body, updated_by) VALUES ($1, $2, $3)
       ON CONFLICT (org_id) DO UPDATE SET body = EXCLUDED.body, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [ctx.orgId, body, ctx.userId],
    );
    return tx.query<Playbook>(SELECT, [ctx.orgId]);
  });
  if (!row) throw new Error("playbook not saved");
  return row;
}
