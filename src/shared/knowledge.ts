import type { RetrievalDepth, RetrievalTrace as PipelineTrace } from '../../packages/knowledge-core/src/index';
import type { Usage } from '../../packages/agent-core/src/types';

export interface KnowledgeSettings {
  enabled: boolean;
  host: string;
  port: number;
  database: string;
  user: string;
  llamaPath: string;
  embeddingPath: string;
  assistantPath: string;
  rerankerPath?: string;
  parserPort: number;
}
export interface KnowledgeLibrary {
  id: string;
  name: string;
  provider: 'local' | 'dashscope';
  automaticMemory: boolean;
  workspace?: string;
  sourceCount?: number;
}
export interface KnowledgeIndexStatus {
  libraryId?: string;
  state: 'idle' | 'indexing' | 'completed' | 'failed' | 'cancelled';
  done: number;
  total: number;
  errors: string[];
}
export interface KnowledgeSource { id: string; label: string; digest: string; updatedAt: number; chunks: number; vectorComplete?: boolean }
export type KnowledgeRetrievalTrace = PipelineTrace;
export interface KnowledgeSearchRecord {
  id: string;
  runId: string;
  trace: KnowledgeRetrievalTrace;
  hits: { id: string; libraryId: string; label: string; locator: string }[];
  durationMs: number;
  candidates: number;
  queries: number;
}
export interface KnowledgeHit { libraryId: string; id: string; sourceId: string; label: string; locator: string; text: string; score: number; parent?: string }
export interface KnowledgeTrace { backend: string; queries: number; candidates: number; durationMs: number; usage?: Usage }
export interface KnowledgeMemory { id: string; kind: 'semantic' | 'episodic' | 'procedural'; text: string; state: 'pending' | 'accepted' | 'superseded'; evidence: string; sessionId: string; createdAt?: number; expiresAt?: number; revisionOf?: string }
export type KnowledgeAction =
  | { type: 'knowledge.configure'; settings: KnowledgeSettings; password?: string; dashscopeKey?: string }
  | { type: 'knowledge.status' }
  | { type: 'knowledge.create'; name: string; provider: KnowledgeLibrary['provider']; sessionId?: string; confirmCloud?: boolean }
  | { type: 'knowledge.delete'; libraryId: string }
  | { type: 'knowledge.sources'; libraryId: string }
  | { type: 'knowledge.sourcePreview'; libraryId: string; sourceId: string }
  | { type: 'knowledge.removeSource'; libraryId: string; sourceId: string }
  | { type: 'knowledge.resetSources'; libraryId: string }
  | { type: 'knowledge.index'; libraryId: string; from: 'files' | 'directory' | 'repository' }
  | { type: 'knowledge.retryIndex'; libraryId: string }
  | { type: 'knowledge.cancel' }
  | { type: 'knowledge.attach'; sessionId: string; ids: string[] }
  | { type: 'knowledge.memoryTarget'; sessionId: string; libraryId?: string }
  | { type: 'knowledge.cloudRevoke'; libraryId: string }
  | { type: 'knowledge.preview'; libraryId: string; query: string; depth: RetrievalDepth; mode?: import('../../packages/knowledge-core/src/index').RetrievalMode; maxHops?: 1|2 }
  | { type: 'knowledge.tracePreview'; sessionId: string; searchId: string }
  | { type: 'knowledge.openSource'; chunkId: string; sessionId?: string; libraryId?: string }
  | { type: 'knowledge.memories'; libraryId: string }
  | { type: 'knowledge.memoryChange'; libraryId: string; id: string; operation: 'accept' | 'delete' | 'undo' }
  | { type: 'knowledge.memoryRevise'; libraryId: string; id: string; text: string }
  | { type: 'knowledge.memoryAuto'; libraryId: string; enabled: boolean }
  | { type: 'execution.events'; id: string }
  | { type: 'execution.reconcile'; id: string; runId: string; agentId: string; callId: string; outcome: 'verified-applied' | 'verified-not-applied' }
  | { type: 'execution.resume'; id: string; commandId: string };
export const DEFAULT_KNOWLEDGE: KnowledgeSettings = {
  enabled: false, host: '127.0.0.1', port: 55432, database: 'dragon_knowledge', user: 'dragon_agent',
  llamaPath: '', embeddingPath: '', assistantPath: '', parserPort: 58321,
};

export function knowledgeService(baseUrl?: string) {
  if (!baseUrl) return 'Codex';
  const url = new URL(baseUrl);
  return ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ? 'local:' + url.origin : url.origin;
}

export const materialScope = (libraryId: string, service: string) => JSON.stringify([libraryId, service]);
