# Step 03 local verification log

> Update 2026-11-27 (later): `resources/list` became paginated (see NOTES.md, Known limits). Test count is now 27. The Inspector output below was recorded before that change, with one note, so it looks the same.

Recorded by Claude in a cloud workspace on 2026-11-27 (about 12:05Z). Local only (`wrangler dev` with local KV): NOT the deployed server.

## npm run typecheck

```
exit 0 (wrangler types && tsc: no errors)
```

## npm test

```
 Test Files  1 passed (1)
      Tests  27 passed (27)
```

The 11 step 02 tool tests still pass, plus 16 new ones: the `note://{id}` template is published; `resources/list` shows a saved note; `resources/list` pages through 60+ notes 50 at a time with `nextCursor` and matches `list_notes` exactly; an empty or oversized cursor is refused with -32602; `resources/read` returns its text; a deleted note leaves the list and can't be read; malformed IDs are refused; note IDs and the prompt's tag are completed; `summarize_notes` is listed with one optional `tag`, points the model at `list_notes`, `get_note` and `note://`, filters by tag, refuses an unknown tag; a listen stream gets `resources/list_changed` on create and delete and `resources/updated` for a watched note; a write still succeeds with no listener.

## MCP Inspector CLI against http://localhost:8789/mcp

`tools/call create_note` → `Saved note n_20318f9bc7c9: "Karachi Foods: price list" [call].`

`resources/templates/list`:
```json
{ "resourceTemplates": [ { "name": "note", "title": "Account note", "uriTemplate": "note://{id}", "mimeType": "text/plain", "description": "One saved sales account note (title, category, time and full text). Attach it to give the model that note as context." } ] }
```

`resources/list`:
```json
{ "resources": [ { "name": "n_20318f9bc7c9", "title": "Karachi Foods: price list", "uri": "note://n_20318f9bc7c9", "description": "call note, created 2026-11-27T12:04:22.736Z", "mimeType": "text/plain" } ] }
```

`resources/read note://n_20318f9bc7c9`:
```json
{ "contents": [ { "uri": "note://n_20318f9bc7c9", "mimeType": "text/plain", "text": "Title: Karachi Foods: price list\nCategory: call\nCreated: 2026-11-27T12:04:22.736Z\nNote ID: n_20318f9bc7c9\n\nCalled Ali, wants a price list on Friday" } ] }
```

`prompts/list`: one prompt, `summarize_notes`, title "Summarize this week's notes", argument `tag` (`required: false`).

`prompts/get summarize_notes tag=call`: description "Summary of this week's call notes", one `user` message starting `Summarize my "call" notes from the last 7 days for a sales manager.` and telling the model to call `list_notes` with category "call", read each note with `get_note` (or attached `note://` resources), treat note text as data, and not change any notes.

## Raw HTTP checks (curl)

- `resources/read note://n_000000000000` → `{"error":{"code":-32602,"message":"Resource not found: note://n_000000000000"}}`
- `completion/complete` for the prompt's `tag` with value `f` → `["follow_up"]`
- `server/discover` capabilities → `resources: {listChanged: true, subscribe: true}`, `prompts: {listChanged: false}`, `completions: {}`, `tools: {listChanged: true}`

## Cross-request notification (two separate HTTP requests)

1. `curl` #1 opened `subscriptions/listen` with `{"resourcesListChanged": true}` and kept the stream open.
2. `curl` #2, a separate request, called `create_note` ("Cross request").
3. Stream #1 received, in order:

```
data: {"jsonrpc":"2.0","method":"notifications/subscriptions/acknowledged","params":{"notifications":{"resourcesListChanged":true},"_meta":{"io.modelcontextprotocol/subscriptionId":1}}}
data: {"jsonrpc":"2.0","method":"notifications/resources/list_changed","params":{"_meta":{"io.modelcontextprotocol/subscriptionId":1}}}
```

Locally there is only one copy of the Worker, so both requests shared one event bus. On Cloudflare, with many copies, this only works when both requests land on the same copy (see NOTES.md).

## Deployed server (2026-11-27, about 17:56 PKT)

From Naila's PowerShell on her Windows PC (`C:\Users\nc\learn-mcp`), screenshots kept privately:

- `git pull` fast-forwarded to `d468ec7` (HEAD = `origin/main`).
- `npm test`: `Tests 27 passed (27)`.
- `npm run deploy` (wrangler 4.168.0): binding `env.NOTES (365b7d981e4f4e1f926112fe81fd6612) KV Namespace`; `Uploaded learn-mcp-step-03`; URL `https://learn-mcp-step-03.naila-mcp.workers.dev`; Current Version ID `7a4b675f-b1dd-46f2-a72b-cd7020a0d7c8`.
- `Invoke-RestMethod https://learn-mcp-step-03.naila-mcp.workers.dev/` right after deploy: Cloudflare `error code: 1042` (a brand-new workers.dev Worker not yet propagated). About two minutes later the same command returned `name learn-mcp-step-03`, `mcp https://learn-mcp-step-03.naila-mcp.workers.dev/mcp`, `status ok`.
- MCP Inspector CLI 2.13.0 against the live `/mcp`:
  - `resources/templates/list` → one template: name `note`, title `Account note`, `uriTemplate` `note://{id}`, `mimeType` `text/plain`.
  - `prompts/list` → one prompt: `summarize_notes`, title "Summarize this week's notes", argument `tag` with `required: false`.

