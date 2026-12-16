import { dragonPlanSchema, validatePlanSteps } from '../shared/planning';
import { registerVision } from './vision-tool';
import { registerWebRead } from './web-read';
import { registerBasicTools } from './basic-tools';
import { randomUUID, createHash } from 'node:crypto';
import path from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { AgentRuntime, HttpModelAdapter, McpManager, ToolRegistry, type AgentRecord, type AgentStage, type ToolContext } from '../../packages/agent-core/src';
import { SqliteSessionStore } from '../../packages/agent-core/src/sqlite-store';
import { registerDeepSeekSearch } from './deepseek-search';
import { canonicalArguments } from '../../packages/agent-core/src/execution-state';
import { commandStdioIsolation } from './command-sandbox';
import { knowledgeReads } from './knowledge/tools';
import { tokenCost } from '../shared/token-pricing';
import { GraphProcess } from './graph-process';
const port = (process as any).parentPort;
const send = (value: unknown) => port.postMessage(value);
let engine: AgentRuntime, store: SqliteSessionStore, mcp: McpManager, registry: ToolRegistry;
let stateHome = '';
let archiveTimer: ReturnType<typeof setInterval> | undefined;
let graph: GraphProcess | undefined;
function checkpointPath(sessionId: string, checkpoint: string) {
  if(!/^[a-zA-Z0-9_-]+$/.test(sessionId)||!/^[a-zA-Z0-9_-]+$/.test(checkpoint))throw Error('无效上下文版本');
  return path.join(stateHome,'contexts',sessionId,`${checkpoint}.json`);
}
async function checkpoint(sessionId: string, id: string) {
  const filename=checkpointPath(sessionId,id);await mkdir(path.dirname(filename),{recursive:true});
  await writeFile(filename,JSON.stringify({sessionId,agent:await store.getAgent(sessionId)??null}),{flag:'wx'});
}
const replies = new Map<string, { resolve(value: any): void; reject(error: Error): void }>();
const external = new Map<string, { agent: AgentRecord; controller: AbortController; callId?:string }>();
function host(kind: string, agent: AgentRecord, params: unknown, signal: AbortSignal): Promise<any> {
  const id = randomUUID();
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const abort = () => { replies.delete(id); send({ withdraw: id }); reject(new Error('操作已取消。')); };
    const finish = () => signal.removeEventListener('abort', abort);
    replies.set(id, { resolve: v => { finish(); resolve(v); }, reject: e => { finish(); reject(e); } }); signal.addEventListener('abort', abort, { once: true });
    send({ request: id, kind, agent, params });
  });
}
async function interaction(kind: 'approval' | 'question', agent: AgentRecord, params: unknown, signal: AbortSignal) {
  if (!graph) return host(kind, agent, params, signal);
  let answer: unknown;
  let answered = false;
  await graph.run('interaction.wait', { thread: `${agent.sessionId}:${agent.runId}:input:${randomUUID()}` },
    async (method, _params, inputSignal) => {
      if (method !== 'interaction.answer' || answered) throw Error('审批或提问已处理。');
      answered = true;
      answer = await host(kind, agent, params, inputSignal);
      return 'handled';
    }, signal);
  if (!answered) throw Error('未收到审批或提问结果。');
  return answer;
}
function context(agent: AgentRecord, signal: AbortSignal, callId?:string): ToolContext {
  return { agent, signal, callId, approve: async (title, details) => {
    const id=randomUUID(),meta={agentId:agent.id,sessionId:agent.sessionId,runId:agent.runId,time:Date.now()};
    await store.append({...meta,type:'approval.requested',id,title,details});
    const allowed=await interaction('approval',agent,{id,title,details,callId},signal)===true&&!signal.aborted;
    await store.append({...meta,time:Date.now(),type:'approval.resolved',id,allowed}); return allowed;
  }, question: async questions => await interaction('question', agent, { questions }, signal) as Record<string,string> };
}
async function dispatch(method: string, args: any) {
  if (method === 'init') {
    stateHome = args.home;
    registry = new ToolRegistry(); store = new SqliteSessionStore(path.join(args.home, 'agent-core.db'));
    if (args.graphEnabled === true) {
      graph = new GraphProcess(path.join(stateHome, 'graph-state.db'), path.join(__dirname, '..', 'runtime', 'langgraph'));
      await graph.ping();
    }
    archiveTimer = setInterval(() => { void store.archive().catch(error => console.warn('执行日志归档失败', error)); }, 60_000);
    archiveTimer.unref();
    for (const d of args.definitions) registry.register({ name: d.name, description: d.description, parameters: d.inputSchema, planSafe: knowledgeReads.has(d.name) || ['pet_files_list','pet_files_read','pet_files_search','pet_task_scope','pet_attachment_read','pet_memory_read'].includes(d.name), parallelSafe: d.name.startsWith('pet_files_') && ['list','read','search'].some(s=>d.name.endsWith('_'+s)), approval: 'managed', effect: knowledgeReads.has(d.name) || d.name.startsWith('pet_files_') && ['list', 'read', 'search'].some(s => d.name.endsWith(`_${s}`)) || d.name === 'pet_task_scope' || d.name === 'pet_attachment_read' || d.name==='pet_memory_read' ? 'read' : 'unknown', execute: async (input, ctx) => {
      if (d.name.startsWith('pet_browser_') && ctx.agent.grant.approvalMode === 'ask' && !await ctx.approve(d.description, JSON.stringify(input))) return {isError:true,text:'用户拒绝了本次网页操作。'};
      const result = await host('tool', ctx.agent, { name: d.name, arguments: input }, ctx.signal);
      return { errorKind:result.errorKind, facts:result.facts, materialScopes:result.materialScopes, text: result.contentItems.filter((v: any) => v.type === 'inputText').map((v: any) => v.text).join('\n'), images: result.contentItems.filter((v: any) => v.type === 'inputImage').map((v: any) => v.imageUrl), isError: !result.success };
    } });
    registry.register({name:'plan_submit',description:'计划模式：保存完整可审核计划。questions 非空时不能确认执行。',parameters:dragonPlanSchema,planSafe:true,effect:'control',execute:async(args,ctx)=>{
      if(ctx.agent.grant.mode!=='plan'||ctx.agent.parentId)return {isError:true,text:'只有计划模式主 Agent 可以提交计划'};
      const problem=validatePlanSteps(args.steps as {id:string;dependsOn:string[]}[]);
      if(problem)return {isError:true,text:problem};
      await host('plan',ctx.agent,args,ctx.signal);return {text:'计划已保存；等待用户确认，不执行任何修改。'};
    }});
    engine = new AgentRuntime({
      scheduler: graph ? async ({ agent, concurrency, signal, step }) => {
        const attempt = new AbortController();
        const combined = AbortSignal.any([signal, attempt.signal]);
        const thread = [agent.sessionId, agent.runId, agent.id, randomUUID()].join(':');
        let active: Promise<unknown> | undefined;
        try {
          await graph!.run('agent.run', { thread, children_group: agent.parentId ? `${agent.sessionId}:${agent.runId}:${agent.roundId ?? 'root'}` : undefined, concurrency }, (method) => {
            const stage = method.slice('agent.'.length) as AgentStage;
            if (!['agent.context', 'agent.model', 'agent.tools', 'agent.evidence'].includes(method)) throw Error('未知编排节点。');
            if (active) throw Error('编排节点仍在运行。');
            const task = step(stage).finally(() => { if (active === task) active = undefined; });
            active = task;
            return task;
          }, combined);
        } catch (error) {
        if ((error as Error).name === 'WorkerInterrupted' && !signal.aborted) {
            engine.cancel(agent.sessionId, agent.parentId ? agent.id : undefined);
          }
          throw error;
        } finally {
          attempt.abort();
          await active?.catch(() => undefined);
        }
      } : undefined,
      estimateCost: (id, usage) => {
        const profile = args.profiles.find((value: import('../shared/contracts').ModelProfile) => value.id === id);
        if (!profile || profile.pricing && profile.pricing.currency !== 'USD') return undefined;
        return tokenCost(profile, { ...usage, reported: true, cacheRead: usage.cacheRead ?? 0 })?.high;
      },
      lazyTools:true, toolFilter:(tool,agent)=>tool.name!=='plan_submit'||agent.grant.mode==='plan'&&!agent.parentId, profiles: () => args.profiles, key: async id => args.keys[id], store, tools: registry, adapter: new HttpModelAdapter(), event: event => { if (event.type === 'agent') send({ event: 'core', data: { ...event, agent: { ...event.agent, messages: [] } } }); else send({ event: 'core', data: event }); }, approve: async (agent, request, signal) => await interaction('approval', agent, request, signal) === true, question: async (agent, questions, signal) => await interaction('question', agent, { questions }, signal) as Record<string,string> });
    registerBasicTools(registry); registerVision(registry,args.profiles); registerWebRead(registry);
    registerDeepSeekSearch(registry,args.profiles,args.selectedProfile,id=>args.keys[id]);
    mcp = new McpManager(registry, status => send({ event: 'mcp', data: status }), args.home, undefined,
      commandStdioIsolation(path.join(__dirname, '..', 'runtime', 'sandbox', 'CommandSandbox.exe')));
    await mcp.configure(args.mcp); return true;
  }
  if (method === 'run') { try{await checkpoint(args.sessionId,args.runId);}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;} return engine.run(args); }
  if (method === 'ping') return true;
  if (method === 'roundStatus' || method === 'roundUsage') {
    const agents = (await store.listAgents(args.sessionId)).filter(agent =>
      agent.runId === args.runId && agent.roundId === args.roundId);
    return method === 'roundStatus'
      ? agents.find(agent => agent.id === args.sessionId)?.status ?? null
      : agents.reduce((total, agent) => total + agent.requests, 0);
  }
  if (method === 'events') return store.history(args.sessionId,200);
  if (method === 'reconcile') {
    if (args.outcome !== 'verified-applied' && args.outcome !== 'verified-not-applied') throw new Error('无效的核对结果。');
    await store.reconcile(args.sessionId, args.runId, args.agentId, args.callId, args.outcome);
    return true;
  }
  if (method === 'delete') {
    await graph?.run('state.delete', { thread: args.sessionId }, async () => undefined, AbortSignal.timeout(15000));
    await store.deleteSession(args.sessionId);
    return true;
  }
  if (method === 'checkpoint') { await checkpoint(args.sessionId,args.checkpoint); return true; }
  if (method === 'restore') {
    const saved=JSON.parse(await readFile(checkpointPath(args.sessionId,args.checkpoint),'utf8'));
    if(saved.sessionId!==args.sessionId || saved.agent && (saved.agent.id!==args.sessionId||saved.agent.sessionId!==args.sessionId))throw Error('上下文版本不属于当前聊天');
    if(saved.agent)await store.putAgent({...saved.agent,status:'completed'});
    else store.resetAgent(args.sessionId);
    return true;
  }
  if (method === 'mcpReconnect') { await mcp.configure(args); return true; }
  if (method === 'approveTool') {
    const scope = external.get(args.sessionId);
    if (!scope) return engine.approveTool(args.sessionId, args.agentId, args.title, args.details);
    return context(scope.agent, scope.controller.signal,scope.callId).approve(args.title, args.details);
  }
  if (method === 'cancel') { engine.cancel(args.sessionId, args.agentId); if (!args.agentId) external.get(args.sessionId)?.controller.abort(); return true; }
  if (method === 'bind') {
    const agent: AgentRecord = { id: 'codex:' + args.id, rootId: args.id, runId: args.runId, sessionId: args.id, title: 'Codex 工具通道', profileId: '', grant: args.grant, messages: [], status: 'running', requests: 0, usage: { input: 0, output: 0 }, createdAt: Date.now(), updatedAt: Date.now() };
    external.set(args.id, { agent, controller: new AbortController() });
    return registry.schemas().filter(d => !d.name.startsWith('agent_') && !['plan_submit', 'ask_user', 'todo_write', 'attachment_read', 'image_analyze', 'tool_search', 'tool_load'].includes(d.name));
  }
  if (method === 'tool') {
    const scope = external.get(args.id);
    if (!scope) throw new Error('工具会话未连接。');
    if (!registry.schemas().some(d => d.name === args.name) || /^(agent_|plan_submit$|ask_user$|todo_write$|attachment_read$|image_analyze$|tool_search$|tool_load$)/.test(args.name)) throw new Error('工具不在此通道的范围内。');
    const agent = scope.agent;
    const callId = String(args.callId);
    const fingerprint = createHash('sha256').update(canonicalArguments(args.arguments)).digest('hex');
    const current = await store.operation(agent,callId);
    if (current) {
      if (current.name !== args.name || current.fingerprint !== fingerprint) throw new Error('同一工具编号的参数不一致。');
      if (current.state === 'finished') return current.result;
      return { text: '重复工具请求已拦截，原操作还在执行或结果未知。', isError: true, errorKind: 'unknown' };
    }
    if (registry.effect(args.name) !== 'read' && await store.unresolvedOperation(agent,args.name,fingerprint)) {
      return { text: '先前相同操作的结果未知，请先核对。', isError: true, errorKind: 'denied' };
    }
    if (registry.effect(args.name) !== 'read') {
      const reconciled = await store.reconciledOperation(agent,args.name,fingerprint);
      if (reconciled) return reconciled;
    }
    const identity = { sessionId: agent.sessionId, agentId: agent.id, runId: agent.runId, callId, name: args.name, fingerprint };
    const info = { agentId: agent.id, sessionId: agent.sessionId, runId: agent.runId, time: Date.now() };
    const entry = await store.reserveOperation(agent, { ...info, type: 'tool.started', call: { id: callId, name: args.name, arguments: JSON.stringify(args.arguments) } }, { ...identity, state: 'dispatched' });
    if (!entry) return { text: '重复工具请求已拦截。', isError: true, errorKind: 'unknown' };
    scope.callId = callId;
    let result;
    try { result = await registry.call(args.name, args.arguments, context(agent, scope.controller.signal, callId)); }
    catch { result = { text: '工具执行中断，结果未知。', isError: true, errorKind: 'unknown' as const }; }
    finally { scope.callId = undefined; }
    await store.commit(agent, { ...info, time: Date.now(), type: 'tool.finished', callId, result }, { phase: 'after-tool', callId }, { ...identity, state: 'finished', result });
    return result;
  }
  if (method === 'unbind') { external.get(args.id)?.controller.abort(); external.delete(args.id); return true; }
  if (method === 'dispose') { clearInterval(archiveTimer); await engine?.dispose(); graph?.dispose(); await mcp?.dispose(); store?.close(); return true; }
  throw new Error('未知内核操作。');
}
port.on('message', async ({ data }: any) => {
  if (data.reply) { const p = replies.get(data.reply); replies.delete(data.reply); if (data.error) p?.reject(new Error(data.error)); else p?.resolve(data.result); return; }
  try { send({ id: data.id, result: await dispatch(data.method, data.params ?? {}) }); }
  catch (error) { send({ id: data.id, error: (error as Error).message }); }
});
send({ event: 'ready' });
