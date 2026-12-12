import { beforeAll, describe, expect, it } from "vitest";
import { writeBillingChange } from "../../src/billing-write.ts";
import type { SqlClient } from "../../scripts/db.ts";
import { freshDatabase } from "../pg-service.ts";

let db: SqlClient;
const ORG = "org_order";
const T = 1_800_000_000;

async function plan(): Promise<string> {
  const rows = await db.query<{ plan_code: string }>("SELECT plan_code FROM company_billing WHERE org_id = $1", [ORG]);
  return rows[0]!.plan_code;
}
async function write(plan: string, created: number): Promise<boolean> {
  await db.exec("BEGIN");
  await db.query("SELECT set_config('app.tenant_id', $1, true)", [ORG]);
  try {
    const ok = await writeBillingChange(db as never, ORG, { plan, status: "active", customer: null, subscription: null }, created);
    await db.exec("COMMIT");
    return ok;
  } catch (error) {
    await db.exec("ROLLBACK");
    throw error;
  }
}

beforeAll(async () => {
  ({ db } = await freshDatabase());
});

describe("the write itself refuses to go back in time", () => {
  it("a first change is stored", async () => {
    expect(await write("team", T)).toBe(true);
    expect(await plan()).toBe("team");
  });
  it("an older change (read as 'newest' a moment too late) writes nothing and the newer plan stays", async () => {
    expect(await write("business", T + 100)).toBe(true);
    expect(await write("free", T + 50)).toBe(false);
    expect(await plan()).toBe("business");
  });
  it("the same second overwrites (the one that arrives last wins), and a later change overwrites too", async () => {
    expect(await write("team", T + 100)).toBe(true);
    expect(await plan()).toBe("team");
    expect(await write("business", T + 200)).toBe(true);
    expect(await plan()).toBe("business");
  });
});
