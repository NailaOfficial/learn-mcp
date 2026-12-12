/**
 * Sample data for a Stockroom Inventory company: a Karachi office-supplies distributor.
 * Small and fixed on purpose, so a test and a demo always see the same numbers.
 * No real names, e-mail addresses or prices of real businesses.
 *
 * Stock is not stored: each product has an opening count (an 'adjustment' movement) and some
 * sales in the last 30 days (negative 'sale' movements), so on hand = opening minus sold.
 */
export type DemoSupplier = { name: string; email: string; lead: number; note: string | null };
export type DemoProduct = {
  sku: string; name: string; unit: string; supplier: string; cost: number; reorderPoint: number; reorderQty: number; opening: number; sold: number;
};

export const SUPPLIERS: DemoSupplier[] = [
  { name: "Karachi Paper Mills", email: "orders@kpm.example", lead: 3, note: "Pays within 30 days. Minimum order 20,000 PKR." },
  { name: "Lahore Office Traders", email: "sales@lot.example", lead: 5, note: null },
  { name: "Shenzhen Cables Co", email: "export@szcables.example", lead: 21, note: "Ships by sea. Order three weeks ahead." },
  { name: "Faisalabad Plastics", email: "desk@fplastics.example", lead: 7, note: null },
  { name: "Sialkot Stationery Works", email: "hello@sialkotworks.example", lead: 4, note: "Prices change on the 1st of each month." },
];

// sku, name, unit, supplier, cost, reorder point, reorder qty, opening, sold in 30 days
const P = (sku: string, name: string, unit: string, supplier: string, cost: number, reorderPoint: number, reorderQty: number, opening: number, sold: number): DemoProduct =>
  ({ sku, name, unit, supplier, cost, reorderPoint, reorderQty, opening, sold });

export const PRODUCTS: DemoProduct[] = [
  P("PAP-A4-80", "A4 paper 80gsm", "ream", "Karachi Paper Mills", 780, 200, 500, 650, 480),
  P("PAP-A3-80", "A3 paper 80gsm", "ream", "Karachi Paper Mills", 1450, 40, 100, 120, 30),
  P("PAP-PH-46", "Photo paper 4x6", "pack", "Karachi Paper Mills", 520, 30, 60, 80, 20),
  P("PAP-NB-A5", "Notebook A5 ruled", "pcs", "Karachi Paper Mills", 140, 150, 400, 260, 150),
  P("PEN-BL-10", "Ball pen blue box of 10", "box", "Sialkot Stationery Works", 210, 60, 150, 140, 95),
  P("PEN-BK-10", "Ball pen black box of 10", "box", "Sialkot Stationery Works", 210, 60, 150, 90, 70),
  P("MRK-WB-04", "Whiteboard markers set of 4", "set", "Sialkot Stationery Works", 330, 40, 100, 75, 38),
  P("HLT-YL-06", "Highlighters set of 6", "set", "Sialkot Stationery Works", 290, 30, 80, 55, 12),
  P("STP-STD-01", "Stapler standard", "pcs", "Lahore Office Traders", 460, 20, 50, 48, 9),
  P("STP-PIN-5K", "Staple pins box of 5000", "box", "Lahore Office Traders", 95, 80, 200, 150, 140),
  P("FLD-A4-10", "File folder A4 pack of 10", "pack", "Lahore Office Traders", 380, 25, 60, 30, 28),
  P("CLP-BDR-50", "Binder clips 32mm box of 50", "box", "Lahore Office Traders", 175, 35, 80, 100, 41),
  P("CBL-USBC-1", "USB-C cable 1m", "pcs", "Shenzhen Cables Co", 310, 60, 200, 110, 70),
  P("CBL-HDMI-2", "HDMI cable 2m", "pcs", "Shenzhen Cables Co", 540, 25, 80, 60, 21),
  P("CBL-ETH-5", "Ethernet cable cat6 5m", "pcs", "Shenzhen Cables Co", 260, 30, 100, 35, 33),
  P("CHG-65W", "USB-C charger 65W", "pcs", "Shenzhen Cables Co", 1850, 15, 40, 45, 22),
  P("BAG-PLY-S", "Poly bag small pack of 100", "pack", "Faisalabad Plastics", 120, 100, 300, 420, 260),
  P("BAG-PLY-L", "Poly bag large pack of 100", "pack", "Faisalabad Plastics", 190, 80, 250, 300, 100),
  P("TPE-CLR-48", "Clear tape 48mm roll", "roll", "Faisalabad Plastics", 85, 120, 400, 190, 150),
  P("BIN-DSK-OR", "Desk organizer", "pcs", "Faisalabad Plastics", 640, 10, 30, 28, 6),
];
