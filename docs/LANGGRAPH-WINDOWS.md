# DragonAgent 1.0 在 Windows 上的构建和恢复

桌面由 Electron 启动本地 Python 进程，通过匿名标准输入输出管道交换版本化消息。LangGraph 调度上下文准备、模型轮次、工具批次和证据汇总。协作图保存计划确认、执行与复核阶段。子 Agent 使用独立图和共享任务预算。

工具校验、审批、文件作用域、AppContainer、模型适配及密钥由 TypeScript 持有。图进程收到的检索候选只含必要的片段编号。索引、Qwen 模型、文档解析与 pgvector 继续使用现有部署。见 [Windows 原生知识库](KNOWLEDGE-WINDOWS.md)。

## 构建和验收

开发工具为 PowerShell 7、Node.js 24、pnpm、Python 3.13 和 uv。发行包携带独立 Python、锁定的 wheels 及许可证。安装和便携启动均走应用自带运行时。

```powershell
pwsh -NoProfile -File scripts/prepare-langgraph.ps1
pnpm typecheck
pnpm test
pnpm test:langgraph
pnpm package
node scripts/release-check.mjs
```

开发版可在 PowerShell 设置 `DRAGON_EXPERIMENTAL_LANGGRAPH=1` 后运行 `pnpm test:planning`。本地依赖已进入 uv 缓存时，准备脚本支持 `-Offline`。可通过 `-Uv` 和 `-BuildPython` 指定开发工具路径。

## 中断恢复

退出、崩溃或重启后，在执行详情核对状态再选「从检查点继续」。普通 Agent 以宿主事件日志重建上下文，已写入账本的工具结果直接复用。已派发且无法确定结果的操作需要人工核对。协作在计划确认时可以读回图的中断点，重新显示确认卡。执行或复核中断时按最近持久化阶段恢复，已完成的执行轮次从账本核对。

发布前在任务空闲时备份 `%APPDATA%\DragonAgent` 和知识库。保留 `dragonagent.db`、`agent-core.db`、`graph-state.db`、`graph-workflows.db` 及相关附件。数据库打开时使用 SQLite 一致性备份，或等应用从托盘彻底退出后复制完整目录。

固定入口升级后如需回退，先退出应用，再从备份恢复匹配的发行目录和数据副本。回退前核对升级后已经写入的文件与外部操作，并保留新账本的备份。知识库数据使用原生 PostgreSQL 的独立备份和恢复流程。
