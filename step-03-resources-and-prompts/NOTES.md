# Step 03 notes: Resources and Prompts

**Live `/mcp` URL:** https://learn-mcp-step-03.naila-mcp.workers.dev/mcp

> Status (2026-11-27): deployed and live (version 7a4b675f), protocol checked with the MCP Inspector. Verified: tested in claude.ai (tools and the prompt work; template resources not shown by the host) and ChatGPT (tools work; prompts and resources not shown by the host); resources proven on the live server with the MCP Inspector. Tag `step-03-done` pushed by me.

## What changed from step 02

The four notes tools stay exactly as they were. Two new things use the same notes in KV (the step 02 `NOTES` namespace is reused, so the same notes appear everywhere):

| Feature | Kind | What it does |
| --- | --- | --- |
| `note://{id}` | Resource template | Each note is a resource. `resources/list` shows one entry per note (title, category, time), 50 per page with a `nextCursor` to the next page, `resources/read` returns the note's title, category, time and full text as `text/plain`. |
| `summarize_notes` | Prompt | Optional `tag` argument (`call`, `meeting`, `follow_up`, `other`). Builds one user message asking for a manager-ready summary of the last 7 days, telling the model to use `list_notes`, `get_note` and any attached `note://` resources, to treat note text as data, and not to change any notes. |
| Completions | Helper | `completion/complete` suggests note IDs for `note://{id}` and the four categories for the prompt's `tag`. |
| List-changed notifications | Helper | `create_note` and `delete_note` publish `notifications/resources/list_changed`; `delete_note` also publishes `notifications/resources/updated` for that note's URI. |

Files: `src/resources.ts` (the template), `src/prompts.ts` (the prompt), `src/handler.ts` (builds the `/mcp` handler and wires the notifications), `src/server.ts` (tools, now calling the notifier after writes).

## The three MCP primitives, and who controls each

| Primitive | Who decides to use it | In this server |
| --- | --- | --- |
| **Tool** | The **model**, on its own, while answering | `list_notes`, `get_note`, `create_note`, `delete_note` |
| **Resource** | The **app or the person**: they pick it (for example from an attach menu) and its text is added to the chat on purpose | `note://{id}` |
| **Prompt** | The **person**: they choose it (often from a slash or `+` menu) to start a task | `summarize_notes` |

So the same note can reach the model three ways: the model fetches it (`get_note`), the rep attaches it (`note://…`), or the manager starts a summary (`summarize_notes`).

## Why prompts are rarely used today, and how a skill (step 10) differs

Prompts are still in the 2026-07-28 spec and not deprecated, but few servers ship them and few clients show them well. A prompt is only a message template: it does no work, it must be picked by hand each time, and each client shows (or hides) prompts in its own way. ChatGPT, for example, does not offer MCP prompts in its menus.

A **skill served over MCP** (step 10) is a folder of instructions published as a `skill://` resource:

- **Who picks it:** the model, from the skill's short description, when the task needs it. The person does not have to remember a slash command.
- **When it loads:** only its name and description sit in context at first; the full instructions load when the model decides to use it, so many skills cost little context.
- **Why it works better across clients:** it is ordinary resource reading, which clients already support, instead of a special prompt menu, and it can carry longer, structured know-how (steps, examples, checks) rather than one message.

So this step keeps one small prompt to learn the primitive, and reusable procedures move to skills in step 10.

## List-changed notifications: who actually receives them

In the 2026-07-28 spec there are no sessions. A client that wants notifications opens a long-lived `subscriptions/listen` request (a server-sent-events stream) and says which ones it wants (for example `resourcesListChanged: true`). The handler made by `createMcpHandler` keeps those open streams in an in-memory event bus, and `handler.notify.resourcesChanged()` publishes to them.

That bus lives inside **one copy (isolate) of the Worker**. Cloudflare can run many copies, and each request may land on any of them. So a note created on copy A only reaches listen streams that happen to be open on copy A; a client listening on copy B hears nothing. That is acceptable for this step because:

- no client depends on these notifications yet (claude.ai and ChatGPT re-read lists when they need them), and `resources/list` is cheap to call again;
- the notification is only a hint ("the list changed, read it again"); the data itself is always read fresh from KV, so nobody sees wrong data, only a later refresh.

A shared bus fixes it: for example a Durable Object that owns the listen streams (Durable Objects arrive in step 11).

Checked locally: with `wrangler dev`, a `subscriptions/listen` stream opened by one `curl` received `notifications/resources/list_changed` when a second, separate `curl` called `create_note` (see `VERIFICATION.md`). The automated tests drive the handler from inside the test instead, because the Workers test pool does not let a test read a stream that belongs to a different request.

## Tool, resource or prompt? Review of every feature

| Feature | Kind now | Right kind? | Why |
| --- | --- | --- | --- |
| `list_notes` | Tool | Yes, stays a tool | It takes parameters the model chooses (category, limit, cursor) and the model needs it to find IDs. `resources/list` also lists notes, but only for a person browsing. |
| `get_note` | Tool | Yes, and also a resource | The model must be able to read a note by itself (for example inside the summary). The `note://` resource is the same data for when the person wants to attach it on purpose. Keeping both is deliberate. |
| `create_note` | Tool | Yes | It has a side effect (writes to KV). Resources and prompts must never change data. |
| `delete_note` | Tool | Yes | Destructive, so it is a tool with `destructiveHint: true`, and the host can ask before running it. |
| `note://{id}` | Resource template | Yes | Read-only reference data with a stable address that a rep attaches to a chat: Stockroom's exact ask. |
| `summarize_notes` | Prompt | Fine for now; better as a skill later | A task a manager repeats and picks by hand. In step 10, a "weekly notes review" skill would let the model run it without the manager remembering the prompt, and would work in ChatGPT too. |

