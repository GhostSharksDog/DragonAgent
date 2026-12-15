import assert from 'node:assert/strict';
import { LocalKnowledgeModels } from '../src/main/knowledge/models.ts';
import { DEFAULT_KNOWLEDGE } from '../src/shared/knowledge.ts';

const { DRAGON_RAG_LLAMA_SERVER, DRAGON_RAG_RERANKER } = process.env;
if (!DRAGON_RAG_LLAMA_SERVER || !DRAGON_RAG_RERANKER) throw new Error('Set the absolute executable and GGUF paths.');
const runner = new LocalKnowledgeModels(() => ({ ...DEFAULT_KNOWLEDGE, llamaPath:DRAGON_RAG_LLAMA_SERVER, rerankerPath:DRAGON_RAG_RERANKER }));
const documents = [
  'Continuous integration runs the unit tests on each branch before packaging.',
  'PostgreSQL pgvector uses HNSW, a hierarchical graph index for approximate nearest-neighbor vector search.',
  'SQLite keeps a local migration backup of conversation metadata.',
];
try {
  const start = performance.now();
  const ranks = await runner.rerank('What index does pgvector use for approximate nearest-neighbor vector search?',documents,AbortSignal.timeout(45_000));
  assert.deepEqual([...ranks].sort(),[0,1,2]);
  assert.equal(ranks[0],1);
  console.log(JSON.stringify({ server:'llama-server', durationMs:Math.round(performance.now()-start), ranks }));
} finally { await runner.stop(); }
