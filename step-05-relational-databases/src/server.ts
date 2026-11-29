import { env } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { getDb } from "./db";
import type { Identity } from "./identity";
import {
  QUESTIONS,
  QUESTION_NAMES,
  TOPICS,
  TOPIC_NAMES,
  answerQuestion,
  compareDesigns,
  describeSchema,
  type Filters,
} from "./sales";

/**
 * A clear, recoverable "403" for a tool the caller's role does not allow. It is
 * a tool error (isError), so the model can explain it instead of retrying.
 */
function forbidden(what: string) {
  return {
    isError: true as const,
    content: [
      {
        type: "text" as const,
        text: `Forbidden (403): ${what} is only for company admins. Your role in this company is member. Ask an admin of your company if you need this.`,
      },
    ],
  };
}

/** The database didn't answer: say so plainly, so the model can tell the user. */
function databaseError(error: unknown) {
  console.error("database error", error);
  return {
    isError: true as const,
    content: [{ type: "text" as const, text: "The sales database didn't answer just now. Try again in a moment." }],
  };
}

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

const Value = z.union([z.string(), z.number(), z.boolean(), z.null()]);
const Rows = z.array(z.record(z.string(), Value));
const DateText = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "use YYYY-MM-DD")
  // Round-trips through Date, so 2026-02-30 is refused here, not by Postgres.
  .refine((d) => !Number.isNaN(Date.parse(d)) && new Date(`${d}T00:00:00Z`).toISOString().startsWith(d), "not a real date");

/** A small Markdown table for the text summary (the full rows are in structuredContent). */
function table(columns: string[], rows: Record<string, unknown>[], max = 15): string {
  if (rows.length === 0) return "(no rows)";
  const shown = rows.slice(0, max);
  const lines = [
    `| ${columns.join(" | ")} |`,
    `| ${columns.map(() => "---").join(" | ")} |`,
    ...shown.map((r) => `| ${columns.map((c) => String(r[c] ?? "")).join(" | ")} |`),
  ];
  if (rows.length > max) lines.push(`(${rows.length - max} more rows in the structured result)`);
  return lines.join("\n");
}

const MemberSchema = z.object({
  name: z.string(),
  email: z.string(),
  role: z.enum(["admin", "member"]),
  joinedAt: z.string(),
});

/**
 * Builds a fresh MCP server for one request, for one signed-in caller.
 * `identity` was built by index.ts from the verified token and a fresh
 * membership lookup. No tool takes a company or user ID as input: every query
 * uses identity.orgId. All three sales tools are read-only and run only the
 * fixed SQL in sales.ts; the model can never send SQL.
 */
