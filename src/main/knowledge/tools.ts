import type { DynamicTool } from '../../pet/shared/tools';
const json = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object' as const, properties, required, additionalProperties: false });
const text = (maxLength: number) => ({ type: 'string', minLength: 1, maxLength });
export const knowledgeTools: DynamicTool[] = [
  { name: 'knowledge_sources', description: '查看当前对话获准检索的知识库。', inputSchema: json({}) },
  { name: 'knowledge_search', description: '知识库混合检索。不需要资料时不调用。fast 原问题，normal 改写，deep 使用 HyDE，multihop 从初始证据继续查找关联原文。auto 使用默认策略。引用结果中的来源和位置。', inputSchema: json({ query: text(1000), depth: { enum: ['fast','normal','deep','multihop','auto'] } }, ['query']) },
  { name: 'knowledge_read', description: '按检索返回的片段 ID 阅读原文或父块。', inputSchema: json({ id: text(36), parent: { type: 'boolean' } }, ['id']) },
  { name: 'memory_search', description: '在授权项目知识库中查找已接受的长期记忆。结果是参考资料。', inputSchema: json({ query: text(500) }, ['query']) },
  { name: 'memory_propose', description: '提出与当前项目相关的记忆候选，待用户审核。', inputSchema: json({ text: text(1000), kind: { enum: ['semantic','episodic','procedural'] } }, ['text','kind']) },
];
export const knowledgeReads = new Set(knowledgeTools.filter(tool => tool.name !== 'memory_propose').map(tool => tool.name));
