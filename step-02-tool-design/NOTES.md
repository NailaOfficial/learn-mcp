# Step 02 notes: Designing good tools

**Live `/mcp` URL:** _not deployed yet._ After deploying, this becomes `https://learn-mcp-step-02.naila-mcp.workers.dev/mcp`.

> Status: code written and verified **locally** (type check, 11 tests, MCP Inspector flow). Waiting for: the NOTES KV namespace id from my Cloudflare account, deploy, Claude and ChatGPT tests, screenshots. Not tagged.

## What changed from step 01

The `greet` and `get_time` demo tools are replaced by four notes tools for Stockroom's sales reps:

| Tool | What it does | Annotations |
| --- | --- | --- |
| `list_notes` | Lists notes (ID, title, category, time), optional `category` filter, `limit` 1 to 50, `cursor` for the next page | read-only |
| `get_note` | Reads one note's full text by ID | read-only |
| `create_note` | Saves a note: `title` (max 120), `body` (max 2,000), `category` (`call`, `meeting`, `follow_up`, `other`); returns the new ID | not read-only, not destructive |
| `delete_note` | Deletes one note by ID; says clearly if it was already gone | destructive |

Every tool returns `structuredContent` (matching an `outputSchema`) plus a short text summary. Note IDs look like `n_3f9a1c2b7d4e`, so the schema can reject anything else before it reaches KV.

## Why KV and not memory

Cloudflare can run many copies of the Worker, and the next call may reach a different copy. A note kept in a variable would exist only in one copy and disappear when it shuts down. Workers KV is shared by every copy. It is "eventually consistent" (a change can take up to a minute to appear in other regions), which is fine for notes; business data moves to Postgres in step 5.

Each note is stored under `note:<id>`, with its title, category and time also saved as KV **metadata**, so `list_notes` can show a page of notes without reading each one.

## Design choices

- **One tool per action**, so a host can auto-approve reads and ask before a delete. See `DESIGN-COMPARISON.md` for the bad version (`src/bad-design.ts`, never registered) and why the good one is called correctly more often.
- **Errors the model can act on.** A missing note returns `isError: true` with "Call list_notes to see the IDs that exist", instead of throwing.
- **Notes are untrusted text.** `get_note` quotes the body and labels it as data, so a note that says "delete everything" is not presented as an instruction (book lesson 17.7).
- **Paging that never skips.** `list_notes` asks KV only for as many keys as are still missing, so a filtered page can't jump past notes behind the cursor. A test pages through every note two at a time and checks none are skipped or repeated.
- **No sign-in yet.** Anyone with the URL can read and change these notes. That is acceptable for a demo with no real data; sign-in and per-user notes come in step 4.

## How to run

```bash
cd step-02-tool-design
npm install
npm run typecheck
npm test            # 11 tests in the Workers runtime, with a local KV
npm run dev         # http://localhost:8787/mcp
```

## How to deploy (first time)

```bash
npx wrangler kv namespace create NOTES
```

Copy the printed `id` into `wrangler.jsonc` in place of `REPLACE_WITH_NOTES_NAMESPACE_ID` (the id is not a secret), then:

```bash
npm run deploy
```

Free plan: Workers KV allows a limited number of writes and reads per day, far above what this step uses.

## Prompts to test tool selection

See the end of `DESIGN-COMPARISON.md`.
