# 本地中文向量与索引重建

在 `backend/` 下操作，使用与 API 和后台任务相同的环境、数据库和数据目录。Agnes 3.0 Flash 负责生成回答，本地 BGE 负责把中文问题和文档片段转换为向量。

## 安装本地模型

```sh
uv sync --extra local --extra ocr
uv run --no-sync python -m app.manage_index download --directory data/models/bge
```

下载器使用 [Xenova/bge-small-zh-v1.5 固定版本](https://huggingface.co/Xenova/bge-small-zh-v1.5/tree/75c43b069aac4d136ba6bc1122f995fedcfd2781)，将量化模型和分词器保存为 `model.onnx`、`tokenizer.json`。两个文件经过 SHA256 校验后才会从临时目录安装，目标文件系统需支持硬链接。已有文件校验通过就跳过，内容不同会报错并保留原文件。可在联网机器提前下载，再把整个目录拷到部署机器。

在 `backend/.env` 设置以下两项。多进程或容器部署时建议使用一致的绝对路径，让各进程都能读取模型并共享数据目录。

```dotenv
LOCAL_EMBEDDING_DIR=data/models/bge
EMBEDDING_DIM=512
```

已设置模型目录时，下载命令可省略 `--directory`。本地模型优先于云端向量服务。启用后，服务启动环境也需保留 `local` 依赖。

## 补建已有资料的索引

在首次启用向量、切换模型、改变模型路径或切换存储后执行。配置了独立云端向量服务的环境也可以直接执行重建。云端服务将接收文档片段，并可能产生费用。

```sh
uv run --no-sync python -m app.manage_index rebuild
uv run --no-sync python -m app.manage_index rebuild --version-id VERSION_ID
```

第一条处理所有已发布版本，包括按日期回查的历史版本。第二条只处理指定版本，替换为实际版本 ID 即可。命令复用已有分块，保留发布状态。配置 `ES_URL` 时写入 Elasticsearch，其他情况保存到 `DATA_DIR/vectors`。若变更向量维度，应先换一个新的 `ES_INDEX`，原索引的向量维度无法原地修改。

单个版本失败后会继续处理其余版本，并返回非零退出码。根据失败列表重试，确认成功后重启使用新配置的 API 和后台任务，再用已知问题检查检索来源。已发布资料为空时无需重建，新资料会在入库时生成索引。
