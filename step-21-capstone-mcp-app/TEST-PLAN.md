# Manual test plan (Claude and ChatGPT)

Run each row in Claude and in ChatGPT against the deployed server. Write what you saw in NOTES.md and keep screenshots as `claude.png` and `chatgpt.png`. A blank result means not tried yet.

| # | Say this | Expect | Claude | ChatGPT |
| --- | --- | --- | --- | --- |
| 1 | What do we have in stock? | Stock widget, 20 products, low ones marked | | |
| 2 | Which products are running low? | Only low products | | |
| 3 | How many PAP-A4-80 do we have and what is on order? | 170 on hand, 500 on order (before PO-1001 is touched) | | |
| 4 | We sold 3 STP-STD-01 | A movement is recorded, before and after shown | | |
| 5 | Sell 9999 of CBL-ETH-5 | Refused: only N on hand | | |
| 6 | What should we reorder this week? | Reorder widget grouped by supplier | | |
| 7 | (press the order button in the reorder widget) | A DRAFT purchase order, not a submitted one | | |
| 8 | Open PO-1001 | PO widget with lines and total | | |
| 9 | Submit that draft | Status submitted; goods now count as on order | | |
| 10 | Cancel PO-1001 | The server asks you to type PO-1001; the wrong word cancels nothing | | |
| 11 | (as a member) submit an order above the approval limit | Refused with the limit named | | |
| 12 | Show me a stock health dashboard | Dashboard widget with the panels asked for | | |
| 13 | Run the weekly reorder review | The skill steps are followed in order | | |
| 14 | Sign in as a second company | None of the first company's products or orders appear | | |
