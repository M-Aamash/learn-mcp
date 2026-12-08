-- 008: HNSW vector index for semantic search (Step 08)
-- HNSW improves nearest-neighbor performance on larger tables; at small sizes Postgres may still choose seq scan.
CREATE INDEX IF NOT EXISTS policy_passages_embedding_hnsw
  ON policy_passages USING hnsw (embedding vector_cosine_ops);

CREATE INDEX IF NOT EXISTS products_description_embedding_hnsw
  ON products USING hnsw (description_embedding vector_cosine_ops);
