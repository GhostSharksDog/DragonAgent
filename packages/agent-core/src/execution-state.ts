import type { AgentRecord, AgentStatus, ToolResult } from './types.js';

export type ExecutionPhase =
  | { kind: 'queued' | 'running' | 'completed' | 'cancelled' | 'cancelling' | 'recovering' }
  | { kind: 'waiting'; reason: 'approval' | 'input' | 'child'; pending: string[] }
  | { kind: 'paused' | 'error' | 'interrupted'; reason?: string };

const transitions: Record<ExecutionPhase['kind'], readonly ExecutionPhase['kind'][]> = {
  queued: ['running', 'cancelling', 'cancelled', 'error', 'interrupted'],
  running: ['waiting', 'completed', 'paused', 'cancelling', 'cancelled', 'error', 'interrupted'],
  waiting: ['running', 'cancelling', 'cancelled', 'paused', 'error', 'interrupted'],
  paused: ['queued', 'recovering', 'cancelled', 'error'],
  interrupted: ['recovering', 'queued', 'cancelled', 'error'],
  recovering: ['running', 'error', 'interrupted', 'cancelled'],
  cancelling: ['cancelled', 'interrupted', 'error'],
  completed: ['queued'],
  error: ['queued'],
  cancelled: ['queued'],
};

export function transition(agent: AgentRecord, next: ExecutionPhase) {
  const current = agent.phase?.kind ?? agent.status;
  if (current !== next.kind && !transitions[current].includes(next.kind)) {
    throw new Error(`非法 Agent 状态转换 ${current} → ${next.kind}`);
  }
  agent.phase = next;
  const projected: AgentStatus = next.kind === 'cancelling' || next.kind === 'recovering' ? 'running' : next.kind;
  agent.status = projected;
}

export type LedgerRecord = {
  sessionId: string;
  runId: string;
  agentId: string;
  callId: string;
  name: string;
  fingerprint: string;
} & ({ state: 'dispatched' } | { state: 'finished'; result: ToolResult; reconciliation?: 'verified-applied' | 'verified-not-applied' });

export interface StepCheckpoint {
  phase: 'model' | 'before-tool' | 'after-tool' | 'step' | 'paused' | 'migration';
  stepId?: string;
  callId?: string;
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical((value as Record<string, unknown>)[key])]));
}

export const canonicalArguments = (value: unknown) => JSON.stringify(canonical(value)) ?? 'null';
