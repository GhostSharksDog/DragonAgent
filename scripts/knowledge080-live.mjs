import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { KnowledgeManager } from '../src/main/knowledge/manager.ts';
import { DEFAULT_KNOWLEDGE } from '../src/shared/knowledge.ts';

const settings = { ...DEFAULT_KNOWLEDGE, enabled:true, port:Number(process.env.DRAGON_RAG_PG_PORT ?? 55438),
  parserPort:Number(process.env.DRAGON_RAG_PARSER_PORT ?? 8080),
  embeddingPath:path.resolve('.cache/knowledge-models/Qwen3-Embedding-0.6B-Q8_0.gguf'),
  assistantPath:path.resolve('.cache/knowledge-models/Qwen3-1.7B-Q8_0.gguf'),
  llamaPath:process.env.DRAGON_RAG_LLAMA_SERVER ?? '' };
const password = await readFile('.cache/knowledge-test-secret','utf8');
const makeDir = await mkdtemp(path.join(os.tmpdir(),'dragon-rag-live-'));
const bridgePath = process.env.DRAGON_RAG_LLAMA_BINDING;
let model, embedding, context, selected;
let bridge;
if (bridgePath) {
  const { getLlama, LlamaChatSession } = await import(pathToFileURL(bridgePath).href);
  const llama=await getLlama({gpu:false,build:'never',logLevel:'error'});
  const stop=async()=>{ await embedding?.dispose(); await context?.dispose(); await model?.dispose(); embedding=context=model=selected=undefined; };
  const choose=async(mode)=>{
    if (mode===selected) return;
    await stop();
    model=await llama.loadModel({modelPath:mode==='embed'?settings.embeddingPath:settings.assistantPath,gpuLayers:0});
    if(mode==='embed')embedding=await model.createEmbeddingContext({contextSize:4096,threads:4});
    else context=await model.createContext({contextSize:4096,threads:4});
    selected=mode;
  };
  bridge = {
    async embed(items,signal){await choose('embed');const vectors=[];for(const text of items){signal.throwIfAborted();vectors.push([...(await embedding.getEmbeddingFor(text)).vector]);}return vectors;},
    async generate(system,content,signal){
      await choose('assistant');
      const chat=new LlamaChatSession({contextSequence:context.getSequence(),systemPrompt:system});
      try{return (await chat.prompt(content+'\n/no_think',{maxTokens:300,temperature:.2,signal})).replace(/<think>[\s\S]*?<\/think>/g,'').trim();}
      finally{chat.dispose({ disposeSequence:true });}
    },
    stop,
  };
}
const parserJar=process.env.DRAGON_RAG_PARSER_JAR;
const java=parserJar && spawn(path.join(process.env.JAVA_HOME,'bin','java.exe'),['-jar',parserJar],{windowsHide:true,stdio:'ignore'});
const kb=new KnowledgeManager({config:()=>settings,secret:async()=>password},bridge);
let library;
const measured=[];
try{
  if(java) for(let i=0;i<35;i++){try{if((await fetch('http://127.0.0.1:'+settings.parserPort+'/health')).ok)break;}catch{} if(java.exitCode!==null)throw Error('解析服务提前退出');await delay(200);}
  const sets = [
    ['gardens.md','# 星夜植物园\n\n参观夜间开放的月桂花园，在前台出示紫铃通行牌。'],
    ['walking.ts','export function unlockSnowGate() { return "霜钥允许运行升降门"; }'],
    ['animals.md','# 公园动物\n\n河边的白鹭清晨到鱼塘觅食。'],
    ['database.md','# 运维\n\n归档清单先计算 SHA256 校验再上传备份。'],
  ];
  const queries = [['夜里进植物园要带什么','gardens.md'],['打开雪门使用什么钥匙','walking.ts'],['哪种鸟在早上去水池捕食','animals.md'],['备份上传之前要做什么检查','database.md']];
  const files=[];
  for(const [name,body] of sets){const file=path.join(makeDir,name);await writeFile(file,body);files.push(file);}
  if(java){files.push(path.resolve('.cache/fixture.pdf'),path.resolve('.cache/fixture.xlsx'),path.resolve('.cache/fixture.docx'));queries.push(['PdfFixture readable content','fixture.pdf'],['Budget TableFixture','fixture.xlsx'],['WordFixture','fixture.docx']);}
  library=await kb.create('真实 Qwen 临时验收 '+Date.now(),'local',makeDir);
  await kb.index(library,files,false);
  for(let i=0;i<3000&&kb.status.state==='indexing';i++)await delay(150);
  assert.equal(kb.status.state,'completed',JSON.stringify(kb.status));
  assert.equal((await kb.sources(library)).length,files.length);
  for(const [mode,depth] of [['lexical','fast'],['vector','fast'],['hybrid','fast'],['hybrid','deep']]){
    let reciprocal=0, recall=0, totalMs=0, hyde=0, expanded=0;
    for(const [query,expected] of queries){
      const result=await kb.search([library],query,depth,'最近在整理桌宠、文档与代码的笔记。',AbortSignal.timeout(150000),mode);
      const rank=result.hits.findIndex(hit=>hit.label===expected)+1;
      reciprocal+=rank?1/rank:0;
      if(rank>0&&rank<=5)recall++;
      if(result.expandedWithHyde)hyde++;
      if(result.queries>1)expanded++;
      totalMs+=result.durationMs;
      if(rank){
        const hit=result.hits[rank-1], source=await kb.sourceFile([library],hit.id);
        assert.equal(source.label,expected);
        assert.equal(source.locator,hit.locator);
        await assert.rejects(kb.read([],hit.id,false));
      }
    }
    const report={mode,depth,queries:queries.length,recallAt5:recall/queries.length,mrr:reciprocal/queries.length,meanMs:Math.round(totalMs/queries.length),hyde,expanded};
    console.log(JSON.stringify(report));
    measured.push(report);
  }
  await kb.allowAutomaticMemory(library,true);
  await kb.analyzeTurn(library,'live-qwen-test','我们确认项目数据库统一使用 PostgreSQL。','已记录。后续迁移按 PostgreSQL 设计。',[]);
  const facts = await kb.memories(library);
  assert.ok(facts.some(fact=>/PostgreSQL/i.test(fact.text)),JSON.stringify(facts));
  console.log('Qwen extracted memory:',facts.map(fact=>({state:fact.state,kind:fact.kind,text:fact.text})));
  const delayedSource=path.join(makeDir,'restored-source.md');
  await kb.index(library,[delayedSource],false);
  while(kb.status.state==='indexing')await delay(100);
  assert.equal(kb.status.state,'failed');
  assert.ok((await kb.resumableIndexes()).includes(library));
  await kb.close();
  await writeFile(delayedSource,'# 恢复索引\n\n在用户手动继续后导入恢复的文档。');
  await kb.retryIndex(library);
  while(kb.status.state==='indexing')await delay(100);
  assert.equal(kb.status.state,'completed',JSON.stringify(kb.status));
  assert.equal((await kb.sources(library)).length,files.length+1);
  assert.ok(!(await kb.resumableIndexes()).includes(library));
  const folder=path.resolve('test-results');
  await writeFile(path.join(folder,process.env.DRAGON_RAG_REPORT ?? 'knowledge080-live.json'),JSON.stringify({ runtime:bridgePath?'node-llama-cpp':'llama-server', database:'PostgreSQL/pgvector', indexResume:true, queries:measured, memory:facts.map(fact=>({ state:fact.state,kind:fact.kind })), rssBytes:process.memoryUsage().rss },null,2));
}finally {
  if(library) await kb.removeLibrary(library).catch(()=>{});
  await kb.close();
  java?.kill();
}
