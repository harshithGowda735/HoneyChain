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

export interface RetrievalDiagnostics {
  results: RetrievalResult[];
  embeddingLatencyMs: number;
  vectorSearchLatencyMs: number;
  embeddingProvider: string;
  embeddingDimensions: number;
  cacheHit: boolean;
}

export async function retrieveRelevantChunksWithDiagnostics(
  query: string,
  topK = config.topKRetrieval
): Promise<RetrievalDiagnostics> {
  const normalizedQuery = query.trim();
  if (!normalizedQuery) {
    return {
      results: [],
      embeddingLatencyMs: 0,
      vectorSearchLatencyMs: 0,
      embeddingProvider: 'none',
      embeddingDimensions: 0,
      cacheHit: false,
    };
  }

  const cacheKey = `${normalizedQuery.toLowerCase()}::${topK}`;
  const cached = retrievalCache.get(cacheKey);
  if (cached) {
    console.log(
      `[RAG Diagnostic] queryChars=${normalizedQuery.length} | cacheHit=true | chunks=${cached.length} | topScores=[${cached.map((r) => r.score.toFixed(3)).join(', ')}]`
    );
    return {
      results: cached,
      embeddingLatencyMs: 0,
      vectorSearchLatencyMs: 0,
      embeddingProvider: 'cache',
      embeddingDimensions: cached[0]?.chunk.embedding?.length || 0,
      cacheHit: true,
    };
  }

  const index = await loadKnowledgeIndex();
  if (index.length === 0) {
    console.warn('[RAG Diagnostic] Knowledge index is empty (0 chunks).');
    return {
      results: [],
      embeddingLatencyMs: 0,
      vectorSearchLatencyMs: 0,
      embeddingProvider: 'none',
      embeddingDimensions: 0,
      cacheHit: false,
    };
  }

  const embeddingProvider = createEmbeddingProvider();
  const embedStart = Date.now();
  const queryEmbedding = await embeddingProvider.embedText(normalizedQuery);
  const embeddingLatencyMs = Date.now() - embedStart;

  const searchStart = Date.now();
  const scored: RetrievalResult[] = [];
  for (const chunk of index) {
    if (chunk.embedding && chunk.embedding.length === queryEmbedding.length && chunk.embedding.length > 0) {
      const score = cosineSimilarity(queryEmbedding, chunk.embedding);
      scored.push({ chunk, score });
    }
  }

  // Sort descending by similarity
  scored.sort((a, b) => b.score - a.score);

  // Filter out completely irrelevant noise & deduplicate overlapping chunks
  const minThreshold = queryEmbedding.length > 512 ? 0.30 : 0.05;
  const seenIds = new Set<string>();
  const seenPrefixes = new Set<string>();
  const topResults: RetrievalResult[] = [];
  for (const item of scored) {
    if (item.score < minThreshold) break;
    const prefix = item.chunk.content.trim().slice(0, 120).toLowerCase();
    if (seenIds.has(item.chunk.id) || seenPrefixes.has(prefix)) continue;
    seenIds.add(item.chunk.id);
    seenPrefixes.add(prefix);
    topResults.push(item);
    if (topResults.length >= topK) break;
  }
  const vectorSearchLatencyMs = Date.now() - searchStart;

  if (retrievalCache.size >= MAX_RETRIEVAL_CACHE) {
    const oldest = retrievalCache.keys().next().value;
    if (oldest !== undefined) retrievalCache.delete(oldest);
  }
  retrievalCache.set(cacheKey, topResults);

  console.log(
    `[RAG Diagnostic] queryChars=${normalizedQuery.length} | provider=${embeddingProvider.name} | dim=${queryEmbedding.length} | embedMs=${embeddingLatencyMs} | searchMs=${vectorSearchLatencyMs} | chunks=${topResults.length} | topScores=[${topResults.map((r) => r.score.toFixed(3)).join(', ')}]`
  );

  return {
    results: topResults,
    embeddingLatencyMs,
    vectorSearchLatencyMs,
    embeddingProvider: embeddingProvider.name,
    embeddingDimensions: queryEmbedding.length,
    cacheHit: false,
  };
}

export async function retrieveRelevantChunks(
  query: string,
  topK = config.topKRetrieval
): Promise<RetrievalResult[]> {
  const diag = await retrieveRelevantChunksWithDiagnostics(query, topK);
  return diag.results;
}
