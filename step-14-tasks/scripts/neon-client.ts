/** A SqlClient (see db.ts) over one Neon connection, for scripts run with Node. */
import { Pool } from "@neondatabase/serverless";
import type { SqlClient } from "./db.ts";

export async function connectNeon(url: string): Promise<{ db: SqlClient; close: () => Promise<void> }> {
  // Pool speaks the normal Postgres protocol over a WebSocket, so one
  // connection can hold a transaction and run several statements at once
  // (Node 22+ has WebSocket built in).
  const pool = new Pool({ connectionString: url });
  const client = await pool.connect();
  const db: SqlClient = {
    exec: async (sql) => {
      await client.query(sql);
    },
    query: async <T,>(text: string, params: unknown[] = []) => (await client.query(text, params)).rows as T[],
  };
  return {
    db,
    close: async () => {
      client.release();
      await pool.end();
    },
  };
}
