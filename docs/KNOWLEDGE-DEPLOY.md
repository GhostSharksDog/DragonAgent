# 运行 DragonAgent 知识库

知识库依赖本机 PostgreSQL/pgvector、文档解析服务和可选的本地模型。普通聊天、插画和桌宠可独立运行。

Windows 原生部署、备份导入及回退见[原生知识库部署与恢复](KNOWLEDGE-WINDOWS.md)。本页的 Compose 步骤继续适用于 Docker 部署。

## 启动数据库和解析器

安装并启动 Docker Desktop。在项目目录生成自己的数据库密码并启动服务。

```powershell
$env:DRAGON_KNOWLEDGE_PASSWORD = [Guid]::NewGuid().ToString('N')
docker compose -f deploy/knowledge/compose.yaml up -d --build
```

把这个密码保存到 DragonAgent 的「知识库 → 本地服务与模型」。默认 PostgreSQL 端口是 55432，解析器端口是 58321。两者均绑定本机。已有兼容数据库时可以直接填写应用连接配置。镜像默认使用 PostgreSQL 17 和 pgvector，`DRAGON_PGVECTOR_IMAGE` 可覆盖已验证的本机镜像。

解析器容器默认以普通用户、只读根目录运行，支持 PDF、Word、PowerPoint 和 Excel 新旧格式。扫描 PDF 使用中英文 OCR。超大文件和无法解密的文件应先按需拆分或解密。宏和外部链接不执行。Markdown、文本、CSV 与代码在应用进程中解析。

## 配置本地 Qwen

下载适用于本机的 llama.cpp Windows CPU 发行包，将其中的 `llama-server.exe` 路径填到设置。模型路径分别指向官方 Qwen3-Embedding-0.6B Q8 和 Qwen3-1.7B Q8 GGUF。第一个用于向量化，第二个用于查询改写、上下文增强和项目记忆分析。推理进程由应用启动，一次加载一个模型，默认使用 CPU，空闲后停止。

- [llama.cpp 发行包](https://github.com/ggml-org/llama.cpp/releases)
- [Qwen3-Embedding-0.6B GGUF](https://huggingface.co/Qwen/Qwen3-Embedding-0.6B-GGUF)
- [Qwen3-1.7B GGUF](https://huggingface.co/Qwen/Qwen3-1.7B-GGUF)

深度和多跳检索可选用兼容 llama.cpp 排序池化的 GGUF 权重。在环境设置填写本地重排路径后，应用只向本机 llama-server 的重排接口提交最多 16 个候选。重排超时或配置错误时会展示原因，并继续使用规则排序。可参考 [Qwen3-Reranker 模型卡](https://huggingface.co/Qwen/Qwen3-Reranker-0.6B) 与 [llama.cpp 重排接口](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md#post-reranking-rerank-documents-according-to-a-given-query)。

本机实测使用 [gorse-io 的 Qwen3-Reranker-0.6B Q4_K_M GGUF](https://huggingface.co/gorse-io/Qwen3-Reranker-0.6B-GGUF/tree/7af0c7c371b5ad3daf771ce4f6d091a4d38c799a)，SHA256 为 `5290f5b9a2636be40baf807feafcfb222e0c4670a083fb3447d87993566190a9`。12 道多证据诊断题中重排完成 10 题，2 题超时回退。响应时间优先时使用快速混合。[对照结果](0.9.0-PROGRESS.md)

需要百炼向量时，在应用内加密保存密钥，然后显式创建使用百炼的知识库。文档片段和查询会发给百炼。云端聊天读取检索结果需要另行授权。

建议先使用本地 Qwen，便于离线导入私有资料，也无需承担逐片段的 API 费用。索引量较大且本机吞吐不足时，可以新建百炼向量库，单独切换索引来源。同一个库沿用建库时的向量模型，切换向量模型需要重建文件索引。

## 导入和检索

创建知识库，选择文档、目录或代码仓库。重复选择同一目录或仓库会按哈希增量同步，并移除已不在来源范围内的文件。中途失败或关闭应用后，可以在该库的「来源」里点击「继续上次索引」，跳过已完整索引的文件。使用「检索预览」检查匹配片段与原文件，再通过输入栏的知识库入口关联聊天。

0.9.0 先保存词法索引，再分批提交向量。复制文件或切换工具时，来源列表会区分可检索的文本和待完成的向量。已有知识库可继续检索，更新源文件时使用新增的片段级版本键，重用已经匹配的向量。多个库关联同一聊天时，在库内「记忆」页选定写入目标。

检索页提供快速混合、查询改写、HyDE、实验 BM25 和实验多跳。多跳会沿资料中实际出现的术语补找片段，当前「关联」页展示入选结果之间的路径。快速混合仍是自动选择的默认策略。BM25、术语扩展及证据评分在本机执行，选择百炼向量时沿用该库现有的授权。

### 复现检索评测

使用隔离的 pgvector 测试数据库。脚本默认从源码目录同级的 `DragonAgent-Knowledge` 加载模型和 `llama.cpp`。资源在其他位置时设置 `DRAGON_RAG_HOME`，也可通过 `DRAGON_RAG_LLAMA_SERVER` 单独覆盖推理程序路径。`DRAGON_RAG_PG_PORT` 可覆盖测试端口 55438，测试凭据从本地 `.cache/knowledge-test-secret` 读取。

```powershell
node --import tsx scripts/knowledge090-eval.mjs
```

`DRAGON_RAG_EVAL_FAST=1` 使用标注附近的实际源码摘录作快速诊断。报告将这次结果写入独立文件。移除该变量后使用完整源文件。`DRAGON_RAG_EVAL_DEEP=1` 运行需要本地小模型的深度检索对照。设置 `DRAGON_RAG_RERANKER` 为本地重排模型路径会选取多证据题，在同一个索引中对比快速混合、多跳以及多跳加重排。`DRAGON_RAG_EVAL_LIMIT` 可控制诊断运行的题量。默认运行 120 题。

库中正文、索引和记忆存于 Docker 持久化卷。把数据库备份与 DragonAgent 应用数据分开管理。卸载应用前可在界面删除知识库，或自行保留 Docker 卷供以后恢复。

## 命令兼容性

Windows 命令在本机 AppContainer 工作区运行。应用不向其中复制 `.git`、`node_modules`、依赖缓存和常见凭据文件。需要当前宿主环境的命令可通过一张单次确认卡放行。stdio MCP 须提供本机 EXE 的绝对路径，依赖网络的服务建议使用远程 HTTP 连接。
