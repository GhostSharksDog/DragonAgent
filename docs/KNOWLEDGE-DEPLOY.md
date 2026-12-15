# 运行 DragonAgent 知识库

知识库依赖本机 PostgreSQL/pgvector、文档解析服务和可选的本地模型。普通聊天、插画和桌宠可独立运行。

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

需要百炼向量时，在应用内加密保存密钥，然后显式创建使用百炼的知识库。文档片段和查询会发给百炼。云端聊天读取检索结果需要另行授权。

建议先使用本地 Qwen，便于离线导入私有资料，也无需承担逐片段的 API 费用。索引量较大且本机吞吐不足时，可以新建百炼向量库，单独切换索引来源。同一个库沿用建库时的向量模型，切换向量模型需要重建文件索引。

## 导入和检索

创建知识库，选择文档、目录或代码仓库。重复选择同一目录或仓库会按哈希增量同步，并移除已不在来源范围内的文件。中途失败或关闭应用后，可以在该库的「来源」里点击「继续上次索引」，跳过已完整索引的文件。使用「检索预览」检查匹配片段与原文件，再通过输入栏的知识库入口关联聊天。

库中正文、索引和记忆存于 Docker 持久化卷。把数据库备份与 DragonAgent 应用数据分开管理。卸载应用前可在界面删除知识库，或自行保留 Docker 卷供以后恢复。

## 命令兼容性

Windows 命令在本机 AppContainer 工作区运行。应用不向其中复制 `.git`、`node_modules`、依赖缓存和常见凭据文件。需要当前宿主环境的命令可通过一张单次确认卡放行。stdio MCP 须提供本机 EXE 的绝对路径，依赖网络的服务建议使用远程 HTTP 连接。
