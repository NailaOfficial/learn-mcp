import type { Dashboard, Po, PoPage, ReorderGroup, StockPage, StockRow } from "./inventory";

/**
 * Who may see money. The shop owner (admin) sees purchase rates, what stock is worth and what an order costs;
 * staff (members) see quantities only. The rule is applied HERE, on the server, to the data every tool is about
 * to return, so the money fields are not in the structured result, not in the text the model reads and not in
 * a widget's data. Hiding a column on a screen would leave the numbers in the response; this removes them.
 *
 * Every tool that returns a money field calls one of these functions, and test/worker/money.test.ts calls every
 * tool as a member and fails if any money key or amount is found anywhere in the answer.
 * The money fields are: unit_cost, amount, total, stock_value, open_order_value.
 */
export type Role = "admin" | "member";
export const canSeeMoney = (role: Role): boolean => role === "admin";

type Optional<T, K extends keyof T> = Omit<T, K> & Partial<Pick<T, K>>;

export type StockRowView = Optional<StockRow, "unit_cost">;
export type StockPageView = { products: StockRowView[]; matching: Optional<StockPage["matching"], "stock_value">; nextCursor: string | null };
export type GroupView = Optional<Omit<ReorderGroup, "lines">, "total"> & { lines: Optional<ReorderGroup["lines"][number], "unit_cost" | "amount">[] };
export type PoView = Optional<Omit<Po, "lines">, "total"> & { lines: Optional<Po["lines"][number], "unit_cost" | "amount">[] };
export type PoPageView = { orders: Optional<PoPage["orders"][number], "total">[]; nextCursor: string | null };
export type DashboardView = Omit<Dashboard, "kpis" | "open_orders"> & {
  kpis?: Optional<NonNullable<Dashboard["kpis"]>, "stock_value" | "open_order_value">;
  open_orders?: Optional<NonNullable<Dashboard["open_orders"]>[number], "total">[];
};

export function stockRowFor(role: Role, row: StockRow): StockRowView {
  if (canSeeMoney(role)) return row;
  const { unit_cost: _cost, ...rest } = row;
  return rest;
}

export function stockPageFor(role: Role, page: StockPage): StockPageView {
  if (canSeeMoney(role)) return page;
  const { stock_value: _value, ...matching } = page.matching;
  return { products: page.products.map((p) => stockRowFor(role, p)), matching, nextCursor: page.nextCursor };
}

export function groupsFor(role: Role, groups: ReorderGroup[]): GroupView[] {
  if (canSeeMoney(role)) return groups;
  return groups.map(({ total: _total, lines, ...g }) => ({ ...g, lines: lines.map(({ unit_cost: _c, amount: _a, ...l }) => l) }));
}

export function poFor<T extends Po>(role: Role, po: T): Omit<T, "lines" | "total"> & PoView {
  if (canSeeMoney(role)) return po;
  const { total: _total, lines, ...rest } = po;
  return { ...rest, lines: lines.map(({ unit_cost: _c, amount: _a, ...l }) => l) };
}

export function poPageFor(role: Role, page: PoPage): PoPageView {
  if (canSeeMoney(role)) return page;
  return { orders: page.orders.map(({ total: _total, ...o }) => o), nextCursor: page.nextCursor };
}

export function dashboardFor(role: Role, d: Dashboard): DashboardView {
  if (canSeeMoney(role)) return d;
  const { kpis, open_orders, ...rest } = d;
  const view: DashboardView = { ...rest };
  if (kpis) {
    const { stock_value: _v, open_order_value: _o, ...safe } = kpis;
    view.kpis = safe;
  }
  if (open_orders) view.open_orders = open_orders.map(({ total: _t, ...o }) => o);
  return view;
}
