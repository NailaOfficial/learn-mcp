import type { Tx } from "./db";
import type { DashboardView } from "./money";

/**
 * Stockroom Inventory: every query the tools run. All of it is FIXED SQL with $1, $2... parameters:
 * the model picks a tool and its arguments, never SQL. Every statement also names org_id, and
 * Postgres row-level security (set per transaction by db.forTenant) filters again, so a mistake in
 * one query can not show another company's rows (two locks, book lesson 19.9).
 *
 * "On hand" is never stored: it is the sum of a product's stock movements. The ONE place that
 * adds them up is the ON_HAND fragment below, so every tool agrees on the number.
 */

/** Something the user can fix. The message is written for the model: say exactly what to change. */
export class InputProblem extends Error {}

/** On hand and on order for every product of the company ($1). */
const STOCK = `
  SELECT p.product_id, p.sku, p.name, p.unit, p.unit_cost::float8 AS unit_cost, p.reorder_point, p.reorder_qty, p.active,
         s.supplier_id, s.name AS supplier, s.lead_time_days,
         COALESCE((SELECT sum(m.qty_change) FROM stock_movements m WHERE m.org_id = p.org_id AND m.product_id = p.product_id), 0)::int AS on_hand,
         COALESCE((SELECT sum(l.quantity) FROM po_lines l JOIN purchase_orders o ON o.org_id = l.org_id AND o.po_id = l.po_id
                   WHERE l.org_id = p.org_id AND l.product_id = p.product_id AND o.status = 'submitted'), 0)::int AS on_order
  FROM products p JOIN suppliers s ON s.org_id = p.org_id AND s.supplier_id = p.supplier_id
  WHERE p.org_id = $1`;

export type StockRow = {
  sku: string; name: string; unit: string; supplier: string; unit_cost: number; reorder_point: number; reorder_qty: number;
  on_hand: number; on_order: number; low: boolean; lead_time_days: number;
};

type RawStock = Omit<StockRow, "low"> & { product_id: number; supplier_id: number; active: boolean };
const withLow = (r: RawStock): StockRow => ({
  sku: r.sku, name: r.name, unit: r.unit, supplier: r.supplier, unit_cost: r.unit_cost, reorder_point: r.reorder_point, reorder_qty: r.reorder_qty,
  on_hand: r.on_hand, on_order: r.on_order, lead_time_days: r.lead_time_days,
  // Low: what is on the shelf plus what is already on its way is still at or under the reorder point.
  low: r.on_hand + r.on_order <= r.reorder_point,
});

export type StockFilters = { search?: string; supplier?: string; lowOnly: boolean; limit: number; cursor?: string };
export type StockPage = { products: StockRow[]; matching: { products: number; low: number; stock_value: number }; nextCursor: string | null };

