/**
 * npm run smoke -- https://learn-mcp-step-18-staging.naila-mcp.workers.dev
 *
 * A quick check of a DEPLOYED server, no sign-in needed: the health page, the discovery documents and the 401
 * challenge. CI runs it after each deploy; run it yourself after a manual deploy or a rollback.
 * Exit code 1 if anything is wrong.
 */
export {};
const base = (process.argv[2] ?? "").replace(/\/$/, "");
if (!/^https:\/\/[a-z0-9.-]+$/.test(base)) {
  console.error("Usage: npm run smoke -- https://your-worker.workers.dev");
  process.exit(2);
}
let bad = 0;
async function check(name: string, fn: () => Promise<string | null>) {
  try {
    const problem = await fn();
    console.log(`${problem ? "FAIL" : "ok  "} ${name}${problem ? ": " + problem : ""}`);
    if (problem) bad = 1;
  } catch (error) {
    console.log(`FAIL ${name}: ${(error as Error).message}`);
    bad = 1;
  }
}
await check("health page says ok and names its /mcp URL", async () => {
  const res = await fetch(base + "/");
  const body = (await res.json()) as { status?: string; mcp?: string };
  return res.status === 200 && body.status === "ok" && body.mcp === base + "/mcp" ? null : `got ${res.status} ${JSON.stringify(body)}`;
});
await check("/mcp without a token answers 401 with a WWW-Authenticate challenge", async () => {
  const res = await fetch(base + "/mcp", { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: "{}" });
  return res.status === 401 && (res.headers.get("www-authenticate") ?? "").includes("resource_metadata") ? null : `got ${res.status}`;
});
await check("protected resource metadata names this server", async () => {
  const res = await fetch(base + "/.well-known/oauth-protected-resource/mcp");
  const body = (await res.json()) as { resource?: string };
  return res.status === 200 && body.resource === base + "/mcp" ? null : `got ${res.status} resource=${body.resource}`;
});
await check("authorization server metadata is served", async () => {
  const res = await fetch(base + "/.well-known/oauth-authorization-server/api/auth");
  const body = (await res.json()) as { issuer?: string; authorization_endpoint?: string };
  return res.status === 200 && body.issuer?.startsWith(base) && body.authorization_endpoint ? null : `got ${res.status}`;
});
await check("an unknown path is a 404, not a crash", async () => ((await fetch(base + "/nope")).status === 404 ? null : "expected 404"));
console.log(bad ? "\nSmoke test FAILED." : "\nSmoke test passed.");
process.exit(bad);
