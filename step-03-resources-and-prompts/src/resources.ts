import { env } from "cloudflare:workers";
import { McpServer, ProtocolError, ProtocolErrorCode, ResourceNotFoundError, ResourceTemplate } from "@modelcontextprotocol/server";
import { NOTE_ID, listNotes, readNote, type Note } from "./notes";

/**
 * Notes as RESOURCES: read-only data at a fixed address, note://<id>.
 *
 * The difference from get_note is who decides. The model calls tools on its
 * own; a resource is picked by the person (or the app), for example from
 * Claude's "+" / attach menu, and its text is added to the chat on purpose.
 */

export const NOTE_URI_TEMPLATE = "note://{id}";

export function noteUri(id: string): string {
  return `note://${id}`;
}

// resources/list is paginated: each page holds up to this many notes, and a
// nextCursor leads to the next page, so every note is listed.
export const RESOURCE_PAGE_SIZE = 50;

/** The text a host attaches to the chat when someone picks a note. */
export function noteAsText(note: Note): string {
  return [
    `Title: ${note.title}`,
    `Category: ${note.category}`,
    `Created: ${note.createdAt}`,
    `Note ID: ${note.id}`,
    "",
    note.body,
  ].join("\n");
}

export function registerNoteResources(server: McpServer): void {
  server.registerResource(
    "note",
    new ResourceTemplate(NOTE_URI_TEMPLATE, {
      // Listing is done by our own paginated resources/list handler below, so
      // the template's own list callback is not used.
      list: undefined,
      // completion/complete: lets a client suggest note IDs as the person types.
      complete: {
        id: async (value) => {
          const { notes } = await listNotes(env.NOTES, { limit: RESOURCE_PAGE_SIZE });
          return notes.map((n) => n.id).filter((id) => id.startsWith(value)).slice(0, 20);
        },
      },
    }),
    {
      title: "Account note",
      description:
        "One saved sales account note (title, category, time and full text). Attach it to give the model that note as context.",
      mimeType: "text/plain",
    },
    async (uri, variables) => {
      // The template matched, but the id part is still untrusted text from the
      // client: check its shape before using it as a KV key.
      const parsed = NOTE_ID.safeParse(variables.id);
      if (!parsed.success) throw new ResourceNotFoundError(uri.href);

      const note = await readNote(env.NOTES, parsed.data);
      if (!note) throw new ResourceNotFoundError(uri.href);

      return {
        contents: [{ uri: uri.href, mimeType: "text/plain", text: noteAsText(note) }],
      };
    },
  );

  // Why our own handler: in SDK 2.4.0, McpServer builds resources/list from each
  // template's list callback but ignores the request's cursor and drops any
  // nextCursor, so it can only ever return one page. Replacing the handler on
  // the low-level server (allowed: setRequestHandler overwrites) gives real
  // paging, so "each note is a resource" holds however many notes there are.
  server.server.setRequestHandler("resources/list", async (request) => {
    const cursor = request.params?.cursor;
    if (cursor !== undefined && (cursor.length === 0 || cursor.length > 1024)) {
      throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Invalid cursor: pass back the nextCursor from the previous resources/list.");
    }
    let page;
    try {
      page = await listNotes(env.NOTES, { limit: RESOURCE_PAGE_SIZE, ...(cursor ? { cursor } : {}) });
    } catch {
      // KV rejects a cursor it did not issue.
      throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Invalid cursor: pass back the nextCursor from the previous resources/list.");
    }
    return {
      resources: page.notes.map((n) => ({
        uri: noteUri(n.id),
        name: n.id,
        title: n.title,
        description: `${n.category} note, created ${n.createdAt}`,
        mimeType: "text/plain",
      })),
      ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
    };
  });
}