/** Escapes % and _ so a search for "50%" means the text, not a pattern. */
const like = (text: string) => `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

export async function listProducts(tx: Tx, orgId: string, f: StockFilters): Promise<StockPage> {
  // The same filter is used for the page and for the totals; the cursor applies to the page only.
  const filter = `WHERE active AND ($2::text IS NULL OR name ILIKE $2 OR sku ILIKE $2) AND ($3::text IS NULL OR supplier ILIKE $3)
                  AND (NOT $4::boolean OR on_hand + on_order <= reorder_point)`;
  const params = [orgId, f.search ? like(f.search) : null, f.supplier ? like(f.supplier) : null, f.lowOnly];
  const [totals] = await tx.query<{ products: number; low: number; stock_value: number }>(
    `SELECT count(*)::int AS products, count(*) FILTER (WHERE on_hand + on_order <= reorder_point)::int AS low,
            COALESCE(sum(on_hand * unit_cost), 0)::float8 AS stock_value
     FROM (${STOCK}) AS s ${filter}`,
    params,
  );
  const rows = await tx.query<RawStock & Record<string, unknown>>(
    `SELECT * FROM (${STOCK}) AS s ${filter} AND ($5::text IS NULL OR sku > $5) ORDER BY sku LIMIT $6`,
    [...params, f.cursor ?? null, f.limit + 1],
  );
  const page = rows.slice(0, f.limit).map(withLow);
  return {
    products: page,
    matching: totals ?? { products: 0, low: 0, stock_value: 0 },
    nextCursor: rows.length > f.limit ? page[page.length - 1]!.sku : null,
  };
}

export type MovementRow = { moved_at: string; reason: string; qty_change: number; po_no: string | null; note: string | null };

export async function getProduct(tx: Tx, orgId: string, sku: string): Promise<{ product: StockRow; movements: MovementRow[] }> {
  const [row] = await tx.query<RawStock & Record<string, unknown>>(`SELECT * FROM (${STOCK}) AS s WHERE sku = $2`, [orgId, sku]);
  if (!row) throw await notFoundSku(tx, orgId, sku);
  const movements = await tx.query<MovementRow & Record<string, unknown>>(
    `SELECT to_char(m.moved_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS moved_at, m.reason, m.qty_change, o.po_no, m.note
     FROM stock_movements m LEFT JOIN purchase_orders o ON o.org_id = m.org_id AND o.po_id = m.po_id
     WHERE m.org_id = $1 AND m.product_id = $2 ORDER BY m.movement_id DESC LIMIT 10`,
    [orgId, row.product_id],
  );
  return { product: withLow(row), movements };
}

/** "No such SKU", with the closest SKUs so the model can retry with a real one. */
async function notFoundSku(tx: Tx, orgId: string, sku: string): Promise<InputProblem> {
  const close = await tx.query<{ sku: string; name: string }>(
    "SELECT sku, name FROM products WHERE org_id = $1 AND (sku ILIKE $2 OR name ILIKE $2) ORDER BY sku LIMIT 5",
    [orgId, like(sku.slice(0, 6))],
  );
  const hint = close.length ? ` Close matches: ${close.map((c) => `${c.sku} (${c.name})`).join(", ")}.` : " Use list_products to see the SKUs.";
  return new InputProblem(`No product has the SKU "${sku}" in your company.${hint}`);
}

export type SupplierRow = { name: string; email: string; lead_time_days: number; note: string | null; products: number };

export async function listSuppliers(tx: Tx, orgId: string): Promise<SupplierRow[]> {
  return tx.query<SupplierRow & Record<string, unknown>>(
    `SELECT s.name, s.email, s.lead_time_days, s.note,
            (SELECT count(*)::int FROM products p WHERE p.org_id = s.org_id AND p.supplier_id = s.supplier_id AND p.active) AS products
     FROM suppliers s WHERE s.org_id = $1 ORDER BY s.name`,
    [orgId],
  );
}

// ------------------------------------------------------------------ movements

export type Reason = "sale" | "return" | "adjustment" | "damaged";

const UNIT_WORDS: Record<string, string> = { piece: "pcs", pieces: "pcs", pc: "pcs", pcs: "pcs", boxes: "box", packs: "pack", packet: "pack", packets: "pack", reams: "ream", sets: "set", rolls: "roll", bags: "bag", sheets: "sheet" };
/** "Pieces", "pcs" and "pc" are one unit; "box" and "boxes" are one unit; "pcs" and "box" are not. */
export const normalizeUnit = (u: string): string => {
  const w = u.trim().toLowerCase();
  return UNIT_WORDS[w] ?? w;
};
export const sameUnit = (a: string, b: string): boolean => normalizeUnit(a) === normalizeUnit(b);
export type Who = { userId: string; requestId: string };

/**
 * Records a stock change. `quantity` is what the person says: units sold, units returned, units damaged, or a signed correction.
 * The product row is locked first (FOR UPDATE), so two sales at the same moment can't both see "5 on hand" and take 4 each.
 */
export async function recordMovement(tx: Tx, orgId: string, by: Who, a: { sku: string; reason: Reason; quantity: number; note?: string; unitSaid?: string }) {
  if (a.quantity === 0) throw new InputProblem("The quantity can't be 0.");
  if (a.reason !== "adjustment" && a.quantity < 0) {
    throw new InputProblem(`For a ${a.reason}, give the number of units as a positive number (${a.reason === "sale" ? "units sold" : a.reason === "damaged" ? "units damaged" : "units returned"}). Use reason "adjustment" with a negative number to correct the count down.`);
  }
  const [prod] = await tx.query<{ product_id: number; active: boolean; unit: string }>(
    "SELECT product_id, active, unit FROM products WHERE org_id = $1 AND sku = $2 FOR UPDATE",
    [orgId, a.sku],
  );
  if (!prod) throw await notFoundSku(tx, orgId, a.sku);
  if (!prod.active) throw new InputProblem(`${a.sku} is not an active product, so its stock can't be changed.`);
  // The person's own unit word must be the unit this product is counted in. "2 pieces" of something counted in boxes is NOT 2 boxes:
  // stop before anything is written and let the person say which they mean.
  if (a.unitSaid && !sameUnit(a.unitSaid, prod.unit)) {
    throw new InputProblem(
      `${a.sku} is counted in ${prod.unit}, but the quantity was given in ${a.unitSaid}. Nothing was recorded. ` +
        `This product is counted in ${prod.unit}. Ask the user to confirm the number of whole ${prod.unit}; do not convert or guess. ` +
        `Once they confirm, call this tool again with unit_said "${prod.unit}".`,
    );
  }
  const change = a.reason === "sale" || a.reason === "damaged" ? -a.quantity : a.quantity;
  const [now] = await tx.query<{ on_hand: number }>(
    "SELECT COALESCE(sum(qty_change), 0)::int AS on_hand FROM stock_movements WHERE org_id = $1 AND product_id = $2",
    [orgId, prod.product_id],
  );
  const after = (now?.on_hand ?? 0) + change;
  if (after < 0) {
    throw new InputProblem(`Only ${now?.on_hand ?? 0} of ${a.sku} are on hand, so ${Math.abs(change)} can't be taken out. Nothing was recorded. Check the number, or record a stock count correction first (reason "adjustment").`);
  }
  await tx.query(
    "INSERT INTO stock_movements (org_id, product_id, qty_change, reason, note, created_by) VALUES ($1, $2, $3, $4, $5, $6)",
    [orgId, prod.product_id, change, a.reason, a.note ?? null, by.userId],
  );
  return { sku: a.sku, unit: prod.unit, reason: a.reason, qty_change: change, on_hand_before: now?.on_hand ?? 0, on_hand_after: after };
}