Suggestions: nothing needs to move in this step. Later: (1) turn the weekly summary into a skill in step 10; (2) once notes belong to a user (step 4), make the resource list per user and mark caller-dependent results `cacheScope: "private"` (the SDK default is already `private`).

## Known limits

- `resources/list` paging: in the installed SDK (`@modelcontextprotocol/server` 2.4.0), `McpServer` builds `resources/list` from each template's `list` callback but ignores the request's `cursor` and drops any `nextCursor`, so it can only return one page. A first version capped the list at 100 notes, which would break "each note is a resource" once there are more notes. So `src/resources.ts` now replaces the `resources/list` handler on the low-level server (`server.server.setRequestHandler`, which overwrites in 2.4.0) with a paginated one: 50 notes per page plus `nextCursor`, as the MCP spec's pagination allows. A test creates 60 extra notes, follows `nextCursor` to the end and checks the set equals what `list_notes` sees, with no repeats. If a later SDK version honours cursors in template list callbacks, this override can go.
- The prompt's "last 7 days" filter is done by the model from each note's `createdAt`, because `list_notes` has no date filter. Good enough for a demo; from step 5 the business data lives in Postgres, where a date filter is one line of SQL.
- No sign-in yet: anyone with the URL can read the notes and their resources (same as step 02). Step 4 adds sign-in.

## How to run

```bash
cd step-03-resources-and-prompts
npm install
npm run typecheck
npm test            # 27 tests in the Workers runtime, with a local KV
npm run dev         # http://localhost:8787/mcp
```

## How to deploy

Step 03 has its own KV namespace, `learn-mcp-step-03-notes`, already in `wrangler.jsonc` (created on 5 Dec; see the change note at the end):

```powershell
cd C:\Users\nc\learn-mcp\step-03-resources-and-prompts
npm install
npm run deploy
```

## How to test resources and the prompt

**MCP Inspector** (works even when a client hides resources or prompts):

```bash
npx @modelcontextprotocol/inspector
```

Choose transport "Streamable HTTP", URL `https://learn-mcp-step-03.naila-mcp.workers.dev/mcp`, Connect. Then: **Resources** tab, List Resources, click a `note://…` entry to read it; **Prompts** tab, List Prompts, pick `summarize_notes`, type `call` for `tag`, Get Prompt.

**claude.ai (tested 2026-11-27):** add the custom connector with the step 03 URL and turn the older Stockroom connectors off. What Claude shows today:

- **Prompts: yes.** `+` > Plugins > Stockroom Step 03 `>` lists "Summarize this week's notes". Picking it asks for the optional Tag, then attaches the generated message to the chat; Claude then runs `list_notes` (with the category) and `get_note` as the message says (`claude-3.png`, `claude-2.png`).
- **Resources: not shown.** The same submenu never lists the `note://` resources, even in a new chat after a note exists (`claude-4.png`). The server does publish them: the live MCP Inspector check lists and reads `note://n_74430d0fd6ee` (`inspector-resources.png`). So a rep can't attach a note from Claude's menu yet; the model still reaches the same data through `get_note`.

**ChatGPT (tested 2026-11-27):** chatgpt.com/plugins > Add > Add custom MCP server, Authentication "No authentication", then "Try in chat". What ChatGPT shows today:

- **Tools: yes.** `create_note` and `list_notes`/`get_note` work when the message mentions @Stockroom Step 03 (`chatgpt-2.png`, `chatgpt.png`).
- **Prompts: not shown.** `/` lists only ChatGPT's own commands (`chatgpt-4.png`).
- **Resources: not shown.** The `+` menu offers Stockroom Step 03 only as a plugin to mention, with no notes to attach (`chatgpt-3.png`).
- So in ChatGPT the manager's weekly summary is asked in plain words and the model uses the tools. This is the cross-client gap that skills over MCP (step 10) are meant to close; the Inspector screenshots prove the server side.

## Change on 5 Dec 2026 (own KV namespace)

This step first reused the step 02 `NOTES` namespace. The bootcamp's rule is that every step owns its resources, so on 5 Dec I created `learn-mcp-step-03-notes` and pointed this step at it. The code is unchanged. The old namespace and its notes are kept for steps 02 and 03's earlier evidence. The new namespace starts empty. Pushed as tag `step-03-done-v2`; `step-03-done` is not moved (SUBMITTING.md: tags are final).

## Reflection

- **What I learned:** Is step mein tool, resource aur prompt ka farq samajh aaya. Note ko resource ke taur par parh sakte hain aur tayyar prompt se notes ka summary banwa sakte hain.
- **What was hard and how I got past it:** Resources Claude ke menu mein nazar nahi aa rahe the aur ChatGPT mein bhi prompts aur resources nahi dikhe. Claude ki rehnumai mein MCP Inspector se check kiya, taake sirf menu mein na dikhne ko server ki kharabi na samjhein.
- **What I will learn next on my own:** Main MCP resources aur prompts ki documentation khud parhna chahti hoon, taake samajh sakoon ke clients unhein kaise dikhate aur use karte hain.
