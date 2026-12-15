import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import { transition, type LedgerRecord, type StepCheckpoint } from './execution-state.js';
import type { AgentEvent, AgentRecord, SessionStore } from './types.js';

const json = JSON.stringify;
const decode = <T>(value: unknown): T => JSON.parse(String(value));
const compress = (value: unknown) => gzipSync(json(value), { level: 1 });
const inflate = <T>(value: unknown): T => JSON.parse(gunzipSync(value as Uint8Array).toString('utf8'));
const day = 86_400_000;

export class SqliteSessionStore implements SessionStore {
  private db: DatabaseSync;

  constructor(filename: string, options: { recover?: boolean } = {}) {
    mkdirSync(path.dirname(filename), { recursive: true });
    this.db = new DatabaseSync(filename);
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA secure_delete=ON;');
    const existing = this.db.prepare("SELECT 1 FROM sqlite_master WHERE name='agents'").get();
    if (existing && !this.db.prepare("SELECT 1 FROM sqlite_master WHERE name='execution_v1'").get()) {
      this.db.prepare('VACUUM INTO ?').run(filename + '.before-execution-v1-' + randomUUID() + '.bak');
    }
    this.transaction(() => {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS agents(id TEXT PRIMARY KEY,session_id TEXT NOT NULL,json TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY AUTOINCREMENT,session_id TEXT NOT NULL,json TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS event_session ON events(session_id,seq);
        CREATE TABLE IF NOT EXISTS attachments(id TEXT PRIMARY KEY,session_id TEXT NOT NULL,content TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS execution_content(session_id TEXT, hash TEXT, body BLOB NOT NULL, PRIMARY KEY(session_id,hash));
        CREATE TABLE IF NOT EXISTS execution_projection(seq INTEGER PRIMARY KEY,session_id TEXT NOT NULL,agent_id TEXT NOT NULL,hash TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS projection_session ON execution_projection(session_id,seq);
        CREATE TABLE IF NOT EXISTS execution_checkpoint(seq INTEGER PRIMARY KEY,session_id TEXT NOT NULL,agent_id TEXT NOT NULL,json TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS execution_operations(session_id TEXT, run_id TEXT, agent_id TEXT, call_id TEXT, json TEXT NOT NULL,
          PRIMARY KEY(session_id,run_id,agent_id,call_id));
        CREATE TABLE IF NOT EXISTS execution_archive(first_seq INTEGER PRIMARY KEY, last_seq INTEGER, session_id TEXT NOT NULL, hash TEXT NOT NULL, body BLOB NOT NULL);
        CREATE INDEX IF NOT EXISTS archive_session ON execution_archive(session_id,first_seq);
        CREATE TABLE IF NOT EXISTS execution_v1(created_at INTEGER);
      `);
      const updated = this.db.prepare("SELECT 1 FROM sqlite_master WHERE name='execution_v2'").get();
      if (!updated) {
        this.db.exec(`CREATE TABLE execution_v2(created_at INTEGER);
          CREATE INDEX IF NOT EXISTS execution_effect_identity
          ON execution_operations(session_id,json_extract(json,'$.name'),json_extract(json,'$.fingerprint'));`);
        this.db.prepare('INSERT INTO execution_v2 VALUES (?)').run(Date.now());
      }
      if (!this.db.prepare('SELECT 1 FROM execution_v1').get()) {
        for (const row of this.db.prepare('SELECT json FROM agents').all()) {
          const agent = decode<AgentRecord>(row.json);
          this.commitSync(agent, this.agentEvent(agent), { phase: 'migration' });
        }
        this.db.prepare('INSERT INTO execution_v1 VALUES (?)').run(Date.now());
      }
      if (options.recover === false) return;
      for (const row of this.db.prepare('SELECT json FROM agents').all()) {
        const agent = decode<AgentRecord>(row.json);
        if (!['running', 'waiting', 'queued'].includes(agent.status)) continue;
        transition(agent, { kind: 'interrupted', reason: 'worker-exit' });
        agent.error = '上次执行已中断，请核对未知的操作后再继续。';
        this.commitSync(agent, this.agentEvent(agent), { phase: 'paused' });
      }
      for (const row of this.db.prepare("SELECT json FROM execution_operations WHERE json_extract(json,'$.state')='dispatched'").all()) {
        const entry = decode<LedgerRecord>(row.json);
        const result = { text: '上次运行中断，操作结果未知。', isError: true, errorKind: 'unknown' as const };
        this.saveOperation({ ...entry, state: 'finished', result });
        this.writeEvent({ agentId: entry.agentId, runId: entry.runId, sessionId: entry.sessionId, time: Date.now(),
          type: 'tool.finished', callId: entry.callId, result });
      }
    });
  }

  private transaction<T>(operation: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = operation();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  private agentEvent(agent: AgentRecord): AgentEvent {
    return { type: 'agent', agent: { ...agent, messages: [] }, agentId: agent.id, sessionId: agent.sessionId, runId: agent.runId, time: Date.now() };
  }

  private writeEvent(event: AgentEvent): AgentEvent {
    const traceId = event.traceId ?? createHash('sha256').update(event.runId).digest('hex').slice(0, 32);
    const agentSpan = createHash('sha256').update(traceId + event.agentId).digest('hex').slice(0, 16);
    const operation = 'callId' in event ? event.callId : 'call' in event ? event.call.id : 'attempt' in event ? event.attempt.id : 'id' in event ? event.id : undefined;
    const spanId = operation ? createHash('sha256').update(agentSpan + operation).digest('hex').slice(0, 16) : agentSpan;
    const enriched = { ...event, eventId: event.eventId ?? randomUUID(), traceId, spanId, parentSpanId: operation ? agentSpan : event.parentSpanId };
    const row = this.db.prepare('INSERT INTO events(session_id,json) VALUES (?,?)').run(event.sessionId, json(enriched));
    return { ...enriched, seq: Number(row.lastInsertRowid) };
  }

  private saveOperation(entry: LedgerRecord) {
    this.db.prepare(`INSERT INTO execution_operations VALUES(?,?,?,?,?)
      ON CONFLICT(session_id,run_id,agent_id,call_id) DO UPDATE SET json=excluded.json`)
      .run(entry.sessionId, entry.runId, entry.agentId, entry.callId, json(entry));
  }

  private commitSync(agent: AgentRecord, event: AgentEvent, checkpoint?: StepCheckpoint, operation?: LedgerRecord) {
    const body = json(agent);
    const hash = createHash('sha256').update(body).digest('hex');
    const active = agent.steps?.find(step => step.status === 'running');
    const traceId = event.traceId ?? createHash('sha256').update(event.runId).digest('hex').slice(0, 32);
    const parentSpanId = agent.parentId ? createHash('sha256').update(traceId + agent.parentId).digest('hex').slice(0, 16) : undefined;
    const saved = this.writeEvent({ ...event, traceId, parentSpanId, stateRef: hash, stepId: checkpoint?.stepId ?? active?.id });
    this.db.prepare('INSERT OR IGNORE INTO execution_content VALUES(?,?,?)')
      .run(agent.sessionId, hash, gzipSync(body, { level: 1 }));
    this.db.prepare('INSERT INTO execution_projection VALUES (?,?,?,?)').run(saved.seq!, agent.sessionId, agent.id, hash);
    this.db.prepare('INSERT INTO agents VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET json=excluded.json').run(agent.id, agent.sessionId, body);
    if (checkpoint || saved.seq! % 100 === 0) {
      this.db.prepare('INSERT INTO execution_checkpoint VALUES (?,?,?,?)').run(saved.seq!, agent.sessionId, agent.id,
        json({ phase: 'step', stepId: active?.id, ...checkpoint }));
    }
    if (operation) this.saveOperation(operation);
    return saved;
  }

  async commit(agent: AgentRecord, event: AgentEvent, checkpoint?: StepCheckpoint, operation?: LedgerRecord) {
    return this.transaction(() => this.commitSync(agent, event, checkpoint, operation));
  }

  async reserveOperation(agent: AgentRecord, event: AgentEvent, operation: LedgerRecord) {
    return this.transaction(() => {
      const previous = this.db.prepare('SELECT 1 FROM execution_operations WHERE session_id=? AND run_id=? AND agent_id=? AND call_id=?')
        .get(operation.sessionId, operation.runId, operation.agentId, operation.callId);
      if (previous) return undefined;
      return this.commitSync(agent, event, { phase: 'before-tool', callId: operation.callId }, operation);
    });
  }

  async operation(agent: AgentRecord, callId: string) {
    const row = this.db.prepare('SELECT json FROM execution_operations WHERE session_id=? AND run_id=? AND agent_id=? AND call_id=?')
      .get(agent.sessionId, agent.runId, agent.id, callId);
    return row ? decode<LedgerRecord>(row.json) : undefined;
  }

  async unresolvedOperation(agent: AgentRecord, name: string, fingerprint: string) {
    return !!this.db.prepare(`SELECT 1 FROM execution_operations WHERE session_id=?
      AND json_extract(json,'$.name')=? AND json_extract(json,'$.fingerprint')=?
      AND json_extract(json,'$.state')='finished' AND json_extract(json,'$.result.errorKind')='unknown' LIMIT 1`)
      .get(agent.sessionId, name, fingerprint);
  }

  async reconciledOperation(agent: AgentRecord, name: string, fingerprint: string) {
    const row = this.db.prepare(`SELECT json FROM execution_operations WHERE session_id=?
      AND json_extract(json,'$.name')=? AND json_extract(json,'$.fingerprint')=?
      AND json_extract(json,'$.reconciliation')='verified-applied' LIMIT 1`).get(agent.sessionId,name,fingerprint);
    if (!row) return undefined;
    const entry = decode<LedgerRecord>(row.json);
    return entry.state === 'finished' ? entry.result : undefined;
  }

  resetAgent(sessionId: string) {
    this.transaction(() => {
      this.writeEvent({ agentId: sessionId, runId: sessionId, sessionId, time: Date.now(), type: 'agent.removed' });
      this.db.prepare('DELETE FROM agents WHERE id=? AND session_id=?').run(sessionId, sessionId);
    });
  }

  async reconcile(sessionId: string, runId: string, agentId: string, callId: string, outcome: 'verified-applied' | 'verified-not-applied') {
    this.transaction(() => {
      const row = this.db.prepare('SELECT json FROM execution_operations WHERE session_id=? AND run_id=? AND agent_id=? AND call_id=?')
        .get(sessionId, runId, agentId, callId);
      const entry = row ? decode<LedgerRecord>(row.json) : undefined;
      if (entry?.state !== 'finished' || entry.result.errorKind !== 'unknown') throw new Error('这项操作已核对或没有未知结果。');
      const result = { text: outcome === 'verified-applied' ? '用户核对后确认操作已发生。' : '用户核对后确认操作未发生，可重新授权提交。',
        isError: outcome === 'verified-not-applied', errorKind: outcome === 'verified-not-applied' ? 'denied' as const : undefined };
      this.saveOperation({ ...entry, result, reconciliation:outcome });
      this.writeEvent({ agentId, runId, sessionId, time: Date.now(), type: 'tool.reconciled', callId, outcome });
    });
  }

  async getAgent(id: string) {
    const row = this.db.prepare('SELECT json FROM agents WHERE id=?').get(id);
    return row ? decode<AgentRecord>(row.json) : undefined;
  }
  async putAgent(agent: AgentRecord) {
    // Older hosts write the public status directly before saving.
    const legacy = agent.phase && agent.phase.kind !== agent.status ? { ...agent, phase: undefined } : agent;
    await this.commit(legacy, this.agentEvent(legacy));
  }
  async listAgents(sessionId: string) {
    return this.db.prepare('SELECT json FROM agents WHERE session_id=?').all(sessionId).map(row => decode<AgentRecord>(row.json));
  }

  async append(event: AgentEvent) { return this.writeEvent(event); }

  async history(sessionId: string, latest?: number) {
    if (latest !== undefined) {
      const count = Math.max(1,Math.min(500,Math.floor(latest)));
      const rows = this.db.prepare('SELECT seq,json FROM events WHERE session_id=? ORDER BY seq DESC LIMIT ?').all(sessionId,count);
      const events = rows.reverse().map(row => ({ ...decode<AgentEvent>(row.json), seq: Number(row.seq) }));
      const archive = this.db.prepare('SELECT last_seq,body,hash FROM execution_archive WHERE session_id=? ORDER BY last_seq DESC LIMIT ?').iterate(sessionId,count);
      for (const row of archive) {
        if (events.length === count && events[0].seq >= Number(row.last_seq)) break;
        const blob = row.body as Uint8Array;
        if (createHash('sha256').update(blob).digest('hex') !== row.hash) throw new Error('执行归档校验失败。');
        for (const event of inflate<AgentEvent[]>(blob).slice(-count)) {
          if (event.seq !== undefined) events.push({ ...event, seq: event.seq });
        }
        events.sort((left,right) => left.seq-right.seq);
        events.splice(0,Math.max(0,events.length-count));
      }
      return events.sort((left,right) => left.seq-right.seq).slice(-count);
    }
    const archived = this.db.prepare('SELECT body,hash FROM execution_archive WHERE session_id=? ORDER BY first_seq').all(sessionId);
    const events = archived.flatMap(row => {
      const blob = row.body as Uint8Array;
      if (createHash('sha256').update(blob).digest('hex') !== row.hash) throw new Error('执行归档校验失败。');
      return inflate<AgentEvent[]>(blob);
    });
    events.push(...this.db.prepare('SELECT seq,json FROM events WHERE session_id=? ORDER BY seq').all(sessionId)
      .map(row => ({ ...decode<AgentEvent>(row.json), seq: Number(row.seq) })));
    return events.sort((left, right) => left.seq! - right.seq!);
  }

  async rebuild(sessionId: string, through = Number.MAX_SAFE_INTEGER): Promise<AgentRecord[]> {
    const events = await this.history(sessionId);
    const refs = new Map<string, string>();
    const legacy = this.db.prepare('SELECT hash FROM execution_projection WHERE session_id=? AND seq=?');
    for (const event of events) {
      if (event.seq! > through) break;
      if (event.type === 'session.deleted') refs.clear();
      else if (event.type === 'agent.removed') refs.delete(event.agentId);
      else {
        const reference = event.stateRef ?? legacy.get(sessionId, event.seq!)?.hash;
        if (typeof reference === 'string') refs.set(event.agentId, reference);
      }
    }
    return [...refs.values()].map(hash => {
      const row = this.db.prepare('SELECT body FROM execution_content WHERE session_id=? AND hash=?').get(sessionId, hash);
      if (!row) throw new Error('执行状态内容缺失。');
      const raw = gunzipSync(row.body as Uint8Array);
      if (createHash('sha256').update(raw).digest('hex') !== hash) throw new Error('执行状态校验失败。');
      return JSON.parse(raw.toString('utf8')) as AgentRecord;
    });
  }

  async journal(sessionId: string) { return this.rebuild(sessionId); }

  async archive(now = Date.now(), limit = 512) {
    return this.transaction(() => {
      const candidates = this.db.prepare(`
        SELECT e.seq,e.session_id,e.json FROM events e
        WHERE json_extract(e.json,'$.time') < ? AND json_extract(e.json,'$.type') <> 'session.deleted'
          AND NOT EXISTS (SELECT 1 FROM agents a WHERE a.session_id=e.session_id AND json_extract(a.json,'$.status') IN ('running','waiting','queued','paused','interrupted'))
        ORDER BY e.seq LIMIT ?
      `).all(now - 30 * day, limit);
      const groups = new Map<string, AgentEvent[]>();
      for (const row of candidates) {
        const session = String(row.session_id);
        const group = groups.get(session) ?? [];
        group.push({ ...decode<AgentEvent>(row.json), seq: Number(row.seq) });
        groups.set(session, group);
      }
      for (const [session, group] of groups) {
        const body = compress(group);
        this.db.prepare('INSERT INTO execution_archive VALUES (?,?,?,?,?)')
          .run(group[0].seq!, group.at(-1)!.seq!, session, createHash('sha256').update(body).digest('hex'), body);
        for (const event of group) this.db.prepare('DELETE FROM events WHERE seq=?').run(event.seq!);
      }
      return candidates.length;
    });
  }

  async putAttachment(sessionId: string, content: string) {
    const id = randomUUID();
    this.db.prepare('INSERT INTO attachments VALUES(?,?,?)').run(id, sessionId, content);
    return id;
  }
  async readAttachment(sessionId: string, id: string, offset: number, limit: number) {
    const row = this.db.prepare('SELECT substr(content,?,?) AS content FROM attachments WHERE id=? AND session_id=?').get(offset + 1, limit, id, sessionId);
    if (!row) throw new Error('附件不存在或不属于此会话。');
    return String(row.content);
  }

  async deleteSession(sessionId: string) {
    this.transaction(() => {
      const recorded = this.db.prepare("SELECT 1 FROM events WHERE session_id=? AND json_extract(json,'$.type')='session.deleted'").get(sessionId);
      if (recorded) return;
      for (const table of ['agents','attachments','execution_content','execution_projection','execution_checkpoint','execution_operations']) {
        this.db.prepare(`DELETE FROM ${table} WHERE session_id=?`).run(sessionId);
      }
      const tombstone = (event: AgentEvent) => ({
        eventId: event.eventId, traceId: event.traceId, spanId: event.spanId, parentSpanId: event.parentSpanId,
        seq: event.seq, runId: event.runId, agentId: event.agentId, sessionId, time: event.time, type: event.type, redacted: true,
      });
      for (const row of this.db.prepare('SELECT seq,json FROM events WHERE session_id=?').all(sessionId)) {
        this.db.prepare('UPDATE events SET json=? WHERE seq=?').run(json(tombstone(decode(row.json))), Number(row.seq));
      }
      for (const row of this.db.prepare('SELECT first_seq,body FROM execution_archive WHERE session_id=?').all(sessionId)) {
        const body = compress(inflate<AgentEvent[]>(row.body).map(tombstone));
        this.db.prepare('UPDATE execution_archive SET body=?,hash=? WHERE first_seq=?')
          .run(body, createHash('sha256').update(body).digest('hex'), Number(row.first_seq));
      }
      this.writeEvent({ type: 'session.deleted', sessionId, agentId: sessionId, runId: sessionId, time: Date.now() });
    });
    this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  }
  close() { this.db.close(); }
}
