import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { KnowledgeManager } from '../src/main/knowledge/manager.ts';
import { DEFAULT_KNOWLEDGE } from '../src/shared/knowledge.ts';

const cases = JSON.parse(await readFile(new URL('./knowledge090-cases.json', import.meta.url),'utf8'));
const {
  DRAGON_RAG_LLAMA_SERVER, DRAGON_RAG_PG_PORT, DRAGON_RAG_EVAL_DEEP, DRAGON_RAG_EVAL_FAST, DRAGON_RAG_RERANKER,
  DRAGON_RAG_EVAL_LIMIT,
} = process.env;
if (!DRAGON_RAG_LLAMA_SERVER) throw new Error('Set DRAGON_RAG_LLAMA_SERVER to the local llama-server executable.');
const settings = {
  ...DEFAULT_KNOWLEDGE, enabled:true, port:Number(DRAGON_RAG_PG_PORT ?? 55438),
  llamaPath:DRAGON_RAG_LLAMA_SERVER, embeddingPath:resolve('.cache/knowledge-models/Qwen3-Embedding-0.6B-Q8_0.gguf'),
  assistantPath:DRAGON_RAG_EVAL_DEEP === '1' ? resolve('.cache/knowledge-models/Qwen3-1.7B-Q8_0.gguf') : '',
};
const password = (await readFile('.cache/knowledge-test-secret','utf8')).trim();
const manager = new KnowledgeManager({ config:()=>settings, secret:async()=>password });
const limit = Math.max(1,Number(DRAGON_RAG_EVAL_LIMIT) || cases.length);
const selected = DRAGON_RAG_RERANKER ? cases.filter(test => test.category==='multihop').slice(0,limit) : cases.slice(0,limit);
const files = [...new Set(selected.flatMap(test => test.evidence.map(item => item.file)))];
const corpus = await mkdtemp(resolve('.cache/knowledge090-corpus-'));
const sourceDigests = [];
for (const item of cases.flatMap(test => test.evidence)) {
  assert.ok((await readFile(item.file,'utf8')).includes(item.anchor), 'Stale gold anchor: '+item.file+' · '+item.anchor);
}
for (const file of files) {
  const destination = resolve(corpus,file);
  await mkdir(dirname(destination),{recursive:true});
  if (DRAGON_RAG_EVAL_FAST === '1') {
    const lines = (await readFile(file,'utf8')).split(/\r?\n/);
    const indices = new Set(selected.flatMap(test=>test.evidence).filter(item=>item.file===file)
      .map(item=>lines.findIndex(line=>line.includes(item.anchor))));
    const excerpts = [...indices].map(index=>lines.slice(Math.max(0,index-1),index+2).join('\n').slice(0,1600));
    await writeFile(destination,excerpts.join('\n\n'));
  } else await copyFile(file,destination);
  sourceDigests.push({ file, sha256:createHash('sha256').update(await readFile(destination)).digest('hex') });
}
const indexes = DRAGON_RAG_RERANKER ? [['hybrid','fast'],['hybrid','multihop'],['hybrid','multihop',DRAGON_RAG_RERANKER]] : DRAGON_RAG_EVAL_DEEP === '1'
  ? [['hybrid','deep'],['hybrid','multihop']] : [['lexical','fast'],['vector','fast'],['hybrid','fast'],['bm25','fast'],['hybrid','multihop']];
