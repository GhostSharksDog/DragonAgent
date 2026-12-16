import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, unlink, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron as electron } from '../node_modules/.pnpm/node_modules/playwright-core/index.mjs';
import { Store, initialState } from '../src/main/store.ts';

const installedData = join(process.env.APPDATA, 'DragonAgent');
await mkdir('.runtime', { recursive: true });
await mkdir('test-results', { recursive: true });
const home = await mkdtemp(resolve('.runtime/langgraph-live-'));
const target = new Store(home);
const source = new DatabaseSync(join(installedData, 'dragonagent.db'), { readOnly: true });
const codexHome = join(home, 'codex-runtime', 'codex');
const codexAuth = join(codexHome, 'auth.json');
let profile;
let encrypted;
try {
  const installed = JSON.parse(source.prepare('SELECT json FROM app_state WHERE id=1').get().json);
  profile = installed.settings.profiles.find(item => item.hasKey && new URL(item.baseUrl).hostname === 'api.deepseek.com');
  assert(profile, '正式版缺少已保存的 DeepSeek 模型配置');
  encrypted = source.prepare('SELECT encrypted FROM secrets WHERE id=?').get('profile:' + profile.id);
  assert(encrypted, '正式版缺少加密凭据');
  const state = initialState();
  state.settings.profiles = [profile];
  state.settings.selectedProfile = profile.id;
  state.settings.codexPath = installed.settings.codexPath;
  target.save(state);
} finally { source.close(); target.close(); }

let app;
const report = { service: 'Codex Astra high + DeepSeek', status: 'pending' };
try {
  const credentialStore = new Store(home);
  try { credentialStore.setSecret('profile:' + profile.id, encrypted.encrypted); }
  finally { credentialStore.close(); }
  await mkdir(codexHome, { recursive: true });
  await copyFile(join(installedData, 'Local State'), join(home, 'Local State'));
  await copyFile(join(installedData, 'codex-runtime', 'codex', 'auth.json'), codexAuth);
  const env = { ...process.env, DRAGON_DATA_DIR: home, DRAGON_EXPERIMENTAL_LANGGRAPH: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  app = await electron.launch({ executablePath: resolve(process.env.DRAGON_EXE ?? 'node_modules/electron/dist/electron.exe'),
    args: process.env.DRAGON_EXE ? [] : ['.'], env, timeout: 45000 });
  await app.firstWindow();
  let page;
  for (const until = Date.now() + 15_000; Date.now() < until;) {
    page = app.windows().find(window => window.url().includes('view=workbench'));
    if (page) break;
    await delay(100);
  }
  assert(page, '工作台未打开');
  await page.waitForFunction(() => Boolean(window.dragon));
  const action = input => page.evaluate(input => window.dragon.action(input), input);
  const snapshot = () => page.evaluate(() => window.dragon.snapshot());
  const waitSnapshot = async predicate => {
    for (const until = Date.now() + 30_000; Date.now() < until;) {
      const state = await snapshot();
      if (predicate(state)) return state;
      await delay(200);
    }
    throw Error('应用状态更新超时。');
  };
  await action({ type: 'provider.balance.refresh', profileId: profile.id, force: true });
  report.deepseekBalance = (await snapshot()).balances?.find(item => item.profileId === profile.id)?.status;
  const catalogRequest = action({ type: 'codex.models' });
  let catalog;
  try { catalog = (await waitSnapshot(s => ['ready', 'error'].includes(s.codexCatalog.status))).codexCatalog; }
  finally { await catalogRequest; }
  report.codexCatalog = catalog.status;
  if (catalog.status !== 'ready') throw Error(catalog.error ?? 'Codex 未返回模型目录');
  report.availableModels = catalog.models.map(item => ({ model: item.model, name: item.name, effort: item.efforts.map(e => e.value) }));
  const model = catalog.models.find(item => /astra/i.test(item.model + ' ' + item.name) && item.efforts.some(e => e.value === 'high'));
  assert(model, '当前 Codex 账号没有返回 Astra high');
  const id = await action({ type: 'session.create', backend: 'dragon', profileId: profile.id, workspace: home });
  await action({ type: 'session.collaboration', id, config: { enabled: true, plannerModel: model.model, effort: 'high' } });
  await action({ type: 'session.send', id, commandId: crypto.randomUUID(), text:
    '请做一次只读编排验收。计划和唯一验收条件是 DeepSeek 回答中包含这一句：Python 调度工作流，TypeScript 管理审批并执行工具。GPT 只需按回答文本复核这句话，人工验收条件允许待确认，勿要求产物。允许 todo_write 登记步骤；不要运行命令、访问外部工具、操作文件或创建子任务。' });
  const confirmations = new Set();
  const hasExternalEffects = session => session.tools.some(tool => !['todo_write', 'ask_user'].includes(tool.name));
  for (const until = Date.now() + 240_000; Date.now() < until; ) {
    const session = (await snapshot()).sessions.find(item => item.id === id);
    const status = session.collaborationState;
    const card = session.pending.find(item => item.id === status?.confirmations);
    if (card && !confirmations.has(card.id)) {
      assert.equal(status.planner, 'GPT', status.fallbackReason);
      assert(status.plan?.steps.length && !hasExternalEffects(session), '真实验收要求只读问答');
      await action({ type: 'request.answer', sessionId: id, id: card.id, value: { decision: '确认执行' } });
      confirmations.add(card.id);
    }
    if (['error', 'interrupted', 'paused'].includes(session.status)) throw Error(session.error ?? session.status);
    if (session.status === 'completed') {
      assert(confirmations.size);
      assert(!hasExternalEffects(session), '真实验收要求只读问答');
      assert.equal(status.stage, 'completed');
      assert.equal(status.reviewer, 'GPT', status.fallbackReason);
      assert(status.dragonRequests > 0);
      assert(session.messages.some(message => message.role === 'assistant' && message.text.trim()));
      Object.assign(report, { status: 'passed', model: model.model, effort: 'high', confirmations: confirmations.size,
        planner: status.planner, reviewer: status.reviewer, dragonRequests: status.dragonRequests, gptUsage: status.gptUsage });
      break;
    }
    await delay(500);
  }
  assert.equal(report.status, 'passed', '真实协作超时');
} catch (error) {
  report.status = 'failed';
  report.error = error.message;
  process.exitCode = 1;
} finally {
  await app?.close().catch(() => undefined);
  const cleanup = new Store(home);
  cleanup.removeSecret('profile:' + profile.id);
  cleanup.close();
  const scrub = new DatabaseSync(join(home, 'dragonagent.db'));
  try { scrub.exec('PRAGMA secure_delete=ON; VACUUM; PRAGMA wal_checkpoint(TRUNCATE)'); }
  finally { scrub.close(); }
  for (const filename of [codexAuth, join(home, 'Local State')]) {
    await unlink(filename).catch(error => { if (error.code !== 'ENOENT') throw error; });
  }
  await writeFile('test-results/langgraph-live.json', JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
}
