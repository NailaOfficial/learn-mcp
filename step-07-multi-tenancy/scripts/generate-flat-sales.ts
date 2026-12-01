/**
 * Writes db/migrations/0001_flat_sales.sql: a year of sales for a demo
 * distributor, exactly as a messy spreadsheet export would hold them, one row
 * per order line, with the customer's and product's details repeated on
 * every row.
 *
 * The data is made up but realistic, and generated from a fixed seed, so
 * running this again writes the same file. It deliberately contains the
 * problems normalization fixes (see NOTES.md):
 *   - a few rows with several products in one cell (breaks 1NF);
 *   - a customer who moved city, whose new city was typed on only some of the
 *     rows after the move (an update anomaly);
 *   - one row with a mistyped category tax rate (the same fact, stored twice,
 *     disagrees);
 *   - a real price rise in July (kept on purpose on each order line).
 *
 * Never edit an applied migration. This script was run once, before 0001 was
 * applied anywhere; to change the data later, write a new migration.
 *
 * Run: node --experimental-strip-types --no-warnings scripts/generate-flat-sales.ts
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";

// A tiny seeded random number generator (mulberry32), so the output is repeatable.
let seed = 20260528;
function rand(): number {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const pick = <T>(items: readonly T[]): T => items[Math.floor(rand() * items.length)]!;
const between = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));

const CATEGORY_TAX: Record<string, number> = {
  Stationery: 10,
  "Electronics accessories": 18,
  Packaging: 15,
  "Cleaning supplies": 18,
};

type Product = { name: string; category: string; price: number; julyPrice?: number; qty: [number, number] };
const PRODUCTS: Product[] = [
  { name: "A4 copy paper (ream)", category: "Stationery", price: 1450, julyPrice: 1600, qty: [5, 40] },
  { name: "Ballpoint pens (box of 50)", category: "Stationery", price: 900, qty: [1, 10] },
  { name: "Stapler, heavy duty", category: "Stationery", price: 1250, qty: [1, 6] },
  { name: "Sticky notes (pack of 12)", category: "Stationery", price: 650, qty: [2, 15] },
  { name: "USB-C cable 1m", category: "Electronics accessories", price: 450, qty: [5, 30] },
  { name: "HDMI cable 1.5m", category: "Electronics accessories", price: 900, qty: [2, 12] },
  { name: "Power strip, 6 sockets", category: "Electronics accessories", price: 2200, qty: [1, 8] },
  { name: "Wireless mouse", category: "Electronics accessories", price: 1800, qty: [1, 10] },
  { name: "Cardboard box, medium (25)", category: "Packaging", price: 3200, qty: [1, 6] },
  { name: "Packing tape (6 rolls)", category: "Packaging", price: 1100, qty: [1, 12] },
  { name: "Hand sanitizer 500ml", category: "Cleaning supplies", price: 550, qty: [4, 24] },
  { name: "Floor cleaner 5L", category: "Cleaning supplies", price: 2400, qty: [1, 6] },
  { name: "Microfiber cloths (pack of 10)", category: "Cleaning supplies", price: 850, qty: [2, 12] },
];

type Customer = { name: string; email: string; city: string; weight: number };
const CUSTOMERS: Customer[] = [
  { name: "Al-Noor Traders", email: "orders@alnoor.example", city: "Lahore", weight: 9 },
  { name: "Mehran Stationers", email: "sales@mehran.example", city: "Hyderabad", weight: 8 },
  { name: "Capital Office Mart", email: "buy@capitalmart.example", city: "Islamabad", weight: 8 },
  { name: "Faisal General Store", email: "faisal@faisalstore.example", city: "Faisalabad", weight: 5 },
  { name: "Khyber Supplies", email: "khyber@khybersupplies.example", city: "Peshawar", weight: 5 },
  { name: "Multan Mega Store", email: "purchase@multanmega.example", city: "Multan", weight: 4 },
  { name: "Quetta Corner", email: "hello@quettacorner.example", city: "Quetta", weight: 3 },
  { name: "Sialkot Sports and Office", email: "office@sialkotso.example", city: "Sialkot", weight: 4 },
  { name: "Clifton Pharmacy", email: "accounts@cliftonpharmacy.example", city: "Karachi", weight: 6 },
  { name: "Gulberg Print House", email: "print@gulbergprint.example", city: "Lahore", weight: 6 },
  { name: "Rawal Electronics", email: "rawal@rawalelectronics.example", city: "Rawalpindi", weight: 5 },
];
// The customer who ordered once: delete that order from the sheet and the customer is gone too.
const ONE_TIME: Customer = { name: "Saddar Wholesale", email: "saddar@saddarwholesale.example", city: "Karachi", weight: 0 };
const MOVED = "sales@mehran.example"; // moved from Hyderabad to Karachi on 1 August 2026
const MOVE_DATE = "2026-08-01";
const TYPO_PRODUCT = "Packing tape (6 rolls)"; // one row gets 17 instead of 15

function weightedCustomer(): Customer {
  const total = CUSTOMERS.reduce((s, c) => s + c.weight, 0);
  let r = rand() * total;
  for (const c of CUSTOMERS) if ((r -= c.weight) < 0) return c;
  return CUSTOMERS[0]!;
}

type Line = { product: Product; qty: number; price: number };
type Order = { no: string; date: string; customer: Customer; city: string; lines: Line[]; crammed: boolean };

// Order dates: 15 to 21 orders a month, December 2025 to November 2026.
const dates: string[] = [];
for (let m = 0; m < 12; m++) {
  const year = m === 0 ? 2025 : 2026;
  const month = m === 0 ? 12 : m;
  // November 2026 stops on the 28th: the export was taken on 28 November.
  const days = year === 2026 && month === 11 ? 28 : new Date(Date.UTC(year, month, 0)).getUTCDate();
  for (let i = between(15, 21); i > 0; i--) {
    dates.push(`${year}-${String(month).padStart(2, "0")}-${String(between(1, days)).padStart(2, "0")}`);
  }
}
dates.sort();

const orders: Order[] = dates.map((date, i) => {
  const customer = i === 40 ? ONE_TIME : weightedCustomer();
  const count = pick([1, 1, 2, 2, 2, 3, 3, 4]);
  const chosen = new Set<Product>();
  while (chosen.size < count) chosen.add(pick(PRODUCTS));
  const lines = [...chosen].map((product) => ({
    product,
    qty: between(...product.qty),
    price: product.julyPrice && date >= "2026-07-01" ? product.julyPrice : product.price,
  }));
  let city = customer.city;
  if (customer.email === MOVED && date >= MOVE_DATE) city = rand() < 0.6 ? "Karachi" : "Hyderabad"; // the old city was copied down
  return { no: `SO-${1001 + i}`, date, customer, city, lines, crammed: false };
});

// The newest Mehran order says Karachi, so "latest order wins" picks the right city in 3NF.
const lastMehran = orders.filter((o) => o.customer.email === MOVED).at(-1)!;
lastMehran.city = "Karachi";
// Six two-product orders were typed into a single row, products separated by "; ".
orders.filter((o) => o.lines.length === 2).slice(3, 9).forEach((o) => (o.crammed = true));

const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
const rows: string[] = [];
let rowNo = 0;
let typoDone = false;
for (const o of orders) {
  const tax = (l: Line) => {
    if (!typoDone && l.product.name === TYPO_PRODUCT && o.date >= "2026-03-01") {
      typoDone = true;
      return "17";
    }
    return String(CATEGORY_TAX[l.product.category]);
  };
  const head = `'demo', ${++rowNo}, ${q(o.no)}, DATE ${q(o.date)}, ${q(o.customer.name)}, ${q(o.customer.email)}, ${q(o.city)}`;
  if (o.crammed) {
    const join = (f: (l: Line) => string) => q(o.lines.map(f).join("; "));
    rows.push(`(${head}, ${join((l) => l.product.name)}, ${join((l) => l.product.category)}, ${join(tax)}, ${join((l) => String(l.price))}, ${join((l) => String(l.qty))})`);
  } else {
    o.lines.forEach((l, i) => {
      const h = i === 0 ? head : head.replace(/, \d+, /, `, ${++rowNo}, `);
      rows.push(`(${h}, ${q(l.product.name)}, ${q(l.product.category)}, ${q(tax(l))}, ${q(String(l.price))}, ${q(String(l.qty))})`);
    });
  }
}

const sql = `-- 0001: the flat sales spreadsheet, loaded as it arrived.
-- Generated by scripts/generate-flat-sales.ts (fixed seed). Never edit an applied migration.
--
-- One row per order line. The customer's name, email and city, and the
-- product's category and tax rate, are typed again on every row. Every column
-- is text except the row number and the date, because some cells hold several
-- values ("A; B"), so they can't be numbers. That is the first problem 0002 fixes.

CREATE SCHEMA IF NOT EXISTS staging;

CREATE TABLE staging.flat_sales (
  org_id            text    NOT NULL,  -- the company (tenant) this row belongs to
  row_no            integer NOT NULL,  -- the spreadsheet row number
  order_no          text    NOT NULL,
  order_date        date    NOT NULL,
  customer_name     text    NOT NULL,
  customer_email    text    NOT NULL,
  customer_city     text    NOT NULL,
  product           text    NOT NULL,
  category          text    NOT NULL,
  category_tax_rate text    NOT NULL,  -- sales tax %, depends on the category
  unit_price        text    NOT NULL,  -- PKR, the price on the day of the sale
  quantity          text    NOT NULL,
  PRIMARY KEY (org_id, row_no)
);

COMMENT ON TABLE staging.flat_sales IS
  'The original sales spreadsheet (not normalized): one row per order line, customer and product details repeated on every row, some cells hold several values. Kept only to compare with the normalized tables.';

INSERT INTO staging.flat_sales
  (org_id, row_no, order_no, order_date, customer_name, customer_email, customer_city,
   product, category, category_tax_rate, unit_price, quantity)
VALUES
${rows.join(",\n")};
`;

writeFileSync(join(import.meta.dirname, "..", "db", "migrations", "0001_flat_sales.sql"), sql);
console.log(`Wrote db/migrations/0001_flat_sales.sql: ${orders.length} orders, ${rows.length} rows`);
