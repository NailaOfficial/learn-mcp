import type { McpServer } from "@modelcontextprotocol/server";
import { inputRequired } from "@modelcontextprotocol/server";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import { recordAudit } from "./audit";
import { StripeProblem, UNMETERED_TOOLS, createCheckoutLink, getCompanyPlan, listPlans, nextPlan, upgradesVisible, usageThisMonth, type PlanCode } from "./billing";
import { clientCanElicitUrl, confirmationCodec } from "./confirm";
import type { Db } from "./db";
import { READ_ONLY, checkWriteLimit, databaseError, forbidden } from "./server";
import type { TenantContext } from "./tenant";
import { nextPeriodStart } from "./usage";
import { WIDGET_URI } from "./widgets";

/**
 * Two tools (step 20). get_my_plan shows the plan and this month's usage in a widget that has NO checkout in it.
 * upgrade_plan (admins only) gives a Stripe payment link that opens outside the chat. Neither takes a company or user ID,
 * and neither changes the plan: only Stripe's signed webhook does (src/billing-http.ts).
 */
const PlanShape = z.object({ code: z.string(), name: z.string(), monthly_units: z.number(), price_usd_cents: z.number(), background_jobs: z.boolean() });

export function registerBillingTools(server: McpServer, ctx: TenantContext, db: Db): void {
  registerAppTool(
    server,
    "get_my_plan",
    {
      title: "My plan and usage",
      _meta: { ui: { resourceUri: WIDGET_URI.plan } },
      description:
        "Show your company's plan and this month's usage (an interactive widget): the plan, how many of its monthly units are used, when the allowance starts again, and whether reports and bulk imports are included. " +
        "Use it when the user asks about their plan, limits, usage or billing, and when a tool says a plan limit was reached. It never uses up allowance. It changes nothing and has no payment form; to upgrade, an admin uses upgrade_plan.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        plan: PlanShape,
        status: z.enum(["free", "active", "past_due", "canceled"]),
        used: z.number(),
        limit: z.number(),
        remaining: z.number(),
        percent_used: z.number(),
        resets_on: z.string(),
        upgrade_available: z.boolean(),
        next_plan: z.string().nullable(),
        plans: z.array(PlanShape),
      }),
      annotations: READ_ONLY,
    },
    async () => {
      try {
        const { plan, status } = await getCompanyPlan(ctx.orgId);
        const used = await usageThisMonth(ctx);
        const visible = upgradesVisible();
        const up = nextPlan(plan.code);
        const shape = (p: { code: string; name: string; monthlyUnits: number; priceUsdCents: number; backgroundJobs: boolean }) => ({ code: p.code, name: p.name, monthly_units: p.monthlyUnits, price_usd_cents: p.priceUsdCents, background_jobs: p.backgroundJobs });
        // In a listing that may not show plans or prices (ChatGPT), only the company's own plan and usage are shown.
        const plans = visible ? (await listPlans()).map(shape) : [];
        const result = {
          plan: shape(plan),
          status,
          used,
          limit: plan.monthlyUnits,
          remaining: Math.max(0, plan.monthlyUnits - used),
          percent_used: Math.min(100, Math.round((used / plan.monthlyUnits) * 100)),
          resets_on: nextPeriodStart(),
          upgrade_available: visible && up !== null,
          next_plan: visible ? up : null,
          plans,
        };
        const text =
          `Plan: ${plan.name} (${status}). Used ${used} of ${plan.monthlyUnits} units this month; ${result.remaining} left; the allowance starts again on ${result.resets_on}. ` +
          `Reports and bulk imports: ${plan.backgroundJobs ? "included" : "not included"}.` +
          (result.upgrade_available ? ` An admin can upgrade to ${up} with upgrade_plan.` : "");
        return { content: [{ type: "text", text }], structuredContent: result };
      } catch (error) {
        return databaseError(error);
      }
    },
  );

  // A ChatGPT directory listing may not promote upgrades, so with SHOW_UPGRADE=false this tool simply isn't there.
  if (!upgradesVisible()) return;

  server.registerTool(
    "upgrade_plan",
    {
      title: "Upgrade the company's plan",
      description:
        "Get a payment link to upgrade your company's plan (company admins only). It does NOT charge anything and does NOT change the plan: it returns a Stripe page that opens outside the chat, where the admin pays by card. " +
        "The plan changes only after Stripe confirms the payment, usually within a minute; then get_my_plan shows it. Never ask for or accept card details in the chat. Call this only when an admin clearly asks to upgrade.",
      inputSchema: z.object({ plan: z.enum(["team", "business"]).describe("The plan to upgrade to.") }),
      outputSchema: z.object({ plan: z.string(), url: z.string().nullable(), opened_for_you: z.boolean() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async ({ plan: wanted }, extra) => {
      // The role was read from D1 for this very request.
      if (ctx.role !== "admin") return forbidden("upgrade_plan");
      const limited = await checkWriteLimit(ctx);
      if (limited) return limited;
      const codec = confirmationCodec(ctx);
      // The retry after the person opened the page: say what happens next, and do NOT create a second session.
      const back = extra.mcpReq.requestState<{ tool: string; args: string; expect: string }>();
      if (back && back.tool === "upgrade_plan" && back.args === wanted) {
        return { content: [{ type: "text", text: "The payment page was opened. Your plan changes only after Stripe confirms the payment, usually within a minute. Ask for your plan (get_my_plan) to check." }], structuredContent: { plan: wanted, url: null, opened_for_you: true } };
      }
      try {
        const current = (await getCompanyPlan(ctx.orgId)).plan.code;
        const order: PlanCode[] = ["free", "team", "business"];
        if (order.indexOf(wanted) <= order.indexOf(current)) {
          return { isError: true as const, content: [{ type: "text" as const, text: `Your company is already on the ${current} plan, so ${wanted} is not an upgrade. Nothing was done.` }] };
        }
        const link = await createCheckoutLink(ctx, wanted);
        await recordAudit(db, ctx, "upgrade_plan", "done", `checkout for ${wanted}`);
        if (clientCanElicitUrl(extra)) {
          const sealed = await codec.mint({ tool: "upgrade_plan", args: wanted, expect: "" }, extra);
          return inputRequired({
            inputRequests: { pay: inputRequired.elicitUrl({ message: `Open Stripe to upgrade to the ${wanted} plan. Payment happens on Stripe's page, not in this chat. Your plan changes after Stripe confirms.`, url: link.url }) },
            requestState: sealed,
          });
        }
        return {
          content: [{ type: "text", text: `Upgrade to ${wanted}: open this link in your browser (it opens outside the chat, on Stripe): ${link.url}\nYour plan changes only after Stripe confirms the payment, usually within a minute. Then ask for your plan (get_my_plan).` }],
          structuredContent: { plan: wanted, url: link.url, opened_for_you: false },
        };
      } catch (error) {
        if (error instanceof StripeProblem) {
          console.error("checkout failed", { orgId: ctx.orgId, message: error.message.slice(0, 120) });
          return { isError: true as const, content: [{ type: "text" as const, text: "Payments are not available just now, so nothing was done. Try again later or contact Stockroom." }] };
        }
        return databaseError(error);
      }
    },
  );
}

export { UNMETERED_TOOLS };