// ------------------------------------------------------------------- reorder

export type ReorderGroup = {
  supplier: string; lead_time_days: number; total: number;
  lines: { sku: string; name: string; unit: string; on_hand: number; on_order: number; reorder_point: number; quantity: number; unit_cost: number; amount: number }[];
};

/** Products at or under their reorder point (counting what is already on order), grouped by the supplier to order from. */
export async function suggestReorder(tx: Tx, orgId: string, supplier?: string): Promise<ReorderGroup[]> {
  const rows = await tx.query<RawStock & Record<string, unknown>>(
    `SELECT * FROM (${STOCK}) AS s WHERE active AND on_hand + on_order <= reorder_point AND ($2::text IS NULL OR supplier ILIKE $2) ORDER BY supplier, sku`,
    [orgId, supplier ? like(supplier) : null],
  );
  const groups = new Map<string, ReorderGroup>();
  for (const r of rows) {
    const g = groups.get(r.supplier) ?? { supplier: r.supplier, lead_time_days: r.lead_time_days, total: 0, lines: [] };
    // Order the usual quantity, and more of it when the shelf is so low that one batch would still leave it under the point.
    let quantity = r.reorder_qty;
    while (r.on_hand + r.on_order + quantity <= r.reorder_point) quantity += r.reorder_qty;
    const amount = Math.round(quantity * r.unit_cost * 100) / 100;
    g.lines.push({ sku: r.sku, name: r.name, unit: r.unit, on_hand: r.on_hand, on_order: r.on_order, reorder_point: r.reorder_point, quantity, unit_cost: r.unit_cost, amount });
    g.total = Math.round((g.total + amount) * 100) / 100;
    groups.set(r.supplier, g);
  }
  return [...groups.values()];
}

// ------------------------------------------------------------ purchase orders

export type PoStatus = "draft" | "submitted" | "received" | "cancelled";
export type PoLine = { sku: string; name: string; unit: string; quantity: number; unit_cost: number; amount: number };
export type Po = {
  po_no: string; status: PoStatus; supplier: string; supplier_email: string; lead_time_days: number; note: string | null;
  created_at: string; submitted_at: string | null; closed_at: string | null; lines: PoLine[]; total: number;
};

