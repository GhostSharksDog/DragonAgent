import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { access } from 'node:fs/promises';
import { createServer } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { ExecutionGate } from '../../../packages/agent-core/src';
import type { KnowledgeSettings } from '../../shared/knowledge';

type ModelUse = 'embedding' | 'assistant' | 'reranker';

export class LocalKnowledgeModels {
  private gate = new ExecutionGate();
  private child?: ChildProcess;
  private running?: { mode: ModelUse; location: string; key: string; signature: string };
  private retire?: ReturnType<typeof setTimeout>;
  constructor(private readonly settings: () => KnowledgeSettings) {}

  private async start(mode: ModelUse, signal: AbortSignal) {
    const settings = this.settings();
    const file = mode === 'embedding' ? settings.embeddingPath : mode === 'reranker' ? settings.rerankerPath : settings.assistantPath;
    if (!file || !settings.llamaPath || !path.isAbsolute(settings.llamaPath) || !path.isAbsolute(file) || !/\.gguf$/i.test(file)) {
      throw new Error('请填写 llama.cpp 和相应本地 GGUF 模型的绝对路径。');
    }
    const signature = JSON.stringify([settings.llamaPath, file]);
    if (this.running?.mode === mode && this.running.signature === signature && this.child?.exitCode === null) return this.running;
    await this.stop();
    await Promise.all([access(settings.llamaPath), access(file)]);
    signal.throwIfAborted();
    const server = createServer();
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const port = (server.address() as { port: number }).port;
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    signal.throwIfAborted();
    const key = randomUUID() + randomUUID();
    const child = spawn(settings.llamaPath, [
      '--host', '127.0.0.1', '--port', String(port), '--api-key', key, '--model', file,
      '--ctx-size', '4096', '--parallel', '1', '--threads', '4', '--n-gpu-layers', '0',
      ...(mode === 'embedding' ? ['--embeddings', '--pooling', 'last'] : mode === 'reranker' ? ['--reranking','--pooling','rank'] : []),
    ], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    this.child = child;
    let diagnostic = '';
    child.stderr?.on('data', chunk => { diagnostic = (diagnostic + chunk).slice(-1200); });
    child.on('error', error => { diagnostic = error.message; });
    const location = 'http://127.0.0.1:' + port;
    try {
      for (let attempt = 0; attempt < 120; attempt++) {
        signal.throwIfAborted();
        if (child.exitCode !== null || !child.pid) throw new Error('本地模型进程退出：' + diagnostic);
        const ready = await fetch(location + '/health', { signal: AbortSignal.any([signal, AbortSignal.timeout(1000)]) }).catch(() => undefined);
        if (ready?.ok) {
          this.running = { mode, location, key, signature };
          return this.running;
        }
        await sleep(500, undefined, { signal });
      }
      throw new Error('启动本地模型超时。');
    } catch (error) {
      await this.stop();
      throw error;
    }
  }

  private async request(mode: ModelUse, route: string, body: object, signal: AbortSignal) {
    return this.gate.execute(signal, async () => {
      clearTimeout(this.retire);
      const server = await this.start(mode, signal);
      try {
        const response = await fetch(server.location + route, {
          method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + server.key },
          body: JSON.stringify(body), signal: AbortSignal.any([signal, AbortSignal.timeout(90000)]),
        });
        if (!response.ok) throw new Error('本地模型请求失败，HTTP ' + response.status);
        return await response.json();
      } finally {
        this.retire = setTimeout(() => {
          void this.gate.execute(new AbortController().signal, async () => {
            if (this.running === server) await this.stop();
          }).catch(() => undefined);
        }, 60_000);
        this.retire.unref();
      }
    });
  }

  async embed(input: string[], signal: AbortSignal): Promise<number[][]> {
    const result = await this.request('embedding', '/v1/embeddings', { input, encoding_format: 'float' }, signal);
    return result.data?.sort((a: { index: number }, b: { index: number }) => a.index - b.index)
      .map((item: { embedding: number[] }) => item.embedding) ?? [];
  }

  async generate(system: string, content: string, signal: AbortSignal): Promise<string> {
    const result = await this.request('assistant', '/v1/chat/completions', {
      messages: [{ role: 'system', content: system }, { role: 'user', content: content.slice(0, 4400) + '\n/no_think' }],
      chat_template_kwargs: { enable_thinking: false }, max_tokens: 300, temperature: .25, stream: false,
    }, signal);
    return String(result.choices?.[0]?.message?.content ?? '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
  }

  async rerank(query: string, documents: string[], signal: AbortSignal): Promise<number[]> {
    const result = await this.request('reranker','/v1/rerank',{ query, documents, top_n:documents.length },signal);
    if (!Array.isArray(result.results) || result.results.length !== documents.length) throw new Error('重排服务返回的候选数量不正确。');
    const scores: { index: number; relevance_score: number }[] = result.results;
    if (scores.some(item => !Number.isInteger(item.index) || item.index < 0 || item.index >= documents.length || !Number.isFinite(item.relevance_score))) {
      throw new Error('重排服务返回了无效的候选或分数。');
    }
    return scores.sort((a,b) => b.relevance_score - a.relevance_score || a.index - b.index).map(item => item.index);
  }

  async stop() {
    clearTimeout(this.retire);
    const child = this.child;
    this.child = undefined;
    this.running = undefined;
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      const closed = once(child, 'exit').catch(() => []);
      child.kill();
      await Promise.race([closed, sleep(1000)]);
    }
  }
}

export type KnowledgeInference = Pick<LocalKnowledgeModels, 'embed' | 'generate' | 'stop'> & Partial<Pick<LocalKnowledgeModels,'rerank'>>;
