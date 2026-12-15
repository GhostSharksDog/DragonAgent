import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { RetrievalPipeline, type Passage } from '../packages/knowledge-core/src/index';
import { initialState, Store } from '../src/main/store';
import { applySnapshotPatch, diffSnapshot } from '../src/shared/snapshot-patch';
import type { AgentSession, Snapshot } from '../src/shared/contracts';

test('multi-hop expands an intermediate technical term and returns source passages', async () => {
  const passage = (id: string, text: string): Passage => ({
    id, sourceId: id, libraryId: 'allowed', label: id + '.md', locator: 'L1', text,
  });
  const seed = passage('runtime', 'restore verifies idempotency-key');
  const middle = passage('ledger', 'idempotency-key maps to durable receipt-token');
  const end = passage('receipt', 'receipt-token confirms the original write');
  const pipeline = new RetrievalPipeline({
    tokenize: text => text.split(/\W+/), bridgeTokens: text => text.split(' '),
    rewrite: { rewrite: async () => { throw new Error('Multi-hop should start from actual evidence'); } },
    retriever: {
      recall: async () => [[seed]],
      frequencies: async terms => ({ count: 100, documents: new Map(terms.map(term => [term,term.endsWith('-key') || term.endsWith('-token') ? 2 : 0])) }),
      expand: async (terms,visited) => terms.map(term => (term === 'idempotency-key' ? [middle] : [end]).filter(hit => !visited.has(hit.id))),
      parent: async hit => hit.text,
    },
  });
  const result = await pipeline.search({ query:'restore', context:'', depth:'multihop', mode:'hybrid', maxHops:2, signal:new AbortController().signal });
  assert.deepEqual(result.hits.map(hit => hit.id),['runtime','ledger','receipt']);
  assert.deepEqual(result.trace.links,[
    { from:'runtime', to:'ledger', term:'idempotency-key' },
    { from:'ledger', to:'receipt', term:'receipt-token' },
  ]);
  assert.equal(result.trace.stop,'limit');
  const automatic = await pipeline.search({ query:'restore', context:'', depth:'auto', mode:'hybrid', signal:new AbortController().signal });
  assert.deepEqual(automatic.hits.map(hit => hit.id),['runtime']);
});

test('stream snapshot carries the changed message tail and preserves untouched sessions', () => {
  const first: AgentSession['messages'][number] = { id:'u', role:'user', text:'Hi', createdAt:1 };
  const reply: AgentSession['messages'][number] = { id:'a', role:'assistant', text:'Hel', createdAt:2, partial:true };
  const a = { id:'a', messages:[first,reply], tools:[], pending:[] } as unknown as AgentSession;
  const b = { ...a, id:'b' };
  const before = { revision:5, sessions:[a,b], workbenchPage:'chat' } as Snapshot;
  const after = { ...before, revision:8, workbenchPage:undefined, sessions:[{...a,messages:[first,{...reply,text:'Hello'}]}, b] };
  const patch = diffSnapshot(before,after);
  assert.equal(patch.sessions.length,1);
  assert.deepEqual(patch.sessions[0].messages,{ prefix:1, items:[after.sessions[0].messages[1]] });
  const applied = applySnapshotPatch(before,patch);
  assert.deepEqual(applied,after);
  assert.equal(applied?.sessions[1],b);
  assert.equal(applySnapshotPatch({...before,revision:4},patch),undefined);
  const removal = { ...after, revision:9, sessions:[b] };
  assert.deepEqual(applySnapshotPatch(after,diffSnapshot(after,removal)),removal);
});

test('the version-five workspace migrates atomically with its conversations and encrypted records', async () => {
  const folder = await mkdtemp(path.join(tmpdir(),'dragon-090-migration-'));
  const state = initialState();
  const session = {
    id:'a', status:'running', title:'已有对话', draft:'保留草稿', tools:[],
    messages:[{ id:'one', role:'user', text:'迁移', createdAt:1, sequence:1 }],
    pending:[], knowledgeIds:['library'],
  } as unknown as AgentSession;
  state.sessions.push(session);
  state.selectedSessionId = session.id;
  const initial = new Store(folder);
  initial.close();
  const legacy = new DatabaseSync(path.join(folder,'dragonagent.db'));
  legacy.prepare('INSERT INTO app_state VALUES(1,5,?)').run(JSON.stringify(state));
  legacy.prepare('INSERT INTO secrets VALUES(?,?)').run('vendor',new Uint8Array([7,8,9]));
  legacy.close();

  const upgraded = new Store(folder);
  try {
    const loaded = upgraded.load();
    assert.equal(loaded.sessions[0].status,'interrupted');
    assert.equal(loaded.sessions[0].draft,'保留草稿');
    assert.deepEqual(loaded.sessions[0].messages,session.messages);
    assert.deepEqual(upgraded.secret('vendor'),new Uint8Array([7,8,9]));
    assert.ok((await readdir(folder)).some(file => /\.v5-\d+\.bak$/.test(file)));
    assert.deepEqual(upgraded.load().sessions[0].knowledgeIds,['library']);
  } finally { upgraded.close(); }
});
