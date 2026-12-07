-- 0008: vector indexes (book lesson 19.14, "what a vector costs").
--
-- Without an index Postgres compares the question with every passage of the
-- company ("sequential scan"): exact, and fast enough while a company has a few
-- hundred passages. HNSW finds the nearest neighbours without checking all of
-- them, which starts to matter at tens of thousands of passages. The price: it
-- is approximate (it can miss a true neighbour) and the index takes space and
-- build time. At this demo's size Postgres will usually still choose the scan;
-- npm run db:explain shows what it chooses. The index is here so you see the
-- statement and the operator class (vector_cosine_ops must match the <=> operator).

CREATE INDEX policy_passages_embedding_hnsw ON policy_passages USING hnsw (embedding vector_cosine_ops);
CREATE INDEX products_description_embedding_hnsw ON products USING hnsw (description_embedding vector_cosine_ops);
