# Windows 原生知识库部署与恢复

DragonAgent 0.9.0 使用本机 PostgreSQL 与 pgvector 存储知识库，使用 Qwen 生成向量。数据库在线时即可检索已有资料。导入 Office 或 PDF 时，再按需启动本机文档解析器。

## 目录与端口

在源码目录旁建立 `DragonAgent-Knowledge`。以下端口专用于本机，配置前先检查端口占用。

| 位置 | 用途 |
|---|---|
| `postgresql-16.16/` | Windows PostgreSQL 16.16 和 pgvector 0.8.7 |
| `postgresql-data/` | PostgreSQL 数据目录，监听 `127.0.0.1:55433` |
| `models/`、`llama.cpp/` | Qwen GGUF 和 Windows CPU 推理程序及 DLL |
| `parser/` | Java 客户端启动脚本和解析器 JAR，监听 `127.0.0.1:58322` |
| `backups/` | 本机数据库逻辑备份，独立于运行目录保存 |

## 初始化 PostgreSQL

1. 解包 [EDB 的 PostgreSQL 16.16 Windows x64 二进制](https://www.enterprisedb.com/download-postgresql-binaries)。从 pgvector 的 `v0.8.7` 源码为 PostgreSQL 16 编译扩展，或使用经核验的同版本 Windows 构建。原生验收使用社区 Windows 归档并核对发布页的 SHA256。安装文件应包含 `lib/vector.dll` 和 `share/extension/vector.control` 及对应 SQL。 [pgvector Windows 构建说明](https://github.com/pgvector/pgvector#windows) · [本次使用的 Windows 构建](https://github.com/andreiramani/pgvector_pgsql_windows/releases/expanded_assets/0.8.7)
2. 用 PostgreSQL `initdb` 初始化新的专用数据目录。使用 UTF-8、SCRAM 和独立管理账号 `dragon_pg_owner`，初始密码由 `-W` 提示输入。向新目录的 `postgresql.conf` 写入 `listen_addresses = '127.0.0.1'` 和 `port = 55433`。以下命令从源码根目录执行。

   ```powershell
   $knowledgeRoot = (Resolve-Path ../DragonAgent-Knowledge).Path
   $pg = Join-Path $knowledgeRoot 'postgresql-16.16/bin'
   $data = Join-Path $knowledgeRoot 'postgresql-data'
   & "$pg/initdb.exe" -D $data -U dragon_pg_owner --encoding=UTF8 --locale=C --auth=scram-sha-256 -W
   Add-Content -LiteralPath (Join-Path $data 'postgresql.conf') -Encoding ascii -Value @(
     "listen_addresses = '127.0.0.1'", 'port = 55433'
   )
   ```

3. 启动独立后台任务。以下命令使用 PowerShell 7，以当前登录用户运行。任务处于 `Running` 表示 PostgreSQL 正在接受该任务托管。日志位于知识库目录的 `postgresql-task.log`。需要维护停库时，先停掉任务的自动重启或登录触发，再使用 `pg_ctl -D <数据目录> -m fast -w stop`。

   ```powershell
   Copy-Item deploy/knowledge/Run-Native-Postgres.ps1 -Destination $knowledgeRoot
   $launcher = Join-Path $knowledgeRoot 'Run-Native-Postgres.ps1'
   $account = [Security.Principal.WindowsIdentity]::GetCurrent().Name
   $action = New-ScheduledTaskAction -Execute (Get-Command pwsh.exe).Source `
       -Argument "-NoProfile -NonInteractive -WindowStyle Hidden -File `"$launcher`" -KnowledgeRoot `"$knowledgeRoot`"" `
       -WorkingDirectory $knowledgeRoot
   $trigger = New-ScheduledTaskTrigger -AtLogOn -User $account
   $principal = New-ScheduledTaskPrincipal -UserId $account -LogonType Interactive -RunLevel Limited
   $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
       -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew `
       -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
   Register-ScheduledTask -TaskName 'DragonAgent Native PostgreSQL' -Action $action `
       -Trigger $trigger -Principal $principal -Settings $settings
   Start-ScheduledTask -TaskName 'DragonAgent Native PostgreSQL'
   & "$pg/pg_isready.exe" -h 127.0.0.1 -p 55433
   ```

4. 用管理账号在 `psql` 中执行 `CREATE ROLE dragon_agent LOGIN;`，再用交互命令 `\password dragon_agent` 设置独立密码。创建由 `dragon_agent` 拥有的数据库 `dragon_knowledge`。连接该数据库后，用管理账号执行 `CREATE EXTENSION vector VERSION '0.8.7';`。应用账号保持普通权限。已有备份时先按下文恢复，再打开应用。

5. 在「知识库 → 环境设置」填入数据库端口 `55433`、数据库 `dragon_knowledge`、账号 `dragon_agent`、应用密码、模型与 `llama-server.exe` 的绝对路径，以及解析端口 `58322`。应用通过系统加密存储密码。GGUF 默认文件名可参阅[常规部署指南](KNOWLEDGE-DEPLOY.md#配置本地-qwen)。

## 按需解析 Office 与 PDF

使用 Java 21 和 Maven 构建解析器。把脚本和 JAR 放在知识库目录下的 `parser/`。Tesseract 可安装到可执行路径或 `parser/ocr-runtime/Library/bin/`，简体中文和英文语言数据分别为 `chi_sim.traineddata` 与 `eng.traineddata`。使用后者布局时，将语言文件放入 `parser/tessdata/`。已有 OCR 安装可以直接沿用其 PATH 和语言配置。

```powershell
mvn -f deploy/knowledge/pom.xml -DskipTests package
$parser = Join-Path $knowledgeRoot 'parser'
New-Item -ItemType Directory -Path $parser -Force | Out-Null
Copy-Item deploy/knowledge/Start-Document-Parser.ps1 -Destination $parser
Copy-Item deploy/knowledge/target/parser.jar -Destination (Join-Path $parser 'parser-windows.jar')
pwsh -NoProfile -File (Join-Path $parser 'Start-Document-Parser.ps1') -Java 'C:/path/to/jdk-21/bin/java.exe'
Invoke-RestMethod http://127.0.0.1:58322/health
```

每次导入前启动即可。默认在最后一次解析结束后空闲 10 分钟退出。端口改变时同步更新应用设置，可用 `-Port` 指定端口。启动异常时查看 `parser/logs/`。恢复服务后在环境设置重新检测连接。扫描件的 OCR 准确度取决于图像质量。

## 导出和恢复现有向量

更换数据库前暂停知识库写入。使用逻辑备份可保留库 ID、片段 ID、向量、记忆、引用和元数据。保留源文件和模型的原路径有助于继续打开引用并匹配嵌入模型签名。另行备份桌面应用数据以保留聊天关联与加密配置。对可信备份使用 PostgreSQL 标准工具，并为密码使用交互提示。 [pg_dump](https://www.postgresql.org/docs/16/app-pgdump.html) · [pg_restore](https://www.postgresql.org/docs/16/app-pgrestore.html)

```powershell
# Windows 原生数据库备份
& "$pg/pg_dump.exe" -h 127.0.0.1 -p 55433 -U dragon_pg_owner -W `
    -Fc --no-owner --no-privileges -f "$knowledgeRoot/backups/dragon_knowledge.dump" dragon_knowledge

# Docker 源库备份，容器名按实际部署填写
$sourceContainer = 'dragonagent-knowledge-postgres'
docker exec $sourceContainer pg_dump -U dragon_agent -Fc --no-owner --no-privileges `
    -f /tmp/dragon_knowledge.dump dragon_knowledge
docker cp "${sourceContainer}:/tmp/dragon_knowledge.dump" "$knowledgeRoot/backups/dragon_knowledge.dump"
Get-FileHash "$knowledgeRoot/backups/dragon_knowledge.dump" -Algorithm SHA256
```

恢复时使用新库。先建立应用角色和 `vector` 扩展，再生成归档清单。注释清单中 `EXTENSION - vector` 和 `COMMENT - EXTENSION vector` 两项，沿用管理账号已装好的扩展。其余表、数据、约束和索引一并恢复，由应用账号拥有。恢复命令支持任意新库名，完成后在应用填写同一个名字。

```powershell
$dump = Join-Path $knowledgeRoot 'backups/dragon_knowledge.dump'
$list = Join-Path $knowledgeRoot 'backups/restore.toc'
& "$pg/pg_restore.exe" --list $dump | ForEach-Object {
  if ($_ -notmatch '^;' -and $_ -match '\b(?:EXTENSION - vector|COMMENT - EXTENSION vector)\b') { ';' + $_ }
  else { $_ }
} | Set-Content -LiteralPath $list -Encoding ascii
& "$pg/pg_restore.exe" -h 127.0.0.1 -p 55433 -U dragon_pg_owner -W -d dragon_knowledge `
    --role=dragon_agent --no-owner --no-privileges --single-transaction --exit-on-error --use-list=$list $dump
```

在源库和恢复库分别运行以下 SQL，比对片段数、向量数和内容摘要，再检查 HNSW 索引。随后用正式版查询旧文档、打开引用，并导入一份新的 Word 或 PDF 进行检索。Docker 回退时保留原容器和数据卷，重新启动对应容器并在应用填写原连接与原密码。切回之前先导出原生库中新写入的数据。停用源容器前保持源库可读，直到目标端验证通过。

```sql
SELECT count(*) AS passages, count(embedding) AS vectors,
       md5(string_agg(id::text || ':' || md5(embedding::text), ',' ORDER BY id)) AS vector_digest
FROM da_chunk;
SELECT indexname FROM pg_indexes WHERE tablename = 'da_chunk' AND indexdef ILIKE '%hnsw%';
```

## 复测与资料边界

此次迁移比对了 25 个原片段的向量摘要。正式版实测了 Word、扫描 PDF 导入与纯向量命中。停掉 DragonAgent 专用容器后，旧文档仍可混合检索，其他项目容器继续运行。查询与解析用到的模型、数据库、原始文件、备份、账号配置及密钥保存在用户本机。GitHub 提供源码、部署说明和验收脚本。

验收脚本使用与源码同级的 `DragonAgent-Knowledge`，可用 `DRAGON_RAG_HOME` 改变位置。`scripts/reranker090-live.mjs` 可独立测试重排。需要写入的验收脚本使用隔离的测试数据库端口和凭据，示例见[复现检索评测](KNOWLEDGE-DEPLOY.md#复现检索评测)。
