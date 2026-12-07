import { beforeAll, describe, expect, it } from "vitest";
import { connect, mcpRequest, type Connection, type JsonRpcResponse } from "./helpers";

/**
 * Step 17: the tool definitions are a prompt. A reworded description or a changed input schema changes what a
 * model picks, so the exact definitions are saved in evals/tools.snapshot.json and this test fails when they
 * change. A deliberate change: run `npx vitest run test/worker/tool-snapshot.test.ts -u`, read the diff, run
 * `npm run evals` again, and commit the new snapshot with the change that caused it. The evals read this same file.
 */
let who: Connection;
beforeAll(async () => {
  who = await connect(`snap-${crypto.randomUUID()}@example.com`);
});

describe("tool definitions", () => {
  it("match the saved snapshot (what the evals send to the model)", async () => {
    const res = (await (await mcpRequest(who.token, "tools/list")).json()) as JsonRpcResponse<{ tools: { name: string; description?: string; inputSchema: unknown; _meta?: { ui?: { resourceUri?: string } } }[] }>;
    const tools = res.result!.tools
      .map((t) => ({ name: t.name, description: t.description ?? "", input_schema: t.inputSchema, widget: t._meta?.ui?.resourceUri ?? null }))
      .sort((a, b) => (a.name < b.name ? -1 : 1));
    await expect(JSON.stringify(tools, null, 2) + "\n").toMatchFileSnapshot("../../evals/tools.snapshot.json");
  });
});
