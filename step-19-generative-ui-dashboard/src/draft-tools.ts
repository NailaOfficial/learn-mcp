import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Db } from "./db";
import { recordAudit } from "./audit";
import { ConfirmFields, confirm } from "./confirm";
import { InputProblem, createOrder } from "./orders";
import { announceEvents } from "./event-queue";
import { READ_ONLY, databaseError, inputProblem, rateLimited, table } from "./server";
import type { TenantContext } from "./tenant";
import { MAX_LINES, MAX_QUANTITY, userState, type Draft } from "./user-state";

/**
 * The draft order tools (step 11). A draft lives in the caller's UserState
 * Durable Object, named from the verified company and user, so no tool takes
 * an ID and nobody can see or change another user's draft. The draft is built
 * over several messages; only submit_draft writes to the business database,
 * through the same createOrder as create_order.
 */

const DraftSchema = z.object({
  draftId: z.string(),
  customer: z.string().nullable(),
  items: z.array(z.object({ product: z.string(), quantity: z.number() })),
  status: z.enum(["editing", "submitting"]),
  updatedAt: z.string(),
  expiresAt: z.string(),
});

const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;

function draftText(draft: Draft | null): string {
  if (!draft) return "There is no draft order. Use add_to_draft to start one.";
  const missing = [draft.customer ? null : "a customer", draft.items.length ? null : "at least one product"].filter(Boolean);
  return (
    `Draft order for ${draft.customer ?? "(no customer yet)"}, last changed ${draft.updatedAt}, cleared automatically if untouched until ${draft.expiresAt}:\n` +
    table(["product", "quantity"], draft.items) +
    (missing.length ? `\nStill needed before it can be submitted: ${missing.join(" and ")}.` : "\nReady: call submit_draft when the user confirms.")
  );
}

