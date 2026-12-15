import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { ExecutionGate, type StdioIsolation } from '../../packages/agent-core/src';
import { existsSync } from 'node:fs';

type FileEntry = { hash: string; size: number };
type CommandResult = { output: string; code: number | null; timedOut: boolean; started: boolean };
const skipped = new Set(['.git', 'node_modules', '.venv', 'dist', 'release', '.cache', '.agents', '.codex']);
const protectedName = /^(?:\.env(?:\.|$)|\.npmrc$|\.gitconfig$|credentials(?:\.|$)|id_(?:rsa|ed25519))|\.(?:key|pem|pfx|kdbx)$/i;
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const shell = () => path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
function escapeWindowsArgument(argument: string) {
  return '"' + argument.replace(/(\\*)"/g, '$1$1\\"').replace(/\\+$/, '$&$&') + '"';
}

export function commandStdioIsolation(helper: string): StdioIsolation {
  return { launch(command, args) {
    if (!existsSync(helper)) throw new Error('stdio MCP 隔离辅助程序不可用。');
    if (!path.isAbsolute(command) || path.extname(command).toLowerCase() !== '.exe' || command.startsWith('\\\\')) {
      throw new Error('stdio MCP 需要本机可执行文件的完整路径。');
    }
    return { command: helper, args: [os.tmpdir(), command, args.map(escapeWindowsArgument).join(' '), '--stdio'],
      cwd: os.tmpdir(), env: { SystemRoot: process.env.SystemRoot ?? 'C:\\Windows' } };
  } };
}

async function inventory(root: string, target?: string) {
  const files = new Map<string, FileEntry>();
  let bytes = 0, entries = 0;
  const visit = async (relative: string) => {
    for (const dirent of await readdir(path.join(root, relative), { withFileTypes: true })) {
      if (++entries > 20_000) throw new Error('隔离目录超过 20,000 项，请使用更小的工作目录。');
      if (skipped.has(dirent.name.toLowerCase()) || protectedName.test(dirent.name) || /[:\\]/.test(dirent.name) || dirent.isSymbolicLink()) continue;
      const key = path.join(relative, dirent.name), source = path.join(root, key);
      if (dirent.isDirectory()) {
        if (target) await mkdir(path.join(target, key));
        await visit(key);
      } else if (dirent.isFile()) {
        const details = await stat(source);
        bytes += details.size;
        if (details.size > 64 * 1024 * 1024 || bytes > 512 * 1024 * 1024) throw new Error('隔离目录或单个文件超过大小限制。');
        const buffer = await readFile(source);
        files.set(key, { hash: sha256(buffer), size: buffer.length });
        if (target) await writeFile(path.join(target, key), buffer, { flag: 'wx' });
      }
    }
  };
  await visit('');
  return files;
}

function invoke(executable: string, args: string[], cwd: string, signal: AbortSignal, publish: (output: string) => void) {
  signal.throwIfAborted();
  return new Promise<CommandResult>((resolve, reject) => {
    const child = spawn(executable, args, { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
      env: { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, TEMP: os.tmpdir(), TMP: os.tmpdir(), PATH: process.env.PATH } });
    let output = '', timedOut = false, started = false, lastUpdate = 0;
    const abort = () => {
      if (executable === shell() && child.pid) {
        const killer = spawn(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'),
          ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
        killer.on('error', () => child.kill());
      } else child.kill();
    };
    const timer = setTimeout(() => { timedOut = true; abort(); }, 120000);
    const cleanup = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
    };
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    child.on('spawn', () => { started = true; });
    const collect = (chunk: Buffer) => {
      output = (output + chunk.toString()).slice(-64_000);
      if (Date.now() - lastUpdate >= 120) { lastUpdate = Date.now(); publish(output); }
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    child.on('error', error => { cleanup(); reject(error); });
    child.on('close', code => { cleanup(); resolve({ output, code, timedOut, started }); });
  });
}

export class CommandSandbox {
  private gate = new ExecutionGate();

  constructor(private readonly helper: string, private readonly base: string) {}

  async execute(input: {
    cwd: string; command: string; hostAllowed: boolean; signal: AbortSignal;
    publish(output: string): void;
    approveChanges(paths: string[]): Promise<boolean>;
  }) {
    const cwd = await realpath(input.cwd);
    const flags = (command: string) => ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64')];
    if (input.hostAllowed) return { ...await invoke(shell(), flags(input.command), cwd, input.signal, input.publish), applied: [] };
    await access(this.helper).catch(() => { throw new Error('Windows 命令沙盒未安装，无法启动隔离命令。'); });
    await mkdir(this.base, { recursive: true });
    const isolated = await mkdtemp(path.join(this.base, 'command-'));
    try {
      const before = await inventory(cwd, isolated);
      const command = [
        '[Console]::OutputEncoding=[Text.Encoding]::UTF8',
        "$ProgressPreference='SilentlyContinue'",
        '[IO.Directory]::SetCurrentDirectory($env:DRAGON_SANDBOX_WORKSPACE)',
        'New-PSDrive -Name DragonWork -PSProvider FileSystem -Root $env:DRAGON_SANDBOX_WORKSPACE -ErrorAction Stop | Out-Null',
        'Set-Location DragonWork:\\ -ErrorAction Stop',
        input.command,
      ].join('\n');
      const result = await invoke(this.helper, [isolated, shell(), flags(command).join(' ')], isolated, input.signal, input.publish);
      const applied: string[] = [];
      if (result.code !== 0 || result.timedOut || input.signal.aborted) return { ...result, applied };
      const after = await inventory(isolated);
      const changes = [...after].filter(([key, entry]) => before.get(key)?.hash !== entry.hash);
      const deletions = [...before.keys()].filter(key => !after.has(key));
      if (deletions.length) throw new Error('命令在沙盒内删除了文件，所有写回均已暂停。拟删除：' + deletions.slice(0, 20).join('、'));
      if (!changes.length) return { ...result, applied };
      if (!await input.approveChanges(changes.map(([key]) => key))) return { ...result, applied, writebackDenied: true };
      return await this.gate.execute(input.signal, async () => {
        for (const [key] of changes) {
          const destination = path.join(cwd, key);
          const existing = await realpath(destination).catch(error => {
            if (error.code === 'ENOENT') return undefined;
            throw error;
          });
          if (existing && path.relative(cwd, existing) !== key) throw new Error('写回路径已改变：' + key);
          const current = existing ? sha256(await readFile(existing)) : undefined;
          if (current !== before.get(key)?.hash) throw new Error('项目文件已改变，已取消写回：' + key);
          let directory = path.dirname(destination);
          while (directory !== cwd) {
            const resolved = await realpath(directory).catch(error => {
              if (error.code === 'ENOENT') return undefined;
              throw error;
            });
            if (resolved && resolved.toLowerCase() !== directory.toLowerCase()) throw new Error('写回路径包含重解析点：' + key);
            directory = path.dirname(directory);
          }
        }
        const prepared: { key: string; destination: string; temporary: string; expected?: string }[] = [];
        try {
          for (const [key, entry] of changes) {
            input.signal.throwIfAborted();
            const destination = path.join(cwd, key);
            const actual = await realpath(path.join(isolated, key));
            if (path.relative(isolated, actual) !== key || sha256(await readFile(actual)) !== entry.hash) throw new Error('沙盒产物已改变：' + key);
            await mkdir(path.dirname(destination), { recursive: true });
            const temporary = destination + '.dragon-' + path.basename(isolated) + '.tmp';
            await copyFile(actual, temporary, 1);
            prepared.push({ key, destination, temporary, expected: before.get(key)?.hash });
          }
          for (const item of prepared) {
            input.signal.throwIfAborted();
            if (await realpath(path.dirname(item.destination)) !== path.dirname(item.destination)) throw new Error('写回目录已改变：' + item.key);
            const actual = await realpath(item.destination).catch(error => {
              if (error.code === 'ENOENT') return undefined;
              throw error;
            });
            if (actual && actual !== item.destination) throw new Error('写回文件路径已改变：' + item.key);
            if ((actual && sha256(await readFile(actual))) !== item.expected) throw new Error('写回前检测到并发修改：' + item.key);
            await rename(item.temporary, item.destination);
            applied.push(item.key);
          }
        } catch (error) {
          if (applied.length) throw new Error('部分文件已写回，请核对：' + applied.join('、') + '\n' + (error as Error).message);
          throw error;
        } finally {
          await Promise.all(prepared.map(item => rm(item.temporary, { force: true }).catch(() => undefined)));
        }
        return { ...result, applied };
      });
    } finally {
      const actual = await realpath(isolated).catch(() => undefined);
      const parent = await realpath(this.base);
      if (actual && path.dirname(actual) === parent) await rm(actual, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}
