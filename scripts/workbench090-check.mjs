import { _electron as electron } from '../node_modules/.pnpm/node_modules/playwright-core/index.mjs';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const dataDir = resolve('.runtime/workbench090-' + Date.now());
await mkdir(dataDir,{recursive:true});
const env = { ...process.env, DRAGON_DATA_DIR:dataDir, DRAGON_SMOKE:'' };
delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({ executablePath:resolve(process.env.DRAGON_EXE ?? 'node_modules/electron/dist/electron.exe'),
  args:process.env.DRAGON_EXE ? [] : ['.'], env });
try {
  await app.firstWindow();
  let page;
  for (let attempt=0; attempt<40 && !page; attempt++) {
    page = app.windows().find(w=>w.url().includes('view=workbench'));
    if (!page) await delay(100);
  }
  assert.ok(page,'Workbench window must load');
  await page.locator('.welcome-emblem .dragon-mark').waitFor();
  const settle = () => page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const act = value => page.evaluate(value=>window.dragon.action(value),value);
  const dimensions = (width, zoom) => app.evaluate(({ BrowserWindow },[width,zoom])=>{
    const window=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().includes('view=workbench'));
    // Window managers can clamp physical dimensions. Zoom still exercises the effective content width.
    window.setSize(width,750);
    window.webContents.setZoomFactor(zoom);
  },[width,zoom]);
  for (const theme of ['light','dark']) {
    await act({type:'settings.save',theme});
    await page.waitForFunction(theme=>document.documentElement.dataset.theme===theme,theme);
    for (const width of [850,1100,1440,1920]) for (const zoom of [1,1.25,1.5,2]) {
      await dimensions(width,zoom);
      await settle();
      assert.equal(await page.locator('body').evaluate(el=>el.scrollWidth<=el.clientWidth+1),true);
      await page.getByRole('button',{name:'知识库',exact:true}).click();
      await page.getByRole('button',{name:'配置本地服务'}).click();
      await page.getByRole('button',{name:'保存配置'}).scrollIntoViewIfNeeded();
      await page.getByRole('button',{name:'关闭设置'}).click();
      await page.getByRole('button',{name:'对话',exact:true}).click();
    }
    await dimensions(1260,1);
    await settle();
    await page.screenshot({path:'test-results/workbench090-'+theme+'.png',animations:'disabled'});
    await page.getByRole('button',{name:'知识库',exact:true}).click();
    await page.getByRole('button',{name:'配置本地服务'}).waitFor();
    await page.screenshot({path:'test-results/knowledge090-'+theme+'.png',animations:'disabled'});
    await page.getByRole('button',{name:'对话',exact:true}).click();
  }
  await page.getByRole('button',{name:'新的对话',exact:true}).click();
  await page.getByRole('textbox',{name:'聊天输入'}).or(page.locator('.composer textarea')).first().waitFor();
  const dialog = page.getByRole('button',{name:'设置',exact:true});
  await dialog.click();
  await page.getByRole('button',{name:'外观',exact:true}).click();
  await page.getByLabel('界面动效').selectOption('off');
  await page.waitForFunction(()=>document.documentElement.dataset.motion==='off');
  console.log('Windows Electron workbench, navigation, configuration and theme/zoom checks passed.');
} finally { await app.close(); }
