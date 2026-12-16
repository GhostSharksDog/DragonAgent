import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { existsSync } from 'node:fs';
import path from 'node:path';

export type GraphHandler = (method: string, params: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>;
type Pending = {
  handle: GraphHandler;
  signal: AbortSignal;
  controller: AbortController;
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
};
type Frame = {
  v: number;
  type: 'result' | 'call' | 'withdraw';
  id: string;
  scope?: string;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { code: string; message: string };
};

export class GraphProcess {
  private child?: ChildProcessWithoutNullStreams;
  private ready?: Promise<void>;
  private heartbeat?: NodeJS.Timeout;
  private readonly pending = new Map<string, Pending>();
  private readonly callbacks = new Map<string, { scope: string; controller: AbortController }>();

  constructor(private readonly statePath: string, private readonly runtime?: string) {}

  static enabled(runtime: string) {
    const override = process.env.DRAGON_EXPERIMENTAL_LANGGRAPH;
    return override === '1' || (override !== '0' && existsSync(path.join(runtime, 'python.exe')));
  }

  async ping() { await this.start(); }

  private start() {
    if (this.ready) return this.ready;
    const packaged = this.runtime && path.join(this.runtime, 'python.exe');
    const executable = process.env.DRAGON_GRAPH_PYTHON ??
      (packaged && existsSync(packaged) ? packaged : path.resolve('.runtime/langgraph/python.exe'));
    const entry = this.runtime && packaged && existsSync(packaged)
      ? path.join(this.runtime, 'dragon_agent', 'main.py')
      : path.resolve('backend/dragon_agent/main.py');
    const child = spawn(executable, ['-I', '-B', '-u', entry, this.statePath], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: Object.fromEntries(Object.entries(process.env).filter(([key]) =>
        /^(?:SystemRoot|SystemDrive|windir|WINDIR|PATH|PATHEXT|TEMP|TMP)$/i.test(key))),
    });
    this.child = child;
    child.stderr.resume();
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    lines.on('line', line => {
      try { void this.receive(child, JSON.parse(line) as Frame).catch(() => child.kill()); }
      catch { child.kill(); }
    });
    child.stdin.on('error', () => child.kill());
    child.on('error', () => this.disconnected(child));
    child.on('exit', () => this.disconnected(child));
    const startup = AbortSignal.timeout(45_000);
    this.ready = this.request(child, 'ping', {}, async () => undefined, startup).then(reply => {
      if (reply !== 'dragonagent-graph-v1') throw Error('Python 编排协议版本不匹配。');
      this.heartbeat = setInterval(() => {
        void this.request(child, 'ping', {}, async () => undefined, AbortSignal.timeout(15_000))
          .catch(() => child.kill());
      }, 15000);
      this.heartbeat.unref();
    }).catch(error => {
      this.disconnected(child);
      child.kill();
      throw error;
    });
    return this.ready;
  }

  private disconnected(child: ChildProcessWithoutNullStreams) {
    if (this.child !== child) return;
    this.child = undefined;
    this.ready = undefined;
    clearInterval(this.heartbeat);
    const error = Object.assign(Error('Python 编排进程已退出，请核对执行记录后继续。'), { name: 'WorkerInterrupted' });
    for (const call of this.pending.values()) {
      call.controller.abort(error);
      call.reject(error);
    }
    this.pending.clear();
    for (const callback of this.callbacks.values()) callback.controller.abort(error);
    this.callbacks.clear();
  }

  private send(child: ChildProcessWithoutNullStreams, frame: Record<string, unknown>) {
    if (this.child !== child || !child.stdin.writable) {
      throw Object.assign(Error('Python 编排连接已关闭。'), { name: 'WorkerInterrupted' });
    }
    child.stdin.write(JSON.stringify({ v: 1, ...frame }) + '\n', 'utf8');
  }

  private async receive(child: ChildProcessWithoutNullStreams, frame: Frame) {
    if (this.child !== child) return;
    if (frame.v !== 1 || typeof frame.id !== 'string') throw Error('无效的 Python 编排消息。');
    if (frame.type === 'result') {
      const task = this.pending.get(frame.id);
      if (frame.error) task?.reject(Object.assign(Error(frame.error.message), { name: frame.error.code }));
      else task?.resolve(frame.result);
      return;
    }
    if (frame.type === 'withdraw') {
      const callback = this.callbacks.get(frame.id);
      if (callback?.scope === frame.scope) callback?.controller.abort();
      return;
    }
    if (frame.type !== 'call' || !frame.scope || !frame.method) throw Error('无效的 Python 节点请求。');
    const task = this.pending.get(frame.scope);
    const controller = new AbortController();
    try {
      if (!task) throw Error('节点不属于活动请求。');
      task.signal.throwIfAborted();
      if (this.callbacks.has(frame.id)) throw Error('节点请求编号重复。');
      this.callbacks.set(frame.id, { scope: frame.scope, controller });
      const result = await task.handle(frame.method, frame.params ?? {}, AbortSignal.any([task.signal, controller.signal]));
      if (this.child === child) this.send(child, { type: 'result', id: frame.id, result: result ?? null });
    } catch (error) {
      if (this.child === child) {
        const problem = error as Error;
        this.send(child, { type: 'result', id: frame.id, error: { code: problem.name, message: problem.message } });
      }
    } finally { if (this.callbacks.get(frame.id)?.controller === controller) this.callbacks.delete(frame.id); }
  }

  private async request(child: ChildProcessWithoutNullStreams, method: string,
    params: Record<string, unknown>, handle: GraphHandler, signal: AbortSignal) {
    signal.throwIfAborted();
    const id = randomUUID();
    const controller = new AbortController();
    const cancel = () => {
      if (this.child === child) {
        try { this.send(child, { type: 'cancel', id }); }
        catch { child.kill(); }
      }
      this.pending.get(id)?.reject(signal.reason);
    };
    try {
      return await new Promise<unknown>((resolve, reject) => {
        this.pending.set(id, { handle, signal: AbortSignal.any([signal, controller.signal]), controller, resolve, reject });
        signal.addEventListener('abort', cancel, { once: true });
        this.send(child, { type: 'call', id, method, params });
      });
    } finally {
      this.pending.delete(id);
      controller.abort();
      signal.removeEventListener('abort', cancel);
    }
  }

  async run<T>(method: string, params: Record<string, unknown>, handle: GraphHandler, signal: AbortSignal): Promise<T> {
    await this.start();
    signal.throwIfAborted();
    if (!this.child) throw Error('Python 编排进程无法启动。');
    return await this.request(this.child, method, params, handle, signal) as T;
  }

  dispose() {
    const child = this.child;
    if (child) {
      this.disconnected(child);
      child.kill();
    }
  }
}
