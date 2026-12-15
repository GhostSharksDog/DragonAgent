import { useCallback, useEffect, useRef, useState } from 'react';
import { FileMark } from './Brand';
import { Icon } from './Icons';
import type { Action, AgentSession, Snapshot } from '../shared/contracts';
import type { AgentEvent } from '../../packages/agent-core/src/types';
import { DEFAULT_KNOWLEDGE, type KnowledgeHit, type KnowledgeIndexStatus, type KnowledgeRetrievalTrace, type KnowledgeLibrary, type KnowledgeMemory, type KnowledgeSource } from '../shared/knowledge';
import './knowledge.css';

type Act = (action: Action) => Promise<unknown>;
type Status = { libraries: KnowledgeLibrary[]; configured: boolean; parserReady?: boolean; resumableIndexes?: string[]; error?: string; status: KnowledgeIndexStatus };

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
  const [depth, setDepth] = useState<'fast'|'normal'|'deep'|'multihop'|'auto'>('fast');
  const [trace, setTrace] = useState<KnowledgeRetrievalTrace>();
  const [retrievalMode, setRetrievalMode] = useState<'hybrid'|'bm25'>('hybrid');
  const [hits, setHits] = useState<KnowledgeHit[]>([]);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState<{ id: string; text: string }>();
  const [tab, setTab] = useState<'sources'|'search'|'relations'|'memory'>('sources');
  const [showCreate, setShowCreate] = useState(false);
  const [showEnvironment, setShowEnvironment] = useState(false);
  const refreshSequence = useRef(0);
  const selected = service?.libraries.find(library => library.id === libraryId);

  const refresh = useCallback(async (id = libraryId) => {
    const revision = ++refreshSequence.current;
    const status = await act({ type: 'knowledge.status' }) as Status | undefined;
    if (revision !== refreshSequence.current || !status) return;
    setService(status);
    if (!id || !status.libraries.some(library => library.id === id)) return;
    const documents = tab === 'sources' ? await act({ type: 'knowledge.sources', libraryId: id }) : undefined;
    const facts = tab === 'memory' ? await act({ type: 'knowledge.memories', libraryId: id }) : undefined;
    if (revision !== refreshSequence.current) return;
    if (Array.isArray(documents)) setSources(documents as KnowledgeSource[]);
    if (Array.isArray(facts)) setMemories(facts as KnowledgeMemory[]);
  }, [act, libraryId, tab]);
  const indexState = state.knowledgeIndex?.state;
  useEffect(() => {
    void refresh();
    return () => { refreshSequence.current++; };
  }, [refresh, indexState]);
  const chooseLibrary = (id: string) => {
    refreshSequence.current++; selectLibrary(id); setTab('sources'); setSources([]); setMemories([]);
    setHits([]); setTrace(undefined); setChunks(undefined); setRevision(undefined); setQuery(''); setNotice(''); setError('');
  };
  const indexStatus = state.knowledgeIndex ?? service?.status;
  const libraryIndex = indexStatus?.libraryId === libraryId ? indexStatus : undefined;
  const apply = async (operation: () => Promise<unknown>, message?: string) => {
    setBusy(true); setError(''); setNotice('');
    try {
      if (await operation() === undefined) return;
      if (message) setNotice(message);
      await refresh();
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusy(false); }
  };
  const attachment = session?.knowledgeIds?.includes(libraryId);
  return <section className="knowledge-page">
    <header className="knowledge-header">
      <div className="knowledge-heading"><span className="file-mark"><Icon name="library" size={22}/></span>
        <div>{selected && <button className="plain knowledge-back" disabled={busy} onClick={() => chooseLibrary("")}>知识库</button>}
        <h2>{selected?.name ?? "知识库"}</h2></div></div>
      <div className="knowledge-row">
        <button aria-label="环境设置" title="环境设置" onClick={() => setShowEnvironment(!showEnvironment)}><Icon name="settings" size={18}/></button>
        {!selected && service?.configured && !service.error && <button className="primary" onClick={() => setShowCreate(!showCreate)}><Icon name="plus" size={17}/>新建知识库</button>}
        <button aria-label="刷新知识服务" title="刷新知识服务" onClick={() => void refresh()}><Icon name="refresh" size={17}/></button>
      </div>
    </header>
    {service?.error && service.configured && <p role="alert" className="knowledge-error">{service.error}</p>}
    {!selected && service?.configured && !service.error && !showCreate && <div className="library-grid">
      {service.libraries.map(library => <button className="library-tile" key={library.id} disabled={busy} onClick={() => chooseLibrary(library.id)}>
        <span className="file-mark"><Icon name={library.workspace ? "code" : "book"} size={22}/></span>
        <strong>{library.name}</strong><small>{library.provider === "local" ? "本地向量" : "百炼向量"}{library.sourceCount !== undefined && " · " + library.sourceCount + " 个文件"}</small>
      </button>)}
      {!service.libraries.length && <div className="knowledge-empty"><Icon name="library" size={34}/><strong>还没有知识库</strong><span>创建后可导入文档或代码。</span></div>}
    </div>}
    {service && !service.configured && !showEnvironment && <div className="knowledge-empty"><Icon name="database" size={34}/><strong>知识服务未启用</strong><button className="primary" onClick={() => setShowEnvironment(true)}>配置本地服务</button></div>}
    {error && <p role="alert" className="knowledge-error">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {showEnvironment && <section className="knowledge-card"><div className="section-title"><h3>本地服务与模型</h3><button aria-label="关闭环境设置" onClick={() => setShowEnvironment(false)}><Icon name="close" size={17}/></button></div>
      {service?.error && service.configured && <p role="status">{service.error}</p>}
      {service?.configured && !service.error && <p role="status">{service.parserReady ? 'PostgreSQL 与文档解析器已连接。' : 'PostgreSQL 已连接。Office 和 PDF 导入需要启动文档解析器。'}</p>}
      <form className="knowledge-form" onSubmit={event => {
        event.preventDefault();
        void apply(async () => {
          if (await act({ type: 'knowledge.configure', settings, password, dashscopeKey: key }) !== true) return undefined;
          setPassword(''); setKey(''); return true;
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
    </section>}
    {service?.configured && !service.error && <>
      {showCreate && !selected && <form className="knowledge-card knowledge-row" onSubmit={event => {
        event.preventDefault();
        void apply(async () => {
          const id = await act({ type: 'knowledge.create', name, provider: cloud ? 'dashscope' : 'local', sessionId: session?.id, confirmCloud: consent });
          if (typeof id !== 'string') return undefined;
          setName(''); setShowCreate(false); chooseLibrary(id); return true;
        });
      }}>
        <input aria-label="知识库名称" value={name} onChange={event => setName(event.target.value)} placeholder="知识库名称" maxLength={80} required/>
        <label><input type="checkbox" checked={cloud} onChange={event => setCloud(event.target.checked)}/> 使用百炼向量</label>
        {cloud && <label><input type="checkbox" checked={consent} onChange={event => setConsent(event.target.checked)}/> 允许向百炼发送该库片段和查询</label>}
        <button disabled={busy || cloud && !consent}>新建知识库</button>
      </form>}
      {selected && <div className="knowledge-row">
        {selected && session && <button disabled={busy || !['idle','completed','error','cancelled','paused','interrupted'].includes(session.status)}
          onClick={() => void apply(() => act({ type: 'knowledge.attach', sessionId: session.id, ids: attachment
            ? (session.knowledgeIds ?? []).filter(id => id !== libraryId) : [...(session.knowledgeIds ?? []),libraryId] }))}>
          {attachment ? '取消关联当前会话' : '关联当前会话'}
        </button>}
        {selected && <button disabled={busy} onClick={() => void apply(() => act({ type: 'knowledge.cloudRevoke', libraryId }), '此库的云端聊天授权已撤销。')}>撤销云端聊天授权</button>}
      </div>}
      {selected && <>
        <nav className="knowledge-tabs" aria-label="知识库页面">{([["sources","文件","file"],["search","检索","search"],["relations","关联","network"],["memory","记忆","history"]] as const).map(([id,label,icon]) => <button key={id} aria-pressed={tab===id} disabled={busy} onClick={() => {setTab(id);setNotice("");}}><Icon name={icon} size={17}/>{label}</button>)}</nav>
        {tab==="sources" && <section className="knowledge-card">
          <div className="knowledge-row">
            {([['files','导入文件'],['directory','索引文档目录'],['repository','索引代码仓库']] as const).map(([from,label]) => (
              <button key={from} disabled={busy || indexStatus?.state === 'indexing'} onClick={() => void apply(() => act({ type: 'knowledge.index', libraryId, from }))}>{label}</button>
            ))}
            {libraryIndex?.state === 'indexing' && <button onClick={() => void apply(() => act({ type: 'knowledge.cancel' }))}>停止索引</button>}
            {service.resumableIndexes?.includes(libraryId) && indexStatus?.state !== 'indexing' && <button disabled={busy}
              onClick={() => void apply(() => act({ type:'knowledge.retryIndex', libraryId }))}>继续上次索引</button>}
            <button disabled={busy || indexStatus?.state === 'indexing'} onClick={() => {
              if (window.confirm('清空此知识库的文件索引？项目记忆保留，原始文件不会被删除。')) {
                void apply(() => act({ type: 'knowledge.resetSources', libraryId }), '文件索引已清空，可以使用新的向量模型重新导入。');
              }
            }}>清空索引</button>
          </div>
          {libraryIndex && libraryIndex.state !== 'idle' && <div className="knowledge-index" role="status"><progress aria-label="索引进度" max={Math.max(1,libraryIndex.total)} value={libraryIndex.total ? libraryIndex.done : undefined}/><span>{libraryIndex.done} / {libraryIndex.total} · {({ indexing:'正在索引',completed:'索引完成',failed:'部分文件未完成',cancelled:'已取消' })[libraryIndex.state]}</span></div>}
          {libraryIndex?.errors.map((failure,index) => <p className="knowledge-error" key={index}>{failure}</p>)}
          <ul>{sources.map(source => <li className="source-row" key={source.id}><FileMark name={source.label}/><span className="source-name"><strong>{source.label}</strong><small>{source.chunks} 个片段 · {new Date(source.updatedAt).toLocaleDateString("zh-CN")}{source.vectorComplete === false && " · 文本可检索，向量未完成"}</small></span>
            <button disabled={busy} onClick={() => void apply(async () => {
              const values = await act({ type: 'knowledge.sourcePreview', libraryId, sourceId: source.id }) as NonNullable<typeof chunks>['values'];
              if (!Array.isArray(values)) return undefined;
              setChunks({ sourceId: source.id, values }); return true;
            })}>查看解析片段</button>
            <button disabled={busy} onClick={() => {
            if (window.confirm('移除此来源及其索引？')) void apply(() => act({ type: 'knowledge.removeSource', libraryId, sourceId: source.id }));
          }}>移除</button></li>)}</ul>
          {chunks && sources.some(source => source.id === chunks.sourceId) && <div>
            <button onClick={() => setChunks(undefined)}>关闭片段预览</button>
            {chunks.values.map(chunk => <details key={chunk.id}><summary>{chunk.locator}</summary><small>{chunk.context}</small><p>{chunk.text}</p></details>)}
          </div>}
        </section>}
        {tab==="search" && <form className="knowledge-card" onSubmit={event => {
          event.preventDefault();
          void apply(async () => {
            const result = await act({ type: 'knowledge.preview', libraryId, query, depth, mode: retrievalMode }) as { hits: KnowledgeHit[]; notice?: string; trace: KnowledgeRetrievalTrace } | undefined;
            if (!result) return undefined;
            setHits(result.hits); setTrace(result.trace);
            if (result.notice) setNotice(result.notice);
            else if (!result.hits.length) setNotice('没有找到匹配的资料。');
            return true;
          });
        }}>
          <h3>检索预览</h3>
          <div className="knowledge-row"><input value={query} maxLength={1000} onChange={event => setQuery(event.target.value)} placeholder="检索问题" required/>
            <select aria-label="检索深度" value={depth} onChange={event => setDepth(event.target.value as typeof depth)}>
              <option value="fast">快速</option><option value="normal">改写与扩展</option><option value="deep">深度检索</option><option value="multihop">多跳检索（实验）</option><option value="auto">自动</option>
            </select>
            <select aria-label="召回方式" value={retrievalMode} onChange={event => setRetrievalMode(event.target.value as typeof retrievalMode)}><option value="hybrid">混合</option><option value="bm25">BM25</option></select>
            <button className="primary" disabled={busy}><Icon name="search" size={17}/>检索</button>
          </div>
          {trace && <p role="status">{hits.length} 个片段 · {trace.stageMs.recall + trace.stageMs.rewrite + trace.stageMs.expansion} ms</p>}
          {hits.map(hit => <details className="knowledge-hit" key={hit.id}><summary><FileMark name={hit.label}/>{hit.label} · {hit.locator}</summary><p>{hit.text}</p>
            <button type="button" onClick={() => void apply(() => act({ type: 'knowledge.openSource', libraryId, chunkId: hit.id }))}>打开原文件</button>
          </details>)}
        </form>}
        {tab==="relations" && <EvidencePath hits={hits} trace={trace} open={id => void act({type:"knowledge.openSource", libraryId, chunkId:id})}/>}
        {tab==="memory" && <section className="knowledge-card">
          {attachment && session && (session.knowledgeIds?.length ?? 0) > 1 && <button disabled={busy || session.readOnly} onClick={() => void apply(() => act({type:"knowledge.memoryTarget",sessionId:session.id,libraryId}))}>{session.knowledgeMemoryId === libraryId ? "当前会话的记忆库" : "设为当前会话的记忆库"}</button>}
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
              if (!await act({ type:'knowledge.memoryRevise', libraryId, id: revision.id, text: revision.text })) return undefined;
              setRevision(undefined); return true;
            },'已提出修订版本，等待审核。');
          }}>
            <textarea aria-label="修订后的记忆" maxLength={1000} value={revision.text} onChange={event => setRevision({ ...revision, text: event.target.value })}/>
            <button disabled={busy || !revision.text.trim()}>提交修订</button>
            <button type="button" onClick={() => setRevision(undefined)}>取消</button>
          </form>}
        </section>}
        <details className="knowledge-library-options"><summary><Icon name="more" size={18}/>库管理</summary><button disabled={busy} onClick={() => { if (window.confirm('删除当前知识库及全部索引和记忆？')) void apply(async () => { if (await act({ type: 'knowledge.delete', libraryId }) !== true) return undefined; chooseLibrary(''); return true; }); }}>删除此知识库</button></details>
      </>}
    </>}
  </section>;
}

