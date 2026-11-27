import { env } from "cloudflare:workers";
import { McpServer, ResourceNotFoundError, ResourceTemplate } from "@modelcontextprotocol/server";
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

// resources/list shows one page. The SDK's template list callback has no way to
// hand back a cursor, so we show the newest-looking first page and say so in
// NOTES.md. The full list is always available through the list_notes tool.
export const RESOURCE_LIST_LIMIT = 100;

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
      // resources/list: one entry per saved note, so a client can show a picker.
      list: async () => {
        const { notes } = await listNotes(env.NOTES, { limit: RESOURCE_LIST_LIMIT });
        return {
          resources: notes.map((n) => ({
            uri: noteUri(n.id),
            name: n.id,
            title: n.title,
            description: `${n.category} note, created ${n.createdAt}`,
            mimeType: "text/plain",
          })),
        };
      },
      // completion/complete: lets a client suggest note IDs as the person types.
      complete: {
        id: async (value) => {
          const { notes } = await listNotes(env.NOTES, { limit: RESOURCE_LIST_LIMIT });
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
}
