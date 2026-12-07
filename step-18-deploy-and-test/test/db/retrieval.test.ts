import { describe, expect, it } from "vitest";
import { baseline, runEval } from "../../scripts/eval-core.ts";
import { DIMENSIONS, testEmbedder, testEmbedVector, checkVectors, splitRules } from "../../src/embedding.ts";
import { freshDatabase } from "../pg-service.ts";

describe("the retrieval question set (lesson 19.16)", () => {
  it("finds at least as many answers, and abstains as often, as the committed baseline", async () => {
    const r = await runEval(testEmbedder, 0.25);
    const b = baseline();
    expect(r.found).toBeGreaterThanOrEqual(b.found);
    expect(r.abstained).toBeGreaterThanOrEqual(b.abstained);
  }, 60_000);
});

describe("embeddings", () => {
  it("have 1,024 dimensions, are unit length and are repeatable", () => {
    const v = testEmbedVector("Refunds take 10 working days.");
    expect(v).toHaveLength(DIMENSIONS);
    expect(Math.hypot(...v)).toBeCloseTo(1, 5);
    expect(testEmbedVector("Refunds take 10 working days.")).toEqual(v);
  });

  it("a vector of the wrong size is refused before it reaches the database", () => {
    expect(() => checkVectors([[0.1, 0.2]], 1)).toThrow();
  });

  it("the column itself refuses a wrong-size vector", async () => {
    const { pg } = await freshDatabase();
    try {
      await expect(pg.query("SELECT '[1,2,3]'::vector(1024)")).rejects.toThrow();
    } finally {
      await pg.close();
    }
  });
});

describe("splitRules", () => {
  it("makes one passage per numbered rule, and one per paragraph when there are no numbers", () => {
    expect(splitRules("1. One.\n2) Two.\n")).toEqual([
      { line: 1, content: "One." },
      { line: 2, content: "Two." },
    ]);
    expect(splitRules("First paragraph.\n\nSecond paragraph.")).toHaveLength(2);
  });
});