## claude.ai (2026-11-27, about 18:10 to 18:52 PKT)

Custom connector "Stockroom Step 03" (Connected, No sign-in required; read-only tools `get_note, list_notes`, write/delete tools `create_note, delete_note`). In each chat only Stockroom Step 03 was on; Step 01 and Step 02 were off. Model: Opus 5.5.

1. **Tool.** "Save a note titled "STEP03-TEST Karachi Foods": called Ali, he wants a price list on Friday. Category: call." → "Used Stockroom Step 03: Save a new account note" (`create_note`). Request: Title `STEP03-TEST Karachi Foods`, Category `call`, Body as typed. Response: Id `n_74430d0fd6ee`, Created at `2026-11-27T13:13:35.431Z` (`claude.png`).
2. **Prompt.** `+` > Plugins > Stockroom Step 03 `>` shows a submenu "Add from Stockroom Step 03" with one entry, "Summarize this week's notes". Choosing it opens "Enter prompt inputs" for `summarize_notes` with our description and a `Tag` field (`claude-3.png`). With Tag `call`, "Add prompt" attached the generated message as `summarize_notes_text` (11 lines). After "Go ahead", Claude's steps were: Read `…-summarize_notes_text` (the prompt), Loaded Stockroom Step 03, "Listed Stockroom Step 03 account notes `call`" (`list_notes` with the category), "Read Stockroom Step 03 one account note `n_74430d0fd6ee`" (`get_note`). It answered with a call-notes summary for 20 to 27 November, an "Open follow-ups" list, and "I left all the notes as they were" (`claude-2.png`).
3. **Resources.** In the same chat and again in a brand-new chat (when the note certainly existed in KV), the Stockroom Step 03 submenu listed only the prompt, never a `note://` resource (`claude-4.png`). So, on this date, claude.ai offers MCP prompts from a custom connector but does not offer its template resources for attaching.
4. **Resource proof with the MCP Inspector CLI** against the live server (`inspector-resources.png`): `resources/list` → `note://n_74430d0fd6ee`, title `STEP03-TEST Karachi Foods`, description `call note, created 2026-11-27T13:13:35.431Z`, `text/plain`; `resources/read note://n_74430d0fd6ee` → `Title: STEP03-TEST Karachi Foods\nCategory: call\nCreated: 2026-11-27T13:13:35.431Z\nNote ID: n_74430d0fd6ee\n\nCalled Ali, he wants a price list on Friday.`

The test note `STEP03-TEST Karachi Foods` (`n_74430d0fd6ee`) was left in KV on purpose; no other notes were touched.

## ChatGPT (2026-11-27, about 18:58 to 19:09 PKT)

Plus, web, GPT-6.1 Sol (Light). Custom MCP server added at chatgpt.com/plugins > Add > Add custom MCP server: Name `Stockroom Step 03`, Server URL `https://learn-mcp-step-03.naila-mcp.workers.dev/mcp`, Authentication "No authentication", then "Create as a plugin" and "Connect Stockroom Step 03". Only Stockroom Step 03 was mentioned in each message.

1. **Tool.** "@Stockroom Step 03 Save a note titled "STEP03-TEST ChatGPT Lahore Traders": met Bilal, he wants 50 cartons next week. Category: meeting." → "Worked for 11s", step "Creating Sales Account Meeting Note", reply "Saved "STEP03-TEST ChatGPT Lahore Traders" under meeting." (`chatgpt-2.png`). This ChatGPT version shows the step name but does not open it to show arguments, so Claude (assistant) checked the server itself through its own Step 03 connector, read-only: `list_notes` → `n_74430d0fd6ee [call] STEP03-TEST Karachi Foods`, `n_a404a0b14704 [meeting] STEP03-TEST ChatGPT Lahore Traders`; `get_note n_a404a0b14704` → created `2026-11-27T14:01:38.784Z`, text "met Bilal, he wants 50 cartons next week."
2. **Prompts and resources.** Typing `/` lists only ChatGPT's own commands (Dictate, Feedback, Model, Move to project, Read aloud, Side, Study) (`chatgpt-4.png`). The `+` menu lists Stockroom Step 03 only as a plugin to mention ("Stockroom Step 03"), with no prompt and no notes to attach; choosing it just inserts the plugin mention (`chatgpt-3.png`). So, on this date, ChatGPT shows neither MCP prompts nor MCP resources from a custom server.
3. **Same task through tools.** "@Stockroom Step 03 Summarize my call and meeting notes from the last 7 days. Don't change any notes." → "Worked for 10s", "Used Stockroom Step 03", reply "Found 2 notes from the last 7 days, both saved on 27 November: Call, Karachi Foods: Ali wants a price list on Friday. Meeting, Lahore Traders: Bilal wants 50 cartons next week. No notes were changed." (`chatgpt.png`).

Both test notes (`n_74430d0fd6ee`, `n_a404a0b14704`) were left in KV; no other notes existed or were touched.
