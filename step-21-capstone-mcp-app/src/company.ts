import { env } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { readAudit, recordAudit } from "./audit";
import { ConfirmFields, confirm } from "./confirm";
import { getAuth } from "./auth";
import type { Db } from "./db";
import { InputProblem } from "./inventory";
import { READ_ONLY, databaseError, forbidden, checkWriteLimit, inputProblem } from "./server";
import { CURRENCIES, getSettings, updateSettings } from "./settings";
import type { TenantContext } from "./tenant";

/**
 * The company tools. Like every tool, they act only on the company
 * in the tenant context: none takes a company or user ID as input. The admin
 * tools check the role that index.ts read from D1 for this very request.
 */
const ADMIN_WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const Email = z.string().trim().toLowerCase().email().max(200);

type MemberRow = { memberId: string; userId: string; name: string; email: string; role: string };

async function members(orgId: string): Promise<MemberRow[]> {
  const { results } = await env.AUTH_DB.prepare(
    'SELECT m."id" AS memberId, u."id" AS userId, u."name" AS name, u."email" AS email, m."role" AS role ' +
      'FROM "member" m JOIN "user" u ON u."id" = m."userId" WHERE m."organizationId" = ?1',
  )
    .bind(orgId)
    .all<MemberRow>();
  return results;
}
const isAdmin = (role: string) => role.split(",").some((r) => ["admin", "owner"].includes(r.trim()));

