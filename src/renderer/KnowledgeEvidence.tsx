import type { KnowledgeRetrievalTrace, KnowledgeSearchRecord } from '../shared/knowledge';
import { FileMark } from './Brand';
import { Icon } from './Icons';

export const retrievalLabels = { fast:'快速混合', normal:'改写检索', deep:'深度检索', multihop:'多跳检索' } as const;
type Source = KnowledgeSearchRecord['hits'][number];

export function EvidencePath({ hits, trace, open }: {
  hits: Source[];
  trace?: KnowledgeRetrievalTrace;
  open(id: string): void;
}) {
  const byId = new Map(hits.map(hit => [hit.id,hit]));
  const links = trace?.links.filter(link => byId.has(link.from) && byId.has(link.to)) ?? [];
  const stops: Record<KnowledgeRetrievalTrace['stop'],string> = {
    complete:'检索完成', 'no-seeds':'没有初始证据', 'no-terms':'没有可用关联词',
    'no-new-passages':'没有新增片段', limit:'达到扩展轮数上限', deadline:'达到扩展时间上限',
  };
  const sourceButton = (source:Source) => <button className="evidence-source" onClick={()=>open(source.id)} title={source.locator}>
    <FileMark name={source.label} size={15}/><span><strong>{source.label}</strong><small>{source.locator}</small></span>
  </button>;
  return <section className="knowledge-card evidence-card">
    <h3>证据路径</h3>
    {!trace ? <p>先在检索页查询资料。</p> : <>
      <p>{stops[trace.stop]} · {trace.rounds.length} 轮扩展 · {trace.scorer==='local-reranker'?'本地模型重排':'规则排序'}</p>
      {!links.length && <p className="hint">返回的片段中没有可展示的关联。</p>}
      {links.map(link => <div className="evidence-link" key={link.from + ':' + link.to}>
        {sourceButton(byId.get(link.from)!)}
        <span title="检索关联词"><Icon name="link" size={14}/> {link.term}</span>
        {sourceButton(byId.get(link.to)!)}
      </div>)}
      {!!hits.length && <details><summary>原始片段 · {hits.length}</summary>
        <div className="evidence-files">{hits.map(hit=><div key={hit.id}>{sourceButton(hit)}</div>)}</div>
      </details>}
      {!!trace.rounds.length && <details><summary>检索记录</summary>
        {trace.rounds.map((round,index) => <p key={index}>第 {index+1} 轮查到 {round.examined} 个候选，新增 {round.added} 个片段 · {round.durationMs} ms<br/>{round.terms.join(' · ')}</p>)}
      </details>}
    </>}
  </section>;
}
