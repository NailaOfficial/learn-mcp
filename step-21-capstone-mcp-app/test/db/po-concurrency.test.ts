import { beforeAll, describe, expect, it } from "vitest";
import { copyDemoData, type SqlClient } from "../../scripts/db.ts";
import { cancelPo, createPo, submitPo } from "../../src/inventory.ts";
import { freshDatabase } from "../pg-service.ts";

let db: SqlClient;
const ORG = "org_race";
const by = { userId: "u1" } as never;

/** Runs work as the connector for one company inside one transaction, like a tool call does. */
async function inTx<T>(work: (tx: never) => Promise<T>): Promise<T> {
  await db.exec("BEGIN");
  await db.query("SELECT set_config('app.tenant_id', $1, true)", [ORG]);
  try {
    const out = await work(db as never);
    await db.exec("COMMIT");
    return out;
  } catch (error) {
    await db.exec("ROLLBACK");
    throw error;
  }
}

beforeAll(async () => {
  ({ db } = await freshDatabase());
  await copyDemoData(db, ORG);
});

describe("a member's cancel is decided by the status at write time", () => {
  it("a member can't cancel an order an admin submitted after the member's check, but an admin can", async () => {
    const draft = await inTx((tx) => createPo(tx, ORG, by, { supplier: "Faisalabad Plastics", lines: [{ sku: "BIN-DSK-OR", quantity: 5 }] }));
    // The member checked: it is a draft. Then the admin submits it. Then the member's cancel runs.
    await inTx((tx) => submitPo(tx, ORG, "admin", draft.po_no));
    await expect(inTx((tx) => cancelPo(tx, ORG, "member", draft.po_no))).rejects.toThrow(/is submitted, so it can't be cancelled/);
    const cancelled = await inTx((tx) => cancelPo(tx, ORG, "admin", draft.po_no));
    expect(cancelled.status).toBe("cancelled");
  });

  it("a member can still cancel a draft", async () => {
    const draft = await inTx((tx) => createPo(tx, ORG, by, { supplier: "Faisalabad Plastics", lines: [{ sku: "BAG-PLY-S", quantity: 5 }] }));
    expect((await inTx((tx) => cancelPo(tx, ORG, "member", draft.po_no))).status).toBe("cancelled");
  });
});

describe("the same request reference returns the same order", () => {
  it("a retry returns the first order and makes no second one", async () => {
    const a = await inTx((tx) => createPo(tx, ORG, by, { supplier: "Faisalabad Plastics", lines: [{ sku: "BAG-PLY-L", quantity: 7 }], requestRef: "ref-1" }));
    const b = await inTx((tx) => createPo(tx, ORG, by, { supplier: "Faisalabad Plastics", lines: [{ sku: "BAG-PLY-L", quantity: 7 }], requestRef: "ref-1" }));
    expect(a.alreadyCreated).toBe(false);
    expect(b).toMatchObject({ po_no: a.po_no, alreadyCreated: true });
  });
});
