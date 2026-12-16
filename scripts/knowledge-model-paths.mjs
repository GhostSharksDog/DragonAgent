import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = process.env.DRAGON_RAG_HOME || fileURLToPath(new URL('../../DragonAgent-Knowledge/', import.meta.url));

export const llamaPath = resolve(process.env.DRAGON_RAG_LLAMA_SERVER || resolve(root, 'llama.cpp', 'llama-server.exe'));
export const embeddingPath = resolve(root, 'models', 'Qwen3-Embedding-0.6B-Q8_0.gguf');
export const assistantPath = resolve(root, 'models', 'Qwen3-1.7B-Q8_0.gguf');
export const rerankerPath = resolve(process.env.DRAGON_RAG_RERANKER || resolve(root, 'models', 'Qwen3-Reranker-0.6B-Q4_K_M.gguf'));
