export const EMBEDDING_MODEL = "@cf/baai/bge-m3";
export const EMBEDDING_DIMENSIONS = 1024;

type AiBinding = { run: (model: string, input: unknown) => Promise<unknown> };

function hashString(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(seed: number) {
  return function () {
    let t = (seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Deterministic test embedder: token-hash bag-of-words into 1024 dims.
// Deterministic and gives rough lexical similarity for CI without network.
export function deterministicEmbed(text: string): number[] {
  const normalized = text.toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
  const tokens = normalized ? normalized.split(" ") : ["empty"];
  const v = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
  for (const tok of tokens) {
    const h = hashString(tok);
    const idx = h % EMBEDDING_DIMENSIONS;
    const sign = ((h >>> 1) & 1) === 0 ? 1 : -1;
    v[idx] += sign;
    // add a small bigram-ish spread
    const idx2 = hashString(tok + "_2") % EMBEDDING_DIMENSIONS;
    v[idx2] += sign * 0.5;
  }
  // include whole-text signal for stability
  const whole = hashString(normalized || "empty");
  const rand = mulberry32(whole);
  for (let i = 0; i < 32; i++) {
    const idx = Math.floor(rand() * EMBEDDING_DIMENSIONS);
    v[idx] += (rand() * 2 - 1) * 0.1;
  }
  let norm = 0;
  for (let i = 0; i < EMBEDDING_DIMENSIONS; i++) norm += v[i] * v[i];
  norm = Math.sqrt(norm) || 1;
  for (let i = 0; i < EMBEDDING_DIMENSIONS; i++) v[i] /= norm;
  return v;
}

export function validateEmbedding(vec: unknown): number[] {
  if (!Array.isArray(vec)) throw new Error("Embedding must be an array");
  if (vec.length !== EMBEDDING_DIMENSIONS) {
    throw new Error(`Embedding must have ${EMBEDDING_DIMENSIONS} dimensions, got ${vec.length}`);
  }
  const out = new Array<number>(vec.length);
  for (let i = 0; i < vec.length; i++) {
    const n = vec[i];
    if (typeof n !== "number" || !Number.isFinite(n)) throw new Error("Embedding contains non-numeric value");
    out[i] = n;
  }
  return out;
}

export function embeddingToVectorLiteral(vec: number[]): string {
  const validated = validateEmbedding(vec);
  return `[${validated.join(",")}]`;
}

export async function embedText(text: string, env: { AI?: AiBinding; EMBEDDING_MODE?: string; EMBEDDER?: string }): Promise<number[]> {
  const mode = (env.EMBEDDING_MODE || env.EMBEDDER || "").toLowerCase();
  if (mode === "test" || mode === "deterministic") {
    return deterministicEmbed(text);
  }
  if (!env.AI) throw new Error("AI binding is not configured and EMBEDDING_MODE is not test/deterministic");
  const result = await env.AI.run(EMBEDDING_MODEL, { text: [text] });
  const data = (result as any)?.data;
  if (!Array.isArray(data) || !Array.isArray(data[0])) {
    throw new Error("Workers AI returned an invalid embedding response");
  }
  return validateEmbedding(data[0]);
}
