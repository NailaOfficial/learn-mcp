import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Db } from "./db";
import { getEmbedder, thresholds } from "./embed";
import { splitRules } from "./embedding";
import { recordAudit } from "./audit";
import { ConfirmFields, confirm } from "./confirm";
import { InputProblem } from "./orders";
import { type Passage, type ProductHit, documentExists, replaceDocument, searchPolicy, searchProducts } from "./policy";
import { READ_ONLY, databaseError, forbidden, checkWriteLimit, inputProblem, table } from "./server";
import type { TenantContext } from "./tenant";

/**
 * Search by meaning (step 08). Like every tool, these act only on the company
 * in the tenant context: none takes a company or user ID. The question is
 * embedded first (outside any transaction), then the nearest passages are read
 * inside db.forTenant, so row-level security keeps the search inside the
 * signed-in company. Every answer carries its document and line, and below the
 * threshold the tool abstains instead of offering the closest wrong passage
 * (book lesson 19.15).
 */

/** Embedding failed (Workers AI down, wrong vector size): say so plainly, log only that it happened. */
function searchUnavailable(error: unknown) {
  console.error("embedding error", { name: (error as Error | undefined)?.name ?? "none" });
  return {
    isError: true as const,
    content: [{ type: "text" as const, text: "The search service didn't answer just now. Try again in a moment." }],
  };
}

const MAX_RULES = 200;
const MAX_RULE_CHARS = 2000;
const MAX_DOCUMENT_CHARS = 40_000;
const ADMIN_REPLACE = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false } as const;

