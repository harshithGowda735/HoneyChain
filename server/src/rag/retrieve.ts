import fs from 'fs';
import { config } from '../config';
import { KnowledgeChunk, RetrievalResult } from '../types';
import { createEmbeddingProvider, cosineSimilarity } from '../providers/embeddings';
import { ingestKnowledgeBase } from './ingest';

let cachedIndex: KnowledgeChunk[] | null = null;
const retrievalCache = new Map<string, RetrievalResult[]>();
const MAX_RETRIEVAL_CACHE = 100;

export function clearRetrievalCache(): void {
  cachedIndex = null;
  retrievalCache.clear();
}

export async function loadKnowledgeIndex(): Promise<KnowledgeChunk[]> {
  if (cachedIndex) return cachedIndex;

  const embeddingProvider = createEmbeddingProvider();

  if (!fs.existsSync(config.vectorIndexPath)) {
    console.log('[RAG Retrieve] Index file not found, triggering initial ingestion...');
    cachedIndex = await ingestKnowledgeBase();
    return cachedIndex;
  }

  try {
    const raw = fs.readFileSync(config.vectorIndexPath, 'utf-8');
    const parsed: KnowledgeChunk[] = JSON.parse(raw);

    // Verify embedding dimension compatibility with active provider
    const firstDim = parsed[0]?.embedding?.length || 0;
    if (
      parsed.length > 0 &&
      config.geminiApiKey &&
      firstDim !== embeddingProvider.dimensions
    ) {
      console.warn(
        `[RAG Retrieve] Index dimension mismatch (index=${firstDim}, provider=${embeddingProvider.dimensions}). Re-ingesting with ${embeddingProvider.name}...`
      );
      cachedIndex = await ingestKnowledgeBase();
      return cachedIndex;
    }

    cachedIndex = parsed;
    console.log(`[RAG Retrieve] Loaded ${cachedIndex?.length} chunks (${firstDim}-dim) from cache index.`);
    return cachedIndex || [];
  } catch (err: any) {
    console.warn('[RAG Retrieve] Failed loading cached index, re-ingesting:', err.message);
    cachedIndex = await ingestKnowledgeBase();
    return cachedIndex;
  }
}

export async function retrieveRelevantChunks(
  query: string,
  topK = config.topKRetrieval
): Promise<RetrievalResult[]> {
  const normalizedQuery = query.trim();
  if (!normalizedQuery) return [];

  const cacheKey = `${normalizedQuery.toLowerCase()}::${topK}`;
  const cached = retrievalCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  const index = await loadKnowledgeIndex();
  if (index.length === 0) {
    return [];
  }

  const embeddingProvider = createEmbeddingProvider();
  const queryEmbedding = await embeddingProvider.embedText(normalizedQuery);

  // If dimension mismatch occurred dynamically (e.g., Gemini fallback to 256-dim), still compute safely
  const scored: RetrievalResult[] = [];
  for (const chunk of index) {
    if (chunk.embedding && chunk.embedding.length === queryEmbedding.length && chunk.embedding.length > 0) {
      const score = cosineSimilarity(queryEmbedding, chunk.embedding);
      scored.push({ chunk, score });
    }
  }

  // Sort descending by similarity
  scored.sort((a, b) => b.score - a.score);

  // Filter out completely irrelevant noise
  const minThreshold = queryEmbedding.length > 512 ? 0.30 : 0.05;
  const topResults = scored.filter((r) => r.score >= minThreshold).slice(0, topK);

  if (retrievalCache.size >= MAX_RETRIEVAL_CACHE) {
    const oldest = retrievalCache.keys().next().value;
    if (oldest !== undefined) retrievalCache.delete(oldest);
  }
  retrievalCache.set(cacheKey, topResults);

  return topResults;
}
