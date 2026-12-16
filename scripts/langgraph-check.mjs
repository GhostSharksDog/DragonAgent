import assert from 'node:assert/strict';
import { mkdtemp, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { GraphProcess } from '../src/main/graph-process.ts';
import { AgentRuntime, MemorySessionStore, ToolRegistry } from '../packages/agent-core/src/index.ts';
import { graphRetrieval } from '../src/main/knowledge/graph-retrieval.ts';

await mkdir('.cache', { recursive: true });
const home = await mkdtemp(resolve('.cache/langgraph-check-'));
const state = resolve(home, 'state.db');
const graph = new GraphProcess(state);
const signal = () => AbortSignal.timeout(45_000);
try {
  const visited = [];
  let effects = 0;
  const store = new MemorySessionStore();
  const tools = new ToolRegistry();
  tools.register({ name: 'count', description: 'Increment counter', effect: 'write',
    parameters: { type: 'object', additionalProperties: false },
    execute: async () => ({ text: String(++effects) }) });
  const profile = { id: 'local', model: 'fixture', protocol: 'openai-completions',
    baseUrl: 'http://127.0.0.1', contextWindow: 65536, maxOutput: 4096 };
  let messages = 0;
  const runtime = new AgentRuntime({
    store, tools, profiles: () => [profile], key: async () => undefined, question: async () => ({}),
    approve: async () => {
      let pauses = 0;
      await graph.run('interaction.wait', { thread: 'session:run:approval' }, async method => {
        assert.equal(method, 'interaction.answer'); pauses++; return 'handled';
      }, signal());
      assert.equal(pauses, 1);
      return true;
    },
    adapter: { generate: async () => {
      const call = [{ id: 'one', name: 'count', arguments: '{}' }];
      return { message: { role: 'assistant', text: 'Result', calls: ++messages < 3 ? call : undefined },
        finish: messages < 3 ? 'tools' : 'stop', usage: { input: 11, output: 2 } };
    } },
    scheduler: async ({ step }) => {
      await graph.run('agent.run', { thread: 'session:run:root' }, async method => {
        visited.push(method);
        return step(method.slice(6));
      }, signal());
    },
  });
  const result = await runtime.run({ sessionId: 'session', runId: 'run', prompt: 'fixture', profileId: 'local',
    grant: { folders: [], origins: [], terminal: false, browserInput: false, approvalMode: 'ask' } });
  assert.equal(result.status, 'completed', result.error);
  assert.equal(effects, 1);
  assert.equal(visited.filter(node => node === 'agent.tools').length, 2);
  assert.equal(visited.at(-1), 'agent.evidence');

  let approved = false;
  const collaboration = [];
  await graph.run('collaboration.run', { thread: 'session:run:collab' }, async (method, params) => {
    collaboration.push(method);
    switch (method) {
      case 'collaboration.planning': return { route: 'confirmation' };
      case 'collaboration.confirmation': return { version: 1 };
      case 'collaboration.wait': assert.equal(params.version, 1); return { decision: 'yes' };
      case 'collaboration.decision': approved = params.decision.decision === 'yes'; return 'executing';
      case 'collaboration.executing': assert(approved); return 'reviewing';
      case 'collaboration.reviewing': return 'done';
      default: throw Error(method);
    }
  }, signal());
  assert.equal(collaboration.filter(node => node === 'collaboration.wait').length, 1);

  let reachedApproval;
  const reached = new Promise(resolve => { reachedApproval = resolve; });
  const crashing = new GraphProcess(state);
  const thread = 'session:run:restart';
  const interrupted = crashing.run('collaboration.run', { thread }, async (method, _params, active) => {
    switch (method) {
      case 'collaboration.planning': return { route: 'confirmation' };
      case 'collaboration.confirmation': return { planVersion: 1 };
      case 'collaboration.wait': reachedApproval(); return await delay(30_000, null, { signal: active, ref: false });
      default: throw Error('Unexpected stage before process exit');
    }
  }, signal());
  const rejected = assert.rejects(interrupted, { name: 'WorkerInterrupted' });
  try { await Promise.race([reached, delay(40_000, undefined, { ref: false }).then(() => { throw Error('Checkpoint not reached'); })]); }
  finally { crashing.dispose(); }
  await rejected;
  let restoredApproval = 0;
  await graph.run('collaboration.run', { thread, start: 'confirmation', resume_confirmation: true, plan_version: 1 }, async (method, params) => {
    switch (method) {
      case 'collaboration.wait': assert.equal(params.planVersion, 1); restoredApproval++; return { decision: 'yes' };
      case 'collaboration.decision': assert.equal(params.decision.decision, 'yes'); return 'executing';
      case 'collaboration.executing': return 'reviewing';
      case 'collaboration.reviewing': return 'done';
      default: throw Error('Restore unexpectedly repeated ' + method);
    }
  }, signal());
  assert.equal(restoredApproval, 1);

  const recalled = { id: 'source-a', sourceId: 'file-a', libraryId: 'one', label: 'Known result', locator: 'L3', text: 'Qwen' };
  const retrieval = await graphRetrieval(graph, { query: 'Qwen', depth: 'deep', mode: 'hybrid', context: '', signal: signal() }, {
    retriever: { recall: async () => [[recalled]], parent: async () => 'parent', expand: async () => [],
      frequencies: async () => ({ count: 0, documents: new Map() }) },
    rewrite: { rewrite: async () => ({ queries: ['Qwen embedding'], hyde: 'embedding' }) },
    tokenize: text => text.split(' '), bridgeTokens: text => text.split(' '),
  });
  assert.deepEqual(retrieval.hits.map(hit => [hit.id, hit.parent]), [['source-a', 'parent']]);
  assert.equal(retrieval.expandedWithHyde, true);

  const cancelled = new AbortController();
  const waiting = graph.run('interaction.wait', { thread: 'session:run:cancelled' }, async (_, __, active) => {
    cancelled.abort();
    await delay(1_000, undefined, { signal: active });
  }, cancelled.signal);
  await assert.rejects(waiting, { name: 'AbortError' });
  await graph.run('state.delete', { thread: 'session' }, async () => undefined, signal());
  const db = new DatabaseSync(state, { readOnly: true });
  try { assert.equal(db.prepare('SELECT count(*) AS total FROM checkpoints').get().total, 0); }
  finally { db.close(); }
  console.log('Native Python LangGraph transport, tool deduplication, approval, collaboration, retrieval, cancellation and deletion passed.');
} finally { graph.dispose(); }
