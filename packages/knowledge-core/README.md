# DragonAgent Knowledge Core

独立 TypeScript 检索编排，构建目标为 Node 24。应用注入文档索引适配器、查询改写器、分词和可选证据评分器。当前桌面实现使用 PostgreSQL、pgvector 和本地 Qwen。模型、凭据及操作授权由宿主管理。

```ts
import { RetrievalPipeline } from './dist/index.js';

const pipeline = new RetrievalPipeline({ retriever, rewrite, tokenize, bridgeTokens });
const result = await pipeline.search({
  query: '如何核对进程中断后的写入？',
  depth: 'multihop',
  context: '',
  mode: 'hybrid',
  signal: AbortSignal.timeout(20_000),
});
```

实现 `Retriever` 时，召回、词频、扩展和父块读取应使用相同的授权范围。结果包含原文定位及有限检索轨迹，便于在本机检查候选、关联词和停止原因。默认执行一轮扩展，调用方可将 `maxHops` 设置为 2。

完整源码评测及部署方式见项目文档 `docs/KNOWLEDGE-DEPLOY.md`。
