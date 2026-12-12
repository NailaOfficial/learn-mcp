/**
 * npm run eval:retrieval            the deterministic test embedder (what CI runs)
 * npm run eval:retrieval -- --real  bge-m3 on Workers AI (the measured run; needs wrangler login)
 * Add --threshold 0.6 to try another threshold. Exit code 1 if found-in-top-three or
 * abstentions drop below evals/baseline.json.
 */
import { baseline, runEval } from "./eval-core.ts";
import { testEmbedder } from "../src/embedding.ts";
import { realEmbedder } from "./real-embedder.ts";

const args = process.argv.slice(2);
const real = args.includes("--real");
const t = args.indexOf("--threshold");
const threshold = t >= 0 ? Number(args[t + 1]) : real ? 0.55 : 0.25;

const { embedder, close } = real ? await realEmbedder() : { embedder: testEmbedder, close: async () => {} };
try {
  const r = await runEval(embedder, threshold);
  console.log(`Embedder: ${real ? "bge-m3 (Workers AI)" : "test embedder"}, threshold ${threshold}\n`);
  for (const row of r.rows) {
    console.log(`${row.ok ? "ok  " : "FAIL"} [${row.company}] ${row.question}\n       expected ${row.expected} | top ${row.top} | closest similarity ${row.similarity}`);
  }
  console.log(`\nFound in the top three: ${r.found}/${r.answerable}`);
  console.log(`Abstained correctly:    ${r.abstained}/${r.shouldAbstain}`);
  const b = baseline();
  if (!real && (r.found < b.found || r.abstained < b.abstained)) {
    console.error(`Below the baseline (${b.found} found, ${b.abstained} abstained). Retrieval got worse.`);
    process.exitCode = 1;
  }
} finally {
  await close();
}
