/**
 * Builds each widget in widgets/<name>/ into ONE self-contained HTML file,
 * dist/widgets/<name>/index.html (script and styles inlined). The host shows a
 * widget in a sandboxed iframe whose security policy blocks outside scripts and
 * CDNs, so everything it needs must be inside that one file.
 * The Worker imports these files as text (src/widgets.ts). Run: npm run build:widgets
 */
import { join } from "node:path";
import react from "@vitejs/plugin-react";
import { build } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

const root = join(import.meta.dirname, "..");
const WIDGETS = ["orders", "sales", "order-form", "task-status", "dashboard", "plan"] as const;

for (const name of WIDGETS) {
  // One build per widget: the single-file plugin inlines one entry at a time.
  await build({
    root: join(root, "widgets", name),
    configFile: false,
    logLevel: "warn",
    plugins: [react(), viteSingleFile()],
    build: { outDir: join(root, "dist", "widgets", name), emptyOutDir: true, target: "es2022", reportCompressedSize: false },
  });
  console.log(`built widget ${name}`);
}