const PO_HEAD = `SELECT o.po_id, o.po_no, o.status, s.name AS supplier, s.email AS supplier_email, s.lead_time_days, o.note,
       to_char(o.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS created_at,
       to_char(o.submitted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS submitted_at,
       to_char(o.closed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS closed_at
  FROM purchase_orders o JOIN suppliers s ON s.org_id = o.org_id AND s.supplier_id = o.supplier_id`;

type PoHead = Omit<Po, "lines" | "total"> & { po_id: number };

async function withLines(tx: Tx, orgId: string, head: PoHead): Promise<Po> {
  const lines = await tx.query<PoLine & Record<string, unknown>>(
    `SELECT p.sku, p.name, p.unit, l.quantity, l.unit_cost::float8 AS unit_cost, (l.quantity * l.unit_cost)::float8 AS amount
     FROM po_lines l JOIN products p ON p.org_id = l.org_id AND p.product_id = l.product_id
     WHERE l.org_id = $1 AND l.po_id = $2 ORDER BY p.sku`,
    [orgId, head.po_id],
  );
  const { po_id: _id, ...rest } = head;
  return { ...rest, lines, total: Math.round(lines.reduce((t, l) => t + l.amount, 0) * 100) / 100 };
}

export async function getPo(tx: Tx, orgId: string, poNo: string): Promise<Po> {
  const [head] = await tx.query<PoHead & Record<string, unknown>>(`${PO_HEAD} WHERE o.org_id = $1 AND o.po_no = $2`, [orgId, poNo]);
  if (!head) {
    const recent = await tx.query<{ po_no: string }>("SELECT po_no FROM purchase_orders WHERE org_id = $1 ORDER BY po_id DESC LIMIT 5", [orgId]);
    throw new InputProblem(`No purchase order ${poNo} in your company.${recent.length ? ` Recent ones: ${recent.map((r) => r.po_no).join(", ")}.` : " There are none yet."}`);
  }
  return withLines(tx, orgId, head);
}

export type PoPage = { orders: { po_no: string; status: PoStatus; supplier: string; created_at: string; lines: number; total: number }[]; nextCursor: string | null };

export async function listPos(tx: Tx, orgId: string, f: { status?: PoStatus; limit: number; cursor?: string }): Promise<PoPage> {
  // The cursor is the last po_id shown, as text; a purchase order list is newest first.
  const after = f.cursor === undefined ? null : Number(f.cursor);
  if (after !== null && !Number.isInteger(after)) throw new InputProblem("That cursor is not valid. Leave it out to start from the newest order.");
  const rows = await tx.query<{ po_id: number; po_no: string; status: PoStatus; supplier: string; created_at: string; lines: number; total: number } & Record<string, unknown>>(
    `SELECT o.po_id, o.po_no, o.status, s.name AS supplier, to_char(o.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS created_at,
            (SELECT count(*)::int FROM po_lines l WHERE l.org_id = o.org_id AND l.po_id = o.po_id) AS lines,
            COALESCE((SELECT sum(l.quantity * l.unit_cost) FROM po_lines l WHERE l.org_id = o.org_id AND l.po_id = o.po_id), 0)::float8 AS total
     FROM purchase_orders o JOIN suppliers s ON s.org_id = o.org_id AND s.supplier_id = o.supplier_id
     WHERE o.org_id = $1 AND ($2::text IS NULL OR o.status = $2) AND ($3::int IS NULL OR o.po_id < $3)
     ORDER BY o.po_id DESC LIMIT $4`,
    [orgId, f.status ?? null, after, f.limit + 1],
  );
  const page = rows.slice(0, f.limit);
  return {
    orders: page.map(({ po_id: _i, ...r }) => r),
    nextCursor: rows.length > f.limit ? String(page[page.length - 1]!.po_id) : null,
  };
}

export type NewPo = { supplier: string; lines: { sku: string; quantity: number }[]; note?: string; requestRef?: string };

/**
 * Creates a DRAFT purchase order with all its lines, or nothing. Every product on it must be one this supplier supplies,
 * and each line is priced at the product's current cost. A retry with the same requestRef returns the order made the first time.
 */
