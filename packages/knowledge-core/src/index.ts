export type RetrievalDepth = 'fast' | 'normal' | 'deep' | 'multihop' | 'auto';
export type RetrievalMode = 'hybrid' | 'lexical' | 'vector' | 'bm25';

export interface Passage {
  libraryId: string;
  id: string;
  sourceId: string;
  label: string;
  locator: string;
  text: string;
  context?: string;
}

export interface RankedPassage extends Passage {
  score: number;
  parent?: string;
}

export interface EvidenceLink {
  from: string;
  to: string;
  term: string;
}

export interface RetrievalTrace {
  strategy: Exclude<RetrievalDepth, 'auto'>;
  scorer: 'rank' | 'rank-and-coverage' | 'local-reranker';
  rounds: { terms: string[]; examined: number; added: number; durationMs: number }[];
  stageMs: { rewrite: number; recall: number; expansion: number; rerank?: number };
  links: EvidenceLink[];
  stop: 'complete' | 'no-seeds' | 'no-terms' | 'no-new-passages' | 'limit' | 'deadline';
}

export interface RetrievalResult {
  hits: RankedPassage[];
  notice?: string;
  durationMs: number;
  queries: number;
  mode: RetrievalMode;
  candidates: number;
  expandedWithHyde: boolean;
  trace: RetrievalTrace;
}

export interface Retriever {
  recall(input: { queries: string[]; hyde: string; mode: RetrievalMode; signal: AbortSignal }): Promise<Passage[][]>;
  expand(terms: string[], visited: ReadonlySet<string>, signal: AbortSignal): Promise<Passage[][]>;
  frequencies(terms: string[], signal: AbortSignal): Promise<{ count: number; documents: Map<string, number> }>;
  parent(hit: Passage, signal: AbortSignal): Promise<string>;
}

export interface EvidenceScorer {
  score(query: string, passage: Passage): number;
}

export interface QueryRewriter {
  rewrite(query: string, context: string, hyde: boolean, signal: AbortSignal): Promise<{ queries: string[]; hyde: string }>;
}

export interface RetrievalRequest {
  query: string;
  depth: RetrievalDepth;
  context: string;
  mode: RetrievalMode;
  signal: AbortSignal;
  maxHops?: 1 | 2;
}

const RRF = 60;
const compare = (left: RankedPassage, right: RankedPassage) => right.score - left.score || left.id.localeCompare(right.id);

export class RetrievalPipeline {
  constructor(private readonly ports: {
    retriever: Retriever;
    rewrite: QueryRewriter;
    tokenize(text: string): string[];
    bridgeTokens(text: string): string[];
    scorer?: EvidenceScorer;
    rerank?(query: string, passages: Passage[], signal: AbortSignal): Promise<string[]>;
  }) {}

  async search(input: RetrievalRequest): Promise<RetrievalResult> {
    const started = performance.now();
    const signal = input.signal;
    const query = input.query.trim();
    if (!query) throw new Error('请输入检索问题。');
    // Enable automatic expansion only after a measured release gate.
    const strategy = input.depth === 'auto' ? 'fast' : input.depth;
    const trace: RetrievalTrace = {
      strategy, scorer: 'rank', stageMs: { rewrite: 0, recall: 0, expansion: 0 },
      rounds: [], links: [], stop: 'complete',
    };
    const texts = [query];
    let hyde = '';
    let notice: string | undefined;
    if (strategy === 'normal' || strategy === 'deep') {
      try {
        const rewritten = await this.ports.rewrite.rewrite(query, input.context, strategy === 'deep', signal);
        texts.push(...rewritten.queries);
        hyde = rewritten.hyde;
      } catch (error) {
        signal.throwIfAborted();
        notice = '查询扩展未完成，已用原问题检索。' + (error as Error).message;
      }
      trace.stageMs.rewrite = Math.round(performance.now() - started);
    }
    const queries = [...new Set(texts)];
    const ranks = new Map<string, RankedPassage>();
    const recallStarted = performance.now();
    const recall = await this.ports.retriever.recall({ queries, hyde, mode: input.mode, signal });
    signal.throwIfAborted();
    for (const list of recall) list.forEach((item, index) => {
      const score = (ranks.get(item.id)?.score ?? 0) + 1 / (RRF + index + 1);
      ranks.set(item.id, { ...item, score });
    });
    trace.stageMs.recall = Math.round(performance.now() - recallStarted);
    const coverage = this.ports.scorer ?? this.coverage(query);
    const initial = [...ranks.values()].sort(compare);
    if (strategy === 'multihop') {
      trace.scorer = 'rank-and-coverage';
      await this.expand(query, ranks, initial, coverage, trace, input.maxHops ?? 1, signal);
    }
    const perSource = new Map<string, number>();
    const expanded = strategy === 'deep' || strategy === 'multihop';
    const ordered = [...ranks.values()].sort(compare);
    if (expanded && this.ports.rerank && ordered.length > 1) {
      const start = performance.now();
      const candidates = ordered.slice(0,16);
      try {
        const ids = await this.ports.rerank(query,candidates,AbortSignal.any([signal,AbortSignal.timeout(12_000)]));
        const positions = new Map(ids.map((id,index) => [id,index]));
        if (positions.size !== candidates.length || candidates.some(hit => !positions.has(hit.id))) {
          throw new Error('本地重排结果缺少候选。');
        }
        candidates.sort((a,b) => positions.get(a.id)! - positions.get(b.id)!);
        ordered.splice(0,candidates.length,...candidates);
        trace.scorer = 'local-reranker';
      } catch (error) {
        signal.throwIfAborted();
        notice = [notice,'本地重排未完成，已使用原排序。' + (error as Error).message].filter(Boolean).join(' ');
      } finally { trace.stageMs.rerank = Math.round(performance.now()-start); }
    }
    const hits = ordered.filter(hit => {
      const count = (perSource.get(hit.sourceId) ?? 0) + 1;
      perSource.set(hit.sourceId, count);
      return count <= (expanded ? 3 : 2);
    }).slice(0, expanded ? 10 : 6);
    if (strategy === 'deep') {
      if (trace.scorer !== 'local-reranker') {
        trace.scorer = 'rank-and-coverage';
        for (const hit of hits) hit.score *= 1 + .35 * coverage.score(query, hit);
        hits.sort(compare);
      }
      for (const hit of hits.slice(0, 3)) {
        signal.throwIfAborted();
        hit.parent = (await this.ports.retriever.parent(hit, signal)).slice(0, 2600);
      }
    }
    signal.throwIfAborted();
    return {
      hits, notice, trace, durationMs: Math.round(performance.now() - started),
      queries: queries.length, mode: input.mode, candidates: ranks.size, expandedWithHyde: !!hyde,
    };
  }

