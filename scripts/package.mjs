import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
const version = JSON.parse(readFileSync('package.json', 'utf8')).version;
const stagingManifest = '.cache/package-app/package.json';
const staged = readFileSync(stagingManifest, 'utf8');
// The runtime install is already complete. Walk its actual dependency tree without expanding npm list's duplicate subtrees.
writeFileSync(stagingManifest, JSON.stringify({ ...JSON.parse(staged), packageManager: 'traversal' }, null, 2));
try {
  execFileSync(process.execPath, ['node_modules/electron-builder/cli.js', '--projectDir', '.cache/package-app', '--config', '../../packaging.json',
    `--config.directories.output=../../release/${version}`, '--win', 'nsis', 'zip', '--x64'], { stdio: 'inherit', env: { ...process.env, ELECTRON_BUILDER_CACHE: process.env.ELECTRON_BUILDER_CACHE || path.resolve('.cache/electron-builder') } });
} finally {
  writeFileSync(stagingManifest, staged);
}
// 发行校验同时检查独立的 agent-core 库包；固定从这里生成，避免每次手工补包。
execFileSync('npm', ['pack', '--cache', path.resolve('.cache/npm'), '--pack-destination', path.resolve('release', version)], {
  cwd: path.resolve('packages/agent-core'), stdio: 'inherit', shell: process.platform === 'win32',
});
execFileSync('npm', ['pack', '--cache', path.resolve('.cache/npm'), '--pack-destination', path.resolve('release', version)], {
  cwd: path.resolve('packages/knowledge-core'), stdio: 'inherit', shell: process.platform === 'win32',
});