export async function createPo(tx: Tx, orgId: string, by: Who, a: NewPo): Promise<Po & { alreadyCreated: boolean }> {
  // Taken before the retry lookup, so two requests with the same reference queue up: the second one finds the first one's order.
  await tx.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`po:${orgId}`]);
  if (a.requestRef) {
    const [same] = await tx.query<PoHead & Record<string, unknown>>(`${PO_HEAD} WHERE o.org_id = $1 AND o.request_ref = $2`, [orgId, a.requestRef]);
    if (same) return { ...(await withLines(tx, orgId, same)), alreadyCreated: true };
  }
  const [supplier] = await tx.query<{ supplier_id: number; name: string }>(
    "SELECT supplier_id, name FROM suppliers WHERE org_id = $1 AND lower(name) = lower($2)",
    [orgId, a.supplier.trim()],
  );
  if (!supplier) {
    const all = await tx.query<{ name: string }>("SELECT name FROM suppliers WHERE org_id = $1 ORDER BY name", [orgId]);
    throw new InputProblem(`No supplier named "${a.supplier}". Your suppliers: ${all.map((s) => s.name).join(", ") || "none yet"}.`);
  }
  const skus = a.lines.map((l) => l.sku);
  if (new Set(skus.map((s) => s.toLowerCase())).size !== skus.length) throw new InputProblem("Each product can be on the order once. Add the quantities together.");
  const found = await tx.query<{ product_id: number; sku: string; supplier_id: number; unit_cost: number; active: boolean }>(
    "SELECT product_id, sku, supplier_id, unit_cost::float8 AS unit_cost, active FROM products WHERE org_id = $1 AND lower(sku) = ANY($2::text[])",
    [orgId, skus.map((s) => s.toLowerCase())],
  );
  const bySku = new Map(found.map((p) => [p.sku.toLowerCase(), p]));
  const unknown = skus.filter((s) => !bySku.has(s.toLowerCase()));
  if (unknown.length) throw new InputProblem(`These SKUs are not in your company: ${unknown.join(", ")}. Use list_products to find the right ones. Nothing was created.`);
  const wrong = a.lines.filter((l) => {
    const p = bySku.get(l.sku.toLowerCase())!;
    return p.supplier_id !== supplier.supplier_id || !p.active;
  });
  if (wrong.length) {
    throw new InputProblem(`${wrong.map((l) => l.sku).join(", ")} ${wrong.length === 1 ? "is" : "are"} not supplied by ${supplier.name} (or not active). A purchase order goes to one supplier: make a separate order for the others. Nothing was created.`);
  }
  // One company's new order numbers are handed out one at a time (the lock above): PO-1001, PO-1002, ...
  const [next] = await tx.query<{ n: number }>(
    "SELECT COALESCE(max(substr(po_no, 4)::int), 1000) + 1 AS n FROM purchase_orders WHERE org_id = $1",
    [orgId],
  );
  const poNo = `PO-${next!.n}`;
  const [head] = await tx.query<{ po_id: number }>(
    "INSERT INTO purchase_orders (org_id, po_no, supplier_id, note, created_by, request_ref) VALUES ($1, $2, $3, $4, $5, $6) RETURNING po_id",
    [orgId, poNo, supplier.supplier_id, a.note ?? null, by.userId, a.requestRef ?? null],
  );
  for (const l of a.lines) {
    const p = bySku.get(l.sku.toLowerCase())!;
    await tx.query("INSERT INTO po_lines (org_id, po_id, product_id, quantity, unit_cost) VALUES ($1, $2, $3, $4, $5)", [orgId, head!.po_id, p.product_id, l.quantity, p.unit_cost]);
  }
  return { ...(await getPo(tx, orgId, poNo)), alreadyCreated: false };
}

/**
 * Moves a purchase order from one status to another, only if it is in the expected one right now. The UPDATE ... WHERE status = ...
 * is what makes two people pressing "receive" at the same moment safe: one gets the row, the other gets "already received".
 */
async function moveStatus(tx: Tx, orgId: string, poNo: string, from: PoStatus[], to: PoStatus, set: string): Promise<number> {
  const moved = await tx.query<{ po_id: number }>(
    `UPDATE purchase_orders SET status = $3, ${set} WHERE org_id = $1 AND po_no = $2 AND status = ANY($4::text[]) RETURNING po_id`,
    [orgId, poNo, to, from],
  );
  if (moved[0]) return moved[0].po_id;
  const [now] = await tx.query<{ status: PoStatus }>("SELECT status FROM purchase_orders WHERE org_id = $1 AND po_no = $2", [orgId, poNo]);
  if (!now) await getPo(tx, orgId, poNo); // throws the "no such order" message with suggestions
  throw new InputProblem(`${poNo} is ${now!.status}, so it can't be ${to === "submitted" ? "submitted" : to}. ${now!.status === to ? "It is already in that state; nothing to do." : `Only ${from.join(" or ")} orders can be ${to}.`}`);
}

