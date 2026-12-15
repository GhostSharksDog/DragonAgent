import { build } from 'esbuild';
import { build as viteBuild } from 'vite';
import { access, cp, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
const root = process.cwd();
for (const relative of ['dist/main', 'dist/host', 'dist/assets', 'dist/licenses', 'dist/runtime/node']) {
  const target = path.resolve(root, relative);
  if (!target.startsWith(root + path.sep)) throw new Error('Invalid clean path');
  await rm(target, { recursive: true, force: true });
}
await mkdir('packages/agent-core/dist', { recursive: true });
await Promise.all([
  ...['index', 'agent-worker', 'workshop-worker', 'illustration-worker'].map(name => build({ entryPoints: [`src/main/${name}.ts`], outfile: `dist/main/${name}.cjs`, bundle: true, platform: 'node', format: 'cjs', packages: 'external', target: 'node24', sourcemap: true })),
  build({ entryPoints: ['src/main/preload.ts'], outfile: 'dist/main/preload.cjs', bundle: true, platform: 'node', format: 'cjs', external: ['electron'], target: 'node24' }),
  build({ entryPoints: ['packages/agent-core/src/index.ts', 'packages/agent-core/src/sqlite-store.ts'], outdir: 'packages/agent-core/dist', bundle: true, platform: 'node', format: 'esm', packages: 'external', target: 'node24', sourcemap: true }),
  viteBuild({ base: './', build: { outDir: 'dist/renderer', emptyOutDir: true } }),
]);
// 静态资源在其它构建完成后串行复制，避免与 Vite/并行任务竞争导致内置桌宠缺失却仍构建成功。
await cp('assets', 'dist/assets', { recursive: true, filter: source => !source.endsWith('Node.txt') });
await mkdir('dist/assets/licenses', { recursive: true });
await cp('node_modules/lucide-react/LICENSE', 'dist/assets/licenses/lucide.txt');
for (const folder of ['silver-dragon-frames', 'blue-fish']) {
  await access(path.join('dist/assets/skins', folder, 'skin.json')).catch(() => { throw new Error(`构建缺少内置桌宠素材：${folder}/skin.json`); });
}
execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', '-p', 'packages/agent-core/tsconfig.build.json'], { stdio: 'inherit' });
execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', '-p', 'packages/knowledge-core/tsconfig.build.json'], { stdio: 'inherit' });
if (process.platform === 'win32') {
  const compiler = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  const output = path.join(root, 'dist', 'runtime', 'sandbox', 'CommandSandbox.exe');
  await mkdir(path.dirname(output), { recursive: true });
  execFileSync(compiler, ['/nologo', '/target:exe', '/out:' + output, path.join(root, 'native', 'windows', 'CommandSandbox.cs')], { stdio: 'inherit' });
}
