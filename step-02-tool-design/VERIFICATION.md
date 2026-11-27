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
