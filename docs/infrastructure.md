# 在本机运行完整中间件

`deploy/compose.yaml` 的 `full` 配置用于单机学习。API、Worker 和前端运行在宿主机。建议给 Docker 留出约 8 GB 内存，安装新版 Docker Compose v2、uv、Node.js 和 npm。当前只做了静态校验，五个容器尚未一起启动验证。

| 组件 | 宿主机端口 | 在项目中的作用 |
| --- | --- | --- |
| [PostgreSQL 17.12](https://github.com/docker-library/official-images/blob/master/library/postgres) | 5432 | 权限、版本、任务、Outbox、事实数据及会话 |
| [Redis 7.4.12](https://github.com/docker-library/official-images/blob/master/library/redis) | 6379 | 上传分片位图，断点续传以数据库及实际分片为准 |
| [Elasticsearch 8.19.26](https://www.elastic.co/guide/en/elasticsearch/reference/8.19/docker.html) | 9200 | 文本与向量索引，首次入库时自动创建 |
| [Kafka 4.1.2](https://kafka.apache.org/41/getting-started/docker/) | 9092 | 单节点 KRaft，Worker 投递 Outbox 并消费事件，数据库租约控制任务归属 |
| [SeaweedFS 4.56](https://github.com/seaweedfs/seaweedfs/blob/4.56/weed/command/mini.go) | 8333 | S3 兼容存储，保存分片及原文件 |

所有映射端口仅监听 `127.0.0.1`。Redis、Kafka 和 Elasticsearch 在此环境中没有鉴权，只适合可信的个人电脑，禁止通过反向代理或端口转发公开。该方案没有高可用或自动备份。

## 1. 准备独立配置

建议在全新的项目副本中练习。切换数据库、对象存储或索引不会迁移旧数据。若已有 `backend/.env`，请保留原配置，在副本操作。

从项目根目录进入 `backend`，执行 `uv sync --frozen`，再运行 `uv run python`。将以下 Python 代码粘贴到解释器。它仅新建 `.env`，已有同名文件时会退出并保留原文件。

```python
from pathlib import Path
from secrets import token_hex
pg = token_hex(24)
env = f"""JWT_SECRET={token_hex(32)}
POSTGRES_PASSWORD={pg}
DATABASE_URL=postgresql+psycopg://rag:{pg}@127.0.0.1:5432/rag
REDIS_URL=redis://127.0.0.1:6379/0
ES_URL=http://127.0.0.1:9200
ES_INDEX=business-rag-v1
KAFKA_BOOTSTRAP=127.0.0.1:9092
KAFKA_TOPIC=business-rag-ingest
S3_ENDPOINT=http://127.0.0.1:8333
S3_BUCKET=business-rag
S3_REGION=us-east-1
S3_ACCESS_KEY={token_hex(10)}
S3_SECRET_KEY={token_hex(24)}
"""
with Path(".env").open("x", encoding="utf-8") as file:
    file.write(env)

exit()
```

保护好 `.env`，避免提交或分享。Compose 只向相应容器传入所需变量。PostgreSQL 仅在空数据卷初始化时设置密码。

如需云端回答和向量检索，先参照 `backend/.env.example` 追加生成模型、Embedding 及可选重排配置。未配置模型时可以练习关键词检索和证据问答。启用云端服务前请确认允许发送相应文本。后续修改向量模型或维度时，使用新的索引名并重新入库。

## 2. 启动并检查依赖

以下命令均在 `backend` 目录执行。若 Elasticsearch 启动时报内存映射上限过低，请按 [Elastic 的系统配置说明](https://www.elastic.co/guide/en/elasticsearch/reference/8.19/docker.html) 检查 Docker 所在 Linux 或 WSL 实例的 `vm.max_map_count`，建议值为 `1048576`。

```sh
docker compose --env-file .env -f ../deploy/compose.yaml --profile full config --quiet
docker compose --env-file .env -f ../deploy/compose.yaml --profile full up -d --wait
docker compose --env-file .env -f ../deploy/compose.yaml --profile full ps
docker compose --env-file .env -f ../deploy/compose.yaml --profile full exec kafka /opt/kafka/bin/kafka-topics.sh --bootstrap-server kafka:29092 --create --if-not-exists --topic business-rag-ingest --partitions 3 --replication-factor 1
uv run python -c "from app.ingest_storage import s3, settings; s3().head_bucket(Bucket=settings.s3_bucket); print('S3 OK')"
```

Kafka 关闭了自动建主题。若调整 `KAFKA_TOPIC`，同步修改建主题命令。宿主机客户端连接 9092，容器内部管理命令使用 29092。SeaweedFS 的 `mini` 模式启动时按 `S3_BUCKET` 自动建桶。若最后一步暂时失败，等待服务初始化后重试，并核对容器日志、桶名和凭据。

## 3. 启动应用并验收

先在 `backend` 执行迁移和示例初始化。按提示设置管理员密码。示例初始化会自行驱动入库，建议完成后再启动常驻 Worker。

```sh
uv run alembic upgrade head
uv run python -m app.bootstrap --demo
uv run uvicorn app.main:app --host 127.0.0.1 --port 8000
```

在另一个 `backend` 终端运行 `uv run python -m app.worker`。在 `frontend` 目录运行 `npm ci`，再运行 `npm run dev`，用浏览器打开终端显示的本地地址并以 `admin` 登录。

1. 在电商示例库询问「质量问题退货运费谁承担」，检查引用是否指向售后手册。
2. 询问「2026 年一季度华东 A1001 销售额合计多少」，示例数据应得 180,000 元。
3. 上传一份新文档，观察入库、复核和发布过程。检查原件能否下载，以及发布后是否能检索到新内容。
4. 在浏览器访问 [索引计数](http://127.0.0.1:9200/business-rag-v1/_count)，确认 Elasticsearch 实际写入。单看 API 健康检查无法验证每个依赖。

## 停止和保留数据

先停止宿主机上的三个进程，再在 `backend` 执行以下命令。命名卷会保留。下次复用原配置执行启动命令即可，避免添加会删除数据卷的 `-v`。

```sh
docker compose --env-file .env -f ../deploy/compose.yaml --profile full down
```