export function registerDraftTools(server: McpServer, ctx: TenantContext, db: Db): void {
  const mine = () => userState(ctx);

  server.registerTool(
    "add_to_draft",
    {
      title: "Add to the draft order",
      description:
        "Build the user's draft order step by step, across several messages. Set the customer, add products (quantities add up if the product is already in the draft) and/or remove products. " +
        "Nothing is saved to the sales database until submit_draft. The draft is private to this user and is cleared automatically after 24 hours without changes. " +
        "Use it when the user is still working out an order; if they give everything at once and ask to just create it, use create_order. This counts as a write call (20 per minute).",
      inputSchema: z.object({
        customer: z.string().trim().min(1).max(200).optional().describe("The customer's exact name or email. Replaces the customer already in the draft."),
        items: z
          .array(
            z.object({
              product: z.string().trim().min(1).max(200).describe("The product's exact catalog name, e.g. USB-C cable 1m."),
              quantity: z.number().int().min(1).max(MAX_QUANTITY).describe("How many to add, 1 to 10,000."),
            }),
          )
          .min(1)
          .max(MAX_LINES)
          .optional()
          .describe("Products to add. A product already in the draft gets this quantity added to it."),
        remove_products: z.array(z.string().trim().min(1).max(200)).min(1).max(MAX_LINES).optional().describe("Names of products to take out of the draft."),
      }),
      outputSchema: z.object({ draft: DraftSchema }),
      annotations: WRITE,
    },
    async ({ customer, items, remove_products }) => {
      if (!customer && !items && !remove_products) {
        return inputProblem(new InputProblem("Nothing to change. Give a customer, products to add, or products to remove."));
      }
      const result = await mine().edit({
        ...(customer ? { customer } : {}),
        ...(items ? { items } : {}),
        ...(remove_products ? { remove: remove_products } : {}),
      });
      if (!result.ok) return result.reason === "rate_limited" ? rateLimited(result) : inputProblem(new InputProblem(result.message));
      return { content: [{ type: "text", text: draftText(result.draft) }], structuredContent: { draft: result.draft } };
    },
  );

  server.registerTool(
    "view_draft",
    {
      title: "View the draft order",
      description: "Show the user's current draft order: customer, products and quantities, and when it will be cleared. Read-only; it does not count towards the write limit.",
      inputSchema: z.object({}),
      outputSchema: z.object({ draft: DraftSchema.nullable() }),
      annotations: READ_ONLY,
    },
    async () => {
      const draft = await mine().view();
      return { content: [{ type: "text", text: draftText(draft) }], structuredContent: { draft } };
    },
  );

  server.registerTool(
    "clear_draft",
    {
      title: "Throw away the draft order",
      description: "Delete the user's draft order. Only call it when the user asks to start over or cancel the draft. The server asks the user to type clear to confirm (when there is a draft); do not answer that for them. It does not touch orders already submitted. This counts as a write call (20 per minute).",
      inputSchema: z.object({ ...ConfirmFields }),
      outputSchema: z.object({ cleared: z.boolean() }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (input, extra) => {
      if (await mine().view()) {
        const sure = await confirm({ who: ctx, db, extra, tool: "clear_draft", args: input, expect: "clear", summary: "This throws away your draft order." });
        if (!sure.proceed) return sure.result;
      }
      const result = await mine().clear();
      if (!result.ok) return rateLimited(result);
      if (result.cleared) await recordAudit(db, ctx, "clear_draft", "done");
      return {
        content: [{ type: "text", text: result.cleared ? "The draft order was cleared." : "There was no draft to clear." }],
        structuredContent: { cleared: result.cleared },
      };
    },
  );

  server.registerTool(
    "submit_draft",
    {
      title: "Submit the draft order",
      description:
        "Turn the user's draft order into a real order in the sales database, then clear the draft. Only call it after the user has seen the draft (view_draft) and clearly said to submit it. " +
        "Prices are the products' current list prices. If it fails because of a wrong customer or product name, the draft is kept: fix it with add_to_draft and submit again. " +
        "If it fails for any other reason, call submit_draft again: it never creates the same order twice. This counts as a write call (20 per minute).",
      inputSchema: z.object({}),
      outputSchema: z.object({
        order_no: z.string(),
        order_date: z.string(),
        customer: z.string(),
        city: z.string(),
        items: z.array(z.object({ product: z.string(), quantity: z.number(), unit_price: z.number(), amount: z.number() })),
        total: z.number(),
        alreadyCreated: z.boolean().describe("true when an earlier attempt had already saved this order and this call only found it."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      const begun = await mine().beginSubmit();
      if (!begun.ok) return begun.reason === "rate_limited" ? rateLimited(begun) : inputProblem(new InputProblem(begun.message));
      const draft = begun.draft;
      const orderDate = new Date().toISOString().slice(0, 10);
      try {
        // The draft's ID is the order's request reference: a retry finds the order that already exists.
        const order = await db.forTenant(ctx.orgId, "write", (tx) =>
          createOrder(tx, ctx.orgId, { customer: draft.customer!, items: draft.items, orderDate, requestRef: draft.draftId, by: { userId: ctx.userId, requestId: ctx.requestId } }),
        );
        // Cleared only now that the order is saved.
        await mine().finishSubmit(draft.draftId);
        // After the commit: tell the events queue (a repeat of an already saved draft wrote no new event, and harmlessly sends one message).
        if (!order.alreadyCreated) await announceEvents(ctx);
        const text =
          (order.alreadyCreated ? `This draft had already been saved as order ${order.order_no}; nothing new was created.\n` : `Created order ${order.order_no} `) +
          `for ${order.customer} (${order.city}) on ${order.order_date}, total ${order.total} PKR. The draft was cleared.\n` +
          table(["product", "quantity", "unit_price", "amount"], order.items);
        return { content: [{ type: "text", text }], structuredContent: order };
      } catch (error) {
        if (error instanceof InputProblem) {
          // Nothing was saved (the transaction rolled back): let the user edit and try again.
          await mine().reopen(draft.draftId);
          return inputProblem(error);
        }
        // Unknown outcome: keep the draft locked as it is; a retry is safe.
        return databaseError(error);
      }
    },
  );
}