  private coverage(query: string): EvidenceScorer {
    const terms = new Set(this.ports.tokenize(query));
    return { score: (_query, passage) => {
      const matches = new Set(this.ports.tokenize(passage.label + ' ' + passage.text).filter(term => terms.has(term)));
      return matches.size / Math.max(1, terms.size);
    } };
  }

  private async expand(query: string, ranks: Map<string, RankedPassage>, initial: RankedPassage[], scorer: EvidenceScorer,
    trace: RetrievalTrace, maxHops: number, signal: AbortSignal) {
    if (!initial.length) { trace.stop = 'no-seeds'; return; }
    const started = performance.now();
    const deadline = AbortSignal.timeout(3200);
    const stepSignal = AbortSignal.any([signal, deadline]);
    const queryTerms = new Set(this.ports.bridgeTokens(query));
    const viewed = new Set(ranks.keys());
    const expanded = new Set<string>();
    const tried = new Set<string>();
    const rankEvidence = (hit: RankedPassage) => hit.score * (1 + .55 * scorer.score(query, hit));
    let seeds = initial;
    try {
      for (let hop = 0; hop < Math.min(2, maxHops); hop++) {
        stepSignal.throwIfAborted();
        const roundStart = performance.now();
        const frontier = seeds.filter(hit => !expanded.has(hit.id))
          .sort((a,b) => rankEvidence(b) - rankEvidence(a) || a.id.localeCompare(b.id)).slice(0, 5);
        const candidates = new Map<string, { from: string; weight: number }>();
        for (const hit of frontier) {
          expanded.add(hit.id);
          for (const term of new Set(this.ports.bridgeTokens(hit.text)).values()) {
            if (candidates.size >= 256 && !candidates.has(term)) continue;
            if (queryTerms.has(term) || tried.has(term)) continue;
            const weight = rankEvidence(hit) * (/[_./:-]|[a-z][A-Z]|\d/.test(term) ? 1.7 : 1);
            if (weight > (candidates.get(term)?.weight ?? 0)) candidates.set(term, { from: hit.id, weight });
          }
        }
        if (!candidates.size) { trace.stop = 'no-terms'; return; }
        const stats = await this.ports.retriever.frequencies([...candidates.keys()], stepSignal);
        const terms = [...candidates.keys()].flatMap(term => {
          const df = stats.documents.get(term) ?? 0;
          return df < 2 || df > Math.max(3, stats.count * .30) ? [] :
            [{ term, weight: candidates.get(term)!.weight * Math.log1p((stats.count - df + .5) / (df + .5)) }];
        }).sort((a,b) => b.weight - a.weight || a.term.localeCompare(b.term)).slice(0,12).map(({ term }) => term);
        if (!terms.length) { trace.stop = 'no-terms'; return; }
        terms.forEach(term => tried.add(term));
        const lists = await this.ports.retriever.expand(terms, viewed, stepSignal);
        stepSignal.throwIfAborted();
        const additions = new Map<string, RankedPassage>();
        for (let n = 0; n < 4; n++) for (const [listIndex, list] of lists.entries()) {
          const hit = list[n];
          if (!hit || viewed.has(hit.id) || additions.size >= 32) continue;
          const term = terms[listIndex];
          const from = candidates.get(term)?.from;
          const seed = from && ranks.get(from);
          if (!seed) continue;
          const score = Math.min(initial[0].score * .95, seed.score * .82) / (1 + .12 * n);
          const previous = additions.get(hit.id);
          if (!previous) additions.set(hit.id, { ...hit, score });
          else previous.score = Math.max(previous.score, score);
          if (trace.links.length < 64 && !trace.links.some(link => link.from === from && link.to === hit.id)) {
            trace.links.push({ from, to: hit.id, term });
          }
        }
        for (const hit of additions.values()) { ranks.set(hit.id, hit); viewed.add(hit.id); }
        trace.rounds.push({ terms, examined: lists.reduce((sum,list) => sum + list.length, 0), added: additions.size, durationMs: Math.round(performance.now() - roundStart) });
        if (!additions.size) { trace.stop = 'no-new-passages'; return; }
        seeds = [...additions.values()];
      }
      trace.stop = 'limit';
    } catch (error) {
      signal.throwIfAborted();
      if (!deadline.aborted && (error as Error).name !== 'TimeoutError') throw error;
      trace.stop = 'deadline';
    } finally {
      trace.stageMs.expansion = Math.round(performance.now() - started);
    }
  }
}
