import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { KnowledgeManager } from '../src/main/knowledge/manager.ts';
import { LocalKnowledgeModels } from '../src/main/knowledge/models.ts';
import { DEFAULT_KNOWLEDGE } from '../src/shared/knowledge.ts';

const llamaPath = process.env.DRAGON_RAG_LLAMA_SERVER;
assert.ok(llamaPath);
await mkdir('.cache',{recursive:true});
const folder = await mkdtemp(resolve('.cache/knowledge090-incremental-'));
const file = resolve(folder,'ops.md');
const original = '# Index\n\nA source can be followed through the stable-receipt label.\n\n# Change\n\nThe retail database publishes a daily transaction summary.\n';
const settings = { ...DEFAULT_KNOWLEDGE, enabled:true, port:Number(process.env.DRAGON_RAG_PG_PORT ?? 55438), llamaPath,
  embeddingPath:resolve('.cache/knowledge-models/Qwen3-Embedding-0.6B-Q8_0.gguf') };
const password = (await readFile('.cache/knowledge-test-secret','utf8')).trim();
const model = new LocalKnowledgeModels(()=>settings);
let embedded = 0;
const manager = new KnowledgeManager({ config:()=>settings, secret:async()=>password },{
  embed:async(texts,signal)=>{ embedded += texts.length; return model.embed(texts,signal); },
  generate:(...args)=>model.generate(...args),
  stop:()=>model.stop(),
});
let id;
const index = async library => {
  await manager.index(library,[file],false);
  while(manager.status.state==='indexing') await delay(100);
  assert.equal(manager.status.state,'completed',JSON.stringify(manager.status));
};
try {
  id = await manager.create('Incremental verification '+Date.now(),'local');
  await writeFile(file,original);
  await index(id);
  const initial = embedded;
  assert(initial>2);
  const lookup = () => manager.search([id],'stable-receipt','fast','',AbortSignal.timeout(30_000),'bm25');
  const before = (await lookup()).hits.find(hit=>hit.text.includes('stable-receipt'));
  assert.ok(before);
  embedded=0;
  await writeFile(file,original.replace('daily transaction summary','weekly inventory summary'));
  await index(id);
  assert(embedded>0 && embedded<initial, `embedded ${embedded} out of ${initial}`);
  const after = (await lookup()).hits.find(hit=>hit.text.includes('stable-receipt'));
  assert.equal(after?.id,before.id);
  await manager.sourceFile([id],before.id);
  console.log(JSON.stringify({ initial, embeddedOnEdit:embedded, reused:initial-embedded, unchangedCitation:true }));
} finally {
  if (id) await manager.removeLibrary(id).catch(()=>undefined);
  await manager.close();
}
