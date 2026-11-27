import { z } from "zod";

/**
 * Notes are stored in Workers KV, never in the Worker's memory: Cloudflare may
 * run many copies of this Worker, and the next call can land on a different
 * copy, so memory would "forget" notes between calls (book lesson 17.4).
 *
 * Layout in KV:
 *   key      note:<id>                  value: the full note as JSON
 *   metadata { title, category, createdAt }  so list_notes needs no extra reads
 */

export const CATEGORIES = ["call", "meeting", "follow_up", "other"] as const;
export type Category = (typeof CATEGORIES)[number];

// IDs look like n_3f9a1c2b7d4e: easy to validate, impossible to confuse with a title.
export const NOTE_ID = z
  .string()
  .regex(/^n_[0-9a-f]{12}$/, "Note IDs look like n_3f9a1c2b7d4e. Use list_notes to find one.")
  .describe("The note's ID, for example n_3f9a1c2b7d4e, as returned by list_notes or create_note.");

export type Note = {
  id: string;
  title: string;
  body: string;
  category: Category;
  createdAt: string;
};

type NoteMeta = Pick<Note, "title" | "category" | "createdAt">;

export type NoteSummary = NoteMeta & { id: string };

const KEY_PREFIX = "note:";

export function newNoteId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return "n_" + Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function saveNote(kv: KVNamespace, note: Note): Promise<void> {
  const meta: NoteMeta = { title: note.title, category: note.category, createdAt: note.createdAt };
  await kv.put(KEY_PREFIX + note.id, JSON.stringify(note), { metadata: meta });
}

export async function readNote(kv: KVNamespace, id: string): Promise<Note | null> {
  return kv.get<Note>(KEY_PREFIX + id, "json");
}

export async function removeNote(kv: KVNamespace, id: string): Promise<boolean> {
  const key = KEY_PREFIX + id;
  // KV delete succeeds even for a missing key, so check first to tell the model the truth.
  const existing = await kv.get(key);
  if (existing === null) return false;
  await kv.delete(key);
  return true;
}

/**
 * One page of note summaries, optionally filtered by category. KV can only list
 * by key prefix, so the category filter is applied to each page; to keep a tool
 * call cheap we read at most MAX_LIST_PAGES pages and hand back a cursor.
 */
const MAX_LIST_PAGES = 5;

export async function listNotes(
  kv: KVNamespace,
  opts: { limit: number; category?: Category; cursor?: string },
): Promise<{ notes: NoteSummary[]; nextCursor: string | null }> {
  const notes: NoteSummary[] = [];
  let cursor = opts.cursor;
  for (let page = 0; page < MAX_LIST_PAGES; page++) {
    // Ask only for as many keys as are still missing, so a page can never
    // overshoot the limit (overshoot would silently skip notes after the cursor).
    const res = await kv.list<NoteMeta>({
      prefix: KEY_PREFIX,
      limit: opts.limit - notes.length,
      ...(cursor ? { cursor } : {}),
    });
    for (const key of res.keys) {
      if (!key.metadata) continue;
      if (opts.category && key.metadata.category !== opts.category) continue;
      notes.push({ id: key.name.slice(KEY_PREFIX.length), ...key.metadata });
    }
    cursor = res.list_complete ? undefined : res.cursor;
    if (!cursor || notes.length >= opts.limit) break;
  }
  return { notes, nextCursor: cursor ?? null };
}
