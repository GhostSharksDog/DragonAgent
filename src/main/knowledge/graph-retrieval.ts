import type { Passage, QueryRewriter, RetrievalRequest, RetrievalResult, Retriever } from '../../../packages/knowledge-core/src/index';
import type { GraphProcess } from '../graph-process';

export async function graphRetrieval(graph: GraphProcess, request: RetrievalRequest, ports: {
  retriever: Retriever;
  rewrite: QueryRewriter;
  tokenize(text: string): string[];
  bridgeTokens(text: string): string[];
  rerank?: (query: string, hits: Passage[], signal: AbortSignal) => Promise<string[]>;
}): Promise<RetrievalResult> {
  const { retriever } = ports;
  const query = request.query.trim();
  if (!query) throw Error('请输入检索问题。');
  const pool = new Map<string, Passage>();
  const known = (id: unknown) => {
    if (typeof id !== 'string' || !pool.has(id)) throw Error('检索片段不在本次授权结果内。');
    return pool.get(id)!;
  };
  const strings = (value: unknown, limit: number, width = 500) => {
    if (!Array.isArray(value) || value.length > limit || value.some(x => typeof x !== 'string' || x.length > width)) {
      throw Error('检索步骤参数无效。');
    }
    return value as string[];
  };
  const add = (lists: Passage[][]) => {
    for (const hit of lists.flat()) pool.set(hit.id, hit);
    return lists.map(list => list.map(({ id, sourceId }) => ({ id, sourceId })));
  };
  const terms = new Set(ports.tokenize(query));
  const coverage = (hit: Passage) => new Set(ports.tokenize(hit.label + ' ' + hit.text)
    .filter(term => terms.has(term))).size / Math.max(1, terms.size);
  type GraphHit = { id: string; score: number; parent?: string };
  const result = await graph.run<Omit<RetrievalResult, 'hits'> & { hits: GraphHit[] }>('rag.search', {
    query, mode: request.mode, depth: request.depth, max_hops: request.maxHops ?? 1, reranker: Boolean(ports.rerank),
  }, async (method, args, signal) => {
    switch (method) {
      case 'rag.rewrite': return ports.rewrite.rewrite(query, request.context, args.deep === true, signal);
      case 'rag.recall': return add(await retriever.recall({
        queries: strings(args.queries, 4, 1000),
        hyde: typeof args.hyde === 'string' ? args.hyde.slice(0, 700) : '', mode: request.mode, signal,
      }));
      case 'rag.frequencies': {
        const stats = await retriever.frequencies(strings(args.terms, 256, 1000), AbortSignal.any([signal, AbortSignal.timeout(3200)]));
        return { count: stats.count, documents: Object.fromEntries(stats.documents) };
      }
      case 'rag.expand': return add(await retriever.expand(strings(args.terms, 12, 1000),
        new Set(strings(args.visited, 1000).map(id => known(id).id)), AbortSignal.any([signal, AbortSignal.timeout(3200)])));
      case 'rag.bridge': return args.ids === undefined ? ports.bridgeTokens(query)
        : Object.fromEntries(strings(args.ids, 5).map(id => [id, ports.bridgeTokens(known(id).text)]));
      case 'rag.coverage': return Object.fromEntries(strings(args.ids, 1000).map(id => [id, coverage(known(id))]));
      case 'rag.rerank': {
        if (!ports.rerank) throw Error('未配置重排器。');
        return ports.rerank(query, strings(args.ids, 16).map(known), AbortSignal.any([signal, AbortSignal.timeout(12000)]));
      }
      default: throw Error('未知检索节点。');
    }
  }, request.signal);
  const hits = result.hits.map(hit => ({ ...known(hit.id), score: hit.score, parent: hit.parent }));
  const started = performance.now();
  if (request.depth === 'deep') {
    for (const hit of hits.slice(0, 3)) {
      request.signal.throwIfAborted();
      hit.parent = (await retriever.parent(hit, request.signal)).slice(0, 2600);
    }
  }
  return { ...result, durationMs: result.durationMs + Math.round(performance.now() - started), hits };
}
