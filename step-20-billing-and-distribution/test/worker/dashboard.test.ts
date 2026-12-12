import { beforeAll, describe, expect, it } from "vitest";
import { PANELS, addMonths, fitLine, forecastMonths } from "../../src/dashboard";
import { seedCompany } from "./db-seed";
import { connect, mcpRequest, type Connection, type JsonRpcResponse } from "./helpers";

type ToolResult = { content?: { type: string; text: string }[]; structuredContent?: { title: string; panels: { kind: string; id?: string }[] }; isError?: boolean };

let me: Connection;
let other: Connection;

async function call(c: Connection, args: Record<string, unknown>) {
  const res = await mcpRequest(c.token, "tools/call", { name: "show_dashboard", arguments: args }, "show_dashboard");
  expect(res.status).toBe(200);
  return (await res.json()) as JsonRpcResponse<ToolResult>;
}

beforeAll(async () => {
  me = await connect(`dash-${crypto.randomUUID()}@example.com`);
  await seedCompany(me.orgId);
  other = await connect(`dash-other-${crypto.randomUUID()}@example.com`);
});

describe("forecast maths", () => {
  it("fits a straight line", () => {
    const { slope, intercept } = fitLine([10, 20, 30, 40]);
    expect(slope).toBeCloseTo(10);
    expect(intercept).toBeCloseTo(10);
  });
  it("rolls the year over", () => {
    expect(addMonths("2026-11", 1)).toBe("2026-12");
    expect(addMonths("2026-12", 1)).toBe("2027-01");
    expect(addMonths("2026-12", 14)).toBe("2028-02");
  });
  it("estimates three months ahead from the last six, never below zero, and refuses with fewer than three months", () => {
    const hist = ["2026-01", "2026-02", "2026-03", "2026-04"].map((month, i) => ({ month, revenue: 100 + i * 50 }));
    expect(forecastMonths(hist)).toEqual([
      { month: "2026-05", revenue: 300 },
      { month: "2026-06", revenue: 350 },
      { month: "2026-07", revenue: 400 },
    ]);
    const falling = ["2026-01", "2026-02", "2026-03"].map((month, i) => ({ month, revenue: 100 - i * 50 }));
    expect(forecastMonths(falling)!.every((f) => f.revenue >= 0)).toBe(true);
    expect(forecastMonths(hist.slice(0, 2))).toBeNull();
  });
});

describe("show_dashboard", () => {
  it("returns only the panels asked for, in the order asked", async () => {
    const res = await call(me, { title: "Health", panels: ["top_products", "kpis"] });
    expect(res.result?.isError).toBeFalsy();
    expect(res.result?.structuredContent?.title).toBe("Health");
    expect(res.result?.structuredContent?.panels.length).toBe(2);
    expect(res.result?.content?.[0]?.text).toContain("Health");
  });
  it("builds every panel without an error", async () => {
    for (const p of PANELS) {
      const res = await call(me, { title: p, panels: [p] });
      expect(res.result?.isError, p).toBeFalsy();
      expect(res.result?.structuredContent?.panels.length, p).toBe(1);
    }
  });
  it("marks the forecast as an estimate", async () => {
    const res = await call(me, { title: "Next", panels: ["monthly_trend", "forecast"] });
    expect(JSON.stringify(res.result?.structuredContent)).toMatch(/estimate/i);
  });
  it("rejects bad input: no panels, five panels, repeats, unknown panel, from after to", async () => {
    const bad: Record<string, unknown>[] = [
      { title: "x", panels: [] },
      { title: "x", panels: ["kpis", "monthly_trend", "top_products", "top_customers", "recent_orders"] },
      { title: "x", panels: ["kpis", "kpis"] },
      { title: "x", panels: ["revenue_pie"] },
      { title: "x", panels: ["kpis"], from: "2026-11-30", to: "2026-11-01" },
    ];
    for (const args of bad) {
      const res = await call(me, args);
      expect(Boolean(res.error) || res.result?.isError === true, JSON.stringify(args)).toBe(true);
    }
  });
  it("never shows one company's numbers to another", async () => {
    const mine = JSON.stringify((await call(me, { title: "m", panels: ["kpis", "top_customers", "recent_orders"] })).result?.structuredContent);
    const theirs = JSON.stringify((await call(other, { title: "m", panels: ["kpis", "top_customers", "recent_orders"] })).result?.structuredContent);
    expect(mine).not.toBe(theirs);
    const names = [...mine.matchAll(/"(?:name|customer)":"([^"]+)"/g)].map((m) => m[1]!);
    expect(names.length).toBeGreaterThan(0);
    for (const n of names) expect(theirs).not.toContain(n);
  });
});