export function createServer(identity: Identity): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-05", version: "1.0.0" });
  const orgId = identity.orgId;

  server.registerTool(
    "describe_schema",
    {
      title: "Describe the sales database",
      description:
        "Show how the sales database is designed: its tables (customers, categories, products, orders, order_items), each column with its type, the primary keys, foreign keys, unique and check constraints, and how many rows your company has in each. Use it to explain the schema or the design (normal forms, keys, relationships). For actual sales figures use answer_business_question instead.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        tables: z.array(
          z.object({
            name: z.string(),
            description: z.string(),
            rowsInYourCompany: z.number(),
            columns: z.array(
              z.object({ name: z.string(), type: z.string(), nullable: z.boolean(), description: z.string().nullable() }),
            ),
            primaryKey: z.string(),
            foreignKeys: z.array(z.string()),
            unique: z.array(z.string()),
            checks: z.array(z.string()),
          }),
        ),
      }),
      annotations: READ_ONLY,
    },
    async () => {
      try {
        const tables = await describeSchema(getDb(), orgId);
        const text = tables
          .map(
            (t) =>
              `${t.name} (${t.rowsInYourCompany} rows): ${t.description}\n` +
              `  columns: ${t.columns.map((c) => `${c.name} ${c.type}`).join(", ")}\n` +
              `  ${t.primaryKey}` +
              (t.foreignKeys.length ? `\n  ${t.foreignKeys.join("\n  ")}` : ""),
          )
          .join("\n\n");
        return { content: [{ type: "text", text }], structuredContent: { tables } };
      } catch (error) {
        return databaseError(error);
      }
    },
  );

  const questionList = QUESTION_NAMES.map((n) => `${n} (${QUESTIONS[n].about})`).join("; ");

  server.registerTool(
    "answer_business_question",
    {
      title: "Answer a sales question",
      description:
        `Answer a question about your company's sales from the database, by picking one of ten named questions: ${questionList}. ` +
        "Amounts are in PKR. Optionally limit the period with from and to (inclusive dates, YYYY-MM-DD); the data runs from December 2025 to November 2026. " +
        "For 'last month' or 'this year', work out the dates first. If the user's question doesn't match any named question, say so rather than picking a wrong one.",
      inputSchema: z
        .object({
          question: z.enum(QUESTION_NAMES).describe("Which question to answer."),
          from: DateText.optional().describe("First day to include, YYYY-MM-DD. Leave out for no start limit."),
          to: DateText.optional().describe("Last day to include, YYYY-MM-DD. Leave out for no end limit."),
          limit: z
            .number()
            .int()
            .min(1)
            .max(50)
            .default(10)
            .describe("For ranked questions (top_products, best_customers, repeat_customers, largest_orders): how many rows, 1 to 50. Defaults to 10."),
        })
        .refine((a) => !a.from || !a.to || a.from <= a.to, { message: "from must be on or before to", path: ["from"] }),
      outputSchema: z.object({
        question: z.enum(QUESTION_NAMES),
        title: z.string(),
        currency: z.literal("PKR"),
        period: z.object({ from: z.string().nullable(), to: z.string().nullable() }),
        columns: z.array(z.string()),
        rows: Rows,
      }),
      annotations: READ_ONLY,
    },
    async ({ question, from, to, limit }) => {
      const filters: Filters = { from: from ?? null, to: to ?? null, limit };
      try {
        const answer = await answerQuestion(getDb(), question, orgId, filters);
        const period = from || to ? ` (${from ?? "start"} to ${to ?? "end"})` : " (all data)";
        const result = { ...answer, currency: "PKR" as const, period: { from: filters.from, to: filters.to } };
        return {
          content: [{ type: "text", text: `${answer.title}${period}, amounts in PKR:\n${table(answer.columns, answer.rows)}` }],
          structuredContent: result,
        };
      } catch (error) {
        return databaseError(error);
      }
    },
  );

  server.registerTool(
    "compare_designs",
    {
      title: "Compare the spreadsheet with the normalized design",
      description:
        "Run the same check against the original flat sales spreadsheet (staging.flat_sales) and the normalized tables, and explain the difference. Use it when the user asks why the old spreadsheet gave wrong or inconsistent answers, or why normalization matters. Topics: " +
        TOPIC_NAMES.map((t) => `${t}: ${TOPICS[t]}`).join("; ") +
        ".",
      inputSchema: z.object({ topic: z.enum(TOPIC_NAMES).describe("Which check to run.") }),
      outputSchema: z.object({
        topic: z.enum(TOPIC_NAMES),
        question: z.string(),
        flat: Rows,
        normalized: Rows,
        findings: z.array(z.string()),
      }),
      annotations: READ_ONLY,
    },
    async ({ topic }) => {
      try {
        const result = await compareDesigns(getDb(), topic, orgId);
        const text = `${result.question}\n\n${result.findings.map((f) => `- ${f}`).join("\n")}`;
        return { content: [{ type: "text", text }], structuredContent: result };
      } catch (error) {
        return databaseError(error);
      }
    },
  );

  server.registerTool(
    "list_company_members",
    {
      title: "List company members",
      description:
        "Admins only: list the people in your company with their role (admin or member) and when they joined. Members get a 403 error; don't call it again for them.",
      inputSchema: z.object({}),
      outputSchema: z.object({ members: z.array(MemberSchema) }),
      annotations: READ_ONLY,
    },
    async () => {
      // The role was looked up in D1 for this very request (identity.ts), so a
      // demoted admin is refused on their next call, not when their token expires.
      if (identity.role !== "admin") return forbidden("list_company_members");

      const { results } = await env.AUTH_DB.prepare(
        'SELECT u."name" AS name, u."email" AS email, m."role" AS role, m."createdAt" AS joinedAt ' +
          'FROM "member" m JOIN "user" u ON u."id" = m."userId" ' +
          'WHERE m."organizationId" = ?1 ORDER BY m."createdAt" LIMIT 200',
      )
        .bind(orgId)
        .all<{ name: string; email: string; role: string; joinedAt: string | number }>();

      const members = results.map((r) => ({
        name: r.name,
        email: r.email,
        role: (r.role.split(",").some((x) => x.trim() === "admin" || x.trim() === "owner") ? "admin" : "member") as
          | "admin"
          | "member",
        joinedAt: new Date(r.joinedAt).toISOString(),
      }));
      const text =
        `${members.length} member(s) in your company:\n` +
        members.map((m) => `- ${m.name} <${m.email}> [${m.role}], joined ${m.joinedAt}`).join("\n");
      return { content: [{ type: "text", text }], structuredContent: { members } };
    },
  );

  return server;
}
