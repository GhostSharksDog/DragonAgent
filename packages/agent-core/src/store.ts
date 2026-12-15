import { randomUUID } from 'node:crypto';
import type { AgentEvent, AgentRecord, SessionStore } from './types.js';
import type { LedgerRecord, StepCheckpoint } from './execution-state.js';
export class MemorySessionStore implements SessionStore {
  private operations = new Map<string, LedgerRecord>();
  protected agents = new Map<string, AgentRecord>(); protected events: AgentEvent[] = []; private attachments = new Map<string, string>();
  async getAgent(id: string) { return structuredClone(this.agents.get(id)); }
  async putAgent(agent: AgentRecord) { this.agents.set(agent.id, structuredClone(agent)); }
  async listAgents(sessionId: string) { return structuredClone([...this.agents.values()].filter(a => a.sessionId === sessionId)); }
  async append(event: AgentEvent) { this.events.push(structuredClone({ ...event, seq: this.events.length + 1 })); }
  async history(sessionId: string) { return structuredClone(this.events.filter(e => e.sessionId === sessionId)); }
  async commit(agent: AgentRecord, event: AgentEvent, _checkpoint?: StepCheckpoint, entry?: LedgerRecord) {
    const saved = { ...event, eventId: randomUUID(), seq: this.events.length + 1 };
    this.agents.set(agent.id, structuredClone(agent));
    this.events.push(structuredClone(saved));
    if (entry) this.operations.set(JSON.stringify([entry.runId, entry.agentId, entry.callId]), structuredClone(entry));
    return saved;
  }
  async operation(agent: AgentRecord, callId: string) {
    return structuredClone(this.operations.get(JSON.stringify([agent.runId, agent.id, callId])));
  }
  async unresolvedOperation(agent: AgentRecord, name: string, fingerprint: string) {
    return [...this.operations.values()].some(entry => entry.sessionId === agent.sessionId && entry.name === name
      && entry.fingerprint === fingerprint && entry.state === 'finished' && entry.result.errorKind === 'unknown');
  }
  async putAttachment(sessionId: string, text: string) { const id = randomUUID(); this.attachments.set(`${sessionId}:${id}`, text); return id; }
  async readAttachment(sessionId: string, id: string, offset: number, limit: number) { const value = this.attachments.get(`${sessionId}:${id}`); if (value === undefined) throw new Error('附件不存在或不属于此会话。'); return value.slice(offset, offset + limit); }
}
