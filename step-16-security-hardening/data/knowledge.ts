/**
 * The demo company knowledge: sales policies (one numbered rule per line) and
 * product descriptions. Two policy sets, so two companies get different rules:
 *   "standard"  the shared-tier company's rules (discount without approval up to 10%)
 *   "strict"    the dedicated-tier company's rules (up to 5%)
 * npm run embed loads one set into a company; evals/retrieval.json asks
 * questions against both. Plain data, so it is easy to read and to edit.
 */
export type PolicySet = Record<string, string>;

export const POLICY_SETS: Record<"standard" | "strict", PolicySet> = {
  standard: {
    "Discount policy": `
1. Sales staff may give a discount of up to 10% on any order without asking anyone.
2. A discount above 10% and up to 20% needs written approval from the sales manager before the quote is sent.
3. No order may ever get a discount above 20%.
4. A new customer gets a welcome discount of 5% on the first order only.
5. Items marked as clearance are already reduced, so no further discount applies to them.
`,
    "Returns policy": `
1. Unopened items can be returned within 14 days of delivery for a full refund.
2. Opened items can be returned within 7 days only if they are faulty, and they are refunded as store credit, not cash.
3. Refunds go back to the original payment method within 10 working days.
4. Cold-chain and perishable items cannot be returned once they are delivered.
5. The customer pays the freight on a return, unless the item arrived damaged or was sent by mistake.
`,
    "Credit terms": `
1. A new customer pays cash on delivery for their first three orders.
2. An approved customer gets 30 days of credit from the invoice date.
3. The credit limit for a customer is 500,000 PKR unless the finance manager raises it in writing.
4. An invoice not paid within 30 days is charged a late fee of 2% per month.
5. New orders are put on hold when any invoice is more than 45 days overdue.
`,
  },
  strict: {
    "Discount policy": `
1. Sales staff may give a discount of up to 5% on any order without asking anyone.
2. A discount above 5% and up to 10% needs written approval from the regional manager before the quote is sent.
3. No order may ever get a discount above 10%.
4. A new customer gets a welcome discount of 3% on the first order only.
5. Items marked as clearance are already reduced, so no further discount applies to them.
`,
    "Returns policy": `
1. Unopened items can be returned within 30 days of delivery for a full refund.
2. Opened items cannot be refunded; a faulty opened item can be exchanged within 14 days.
3. Refunds go back to the original payment method within 7 working days.
4. Cold-chain and perishable items cannot be returned once they are delivered.
5. We pay the freight on a return when the mistake was ours, otherwise the customer pays.
`,
    "Credit terms": `
1. A new customer pays cash on delivery for their first five orders.
2. An approved customer gets 45 days of credit from the invoice date.
3. The credit limit for a customer is 1,000,000 PKR unless the finance director raises it in writing.
4. An invoice not paid within 45 days is charged a late fee of 1.5% per month.
5. New orders are put on hold when any invoice is more than 60 days overdue.
`,
  },
};

/** Descriptions for the demo catalog's 13 products, keyed by the product's exact name. */
export const PRODUCT_DESCRIPTIONS: Record<string, string> = {
  "A4 copy paper (ream)": "A ream of 500 sheets of white A4 paper for printers and photocopiers.",
  "Ballpoint pens (box of 50)": "A box of 50 blue ballpoint pens for writing in the office.",
  "Stapler, heavy duty": "A heavy duty desk stapler that fastens thick stacks of pages together.",
  "Sticky notes (pack of 12)": "Twelve pads of colourful sticky notes for reminders and quick messages.",
  "USB-C cable 1m": "A one metre USB-C cable for charging phones and laptops and transferring data.",
  "HDMI cable 1.5m": "A 1.5 metre HDMI cable that connects a laptop or computer to a TV, monitor or projector.",
  "Power strip, 6 sockets": "A power strip with six sockets and surge protection for desks and workshops.",
  "Wireless mouse": "A wireless computer mouse with a USB receiver for laptops and desktops.",
  "Cardboard box, medium (25)": "Twenty-five medium cardboard boxes for packing and shipping orders.",
  "Packing tape (6 rolls)": "Six rolls of strong packing tape for sealing cartons and parcels.",
  "Hand sanitizer 500ml": "A 500ml bottle of hand sanitizer gel that kills germs when soap and water are not at hand.",
  "Floor cleaner 5L": "A 5 litre floor cleaner for mopping and keeping office and shop floors spotless.",
  "Microfiber cloths (pack of 10)": "Ten microfiber cloths for dusting, wiping desks and cleaning screens without scratches.",
};
