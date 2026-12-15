import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { SqliteSessionStore } from '../packages/agent-core/src/sqlite-store';
import { canonicalArguments } from '../packages/agent-core/src/execution-state';
import { createHash } from 'node:crypto';
import type { AgentRecord, AgentEvent } from '../packages/agent-core/src/types';
import { PetMotionController } from '../src/pet/shared/locomotion';
import { parseSource, chunkSource, keywords } from '../src/main/knowledge/documents';

test('walking intro has zero displacement, and a complete run returns through a stop clip', () => {
  const engine = new PetMotionController({
    walking: { loopStart: 1.583, loopEnd: 7.5, stopEnd: 8.5, stride: 1 },
    running: { loopStart: 0, loopEnd: 9.958, stride: 1 },
  }, 1, 1);
  engine.roam([{ direction: 'right', distance: 165, run: true }]);
  const intro = engine.playback!;
  assert.equal(intro.state,'turn');
  for (let time = 0; time < 1.58; time += 1/24) assert.equal(engine.frame(intro.id,time),0);
  engine.ended(intro.id);
  const states = new Set<string>();
  let pixels = 0;
  for (let i = 0; i < 500 && engine.playback; i++) {
    const view = engine.playback;
    states.add(view.state);
    if (view.state === 'stop') engine.ended(view.id);
    else pixels += engine.frame(view.id, view.start + ((i/24) % (view.end-view.start)));
  }
  assert.deepEqual([...states], ['walk','run','stop']);
  assert.equal(pixels,165);
  assert.equal(engine.playback,undefined);
});

test('SQLite rebuild remains available after archive and redacts all payloads on session deletion', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(),'dragon-ledger-'));
  const file = path.join(dir,'core.db');
  const store = new SqliteSessionStore(file);
  const at = Date.now()-40*86400000;
  const agent: AgentRecord = { id:'session', sessionId:'session', rootId:'session', runId:'run', title:'private title', profileId:'test',
    status:'completed', phase:{kind:'completed'}, messages:[{ role:'user',text:'private payload' }],
    grant:{folders:[],origins:[],browserInput:false,terminal:false}, usage:{input:1,output:1}, requests:1, createdAt:at, updatedAt:at };
  const event: AgentEvent = { type:'agent',agent:{...agent,messages:[]},agentId:agent.id,sessionId:agent.sessionId,runId:agent.runId,time:at };
  const result = await store.commit(agent,event,{phase:'step'});
  assert.ok(result.traceId);
  assert.equal(await store.archive(),1);
  const db = new DatabaseSync(file);
  try { db.exec('DELETE FROM agents; DELETE FROM execution_projection'); } finally { db.close(); }
  assert.deepEqual(await store.rebuild('session'),[agent]);
  assert.equal((await store.history('session')).length,1);
  await store.append({ ...event, time:Date.now() });
  const late = await store.append({ ...event, time:at });
  assert.equal(await store.archive(),1);
  assert.deepEqual((await store.history('session',1)).map(item => item.seq),[late.seq]);
  await store.deleteSession('session');
  assert.deepEqual(await store.rebuild('session'),[]);
  const history = await store.history('session');
  assert.equal(history.at(-1)?.type,'session.deleted');
  assert.equal(JSON.stringify(history).includes('private'),false);
  store.close();
});

test('a dispatched side effect is blocked by its canonical arguments after a restart until reconciled', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(),'dragon-unknown-'));
  const file = path.join(dir,'core.db');
  const store = new SqliteSessionStore(file);
  const agent: AgentRecord = { id:'s', sessionId:'s', rootId:'s', runId:'r', title:'test', profileId:'profile',
    status:'running', messages:[], grant:{folders:[],origins:[],browserInput:false,terminal:false},
    usage:{input:0,output:0}, requests:0, createdAt:0, updatedAt:0 };
  const call = { id:'original', name:'write', arguments:'{"b":2,"a":1}' };
  const fingerprint = createHash('sha256').update(canonicalArguments({ a:1,b:2 })).digest('hex');
  const event = { type:'tool.started' as const, sessionId:'s', runId:'r', agentId:'s', time:Date.now(), call };
  const reservation = { sessionId:'s', runId:'r', agentId:'s', callId:call.id, name:call.name, fingerprint, state:'dispatched' as const };
  assert.ok(await store.reserveOperation(agent,event,reservation));
  assert.equal(await store.reserveOperation(agent,event,reservation),undefined);
  store.close();
  const reopened = new SqliteSessionStore(file);
  const next = { ...agent, runId:'new-run', id:'child' };
  assert.equal(await reopened.unresolvedOperation(next,call.name,fingerprint),true);
  assert.equal((await reopened.history('s')).at(-1)?.type,'tool.finished');
  assert.equal((await reopened.rebuild('s'))[0].status,'interrupted');
  await reopened.reconcile('s','r','s','original','verified-not-applied');
  assert.equal(await reopened.unresolvedOperation(next,call.name,fingerprint),false);
  const another = { ...reservation, callId:'confirmed' };
  await reopened.reserveOperation(agent,{...event,call:{...call,id:another.callId}},another);
  reopened.close();
  const verified=new SqliteSessionStore(file);
  await verified.reconcile('s','r','s','confirmed','verified-applied');
  assert.equal(await verified.unresolvedOperation(next,call.name,fingerprint),false);
  assert.equal((await verified.reconciledOperation(next,call.name,fingerprint))?.isError,false);
  assert.equal(await verified.reconciledOperation({...next,sessionId:'different-session'},call.name,fingerprint),undefined);
  verified.close();
});

test('local code and CSV parsing preserve symbols, locators, and quoted cells', async () => {
  const signal = new AbortController().signal;
  const code = await parseSource('sample.ts', Buffer.from('export function answer() { return "中文知识库"; }'),58321,signal);
  assert.ok(code.some(block=>block.section==='answer'&&block.locator.startsWith('L1')));
  const records = await parseSource('sample.csv',Buffer.from('name,value\n"quoted, cell","a\nb"\n'),58321,signal);
  assert.equal(records[1].locator,'Row 2');
  assert.match(records[1].text,/quoted, cell/);
  const chunks = chunkSource('sample.csv',records);
  assert.ok(chunks.every(chunk=>chunk.context.includes('sample.csv')));
  assert.ok(keywords('本地知识检索 walk_left').includes('知识'));
});