function EvidencePath({ hits, trace, open }: { hits: KnowledgeHit[]; trace?: KnowledgeRetrievalTrace; open(id: string): void }) {
  const byId = new Map(hits.map(hit => [hit.id,hit]));
  const links = trace?.links.filter(link => byId.has(link.from) && byId.has(link.to)) ?? [];
  const stops: Record<KnowledgeRetrievalTrace['stop'],string> = {
    complete: '检索完成', 'no-seeds': '没有初始证据', 'no-terms': '没有可用关联词',
    'no-new-passages': '没有新增片段', limit: '达到扩展轮数上限', deadline: '达到扩展时间上限',
  };
  return <section className="knowledge-card">
    <h3>证据路径</h3>
    {!trace ? <p>先在检索页查询资料。</p> : <>
      <p>{stops[trace.stop]} · {trace.rounds.length} 轮扩展</p>
      {!links.length && <p>返回的片段中没有可展示的关联。</p>}
      {links.map(link => <div className="evidence-link" key={link.from + ':' + link.to}>
        <button onClick={() => open(link.from)} title={byId.get(link.from)?.locator}><FileMark name={byId.get(link.from)!.label} size={16}/>{byId.get(link.from)?.label}</button>
        <span title="检索关联词"><Icon name="link" size={14}/> {link.term}</span>
        <button onClick={() => open(link.to)} title={byId.get(link.to)?.locator}><FileMark name={byId.get(link.to)!.label} size={16}/>{byId.get(link.to)?.label}</button>
      </div>)}
      {!!trace.rounds.length && <details><summary>检索记录</summary>
        {trace.rounds.map((round,index) => <p key={index}>第 {index+1} 轮查到 {round.examined} 个候选，新增 {round.added} 个片段 · {round.durationMs} ms<br/>{round.terms.join(' · ')}</p>)}
      </details>}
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
