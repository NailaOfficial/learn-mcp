import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

// Every request to a 2026-07-28 server is self-contained: there is no
// initialize handshake, so each one carries the protocol version and client
// capabilities in _meta, and names its method in the Mcp-Method header.
const PROTOCOL = "2026-07-28";
const META = {
  "io.modelcontextprotocol/protocolVersion": PROTOCOL,
  "io.modelcontextprotocol/clientCapabilities": {},
};

type JsonRpcResponse = {
  id: number;
  result?: {
    tools?: { name: string }[];
    content?: { type: string; text: string }[];
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
  };
  error?: { code: number; message: string };
};

async function rpc(
  id: number,
  method: string,
  params: Record<string, unknown> = {},
  toolName?: string,
): Promise<JsonRpcResponse> {
  const headers: Record<string, string> = {
    // Real clients always send Host. The handler checks it (DNS-rebinding
    // protection), so an in-process test request has to send it too.
    host: "localhost",
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "mcp-protocol-version": PROTOCOL,
    "mcp-method": method,
  };
  if (toolName) headers["mcp-name"] = toolName;

  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      params: { ...params, _meta: META },
    }),
  });
  expect(response.status).toBe(200);
  return (await response.json()) as JsonRpcResponse;
}

function callTool(id: number, name: string, args: Record<string, unknown>) {
  return rpc(id, "tools/call", { name, arguments: args }, name);
}

describe("step 01 MCP server", () => {
  it("lists exactly the greet and get_time tools", async () => {
    const res = await rpc(1, "tools/list");
    const names = res.result?.tools?.map((t) => t.name).sort();
    expect(names).toEqual(["get_time", "greet"]);
  });

  it("greet returns a greeting with the given name", async () => {
    const res = await callTool(2, "greet", { name: "Naila" });
    expect(res.result?.isError).toBeFalsy();
    expect(res.result?.structuredContent?.greeting).toContain("Naila");
  });

  it("greet rejects an empty name instead of guessing", async () => {
    const res = await callTool(3, "greet", { name: "   " });
    // The SDK turns a schema failure into a tool error the model can read.
    const failed = res.result?.isError === true || res.error !== undefined;
    expect(failed).toBe(true);
  });

  it("get_time returns the time in the requested time zone", async () => {
    const res = await callTool(4, "get_time", { timezone: "Asia/Karachi" });
    expect(res.result?.isError).toBeFalsy();
    expect(res.result?.structuredContent?.timezone).toBe("Asia/Karachi");
    expect(typeof res.result?.structuredContent?.iso).toBe("string");
  });

  it("get_time defaults to UTC", async () => {
    const res = await callTool(5, "get_time", {});
    expect(res.result?.structuredContent?.timezone).toBe("UTC");
  });

  it("get_time returns a recoverable error for an unknown time zone", async () => {
    const res = await callTool(6, "get_time", { timezone: "Mars/Base" });
    expect(res.result?.isError).toBe(true);
    expect(res.result?.content?.[0]?.text).toContain("Unknown time zone");
  });

  it("keeps no state between requests: 20 concurrent greets each get their own name", async () => {
    const names = Array.from({ length: 20 }, (_, i) => `user-${i}`);
    const responses = await Promise.all(
      names.map((name, i) => callTool(100 + i, "greet", { name })),
    );
    responses.forEach((res, i) => {
      // The JSON-RPC id and the greeting must both belong to request i.
      expect(res.id).toBe(100 + i);
      const greeting = String(res.result?.structuredContent?.greeting);
      expect(greeting).toContain(`user-${i}!`);
      // No other request's name may appear in this response.
      names
        .filter((_, j) => j !== i)
        .forEach((other) => expect(greeting).not.toContain(`${other}!`));
    });
  });

  it("serves a health check on / and 404 elsewhere", async () => {
    const ok = await exports.default.fetch("http://localhost/");
    expect(ok.status).toBe(200);
    const missing = await exports.default.fetch("http://localhost/nope");
    expect(missing.status).toBe(404);
  });
});
