import { useEffect, useState } from 'react';
import type { Action, AgentSession, Snapshot } from '../shared/contracts';
import type { AgentEvent } from '../../packages/agent-core/src/types';
import { DEFAULT_KNOWLEDGE, type KnowledgeHit, type KnowledgeLibrary, type KnowledgeMemory, type KnowledgeSource } from '../shared/knowledge';
import './knowledge.css';

type Act = (action: Action) => Promise<unknown>;
type Status = { libraries: KnowledgeLibrary[]; configured: boolean; parserReady?: boolean; resumableIndexes?: string[]; error?: string; status: { state: string; done: number; total: number; errors: string[] } };

export function KnowledgePage({ state, session, act }: { state: Snapshot; session?: AgentSession; act: Act }) {
  const [settings, setSettings] = useState({ ...DEFAULT_KNOWLEDGE, ...state.settings.knowledge });
  const [password, setPassword] = useState('');
  const [key, setKey] = useState('');
  const [service, setService] = useState<Status>();
  const [libraryId, selectLibrary] = useState('');
  const [sources, setSources] = useState<KnowledgeSource[]>([]);
  const [chunks, setChunks] = useState<{ sourceId: string; values: { id: string; locator: string; text: string; context: string }[] }>();
  const [memories, setMemories] = useState<KnowledgeMemory[]>([]);
  const [name, setName] = useState('');
  const [cloud, setCloud] = useState(false);
  const [consent, setConsent] = useState(false);
  const [query, setQuery] = useState('');
  const [depth, setDepth] = useState<'fast'|'normal'|'deep'>('fast');
  const [hits, setHits] = useState<KnowledgeHit[]>([]);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState<{ id: string; text: string }>();
  const selected = service?.libraries.find(library => library.id === libraryId);

  const refresh = async (id = libraryId) => {
    const status = await act({ type: 'knowledge.status' }) as Status;
    setService(status);
    if (!id || !status.libraries.some(library => library.id === id)) {
      selectLibrary(status.libraries[0]?.id ?? '');
      setSources([]);
      setMemories([]);
      return;
    }
    const [documents, facts] = await Promise.all([act({ type: 'knowledge.sources', libraryId: id }), act({ type: 'knowledge.memories', libraryId: id })]);
    setSources(documents as KnowledgeSource[]);
    setMemories(facts as KnowledgeMemory[]);
  };
  useEffect(() => {
    let cancelled = false;
    const refreshStatus = () => { void refresh(libraryId).catch(reason => { if (!cancelled) setError(String(reason)); }); };
    refreshStatus();
    const timer = setInterval(refreshStatus, 2800);
    return () => { cancelled = true; clearInterval(timer); };
  }, [libraryId, act]);

  const apply = async (operation: () => Promise<unknown>, message?: string) => {
    setBusy(true); setError(''); setNotice('');
    try {
      await operation();
      if (message) setNotice(message);
      await refresh();
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusy(false); }
  };
  const attachment = session?.knowledgeIds?.includes(libraryId);
  return <section className="knowledge-page">
    <header><h2>知识库</h2><p>离线导入文档和代码。将知识库关联到会话后，Agent 可按需检索。</p></header>
    {error && <p role="alert" className="knowledge-error">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    <details className="knowledge-card" open={!service?.configured || !!service?.error}>
      <summary>本地服务与模型</summary>
      {service?.error && service.configured && <p role="status">{service.error}</p>}
      {service?.configured && !service.error && <p role="status">{service.parserReady ? 'PostgreSQL 与文档解析器已连接。' : 'PostgreSQL 已连接。Office 和 PDF 导入需要启动文档解析器。'}</p>}
      <form className="knowledge-form" onSubmit={event => {
        event.preventDefault();
        void apply(async () => {
          await act({ type: 'knowledge.configure', settings, password, dashscopeKey: key });
          setPassword(''); setKey('');
        }, '配置已保存，凭据已加密。');
      }}>
        <label><input type="checkbox" checked={settings.enabled} onChange={event => setSettings({ ...settings, enabled: event.target.checked })}/> 启用知识库</label>
        <label>PostgreSQL 端口<input type="number" value={settings.port} onChange={event => setSettings({ ...settings, port: +event.target.value })}/></label>
        <label>数据库<input value={settings.database} onChange={event => setSettings({ ...settings, database: event.target.value })}/></label>
        <label>数据库用户<input value={settings.user} onChange={event => setSettings({ ...settings, user: event.target.value })}/></label>
        <label>数据库密码<input type="password" value={password} onChange={event => setPassword(event.target.value)} autoComplete="new-password" placeholder="留空保留原值"/></label>
        <label>文档解析端口<input type="number" value={settings.parserPort} onChange={event => setSettings({ ...settings, parserPort: +event.target.value })}/></label>
        <label>llama-server.exe<input value={settings.llamaPath} onChange={event => setSettings({ ...settings, llamaPath: event.target.value })}/></label>
        <label>Qwen3-Embedding GGUF<input value={settings.embeddingPath} onChange={event => setSettings({ ...settings, embeddingPath: event.target.value })}/></label>
        <label>Qwen3-1.7B GGUF<input value={settings.assistantPath} onChange={event => setSettings({ ...settings, assistantPath: event.target.value })}/></label>
        <label>百炼密钥（可选）<input type="password" value={key} onChange={event => setKey(event.target.value)} autoComplete="new-password" placeholder="留空保留原值"/></label>
        <button disabled={busy}>保存配置</button>
      </form>
    </details>
    {service?.configured && !service.error && <>
      <form className="knowledge-card knowledge-row" onSubmit={event => {
        event.preventDefault();
        void apply(async () => {
          const id = await act({ type: 'knowledge.create', name, provider: cloud ? 'dashscope' : 'local', sessionId: session?.id, confirmCloud: consent });
          setName(''); if (typeof id === 'string') selectLibrary(id);
        });
      }}>
        <input aria-label="知识库名称" value={name} onChange={event => setName(event.target.value)} placeholder="知识库名称" maxLength={80} required/>
        <label><input type="checkbox" checked={cloud} onChange={event => setCloud(event.target.checked)}/> 使用百炼向量</label>
        {cloud && <label><input type="checkbox" checked={consent} onChange={event => setConsent(event.target.checked)}/> 允许向百炼发送该库片段和查询</label>}
        <button disabled={busy || cloud && !consent}>新建知识库</button>
      </form>
      <div className="knowledge-row">
        <select aria-label="选择知识库" value={libraryId} onChange={event => { selectLibrary(event.target.value); setHits([]); setChunks(undefined); setRevision(undefined); }}>
          <option value="">选择知识库</option>
          {service.libraries.map(library => <option key={library.id} value={library.id}>{library.name}</option>)}
        </select>
        {selected && session && <button disabled={busy || !['idle','completed','error','cancelled','paused','interrupted'].includes(session.status)}
          onClick={() => void apply(() => act({ type: 'knowledge.attach', sessionId: session.id, ids: attachment
            ? (session.knowledgeIds ?? []).filter(id => id !== libraryId) : [...(session.knowledgeIds ?? []),libraryId] }))}>
          {attachment ? '取消关联当前会话' : '关联当前会话'}
        </button>}
        {selected && <button disabled={busy} onClick={() => void apply(() => act({ type: 'knowledge.cloudRevoke', libraryId }), '此库的云端聊天授权已撤销。')}>撤销云端聊天授权</button>}
      </div>
      {selected && <>
        <section className="knowledge-card">
          <h3>来源</h3>
          <div className="knowledge-row">
            {([['files','导入文件'],['directory','索引文档目录'],['repository','索引代码仓库']] as const).map(([from,label]) => (
              <button key={from} disabled={busy || service.status.state === 'indexing'} onClick={() => void apply(() => act({ type: 'knowledge.index', libraryId, from }))}>{label}</button>
            ))}
            {service.status.state === 'indexing' && <button onClick={() => void apply(() => act({ type: 'knowledge.cancel' }))}>停止索引</button>}
            {service.resumableIndexes?.includes(libraryId) && service.status.state !== 'indexing' && <button disabled={busy}
              onClick={() => void apply(() => act({ type:'knowledge.retryIndex', libraryId }))}>继续上次索引</button>}
            <button disabled={busy || service.status.state === 'indexing'} onClick={() => {
              if (window.confirm('清空此知识库的文件索引？项目记忆保留，原始文件不会被删除。')) {
                void apply(() => act({ type: 'knowledge.resetSources', libraryId }), '文件索引已清空，可以使用新的向量模型重新导入。');
              }
            }}>清空索引</button>
          </div>
          {service.status.state !== 'idle' && <p role="status">索引 {service.status.done} / {service.status.total} · {({ indexing:'进行中',completed:'完成',failed:'部分文件未完成',cancelled:'已取消' } as Record<string,string>)[service.status.state]}</p>}
          {service.status.errors.map((failure,index) => <p className="knowledge-error" key={index}>{failure}</p>)}
          <ul>{sources.map(source => <li key={source.id}><span>{source.label} · {source.chunks} 个片段</span>
            <button disabled={busy} onClick={() => void apply(async () => {
              const values = await act({ type: 'knowledge.sourcePreview', libraryId, sourceId: source.id }) as NonNullable<typeof chunks>['values'];
              setChunks({ sourceId: source.id, values });
            })}>查看解析片段</button>
            <button disabled={busy} onClick={() => {
            if (window.confirm('移除此来源及其索引？')) void apply(() => act({ type: 'knowledge.removeSource', libraryId, sourceId: source.id }));
          }}>移除</button></li>)}</ul>
          {chunks && sources.some(source => source.id === chunks.sourceId) && <div>
            <button onClick={() => setChunks(undefined)}>关闭片段预览</button>
            {chunks.values.map(chunk => <details key={chunk.id}><summary>{chunk.locator}</summary><small>{chunk.context}</small><p>{chunk.text}</p></details>)}
          </div>}
        </section>
        <form className="knowledge-card" onSubmit={event => {
          event.preventDefault();
          void apply(async () => {
            const result = await act({ type: 'knowledge.preview', libraryId, query, depth }) as { hits: KnowledgeHit[]; notice?: string };
            setHits(result.hits);
            if (result.notice) setNotice(result.notice);
            else if (!result.hits.length) setNotice('没有找到匹配的资料。');
          });
        }}>
          <h3>检索预览</h3>
          <div className="knowledge-row"><input value={query} maxLength={1000} onChange={event => setQuery(event.target.value)} placeholder="检索问题" required/>
            <select aria-label="检索深度" value={depth} onChange={event => setDepth(event.target.value as typeof depth)}>
              <option value="fast">快速</option><option value="normal">改写与扩展</option><option value="deep">深度检索</option>
            </select>
            <button disabled={busy}>检索</button>
          </div>
          {hits.map(hit => <details key={hit.id}><summary>{hit.label} · {hit.locator}</summary><p>{hit.text}</p>
            <button type="button" onClick={() => void apply(() => act({ type: 'knowledge.openSource', libraryId, chunkId: hit.id }))}>打开原文件</button>
          </details>)}
        </form>
        <section className="knowledge-card">
          <h3>项目记忆</h3>
          <label><input type="checkbox" checked={selected.automaticMemory} disabled={busy || !selected.workspace} onChange={event => void apply(() => act({
            type: 'knowledge.memoryAuto', libraryId, enabled: event.target.checked,
          }))}/> 自动保存已确认的低敏感项目事实</label>
          <ul>{memories.map(memory => <li key={memory.id}><details><summary>{memory.state === 'pending' ? '待审核 · ' : memory.state === 'superseded' ? '旧版本 · ' : ''}{memory.text}</summary><p>{memory.kind} · {memory.evidence}</p>
            {memory.expiresAt && <small>有效期至 {new Date(Number(memory.expiresAt)).toLocaleDateString('zh-CN')}</small>}
          </details>
            {memory.state === 'pending' && <button disabled={busy} onClick={() => void apply(() => act({ type: 'knowledge.memoryChange', libraryId, id: memory.id, operation: 'accept' }))}>接受</button>}
            <button disabled={busy} onClick={() => void apply(() => act({ type: 'knowledge.memoryChange', libraryId, id: memory.id, operation: 'delete' }))}>删除</button>
            {memory.state === 'accepted' && <button disabled={busy} onClick={() => void apply(() => act({ type: 'knowledge.memoryChange', libraryId, id: memory.id, operation: 'undo' }))}>移回待审核</button>}
            <button disabled={busy} onClick={() => setRevision({ id: memory.id, text: memory.text })}>修订</button>
          </li>)}</ul>
          {revision && <form onSubmit={event => {
            event.preventDefault();
            void apply(async () => {
              await act({ type:'knowledge.memoryRevise', libraryId, id: revision.id, text: revision.text });
              setRevision(undefined);
            },'已提出修订版本，等待审核。');
          }}>
            <textarea aria-label="修订后的记忆" maxLength={1000} value={revision.text} onChange={event => setRevision({ ...revision, text: event.target.value })}/>
            <button disabled={busy || !revision.text.trim()}>提交修订</button>
            <button type="button" onClick={() => setRevision(undefined)}>取消</button>
          </form>}
        </section>
        <button disabled={busy} onClick={() => { if (window.confirm('删除当前知识库及全部索引和记忆？')) void apply(() => act({ type: 'knowledge.delete', libraryId })); }}>删除此知识库</button>
      </>}
    </>}
  </section>;
}

export function ExecutionInspector({ session, act }: { session: AgentSession; act: Act }) {
  const [events, setEvents] = useState<AgentEvent[]>();
  const [error, setError] = useState('');
  const refresh = () => { void act({ type: 'execution.events', id: session.id }).then(value => setEvents(value as AgentEvent[]), reason => setError(String(reason))); };
  useEffect(() => { setEvents(undefined); setError(''); }, [session.id]);
  if (session.readOnly) return null;
  const reconciled = new Set(events?.flatMap(event => event.type === 'tool.reconciled' ? [event.runId + ':' + event.agentId + ':' + event.callId] : []));
  const reconcile = (event: Extract<AgentEvent, { type: 'tool.finished' }>, outcome: 'verified-applied' | 'verified-not-applied') => {
    if (!window.confirm(outcome === 'verified-applied' ? '确认你已核对，这次操作确实发生？' : '确认你已核对，这次操作没有发生？后续才可以重新提交。')) return;
    void act({ type: 'execution.reconcile', id: session.id, runId: event.runId, agentId: event.agentId, callId: event.callId, outcome })
      .then(refresh, reason => setError(String(reason)));
  };
  return <details className="knowledge-card execution-log" onToggle={event => { if (event.currentTarget.open && !events) refresh(); }}>
    <summary>执行记录</summary>
    {session.backend === 'dragon' && !session.collaboration?.enabled && ['paused','interrupted'].includes(session.status) &&
      <button onClick={() => void act({ type: 'execution.resume', id: session.id, commandId: crypto.randomUUID() }).catch(reason => setError(String(reason)))}>从检查点继续</button>}
    <button onClick={refresh}>刷新</button>
    {error && <p role="alert">{error}</p>}
    {events && <ol>{events.filter(event => ['request','tool.finished','approval.resolved','notice'].includes(event.type)).slice(-40).reverse().map(event => (
      <li key={event.seq ?? event.eventId}>
        <span>{new Date(event.time).toLocaleTimeString()} · {event.type === 'request' ? '模型请求' : event.type === 'tool.finished' ? '工具结果' : event.type === 'approval.resolved' ? '审批结束' : '提醒'}</span>
        {event.type === 'request' && <span>{event.attempt.status} {event.attempt.usage ? '· ' + (event.attempt.usage.input + event.attempt.usage.output) + ' tokens' : ''}</span>}
        {event.type === 'tool.finished' && <span>{event.result?.errorKind === 'unknown' ? '结果未知' : event.result?.isError ? '失败' : '完成'}</span>}
        {event.type === 'tool.finished' && event.result?.errorKind === 'unknown' && !reconciled.has(event.runId + ':' + event.agentId + ':' + event.callId) &&
          !['running', 'waiting', 'stopping'].includes(session.status) && <>
          <button onClick={() => reconcile(event, 'verified-applied')}>已核对，操作已发生</button>
          <button onClick={() => reconcile(event, 'verified-not-applied')}>已核对，操作未发生</button>
          </>}
        {event.traceId && <small title={event.traceId}>Trace {event.traceId.slice(0,10)}</small>}
      </li>
    ))}</ol>}
  </details>;
}
