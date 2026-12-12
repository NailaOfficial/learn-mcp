# Cross-client test plan (Claude, Claude Desktop, ChatGPT)

Run each row in the three clients with the **step 18 production** connector. Tick the box when the tool did what it should. For admin rows use an admin account; for the rows marked *member*, check that a member gets a clear 403. Widget rows: the widget must show, not just text. Screenshots: one for Claude, one for ChatGPT, one refused request.

Clients: **C** = claude.ai, **D** = Claude Desktop, **G** = ChatGPT.

| Tool | Widget | Try saying | C | D | G |
| --- | --- | --- | --- | --- | --- |
| `add_policy_document` | none | Replace the policy document called Discount policy with: 1. No discounts. *(admin; as a member: 403)* | [ ] | [ ] | [ ] |
| `add_to_draft` | none | Start a draft order for Quetta Corner | [ ] | [ ] | [ ] |
| `answer_business_question` | none | Which products have never sold? | [ ] | [ ] | [ ] |
| `approve_report` | none | Approve report run 5b1c9e2a-1111-4222-8333-944455556666 *(admin; as a member: 403)* | [ ] | [ ] | [ ] |
| `bulk_import_orders` | none | Import these orders from a CSV I pasted *(admin; as a member: 403)* | [ ] | [ ] | [ ] |
| `clear_draft` | none | Throw away my draft | [ ] | [ ] | [ ] |
| `compare_designs` | none | Compare the two order form designs for me. | [ ] | [ ] | [ ] |
| `create_order` | none | Record an order: Quetta Corner, 3 wireless mice. Just do it. | [ ] | [ ] | [ ] |
| `describe_schema` | none | Explain how the sales database is designed | [ ] | [ ] | [ ] |
| `find_products` | none | Find me something to connect my laptop to a TV | [ ] | [ ] | [ ] |
| `generate_sales_report` | task-status.html | Generate a sales report for the last 18 months *(admin; as a member: 403)* | [ ] | [ ] | [ ] |
| `get_company_playbook` | none | What is in our company playbook? | [ ] | [ ] | [ ] |
| `get_company_settings` | none | What are our company settings? *(admin; as a member: 403)* | [ ] | [ ] | [ ] |
| `get_import_status` | none | How is my import going? *(admin; as a member: 403)* | [ ] | [ ] | [ ] |
| `get_order` | none | Pull up order SO-1204 | [ ] | [ ] | [ ] |
| `get_report_status` | task-status.html | How is my report coming along? | [ ] | [ ] | [ ] |
| `get_sales_summary` | sales-chart.html | Chart our revenue by month | [ ] | [ ] | [ ] |
| `invite_member` | none | Invite sara@example.com as a member *(admin; as a member: 403)* | [ ] | [ ] | [ ] |
| `list_company_members` | none | Who is in my company? *(admin; as a member: 403)* | [ ] | [ ] | [ ] |
| `list_my_companies` | none | Which companies am I in? | [ ] | [ ] | [ ] |
| `list_orders` | orders.html | What orders did Mehran Stationers place? | [ ] | [ ] | [ ] |
| `list_recent_events` | none | What happened lately in the company? Anything new? | [ ] | [ ] | [ ] |
| `open_order_form` | order-form.html | I want to create an order for Quetta Corner | [ ] | [ ] | [ ] |
| `read_audit_log` | none | Who removed members this week? Show the audit log *(admin; as a member: 403)* | [ ] | [ ] | [ ] |
| `remove_member` | none | Remove sara@example.com from the company *(admin; as a member: 403)* | [ ] | [ ] | [ ] |
| `search_sales_policy` | none | What is our return policy? | [ ] | [ ] | [ ] |
| `start_sales_report` | none | Start a sales report for 2026 *(admin; as a member: 403)* | [ ] | [ ] | [ ] |
| `submit_draft` | none | Submit my draft, it looks right | [ ] | [ ] | [ ] |
| `update_company_playbook` | none | Update our company playbook to say: always confirm credit terms. *(admin; as a member: 403)* | [ ] | [ ] | [ ] |
| `update_company_settings` | none | Set our currency to USD *(admin; as a member: 403)* | [ ] | [ ] | [ ] |
| `view_draft` | none | What is in my draft order? | [ ] | [ ] | [ ] |

## Flows that cross several tools

- [ ] Draft order: add_to_draft, view_draft, submit_draft, then list_orders shows it (C, D, G).
- [ ] Confirmation: remove a member, replace a policy document, clear a draft: each asks you to type a word; a wrong word does nothing (C, D, G). Note which client showed a form and which used the two-call fallback.
- [ ] Report: start a report, watch get_report_status, approve it as admin, see it published.
- [ ] Events: create an order, ask "what is new?" (list_recent_events).
- [ ] Two companies: a second account sees none of the first company's orders, documents or audit log.
- [ ] Removed member: remove a member, and their next call fails.

## After the run

Write in NOTES.md which client behaved differently and why you think so (for example, widgets or elicitation support), and which rows you could not complete.