export function registerCompanyTools(server: McpServer, ctx: TenantContext, db: Db) {
  server.registerTool(
    "list_my_companies",
    {
      title: "List my companies",
      description:
        "List the companies you belong to, your role in each, and which one this connection is for. A connection speaks for one company for its whole life: to work in another company, disconnect this connector and connect again, choosing that company. No tool can switch companies.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        current: z.string(),
        companies: z.array(z.object({ name: z.string(), role: z.enum(["admin", "member"]), current: z.boolean() })),
      }),
      annotations: READ_ONLY,
    },
    async () => {
      const { results } = await env.AUTH_DB.prepare(
        'SELECT o."id" AS id, o."name" AS name, m."role" AS role FROM "member" m ' +
          'JOIN "organization" o ON o."id" = m."organizationId" WHERE m."userId" = ?1 ORDER BY o."name"',
      )
        .bind(ctx.userId)
        .all<{ id: string; name: string; role: string }>();
      const companies = results.map((c) => ({
        name: c.name,
        role: (isAdmin(c.role) ? "admin" : "member") as "admin" | "member",
        current: c.id === ctx.orgId,
      }));
      const current = companies.find((c) => c.current)?.name ?? "";
      const text =
        `This connection is for ${current}. You belong to ${companies.length} company(ies):\n` +
        companies.map((c) => `- ${c.name} (${c.role})${c.current ? " [this connection]" : ""}`).join("\n") +
        "\nTo work in another company, disconnect the Stockroom connector and connect again, choosing that company.";
      return { content: [{ type: "text", text }], structuredContent: { current, companies } };
    },
  );

  const SettingsSchema = z.object({
    currency: z.enum(CURRENCIES),
    fiscal_year_start_month: z.number(),
    po_approval_limit: z.number(),
    updated_at: z.string().nullable(),
  });

  server.registerTool(
    "get_company_settings",
    {
      title: "Get company settings",
      description:
        "Show your company's settings: the currency amounts are reported in, the month the fiscal year starts (1 to 12) and the purchase order approval limit (a number kept for the company's records; purchase orders are submitted only by an admin whatever it says). Every member can read them.",
      inputSchema: z.object({}),
      outputSchema: z.object({ settings: SettingsSchema, tier: z.enum(["shared", "enterprise"]) }),
      annotations: READ_ONLY,
    },
    async () => {
      try {
        const { settings } = await getSettings(ctx, db);
        const text =
          `Currency ${settings.currency}, fiscal year starts in month ${settings.fiscal_year_start_month}, ` +
          `purchase order approval limit ${settings.po_approval_limit}. Your company is on the ${ctx.tier} tier.`;
        return { content: [{ type: "text", text }], structuredContent: { settings, tier: ctx.tier } };
      } catch (error) {
        return databaseError(error);
      }
    },
  );

  server.registerTool(
    "update_company_settings",
    {
      title: "Update company settings",
      description:
        "Admins only: change one or more of your company's settings (currency, fiscal_year_start_month 1 to 12, po_approval_limit). Members get a 403 error; don't retry for them.",
      inputSchema: z
        .object({
          currency: z.enum(CURRENCIES).optional().describe("Currency amounts are reported in."),
          fiscal_year_start_month: z.number().int().min(1).max(12).optional().describe("Month the fiscal year starts, 1 to 12 (7 is July)."),
          po_approval_limit: z.number().min(0).max(1_000_000_000).optional().describe("Kept for the company's records, in the company's currency. It no longer decides who may submit: only an admin can submit a purchase order, whatever the total."),
        })
        .refine((a) => Object.keys(a).length > 0, { message: "Give at least one setting to change." }),
      outputSchema: z.object({ settings: SettingsSchema }),
      annotations: ADMIN_WRITE,
    },
    async (change) => {
      if (ctx.role !== "admin") return forbidden("update_company_settings");
      const limited = await checkWriteLimit(ctx);
      if (limited) return limited;
      try {
        const settings = await updateSettings(ctx, db, change);
        return {
          content: [{ type: "text", text: `Saved. Currency ${settings.currency}, fiscal year starts in month ${settings.fiscal_year_start_month}, purchase order approval limit ${settings.po_approval_limit}.` }],
          structuredContent: { settings },
        };
      } catch (error) {
        return databaseError(error);
      }
    },
  );

  server.registerTool(
    "invite_member",
    {
      title: "Invite a member",
      description:
        "Admins only: invite someone to your company by email, as a member or an admin. Returns an invitation link for the admin to send them (there is no email sender): they open it, sign in with that same email, and join. The link lasts 7 days.",
      inputSchema: z.object({
        email: Email.describe("The person's email address."),
        role: z.enum(["member", "admin"]).default("member").describe("Their role in your company."),
      }),
      outputSchema: z.object({ email: z.string(), role: z.string(), expiresAt: z.string(), alreadyInvited: z.boolean(), acceptUrl: z.string().nullable() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ email, role }) => {
      if (ctx.role !== "admin") return forbidden("invite_member");
      const limited = await checkWriteLimit(ctx);
      if (limited) return limited;
      if ((await members(ctx.orgId)).some((m) => m.email.toLowerCase() === email)) {
        return inputProblem(new InputProblem(`${email} is already in your company.`));
      }
      const pending = await env.AUTH_DB.prepare(
        'SELECT "expiresAt" AS expiresAt FROM "invitation" WHERE "organizationId" = ?1 AND lower("email") = ?2 AND "status" = \'pending\' AND "expiresAt" > ?3',
      )
        .bind(ctx.orgId, email, Date.now())
        .first<{ expiresAt: number }>();
      if (pending) {
        const expiresAt = new Date(pending.expiresAt).toISOString();
        return {
          content: [{ type: "text", text: `${email} already has a pending invitation (until ${expiresAt}). Use the link sent earlier, or wait for it to expire and invite again.` }],
          structuredContent: { email, role, expiresAt, alreadyInvited: true, acceptUrl: null },
        };
      }
      // Through Better Auth's adapter, so the organization plugin's tables stay
      // consistent. Its ID is random; the link carries it, and accepting also
      // requires signing in with the invited email (Better Auth checks both).
      const expires = new Date(Date.now() + 7 * 24 * 3600 * 1000);
      const auth = await getAuth().$context;
      const invitation = await auth.adapter.create<Record<string, unknown>, { id: string }>({
        model: "invitation",
        data: { organizationId: ctx.orgId, email, role, status: "pending", expiresAt: expires, createdAt: new Date(), inviterId: ctx.userId },
      });
      const acceptUrl = `${env.BASE_URL}/accept-invitation?id=${encodeURIComponent(invitation.id)}`;
      return {
        content: [{ type: "text", text: `Invited ${email} as ${role}. Send them this link: ${acceptUrl} . They open it, sign in with ${email} and join; then they reconnect Stockroom and choose your company. It expires on ${expires.toISOString().slice(0, 10)}.` }],
        structuredContent: { email, role, expiresAt: expires.toISOString(), alreadyInvited: false, acceptUrl },
      };
    },
  );

  server.registerTool(
    "remove_member",
    {
      title: "Remove a member",
      description:
        "Admins only: remove a person from your company by email. They lose access on their very next call, from every app they connected. You can't remove yourself or the last admin. This can't be undone, except by inviting them again. The server asks the user to type the person's email to confirm; do not answer that for them.",
      inputSchema: z.object({ email: Email.describe("The email of the person to remove."), ...ConfirmFields }),
      outputSchema: z.object({ removed: z.string() }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (input, extra) => {
      const email = input.email;
      if (ctx.role !== "admin") return forbidden("remove_member");
      const limited = await checkWriteLimit(ctx);
      if (limited) return limited;
      const all = await members(ctx.orgId);
      const target = all.find((m) => m.email.toLowerCase() === email);
      if (!target) return inputProblem(new InputProblem(`${email} is not in your company.`));
      if (target.userId === ctx.userId) return inputProblem(new InputProblem("You can't remove yourself. Ask another admin to do it."));
      if (isAdmin(target.role) && all.filter((m) => isAdmin(m.role)).length === 1) {
        return inputProblem(new InputProblem("That is the company's last admin. Make someone else an admin first."));
      }
      const sure = await confirm({ who: ctx, db, extra, tool: "remove_member", args: input, expect: target.email, summary: `This removes ${target.name} <${target.email}> from your company.` });
      if (!sure.proceed) return sure.result;
      const auth = await getAuth().$context;
      await auth.adapter.delete({ model: "member", where: [{ field: "id", value: target.memberId }] });
      await recordAudit(db, ctx, "remove_member", "done", target.email);
      return {
        content: [{ type: "text", text: `Removed ${target.name} <${target.email}> from your company. Their next call will be refused.` }],
        structuredContent: { removed: target.email },
      };
    },
  );

  server.registerTool(
    "read_audit_log",
    {
      title: "Read the audit log",
      description:
        "Admins only: the newest entries of your company's audit log, newest first: when, who, which tool, and what happened (asked, confirmed, refused, done) for the actions that can't be undone: removing a member, cancelling a purchase order. " +
        "It never holds the details people typed. Use it when the user asks who did something or whether a confirmation was refused. Members get a 403 error.",
      inputSchema: z.object({ limit: z.number().int().min(1).max(50).default(20).describe("How many entries, newest first.") }),
      outputSchema: z.object({
        entries: z.array(z.object({ id: z.number(), at: z.string(), user_id: z.string(), tool: z.string(), outcome: z.string(), detail: z.string().nullable(), request_id: z.string().nullable() })),
      }),
      annotations: READ_ONLY,
    },
    async ({ limit }) => {
      if (ctx.role !== "admin") return forbidden("read_audit_log");
      try {
        const entries = await readAudit(db, ctx.orgId, limit);
        const lines = entries.map((e) => `${e.at}  ${e.tool}  ${e.outcome}  ${e.user_id}${e.detail ? "  " + e.detail : ""}`);
        return { content: [{ type: "text", text: entries.length ? lines.join("\n") : "The audit log is empty." }], structuredContent: { entries } };
      } catch (error) {
        return databaseError(error);
      }
    },
  );
}
