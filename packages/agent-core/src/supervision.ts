import { BudgetExceeded, type Limits, type Usage } from './types.js';

export function withDeadline<T>(signal: AbortSignal, milliseconds: number, operation: (combined: AbortSignal) => Promise<T>): Promise<T> {
  const combined = AbortSignal.any([signal, AbortSignal.timeout(milliseconds)]);
  combined.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => reject(combined.reason);
    combined.addEventListener('abort', abort, { once: true });
    Promise.resolve().then(() => { combined.throwIfAborted(); return operation(combined); })
      .then(resolve, reject).finally(() => combined.removeEventListener('abort', abort));
  });
}

export interface BudgetSnapshot { elapsedMs: number; tokens: number; tools: number; failures: number; cost: number; requests: number }
export class ExecutionBudget {
  private since = Date.now();
  private totals: BudgetSnapshot;

  constructor(private limits: Limits, carried?: BudgetSnapshot) {
    this.totals = { elapsedMs: 0, tokens: 0, tools: 0, failures: 0, cost: 0, requests: 0, ...carried };
  }

  snapshot(): BudgetSnapshot { return { ...this.totals, elapsedMs: this.totals.elapsedMs + Date.now() - this.since }; }

  check() {
    if (this.limits.milliseconds != null && this.snapshot().elapsedMs >= this.limits.milliseconds) throw new BudgetExceeded('已达到任务执行时长预算。');
    if (this.limits.tokens != null && this.totals.tokens >= this.limits.tokens) throw new BudgetExceeded('已达到任务 Token 预算。');
    if (this.limits.cost != null && this.totals.cost >= this.limits.cost) throw new BudgetExceeded('已达到任务预计费用预算。');
    if (this.limits.failures != null && this.totals.failures >= this.limits.failures) throw new BudgetExceeded('已达到连续失败上限。');
  }

  beforeTool() {
    this.check();
    if (this.limits.tools != null && this.totals.tools >= this.limits.tools) throw new BudgetExceeded('已达到工具调用预算。');
    this.totals.tools++;
  }

  model(usage: Usage, estimatedCost?: number) {
    this.totals.tokens += usage.input + usage.output;
    if (estimatedCost !== undefined) this.totals.cost += estimatedCost;
  }

  beforeModel() {
    this.check();
    if (this.limits.requests != null && this.totals.requests >= this.limits.requests) throw new BudgetExceeded();
    this.totals.requests++;
  }

  outcome(ok: boolean) { this.totals.failures = ok ? 0 : this.totals.failures + 1; }
}

export class ProgressMonitor {
  private recent: string[] = [];
  private stable = 0;

  observe(key: string, madeProgress: boolean) {
    if (madeProgress) { this.recent = []; this.stable = 0; }
    else this.stable++;
    this.recent.push(key);
    this.recent = this.recent.slice(-24);
    for (let length = 2; length <= 4; length++) {
      const last = this.recent.slice(-length * 4);
      if (last.length === length * 4 && last.every((item, index) => item === last[index % length])
        && new Set(last).size > 1) return '工具在多种操作之间重复切换且没有新结果。';
    }
    if (this.stable >= 32 && new Set(this.recent).size <= 8) return '长期没有新证据，且工具持续在有限的操作之间重复。';
    return undefined;
  }
}
