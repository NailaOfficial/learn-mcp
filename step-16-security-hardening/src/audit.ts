import type { Db } from "./db";
import type { TenantContext } from "./tenant";

/**
 * The audit log (step 16): who did what, when, with what result.
 *
 * Two places record it:
 *   - a structured console line for EVERY tool call (src/server.ts wraps registerTool), which goes to
 *     Workers Logs: tool name, user, company, request ID, ok or error, milliseconds;
 *   - the audit_log table (migration 0016) for the security-relevant moments: a destructive or
 *     irreversible action that was asked about, confirmed, refused or done.
 *
 * Neither ever holds tool arguments, tokens, secrets, or text a person typed. The table's `detail`
 * is a few words the CODE chose (for example the tool's own summary of what was done, with an order
 * number), and it is cut to 200 characters.
 */
export type AuditOutcome = "asked" | "confirmed" | "refused_mismatch" | "refused_changed" | "refused_invalid" | "done";

export type AuditRow = { id: number; at: string; user_id: string; tool: string; outcome: AuditOutcome; detail: string | null; request_id: string | null };

/** Best effort: if the database is down, the console line still exists and the action's own result is what matters. */
export async function recordAudit(db: Db, who: Pick<TenantContext, "orgId" | "userId" | "requestId">, tool: string, outcome: AuditOutcome, detail?: string): Promise<void> {
  console.log(JSON.stringify({ event: "audit", tool, outcome, orgId: who.orgId, userId: who.userId, requestId: who.requestId }));
  try {
    await db.forTenant(who.orgId, "write", (tx) =>
      tx.query("INSERT INTO audit_log (org_id, user_id, tool, outcome, detail, request_id) VALUES ($1, $2, $3, $4, $5, $6)", [
        who.orgId, who.userId, tool, outcome, detail ? detail.slice(0, 200) : null, who.requestId,
      ]),
    );
  } catch {
    console.error("audit row not saved", { tool, outcome, orgId: who.orgId });
  }
}

/** The newest rows for the company, newest first. */
export async function readAudit(db: Db, orgId: string, limit: number): Promise<AuditRow[]> {
  return db.forTenant(orgId, "read", (tx) =>
    tx.query<AuditRow & Record<string, unknown>>(
      `SELECT id::int AS id, to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS at, user_id, tool, outcome, detail, request_id
       FROM audit_log WHERE org_id = $1 ORDER BY id DESC LIMIT $2`,
      [orgId, limit],
    ),
  );
}
