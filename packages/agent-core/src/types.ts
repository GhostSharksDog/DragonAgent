export type Protocol = 'openai-completions' | 'openai-responses' | 'anthropic-messages';
export interface ModelProfile { id: string; model: string; protocol: Protocol; baseUrl: string; contextWindow: number; maxOutput: number }
export interface ToolCall { id: string; name: string; arguments: string }
export interface ToolFacts { exitCode?:number; artifacts?:{path:string;size:number;modifiedAt:number}[] }
export interface Message {
  facts?:ToolFacts;
  role: 'system' | 'user' | 'assistant' | 'tool'; text: string; calls?: ToolCall[];
  callId?: string; name?: string; isError?: boolean; images?: string[];
  materialScopes?: string[];
  replay?: { profileId: string; configuration?: string; value: unknown };
}
export interface ToolSchema { name: string; description: string; parameters: Record<string, unknown> }

export interface Usage {
  input: number;
  output: number;
  context?: number;
  window?: number;
  estimated?: boolean;
  calibrated?: boolean;
  composition?: {
    system: number;
    tools: number;
    history: number;
    results: number;
    images: number;
    overhead: number;
  };
  cacheRead?: number;
  cacheWrite?: number;
  cacheMiss?: number;
  reasoning?: number;
  reported?: boolean;
  tokensPerSecond?: number;
}

