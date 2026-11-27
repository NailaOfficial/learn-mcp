# Step 02 local verification log

Recorded by Claude in a cloud workspace on 2026-11-27T11:30Z. Local only (wrangler dev with local KV): NOT the deployed server.

## npm run typecheck
```
exit 0 (wrangler types && tsc: no errors)
```

## npm test
```
 Test Files  1 passed (1)
      Tests  11 passed (11)
```

## MCP Inspector CLI against http://localhost:8788/mcp

tools/list (names and annotations):
```
list_notes {'readOnlyHint': True, 'destructiveHint': False, 'idempotentHint': True, 'openWorldHint': False}
get_note {'readOnlyHint': True, 'destructiveHint': False, 'idempotentHint': True, 'openWorldHint': False}
create_note {'readOnlyHint': False, 'destructiveHint': False, 'idempotentHint': False, 'openWorldHint': False}
delete_note {'readOnlyHint': False, 'destructiveHint': True, 'idempotentHint': True, 'openWorldHint': False}
```

create_note:
```json
{
  "content": [
    {
      "type": "text",
      "text": "Saved note n_f15df764f41b: \"Karachi Foods: price list\" [call]."
    }
  ],
  "structuredContent": {
    "id": "n_f15df764f41b",
    "title": "Karachi Foods: price list",
    "body": "Called Ali, wants a price list on Friday",
    "category": "call",
    "createdAt": "2026-11-27T11:30:26.213Z"
  }
}
```

list_notes category=call:
```json
{
  "content": [
    {
      "type": "text",
      "text": "Found 1 note(s):\n- n_f15df764f41b [call] Karachi Foods: price list"
    }
  ],
  "structuredContent": {
    "notes": [
      {
        "id": "n_f15df764f41b",
        "title": "Karachi Foods: price list",
        "category": "call",
        "createdAt": "2026-11-27T11:30:26.213Z"
      }
    ],
    "nextCursor": null
  }
}
```

get_note id=n_f15df764f41b:
```json
{
  "content": [
    {
      "type": "text",
      "text": "Note n_f15df764f41b [call], created 2026-11-27T11:30:26.213Z\nTitle: Karachi Foods: price list\nNote text (quoted as written):\n\"\"\"\nCalled Ali, wants a price list on Friday\n\"\"\""
    }
  ],
  "structuredContent": {
    "id": "n_f15df764f41b",
    "title": "Karachi Foods: price list",
    "body": "Called Ali, wants a price list on Friday",
    "category": "call",
    "createdAt": "2026-11-27T11:30:26.213Z"
  }
}
```

delete_note id=n_f15df764f41b, then get_note again:
```json
{
  "content": [
    {
      "type": "text",
      "text": "Deleted note n_f15df764f41b."
    }
  ],
  "structuredContent": {
    "id": "n_f15df764f41b",
    "deleted": true
  }
}
{
  "content": [
    {
      "type": "text",
      "text": "No note with ID n_f15df764f41b. Call list_notes to see the IDs that exist."
    }
  ],
  "isError": true
}
```


## Deployed server (2026-11-27)

- Naila created the KV namespace in her account (`npx wrangler kv namespace create NOTES`, id `365b7d981e4f4e1f926112fe81fd6612`) and deployed with `npm run deploy` (wrangler 4.168.0).
- Wrangler reported the binding `env.NOTES (365b7d981e4f4e1f926112fe81fd6612) KV Namespace`, URL `https://learn-mcp-step-02.naila-mcp.workers.dev`, version ID `55fa8011-5900-4771-b85c-d35e9b2dc978`.
- claude.ai: custom connector "Stockroom Step 02" (No sign-in, detected). Claude listed read-only tools `get_note, list_notes` and write/delete tools `create_note, delete_note`. In one chat with only this connector on:
  1. "Save a note: called Ali at Karachi Foods, he wants a price list on Friday." → "Used Stockroom Step 02: Save a new account note" (create_note), category `call` chosen by the model (`claude.png`).
  2. "Show me only my call notes." → "Listed Stockroom Step 02 account notes" (list_notes) showing that one note (`claude-2.png`).
  3. "Delete the Karachi Foods note." → "Used Stockroom Step 02", reply says the note was deleted permanently (`claude-3.png`).
- Claude (assistant) then called the live tools through the same connector: `list_notes` returned "There are no notes yet. Use create_note to add one." (so the delete really removed it from KV), and `get_note` with `n_000000000000` returned the recoverable error "No note with ID n_000000000000. Call list_notes to see the IDs that exist."
- ChatGPT (Plus, web): custom MCP server "Stockroom Step 02" added at chatgpt.com/plugins with No authentication. In one chat started with "Try in chat":
  1. "@Stockroom Step 02 Save a note: called Ali at Karachi Foods, he wants a price list on Friday." → tool step "Recording Karachi Foods price list request", reply "Saved".
  2. "Show me only my call notes." → tool step "Used Stockroom Step 02", listing the one call note.
  3. "Delete the Karachi Foods note." → tool step "Deleting a specific account note", reply "Deleted the Karachi Foods note." (`chatgpt.png`, all three steps expanded)
- Afterwards Claude (assistant) called the live `list_notes`: "There are no notes yet", so ChatGPT's delete really removed the note from KV.
