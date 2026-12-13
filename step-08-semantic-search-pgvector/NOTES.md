# Step 08 notes: Search by meaning with pgvector

**Live MCP URL:** https://learn-mcp-step-08.naila-mcp.workers.dev/mcp (deployed 2026-12-04, tested in claude.ai and ChatGPT, see [VERIFICATION.md](VERIFICATION.md))

The step 07 multi-tenant sales server, now able to answer from a company's own policy documents and to find products by what they are for. Search by meaning lives in the same Neon tables, under the same row-level security. There is no separate vector database.

## What changed from step 07

- `db/migrations/0007_pgvector.sql`: `CREATE EXTENSION vector`; tables `policy_documents` and `policy_passages` (one rule per row, `embedding vector(1024)`); `products.description` and `products.description_embedding`. Both new tables have forced RLS (`USING` and `WITH CHECK` on `app.tenant_id`) and no TRUNCATE for the connector.
- `db/migrations/0008_vector_indexes.sql`: HNSW indexes with cosine distance.
- `src/embedding.ts`: model `@cf/baai/bge-m3`, 1,024 dimensions, a size check on every vector, `splitRules()` and a deterministic test embedder for CI.
- `src/policy.ts`: the three queries, each `WHERE org_id = $2 ORDER BY embedding <=> $1::vector`, similarity = 1 - distance.
- New tools in `src/search.ts`:
  - `search_sales_policy`: closest rules with document and line, or **abstains** below the threshold.
  - `find_products`: products by meaning, or abstains.
  - `add_policy_document` (admin only, 403 for members): one passage per numbered rule, replaces a document of the same name.
- `wrangler.jsonc`: `ai` binding, `SEARCH_THRESHOLD` and `PRODUCT_THRESHOLD`. Own auth D1 `learn-mcp-auth-08`, own KV `CACHE`, Neon branch `step-08` from `step-07`.
- `evals/retrieval.json` and `evals/baseline.json`: the retrieval question set (12 questions across two companies: 10 answerable, 2 that must abstain). CI fails if the numbers go below the baseline.

## Commands (PowerShell, in this folder)

```powershell
npm install
npm test                                  # 147 tests
npm run eval:retrieval                    # question set with the test embedder (what CI runs)
npm run db:migrate
npm run db:connector                      # two Hyperdrive ids for wrangler.jsonc
npm run deploy
npm run embed -- <email>                  # load policies and product descriptions (real bge-m3)
npm run eval:retrieval -- --real         # measured run, used to choose the thresholds
npm run db:explain -- --org <companyId>   # how Postgres runs the search
```

## Design notes

- **Cite or abstain.** Every passage comes back with its document and line. If the closest passage is below the threshold the tool says so and the model is told not to answer from general knowledge.
- **Tenant isolation.** The question is embedded outside any transaction, then the search runs inside `forTenant`, so the database itself keeps the search inside the signed-in company. No tool takes a company ID. Tests ask the same question as two companies and check each gets its own rule.
- **HNSW and several companies in one index.** HNSW is approximate and the index is shared by all companies, so the database may pick its nearest candidates first and drop other companies' rows afterwards (RLS and `WHERE org_id`). A small company can then get fewer than `limit` results. For this bootcamp's data sizes that is fine, and we accept it because correctness (never another company's row) is guaranteed by RLS, not by the index. A partial index per large company or raising `hnsw.ef_search` are the fixes if it shows up.
- **Test embedder.** CI cannot call Workers AI, so tests and the question set use a word-hashing embedder. It proves the plumbing, the isolation and the baseline; only `--real` measures real quality, and the thresholds were chosen from that run.

## Choosing the threshold

The thresholds were chosen from the real bge-m3 run, not guessed: answerable questions scored 0.677 or more, unanswerable ones 0.467 or less, so `SEARCH_THRESHOLD` 0.55 stays in the gap. `PRODUCT_THRESHOLD` is 0.5 (the HDMI cable scored 0.72 for a description that never says HDMI).

## Defence notes (step 08 video)

Questions to think about: why the threshold and what happens when it is too low or too high; why embed before the transaction; why the same question gives two companies two answers; what the HNSW index trades away.

## Reflection

- **What I learned:** Is step mein samajh aaya ke policy ka jawab sirf andazay se nahi dena chahiye; relevant document aur line ka hawala bhi hona chahiye. Maine discount aur annual leave jaise sawal poochh kar dekha, aur jahan policy mein jawab nahi tha wahan saaf inkaar bhi check kiya.
- **What was hard and how I got past it:** ChatGPT mein Enterprise ka test karte waqt Primary account use ho gaya tha. Company aur tier check kiya, phir sawal mein "Use the Enterprise connected account" saaf likh kar sahi account se dobara test kiya.
- **What I will learn next on my own:** Main semantic search khud parhna chahti hoon, taake samajh sakoon ke sawal ke lafz document se alag hon tab bhi relevant policy ka hissa kaise milta hai.

**Project defence video:** https://youtu.be/daj5hcxv-QQ