export function registerSearchTools(server: McpServer, ctx: TenantContext, db: Db) {
  const orgId = ctx.orgId;

  server.registerTool(
    "search_sales_policy",
    {
      title: "Search the sales policies",
      description:
        "Search your company's own policy documents (discounts, returns, credit terms) by meaning, not exact words, and return the closest rules with the document and line each came from. " +
        "Use it for any question about what the company's rules allow: discount limits, return rules, credit terms. " +
        "Answer ONLY from the returned passages and cite them as (document, line). " +
        "If the result says abstained, the documents do not cover the question: tell the user that plainly, do not guess, and suggest asking a manager. " +
        "Use answer_business_question for sales figures instead.",
      inputSchema: z.object({
        question: z.string().trim().min(3).max(500).describe("The question in the user's own words, e.g. Can I give a 15% discount to a new customer?"),
        limit: z.number().int().min(1).max(5).default(3).describe("How many passages to return at most, 1 to 5. Defaults to 3."),
      }),
      outputSchema: z.object({
        question: z.string(),
        abstained: z.boolean(),
        threshold: z.number(),
        results: z.array(z.object({ document: z.string(), line: z.number(), text: z.string(), similarity: z.number() })),
        message: z.string(),
      }),
      annotations: READ_ONLY,
    },
    async ({ question, limit }) => {
      const { policy: threshold } = thresholds();
      let vector: number[];
      try {
        [vector] = (await getEmbedder()([question])) as [number[]];
      } catch (error) {
        return searchUnavailable(error);
      }
      try {
        const found = await db.forTenant(orgId, "read", (tx) => searchPolicy(tx, orgId, vector, limit, threshold));
        if (found.abstained) {
          const message =
            "Abstained: none of this company's policy passages is close enough to the question to answer it. " +
            "Tell the user the policies do not cover this and suggest asking a manager. Do not answer from general knowledge.";
          return {
            content: [{ type: "text", text: message }],
            structuredContent: { question, abstained: true, threshold, results: [], message },
          };
        }
        const message = "Answer only from these passages and cite each one as (document, line).";
        const text =
          `${message}\n` +
          found.results.map((r: Passage) => `- [${r.document}, line ${r.line}] ${r.text} (similarity ${r.similarity})`).join("\n");
        return { content: [{ type: "text", text }], structuredContent: { question, abstained: false, threshold, results: found.results, message } };
      } catch (error) {
        return databaseError(error);
      }
    },
  );

  server.registerTool(
    "find_products",
    {
      title: "Find products by meaning",
      description:
        "Find products in your company's catalog by what they are for, using their descriptions, e.g. 'something to connect my laptop to a TV' or 'something for cleaning the floor'. " +
        "Returns the closest products with name, category, list price in PKR and how close each is. " +
        "If the result says abstained, nothing in the catalog is close enough: say so instead of suggesting an unrelated product. " +
        "For sales figures use answer_business_question; for an order use list_orders.",
      inputSchema: z.object({
        description: z.string().trim().min(3).max(300).describe("What the user is looking for, in their own words."),
        limit: z.number().int().min(1).max(10).default(5).describe("How many products to return at most, 1 to 10. Defaults to 5."),
      }),
      outputSchema: z.object({
        description: z.string(),
        abstained: z.boolean(),
        threshold: z.number(),
        results: z.array(z.object({ name: z.string(), category: z.string(), price: z.number(), description: z.string(), similarity: z.number() })),
      }),
      annotations: READ_ONLY,
    },
    async ({ description, limit }) => {
      const { product: threshold } = thresholds();
      let vector: number[];
      try {
        [vector] = (await getEmbedder()([description])) as [number[]];
      } catch (error) {
        return searchUnavailable(error);
      }
      try {
        const found = await db.forTenant(orgId, "read", (tx) => searchProducts(tx, orgId, vector, limit, threshold));
        if (found.abstained) {
          return {
            content: [{ type: "text", text: "Abstained: no product in this company's catalog is close enough to that description. Tell the user nothing in the catalog matches." }],
            structuredContent: { description, abstained: true, threshold, results: [] },
          };
        }
        const text =
          "Closest products (price in PKR):\n" +
          table(["name", "category", "price", "similarity"], found.results as ProductHit[] as unknown as Record<string, unknown>[]);
        return { content: [{ type: "text", text }], structuredContent: { description, abstained: false, threshold, results: found.results } };
      } catch (error) {
        return databaseError(error);
      }
    },
  );

  server.registerTool(
    "add_policy_document",
    {
      title: "Add or replace a policy document",
      description:
        "Admins only: add a policy document for your company, or replace the previous version of the document with the same name. " +
        "The text is split into one passage per numbered rule (1. ... 2. ...), or per paragraph when there are no numbers, each embedded and stored so search_sales_policy can find it. " +
        "Replacing removes the old version of that document, so the server asks the user to type the document name to confirm (a brand-new name needs no confirmation); do not answer that for them. Say which document will be replaced. Members get a 403 error; don't call it again for them.",
      inputSchema: z.object({
        name: z.string().trim().min(1).max(200).describe("The document's name, e.g. Discount policy. The same name replaces the old version."),
        text: z.string().min(1).max(MAX_DOCUMENT_CHARS).describe("The full text, one rule per numbered line."),
        ...ConfirmFields,
      }),
      outputSchema: z.object({ document: z.string(), rules: z.number(), replacedPassages: z.number() }),
      annotations: ADMIN_REPLACE,
    },
    async (input, extra) => {
      const { name, text } = input;
      // The role was looked up in D1 for this very request (identity.ts), so a
      // demoted admin is refused on their next call.
      if (ctx.role !== "admin") return forbidden("add_policy_document");
      const limited = await checkWriteLimit(ctx);
      if (limited) return limited;
      const rules = splitRules(text);
      if (rules.length === 0) return inputProblem(new InputProblem("The document has no rules in it. Write one rule per numbered line, for example '1. Refunds take 10 working days.'"));
      if (rules.length > MAX_RULES) return inputProblem(new InputProblem(`The document has ${rules.length} rules; the limit is ${MAX_RULES}. Split it into several documents.`));
      const long = rules.find((r) => r.content.length > MAX_RULE_CHARS);
      if (long) return inputProblem(new InputProblem(`Rule ${long.line} is ${long.content.length} characters long; the limit is ${MAX_RULE_CHARS}. Split it into shorter rules.`));

      let vectors: number[][];
      try {
        vectors = await getEmbedder()(rules.map((r) => r.content));
      } catch (error) {
        return searchUnavailable(error);
      }
      try {
        // Only REPLACING a document destroys anything, so only that asks. The check is a read, before the write.
        const exists = await db.forTenant(orgId, "read", (tx) => documentExists(tx, orgId, name));
        if (exists) {
          const sure = await confirm({ who: ctx, db, extra, tool: "add_policy_document", args: input, expect: name, summary: `This replaces the existing policy document "${name}" with the new text; the old version is deleted.` });
          if (!sure.proceed) return sure.result;
        }
        const passages = rules.map((r, i) => ({ ...r, vector: vectors[i]! }));
        const done = await db.forTenant(orgId, "write", (tx) => replaceDocument(tx, orgId, name, passages, ctx.userId));
        const result = { document: name, rules: done.added, replacedPassages: done.replaced };
        const summary =
          `Saved "${name}" with ${done.added} rules` + (done.replaced > 0 ? `, replacing the previous version (${done.replaced} rules).` : " as a new document.");
        if (done.replaced > 0) await recordAudit(db, ctx, "add_policy_document", "done", `replaced ${name}`);
        return { content: [{ type: "text", text: summary }], structuredContent: result };
      } catch (error) {
        return databaseError(error);
      }
    },
  );
}