const results = [];
let lib;
const start = Date.now();
try {
  lib = await manager.create('DragonAgent 0.9.0 evaluation','local');
  await manager.index(lib,[corpus],false);
  while (manager.status.state === 'indexing') await delay(250);
  assert.equal(manager.status.state,'completed',JSON.stringify(manager.status));
  const elapsedIndex = Date.now()-start;
  const listed = await manager.sources(lib);
  assert.equal(listed.length,files.length);
  const fileFor = new Map(await Promise.all(listed.map(async source => {
    const chunks = await manager.previewSource(lib,source.id);
    const checked = await manager.sourceFile([lib],chunks[0].id);
    return [source.id,checked.filename];
  })));
  for (const [mode,depth,rerankerPath] of indexes) {
    settings.rerankerPath = rerankerPath;
    const rerank = Boolean(rerankerPath);
    const samples = [];
    for (const { question,evidence,category } of selected) {
      const row = await manager.search([lib],question,depth,'',AbortSignal.timeout(150000),mode);
      const matched = row.hits.map(hit => evidence.flatMap(({file,anchor},index) =>
        fileFor.get(hit.sourceId) === resolve(corpus,file) && hit.text.includes(anchor) ? [index] : []));
      const recall = count => new Set(matched.slice(0,count).flat()).size / Math.max(1,evidence.length);
      const first = matched.findIndex(item=>item.length)+1;
      const relevance = matched.map(item=>item.length>0?1:0);
      const discounted = values=>values.slice(0,10).reduce((sum,value,index)=>sum+value/Math.log2(index+2),0);
      samples.push({ question, category, latencyMs:row.durationMs, recall5:recall(5), recall10:recall(10),
        ndcg10: discounted(relevance) / Math.max(1,discounted(Array(Math.min(10,evidence.length)).fill(1))),
        all10:recall(10)===1, reciprocal:first ? 1/first : 0, returned:row.hits.length, rounds:row.trace.rounds.length,
        scorer:row.trace.scorer, notice:row.notice });
    }
    const describe = set => {
      const mean = field => set.reduce((sum,row)=>sum+Number(row[field]),0)/Math.max(1,set.length);
      const sorted = set.map(item=>item.latencyMs).sort((a,b)=>a-b);
      return { size:set.length, recall5:mean('recall5'), recall10:mean('recall10'), ae10:mean('all10'), mrr:mean('reciprocal'), ndcg10:mean('ndcg10'),
        p50Ms:sorted[Math.ceil(sorted.length*.5)-1],p95Ms:sorted[Math.ceil(sorted.length*.95)-1] };
    };
    const value = { mode,depth,rerank,total:describe(samples.filter(s=>s.category!=='unanswerable')),
      multihop:describe(samples.filter(s=>s.category==='multihop')), single:describe(samples.filter(s=>s.category==='single')),
      unanswerableWithCandidates:samples.filter(s=>s.category==='unanswerable'&&s.returned>0).length, samples };
    console.log(JSON.stringify({ mode,depth,rerank,total:value.total,multihop:value.multihop }));
    results.push(value);
  }
  const check = await manager.search([lib],'SQLite checkpoint','fast','',AbortSignal.timeout(60_000),'lexical');
  if (check.hits.length) await assert.rejects(manager.read([],check.hits[0].id,false));
  const strictResults = results.find(row => row.mode==='hybrid' && row.depth==='fast');
  const multihopResults = results.find(row => row.mode==='hybrid' && row.depth==='multihop');
  const gate = strictResults && multihopResults ? {
    ae10Delta: multihopResults.multihop.ae10 - strictResults.multihop.ae10,
    singleRecall5Delta: multihopResults.single.recall5 - strictResults.single.recall5,
    eligible: DRAGON_RAG_EVAL_FAST !== '1' && selected.length === cases.length &&
      multihopResults.multihop.ae10 - strictResults.multihop.ae10 >= .10 &&
      multihopResults.single.recall5 - strictResults.single.recall5 >= -.02,
  } : undefined;
  const file = DRAGON_RAG_RERANKER ? 'knowledge090-rerank.json' : DRAGON_RAG_EVAL_DEEP === '1' ? 'knowledge090-deep.json'
    : DRAGON_RAG_EVAL_FAST === '1' ? 'knowledge090-quick.json' : 'knowledge090-eval.json';
  await writeFile('test-results/'+file,
    JSON.stringify({ files:listed.length, documents:sourceDigests, scope:DRAGON_RAG_EVAL_FAST === '1' ? 'excerpts' : 'full', caseCount:selected.length, elapsedIndex,
      evaluatorRssBytes:process.memoryUsage().rss, gate, results },null,2));
} finally {
  if (lib) await manager.removeLibrary(lib).catch(()=>undefined);
  await manager.close();
}
