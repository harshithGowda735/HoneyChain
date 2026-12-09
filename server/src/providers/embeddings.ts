import { GoogleGenerativeAI } from '@google/generative-ai';
import { config } from '../config';

export interface IEmbeddingProvider {
  name: string;
  dimensions: number;
  embedText(text: string): Promise<number[]>;
  embedBatch(texts: string[]): Promise<number[][]>;
}

export function cosineSimilarity(vecA: number[], vecB: number[]): number {
  if (vecA.length !== vecB.length || vecA.length === 0) return 0;
  let dotProduct = 0;
  let normA = 0;
  let normB = 0;

  for (let i = 0; i < vecA.length; i++) {
    dotProduct += vecA[i] * vecB[i];
    normA += vecA[i] * vecA[i];
    normB += vecB[i] * vecB[i];
  }

  const denominator = Math.sqrt(normA) * Math.sqrt(normB);
  if (denominator === 0) return 0;
  return dotProduct / denominator;
}

/**
 * Deterministic Unicode-aware Word-Hash Vector Provider (Offline Fallback)
 * Generates normalized 256-dimensional vectors supporting English, Kannada, and Hindi.
 */
export class LocalEmbeddingProvider implements IEmbeddingProvider {
  name = 'Local-Term-Vector';
  dimensions = 256;

  async embedText(text: string): Promise<number[]> {
    const vec = new Array(this.dimensions).fill(0);
    // Preserve Unicode letters & numbers (Kannada, Devanagari, Latin)
    const words = text
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .split(/\s+/)
      .filter(Boolean);

    for (const word of words) {
      let hash = 0;
      for (let i = 0; i < word.length; i++) {
        hash = (hash << 5) - hash + word.charCodeAt(i);
        hash |= 0;
      }
      const index = Math.abs(hash) % this.dimensions;
      vec[index] += 1;
    }

    // L2 Normalize
    let norm = 0;
    for (let i = 0; i < this.dimensions; i++) {
      norm += vec[i] * vec[i];
    }
    norm = Math.sqrt(norm);
    if (norm > 0) {
      for (let i = 0; i < this.dimensions; i++) {
        vec[i] /= norm;
      }
    }
    return vec;
  }

  async embedBatch(texts: string[]): Promise<number[][]> {
    return Promise.all(texts.map((t) => this.embedText(t)));
  }
}

/**
 * Gemini Embedding Provider (`gemini-embedding-001`, 3072-dim) with LRU query cache
 * and explicit error logging before falling back to LocalEmbeddingProvider.
 */
export class GeminiEmbeddingProvider implements IEmbeddingProvider {
  name = 'Gemini-Embedding';
  dimensions = 3072;
  private client: GoogleGenerativeAI | null = null;
  private fallback = new LocalEmbeddingProvider();
  private queryCache = new Map<string, number[]>();
  private static readonly MAX_CACHE = 200;

  constructor() {
    if (config.geminiApiKey) {
      this.client = new GoogleGenerativeAI(config.geminiApiKey);
    }
  }

  async embedText(text: string): Promise<number[]> {
    const cacheKey = text.trim().toLowerCase();
    const cached = this.queryCache.get(cacheKey);
    if (cached) {
      return cached;
    }

    if (this.client) {
      try {
        const model = this.client.getGenerativeModel({ model: config.geminiEmbeddingModel });
        const result = await model.embedContent(text);
        if (result && result.embedding && result.embedding.values && result.embedding.values.length > 0) {
          const values = result.embedding.values;
          this.dimensions = values.length;
          if (this.queryCache.size >= GeminiEmbeddingProvider.MAX_CACHE) {
            const oldestKey = this.queryCache.keys().next().value;
            if (oldestKey !== undefined) this.queryCache.delete(oldestKey);
          }
          this.queryCache.set(cacheKey, values);
          return values;
        }
      } catch (err: any) {
        console.warn(`[Embeddings] Gemini embedding (${config.geminiEmbeddingModel}) failed: ${err?.message}. Falling back to local term vector.`);
        return this.fallback.embedText(text);
      }
    }
    return this.fallback.embedText(text);
  }

  async embedBatch(texts: string[]): Promise<number[][]> {
    const results: number[][] = [];
    for (const text of texts) {
      const emb = await this.embedText(text);
      results.push(emb);
    }
    return results;
  }
}

let singletonEmbeddingProvider: IEmbeddingProvider | null = null;

export function createEmbeddingProvider(): IEmbeddingProvider {
  if (!singletonEmbeddingProvider) {
    singletonEmbeddingProvider = config.geminiApiKey
      ? new GeminiEmbeddingProvider()
      : new LocalEmbeddingProvider();
  }
  return singletonEmbeddingProvider;
}