/**
 * Draft -> submitted. Only a company admin (the owner) may do it, whatever the amount: "the final order is mine". The tool refuses a
 * member before anything else; this check is the second lock, so a new caller of this function can't forget it.
 */
export async function submitPo(tx: Tx, orgId: string, role: "admin" | "member", poNo: string): Promise<Po> {
  if (role !== "admin") throw new InputProblem(`Only a company admin can submit a purchase order. ${poNo} was not changed. Ask an admin to submit ${poNo}.`);
  const before = await getPo(tx, orgId, poNo);
  if (before.status === "draft" && before.lines.length === 0) throw new InputProblem(`${poNo} has no lines.`);
  await moveStatus(tx, orgId, poNo, ["draft"], "submitted", "submitted_at = now()");
  return getPo(tx, orgId, poNo);
}

/** Submitted -> received: the goods arrived. Adds one 'receipt' movement per line, in the same transaction as the status change. */
export async function receivePo(tx: Tx, orgId: string, by: Who, poNo: string): Promise<Po> {
  const poId = await moveStatus(tx, orgId, poNo, ["submitted"], "received", "closed_at = now()");
  await tx.query(
    `INSERT INTO stock_movements (org_id, product_id, qty_change, reason, po_id, note, created_by)
     SELECT l.org_id, l.product_id, l.quantity, 'receipt', l.po_id, $3, $4 FROM po_lines l WHERE l.org_id = $1 AND l.po_id = $2`,
    [orgId, poId, `Received on ${poNo}`, by.userId],
  );
  return getPo(tx, orgId, poNo);
}

/** Draft or submitted -> cancelled. A received order can't be cancelled: the stock is already in. */
export async function cancelPo(tx: Tx, orgId: string, role: "admin" | "member", poNo: string): Promise<Po> {
  // The role decides which statuses may be cancelled, inside the same UPDATE that changes the row. A member who checked a draft,
  // while an admin submitted it a moment later, therefore can't cancel the submitted order.
  await moveStatus(tx, orgId, poNo, role === "admin" ? ["draft", "submitted"] : ["draft"], "cancelled", "closed_at = now()");
  return getPo(tx, orgId, poNo);
}

/** Just the status and total of one order: what the tools check before asking for a confirmation. */
export async function poStatus(tx: Tx, orgId: string, poNo: string): Promise<{ status: PoStatus; total: number; lines: number }> {
  const po = await getPo(tx, orgId, poNo);
  return { status: po.status, total: po.total, lines: po.lines.length };
}

// ------------------------------------------------------------------ dashboard

export const PANELS = ["kpis", "low_stock", "top_sellers", "open_orders", "weekly_sales"] as const;
export type Panel = (typeof PANELS)[number];
export const PANEL_HELP: Record<Panel, string> = {
  kpis: "headline numbers: products, stock value, low-stock products, open purchase orders",
  low_stock: "the products closest to running out, with what is already on order",
  top_sellers: "the best-selling products of the last 30 days",
  open_orders: "purchase orders sent to suppliers and not yet received",
  weekly_sales: "units sold per week over the last 5 weeks",
};

export type Dashboard = {
  title: string;
  panels: Panel[];
  kpis?: { products: number; stock_value: number; low_stock: number; open_orders: number; open_order_value: number };
  low_stock?: { sku: string; name: string; unit: string; on_hand: number; on_order: number; reorder_point: number }[];
  top_sellers?: { sku: string; name: string; units: number }[];
  open_orders?: { po_no: string; supplier: string; submitted_at: string | null; total: number }[];
  weekly_sales?: { week: string; units: number }[];
};