export interface RequestAttempt { retry?:number; id: string; profileId: string; startedAt: number; finishedAt?: number; purpose: 'response' | 'summary' | 'tool' | 'planning' | 'review'; status: 'started' | 'completed' | 'failed'; usage?: Usage; error?: string }
export interface ModelRequest { profile: ModelProfile; key?: string; messages: Message[]; tools: ToolSchema[]; maxOutput: number; reasoningEffort?: string; signal: AbortSignal; onText(text: string): void }
export interface ModelResponse { message: Message; usage: Usage; finish: 'stop' | 'tools' | 'length' }
export interface ModelAdapter { generate(request: ModelRequest): Promise<ModelResponse>; countTokens?(request: Omit<ModelRequest, 'signal' | 'onText' | 'key'>): Promise<number> }
export interface Grant { mode?: 'execute' | 'plan'; folders: string[]; origins: string[]; browserInput: boolean; terminal: boolean; approvalMode?: 'ask' | 'auto' | 'full'; allFolders?: boolean; allOrigins?: boolean; materialScopes?: string[] }
export interface Limits {
  concurrency: number;
  children: number;
  requests: number | null;
  tokens?: number | null;
  cost?: number | null;
  milliseconds?: number | null;
  tools?: number | null;
  failures?: number | null;
}
export const DEFAULT_LIMITS: Limits = { concurrency: 3, children: 12, requests: null };
export type AgentStatus = 'queued' | 'running' | 'waiting' | 'completed' | 'cancelled' | 'error' | 'paused' | 'interrupted';
export type TaskCheck = {kind:'tool-success';callId:string;toolName:string} | {kind:'command-exit';callId:string;exitCode:number} | {kind:'artifact-exists';callId:string;path:string} | {kind:'manual';description:string};
export interface TaskStep { dependsOn?:string[];checks?:TaskCheck[]; id:string; title:string; status:'pending'|'running'|'awaiting-verification'|'completed'; evidenceRefs:string[] }
export interface AgentRecord {
  roundId?: string;
  phase?: import('./execution-state.js').ExecutionPhase;
  budget?: import('./supervision.js').BudgetSnapshot;
  inbox?: string[];
  scopedInbox?: Message[];
  goal?:string;
  evidence?:Record<string,{name:string;isError:boolean;facts?:ToolFacts}>;
  steps?: TaskStep[];
  id: string; sessionId: string; runId: string; rootId: string; parentId?: string; title: string; profileId: string;
  loadedTools?: string[];
  grant: Grant; messages: Message[]; status: AgentStatus; result?: string; error?: string;
  usage: Usage; requests: number; createdAt: number; updatedAt: number;
}
export type AgentEvent = { seq?: number; eventId?: string; traceId?: string; spanId?: string; parentSpanId?: string; stateRef?: string; stepId?: string; agentId: string; sessionId: string; runId: string; time: number } & (
  | { type: 'agent'; agent: AgentRecord }
  | { type: 'text'; text: string }
  | { type: 'usage'; usage: Usage }
  | { type: 'request'; attempt: RequestAttempt }
  | { type: 'tool.started'; call: ToolCall }
  | { type: 'tool.finished'; callId: string; result: ToolResult }
  | { type: 'approval.requested'; id: string; title: string; details: string }
  | { type: 'approval.resolved'; id: string; allowed: boolean }
  | { type: 'notice'; text: string }
  | { type: 'compacted'; before: number; after: number }
  | { type: 'session.deleted' }
  | { type: 'agent.removed' }
  | { type: 'tool.reconciled'; callId: string; outcome: 'verified-applied' | 'verified-not-applied' }
);
export interface SessionStore {
  getAgent(id: string): Promise<AgentRecord | undefined>; putAgent(agent: AgentRecord): Promise<void>;
  listAgents(sessionId: string): Promise<AgentRecord[]>; append(event: AgentEvent): Promise<void | AgentEvent>;
  history(sessionId: string): Promise<AgentEvent[]>;
  putAttachment(sessionId: string, content: string): Promise<string>;
  readAttachment(sessionId: string, id: string, offset: number, limit: number): Promise<string>;
  commit?(agent: AgentRecord, event: AgentEvent, checkpoint?: import('./execution-state.js').StepCheckpoint, operation?: import('./execution-state.js').LedgerRecord): Promise<AgentEvent>;
  operation?(agent: AgentRecord, callId: string): Promise<import('./execution-state.js').LedgerRecord | undefined>;
  unresolvedOperation?(agent: AgentRecord, name: string, fingerprint: string): Promise<boolean>;
  reconciledOperation?(agent: AgentRecord, name: string, fingerprint: string): Promise<ToolResult | undefined>;
  journal?(sessionId: string): Promise<AgentRecord[]>;
}
export type ToolErrorKind = 'validation' | 'denied' | 'timeout' | 'cancelled' | 'service' | 'unknown';
export interface ToolResult { facts?:ToolFacts; text: string; isError?: boolean; images?: string[]; errorKind?: ToolErrorKind; materialScopes?: string[] }
export interface ToolMiddleware { beforeExecute?(name: string, args: Readonly<Record<string, unknown>>, context: ToolContext): Promise<void>; afterExecute?(name: string, result: Readonly<ToolResult>, context: ToolContext): Promise<void> }
export interface ToolContext {
  generate?(input: { profileId: string; messages: Message[]; maxOutput: number }): Promise<ModelResponse>;
  callId?: string;
  agent: AgentRecord; signal: AbortSignal;
  approve(title: string, details: string): Promise<boolean>;
  question(questions: { id: string; question: string; options?: string[] }[]): Promise<Record<string, string>>;
}
export interface ToolDefinition extends ToolSchema {
  /** Host-audited planning access; never derived from remote MCP annotations. */
  planSafe?: boolean;
  effect: 'read' | 'write' | 'unknown' | 'control';
  approval?: 'managed';
  parallelSafe?: boolean;
  timeoutMs?: number;
  isolation?: 'host-audited' | 'os-process' | 'remote';
  authorize?(args: Record<string, unknown>, context: ToolContext): Promise<boolean> | boolean;
  execute(args: Record<string, unknown>, context: ToolContext): Promise<ToolResult>;
}
export interface RuntimeOptions {
  profiles(): ModelProfile[]; key(profileId: string): Promise<string | undefined>;
  adapter: ModelAdapter; store: SessionStore; tools: import('./tools.js').ToolRegistry;
  event?(event: AgentEvent): void;
  approve(agent: AgentRecord, request: { id: string; title: string; details: string; callId?: string }, signal: AbortSignal): Promise<boolean>;
  question(agent: AgentRecord, questions: { id: string; question: string; options?: string[] }[], signal: AbortSignal): Promise<Record<string, string>>;
  limits?: Limits;
  lazyTools?: boolean;
  toolFilter?(tool: ToolSchema, agent: AgentRecord): boolean;
  estimateCost?(profileId: string, usage: Usage): number | undefined;
  /** Desktop orchestration can schedule the same host-controlled execution steps. */
  scheduler?: AgentScheduler;
}
export type AgentStage = 'context' | 'model' | 'tools' | 'evidence';
export type AgentStep = { route: AgentStage | 'done'; seq: number };
export type AgentScheduler = (input: {
  agent: Readonly<AgentRecord>;
  concurrency: number;
  signal: AbortSignal;
  step(stage: AgentStage): Promise<AgentStep>;
}) => Promise<void>;
export class BudgetExceeded extends Error { constructor(message = '任务树已达到模型请求预算，请确认后继续。') { super(message); this.name = 'BudgetExceeded'; } }
