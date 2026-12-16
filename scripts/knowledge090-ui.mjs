import assert from 'node:assert/strict';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron as electron } from '../node_modules/.pnpm/node_modules/playwright-core/index.mjs';

const llama = process.env.DRAGON_RAG_LLAMA_SERVER;
assert.ok(llama,'Set the absolute DRAGON_RAG_LLAMA_SERVER path.');
const root = resolve('.runtime/knowledge090-'+Date.now());
await mkdir(root,{recursive:true});
const files = [resolve(root,'runtime.md'),resolve(root,'ledger.md'),resolve(root,'history.md')];
await writeFile(files[0], '# 状态恢复\n\n恢复后先核对命令状态，然后查询已持久化的 idempotency_receipt，确认实际结果。\n');
await writeFile(files[1], '# 操作账本\n\n通过 idempotency_receipt 对应的操作指纹核对持久化结果。\n');
await writeFile(files[2], '# 历史\n\n另一个独立架构模块仅记录消息顺序和草稿。\n');
const password = (await readFile('.cache/knowledge-test-secret','utf8')).trim();
const env = { ...process.env, DRAGON_DATA_DIR:root, DRAGON_SMOKE:'' };
delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({ executablePath:resolve(process.env.DRAGON_EXE ?? 'node_modules/electron/dist/electron.exe'),
  args:process.env.DRAGON_EXE ? [] : ['.'], env });
let libraryId;
let page;
try {
  await app.firstWindow();
  for (let attempt=0;attempt<40&&!page;attempt++) {
    page=app.windows().find(window=>window.url().includes('view=workbench'));
    if (!page) await delay(100);
  }
  assert.ok(page);
  await page.getByRole('button',{name:'知识库',exact:true}).click();
  await page.getByRole('button',{name:'配置本地服务'}).click();
  const setting = page.getByRole('dialog');
  await setting.getByLabel('启用知识库').check();
  await setting.getByLabel('PostgreSQL 端口').fill(process.env.DRAGON_RAG_PG_PORT ?? '55438');
  await setting.getByLabel('数据库密码').fill(password);
  await setting.getByLabel('llama-server.exe').fill(llama);
  await setting.getByLabel('Qwen3-Embedding GGUF').fill(resolve('.cache/knowledge-models/Qwen3-Embedding-0.6B-Q8_0.gguf'));
  await setting.getByRole('button',{name:'保存配置'}).click();
  await page.getByText('配置已保存，凭据已加密。').waitFor();
  assert.equal(await setting.getByLabel('数据库密码').inputValue(),'');
  await setting.getByRole('button',{name:'关闭设置'}).click();
  await page.getByRole('button',{name:'新建知识库',exact:true}).click();
  const name = '真实索引验收 ' + Date.now();
  await page.getByRole('textbox',{name:'知识库名称'}).fill(name);
  await page.getByRole('button',{name:'新建知识库',exact:true}).last().click();
  await page.getByRole('heading',{name}).waitFor();
  const act = action => page.evaluate(action=>window.dragon.action(action),action);
  const current = await act({type:'knowledge.status'});
  libraryId = current.libraries.find(library=>library.name===name)?.id;
  assert.ok(libraryId);
  await app.evaluate(({ dialog },filePaths)=>{ dialog.showOpenDialog = async()=>({ canceled:false,filePaths }); },files);
  await page.getByRole('button',{name:'导入文件',exact:true}).click();
  await page.getByText(/3 \/ 3 · 索引完成/).waitFor({timeout:150_000});
  await page.getByText('runtime.md',{exact:true}).waitFor();
  await page.screenshot({path:'test-results/knowledge090-real-files.png',animations:'disabled'});
  await page.getByRole('button',{name:'检索',exact:true}).click();
  await page.getByPlaceholder('检索问题').fill('idempotency_receipt');
  await page.getByRole('combobox',{name:'召回方式'}).selectOption('bm25');
  await page.locator('form .primary').click();
  await page.locator('.knowledge-hit').first().waitFor();
  const hits = await page.locator('.knowledge-hit').allTextContents();
  assert.ok(hits.some(text=>text.includes('ledger.md')));
  await page.screenshot({path:'test-results/knowledge090-real-search.png',animations:'disabled'});
  await page.getByRole('button',{name:'文件',exact:true}).click();
  const source = page.locator('.source-row').filter({hasText:'history.md'});
  page.once('dialog',dialog=>dialog.accept());
  await source.getByRole('button',{name:'移除',exact:true}).click();
  await source.waitFor({state:'detached'});
  assert.equal((await act({type:'knowledge.sources',libraryId})).length,2);
  page.once('dialog',dialog=>dialog.accept());
  await page.getByRole('button',{name:'清空索引',exact:true}).click();
  await page.getByText('文件索引已清空，可以使用新的向量模型重新导入。').waitFor();
  assert.equal((await act({type:'knowledge.sources',libraryId})).length,0);
  console.log('Native Electron saved credentials, indexed actual Qwen embeddings, displayed BM25 citations, and refreshed after removing and resetting sources.');
} finally {
  if (libraryId) await page.evaluate(libraryId=>window.dragon.action({type:'knowledge.delete',libraryId}),libraryId).catch(()=>undefined);
  await app.close();
}