export async function buildDashboard(tx: Tx, orgId: string, title: string, panels: Panel[]): Promise<Dashboard> {
  const out: Dashboard = { title, panels };
  for (const panel of panels) {
    if (panel === "kpis") {
      const [k] = await tx.query<{ products: number; stock_value: number; low_stock: number }>(
        `SELECT count(*)::int AS products, COALESCE(sum(on_hand * unit_cost), 0)::float8 AS stock_value,
                count(*) FILTER (WHERE on_hand + on_order <= reorder_point)::int AS low_stock
         FROM (${STOCK}) AS s WHERE active`,
        [orgId],
      );
      const [o] = await tx.query<{ n: number; v: number }>(
        `SELECT count(DISTINCT o.po_id)::int AS n, COALESCE(sum(l.quantity * l.unit_cost), 0)::float8 AS v
         FROM purchase_orders o JOIN po_lines l ON l.org_id = o.org_id AND l.po_id = o.po_id WHERE o.org_id = $1 AND o.status = 'submitted'`,
        [orgId],
      );
      out.kpis = { products: k?.products ?? 0, stock_value: k?.stock_value ?? 0, low_stock: k?.low_stock ?? 0, open_orders: o?.n ?? 0, open_order_value: o?.v ?? 0 };
    } else if (panel === "low_stock") {
      out.low_stock = await tx.query(
        `SELECT sku, name, unit, on_hand, on_order, reorder_point FROM (${STOCK}) AS s WHERE active AND on_hand + on_order <= reorder_point
         ORDER BY (on_hand + on_order)::float8 / NULLIF(reorder_point, 0) NULLS FIRST, sku LIMIT 8`,
        [orgId],
      );
    } else if (panel === "top_sellers") {
      out.top_sellers = await tx.query(
        `SELECT p.sku, p.name, (-sum(m.qty_change))::int AS units
         FROM stock_movements m JOIN products p ON p.org_id = m.org_id AND p.product_id = m.product_id
         WHERE m.org_id = $1 AND m.reason = 'sale' AND m.moved_at >= now() - interval '30 days'
         GROUP BY p.sku, p.name ORDER BY units DESC, p.sku LIMIT 5`,
        [orgId],
      );
    } else if (panel === "open_orders") {
      out.open_orders = await tx.query(
        `SELECT o.po_no, s.name AS supplier, to_char(o.submitted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS submitted_at,
                COALESCE((SELECT sum(l.quantity * l.unit_cost) FROM po_lines l WHERE l.org_id = o.org_id AND l.po_id = o.po_id), 0)::float8 AS total
         FROM purchase_orders o JOIN suppliers s ON s.org_id = o.org_id AND s.supplier_id = o.supplier_id
         WHERE o.org_id = $1 AND o.status = 'submitted' ORDER BY o.po_id DESC LIMIT 8`,
        [orgId],
      );
    } else {
      out.weekly_sales = await tx.query(
        `SELECT to_char(date_trunc('week', moved_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS week, (-sum(qty_change))::int AS units
         FROM stock_movements WHERE org_id = $1 AND reason = 'sale' AND moved_at >= now() - interval '5 weeks'
         GROUP BY 1 ORDER BY 1`,
        [orgId],
      );
    }
  }
  return out;
}

/** The text the model reads. It takes the dashboard AFTER src/money.ts has removed what the caller may not see. */
export function dashboardText(d: DashboardView): string {
  const parts = [d.title];
  if (d.kpis) {
    const k = d.kpis;
    parts.push(
      `${k.products} products` +
        (k.stock_value !== undefined ? `, stock worth ${k.stock_value}` : "") +
        `, ${k.low_stock} at or under their reorder point, ${k.open_orders} open purchase orders` +
        (k.open_order_value !== undefined ? ` worth ${k.open_order_value}` : "") + ".",
    );
  }
  if (d.low_stock) parts.push(`Low stock: ${d.low_stock.map((r) => `${r.sku} ${r.on_hand} ${r.unit} on hand (point ${r.reorder_point})`).join("; ") || "none"}.`);
  if (d.top_sellers) parts.push(`Top sellers, 30 days: ${d.top_sellers.map((r) => `${r.sku} ${r.units}`).join("; ") || "no sales"}.`);
  if (d.open_orders) parts.push(`Open orders: ${d.open_orders.map((r) => (r.total !== undefined ? `${r.po_no} ${r.supplier} ${r.total}` : `${r.po_no} ${r.supplier}`)).join("; ") || "none"}.`);
  if (d.weekly_sales) parts.push(`Units sold per week: ${d.weekly_sales.map((r) => `${r.week} ${r.units}`).join("; ") || "no sales"}.`);
  return parts.join("\n");
}
