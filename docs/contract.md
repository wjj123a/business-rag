# 电商知识库接口与运行行为

对照 [开发计划](plan.md)、[数据库模型](../backend/app/models.py) 和 [应用入口](../backend/app/main.py) 阅读。下文的路径统一加 `/api`，例如登录地址为 `POST /api/login`。应用按同源部署，未开放 Swagger、ReDoc 和 OpenAPI 路由。

## 通用约定

- HTTP 默认使用 JSON，分片上传和原件下载例外。除注册、登录与健康检查外，请发送 `Authorization: Bearer <token>`。WebSocket 在首帧传入令牌。公网部署应使用 HTTPS 和 WSS。
- ID 是字符串。下文的 `?` 表示可省略或可能为空。列表直接返回数组，当前没有分页。
- 时间使用 ISO 8601，推荐带时区，例如 `2026-12-01T00:00:00+08:00`。数据库统一存 UTC，无时区的输入也按 UTC 处理。
- HTTP 业务错误通常返回 `{"detail":"原因"}`，参数校验失败时 `detail` 也可能是数组。常见状态码有 401 登录失效、403 无权限、404 资源不可见或不存在、409 状态冲突、413 超出大小、422 参数不合法、429 登录过于频繁和 503 服务暂不可用。WebSocket 使用应用层事件报告错误。

## 账号和权限

[权限实现](../backend/app/auth.py) 按知识库分配角色，高一级继承低一级权限。工作空间管理员自动拥有本空间所有库的管理员权限。每个用户只能查看自己的会话，工作空间管理员也受此限制。

| 身份 | 可以做什么 |
| --- | --- |
| 未登录 | 查看数据库连通性、注册、登录 |
| 已登录 | 查看自己、当前配置状态、获授权的库和自己的可见会话 |
| 库成员 `viewer` | 查看和下载已发布版本、检索、提问 |
| 库编辑 `editor` | 查看未删除版本，下载其中未撤回的原件，上传、复核表格、重试失败任务 |
| 库管理员 `admin` | 查看成员、发布和撤回版本、删除已撤回版本 |
| 工作空间管理员 `is_admin=true` | 创建知识库、列出和创建用户、授予或撤销普通用户的库角色 |

| 方法和路径 | 输入与返回 |
| --- | --- |
| `GET /health` | 数据库执行 `SELECT 1` 成功后返回 `{"ok":true}` |
| `POST /register` | `{username,password}`，返回 201 和与登录相同的 `{user,token}`。自动创建独立工作空间、管理员、店铺、示例库和 5 份内置文档的入库任务。重名返回 409 |
| `POST /login` | `{username,password}` → `{token,user}`。用户对象含 `id, username, is_admin` |
| `GET /me` | 当前用户对象 |
| `GET /status` | `{llm,embedding,rerank,search,storage,queue}`。前三项是布尔值，后三项是组件名称。反映配置，实际连通性需要单独验证 |
| `GET /users`、`POST /users` | 列出用户，或用 `{username,password}` 创建普通用户并返回该用户。新密码长度 12–256 |
| `GET /kbs`、`POST /kbs` | 列出可见知识库，或用 `{name,kind?,shop_id?}` 创建。返回项含 `id,name,kind,shop_id,shop_name,role`。默认类型为 `general`，省略店铺时使用最早创建的一家 |
| `GET /kbs/{kb_id}/members` | 返回显式授权列表，每项为 `{user_id,username,role}` |
| `PUT /kbs/{kb_id}/members` | `{user_id,role}` 新增或更新授权。只有工作空间管理员可以修改成员 |
| `DELETE /kbs/{kb_id}/members/{user_id}` | 撤销授权。两种写操作均返回 `{"ok":true}` |

密码用 Argon2 哈希保存。登录返回有效期 8 小时的 JWT，过期后重新登录。按请求来源地址计数，单个进程内每 60 秒最多接受 12 次登录尝试，成功也计数。公开注册另限每个来源地址每 10 分钟最多 5 次尝试，同样按进程计数。用户名全站唯一，限 1 至 80 个字符。注册密码为 12 至 256 个字符。没有刷新令牌或自助重置密码接口。

公开注册只能创建自己的空间。管理员通过 `POST /users` 创建的普通成员归属该管理员所在空间，仍需按库授权。用户列表、成员管理、知识库、文档、检索与问答都受空间约束。旧用户和旧店铺仍同属原空间。示例文件由程序生成，索引完成后自动发布，普通上传仍需手动发布。

## 从上传到发布

[上传路由](../backend/app/ingest.py) 将原件、逻辑文档和版本分开管理。完成上传并取得版本 ID 后，仍需 [Worker](../backend/app/ingest_worker.py) 完成入库。

| 方法和路径 | 输入与返回 |
| --- | --- |
| `POST /uploads` | `{kb_id,filename,size,sha256,document_id?}` → `{id,part_size,uploaded,version_id}`。大小按字节，整文件 SHA-256 用 64 位十六进制表示。传入已有 `document_id` 即为该文档新增版本 |
| `PUT /uploads/{uid}/parts/{n}` | 请求体直接放分片字节，编号从 1 开始。返回 `{part_no,checksum}`，校验和为该片的 SHA-256 |
| `POST /uploads/{uid}/complete` | 无请求体。核对分片、合并并校验整文件，返回 `{version_id}`。重复完成返回同一版本。本地存储发现缺失或损坏的分片时返回 409，重新初始化同一上传后只需补传未确认的分片 |
| `GET /documents?kb_id=…` | 每行一个版本，按创建时间倒序。字段为 `id,title,version_id,version_no,status,error,created_at,valid_from,valid_to`。其中 `id` 是逻辑文档 ID |
| `GET /versions/{vid}/preview?offset=0&limit=10` | 编辑及以上角色可预览就绪或已发布版本，返回 `{items,total}`。每项有 `chunk_no,kind,locator,content`。按分块序号排序，最多每页 50 条。OCR 片段的 kind 为 ocr |
| `GET /versions/{vid}/file` | 流式下载原件。请求仍需携带令牌。已撤回版本禁止所有角色下载，对编辑和管理员返回 410，对只读成员返回 404 |
| `POST /versions/{vid}/retry` | 仅允许 `failed` 版本，从失败阶段重新排队，返回 `{"status":"queued"}` |
| `POST /versions/{vid}/publish` | 仅允许 `ready`。可传 `{valid_from?,valid_to?}`，默认立即生效。返回 `{"status":"published"}` |
| `POST /versions/{vid}/withdraw` | 仅允许 `published`，返回 `{"status":"withdrawn"}` |
| `DELETE /versions/{vid}` | 库管理员或工作空间管理员可删除单个已撤回版本，返回 `{"status":"deleted"}`。其他可见状态返回 409。删除后列表不再展示，再次访问版本返回 404 |

**删除范围。** 删除采用逻辑删除，保留版本号、共享原件、索引和历史引用关系。已删除版本不再用于检索或展示，引用它的历史回答继续隐藏。重新上传同一文件会创建新版本。撤回和删除无法收回此前已下载的副本或阻止已开始的传输。

**断点续传。** 客户端为每个文件独立初始化。若已返回 `version_id`，可直接查看该版本。否则按返回的 `part_size` 切分文件，只发送 `uploaded` 中缺少的编号，可并发、乱序发送。除最后一片外，每片长度必须等于 `part_size`。当前本地存储用 4 MiB，S3 用 8 MiB。相同编号重复发送相同内容可确认，内容冲突会返回 409。中断后用相同参数重新初始化。只有上传者可以操作该任务，并且仍需编辑权限。

**去重和恢复。** 同一用户、库、目标文档、文件名、大小和摘要可匹配已有任务。失败的上传任务或关联已撤回、已删除版本的任务不会被复用。再次提交旧任务的完成请求时，若版本已撤回或删除，返回 410。不同任务通过校验后，按店铺、摘要和大小复用原件。数据库保存分片记录，恢复时核对存储。Redis 位图可丢失并重建。长时间未完成的上传和遗留对象需要另行清理。

**异步状态。** 正常版本依次经过 `queued → processing` 解析、可选 `review`、再次 `queued → processing` 建索引、`ready` 待发布。普通上传需要手动发布。Worker 在同一数据库事务内登记任务和 Outbox 事件，按阶段领取任务并记录 30 分钟租约。可重试错误每阶段最多自动尝试三次，明确的格式错误直接失败。启用 Kafka 后仍由数据库决定任务归属，收到重复消息不代表需要重复处理。

**版本时间。** 检索只选同库、状态为 `published` 且满足 `valid_from ≤ as_of < valid_to` 的版本，空边界不限，省略 `as_of` 时用当前时间。发布新版本会截短同文档重叠的前一版本。有后续排期时，新版本的截止时间最多到下一版开始。撤回不会自动延长旧版，也无法直接重新发布已撤回的版本。只读成员查看列表和下载原件按发布状态判断，所以可看到已过期或未来生效的已发布版本。不要用排期限制原件的可见性。

### Excel 复核

[解析器](../backend/app/ingest_parse.py) 支持 PDF、DOCX、MD、TXT 和 XLSX。[兼容解析](../backend/app/ingest_pdf.py)使用 PDFium 读取特殊结构，安装 ocr 依赖时自动识别无文字层的图片页。[Excel 解析](../backend/app/ingest_excel.py) 恢复合并区域并推断多级表头。斜线表头、空值、缺少公式缓存等情况可能触发复核。程序不执行 Excel 公式，不支持任意视觉布局。

- `GET /versions/{vid}/review` 返回表格数组。每项含 `id,sheet_name,range_addr,headers,issue,approved,facts`。每个事实另含只读的 `formula,raw_value`。读取时 `value` 为十进制字符串或 `null`。
- `PUT /versions/{vid}/review/{table_id}` 仅允许处于 `review` 的版本。一次提交该表**全部**事实，保留每条的 ID 和单元格坐标。补齐空值，金额建议使用十进制字符串，最多 30 位有效数字、8 位小数。角色为明细 `detail` 或合计 `total`。返回 `{status}`。所有表通过后自动排队建索引。

假如某表只有一个数值单元格，可按以下结构提交，实际操作时替换 ID 和内容。

```json
{
  "approved": true,
  "facts": [
    {
      "id": "fact-id",
      "cell_addr": "D2",
      "metric": "销售额",
      "region": "华东",
      "sku": "A1001",
      "period": "2026-01",
      "value": "60000.00",
      "unit": "元",
      "role": "detail"
    }
  ]
}
```

## 检索与会话

| 方法和路径 | 输入与返回 |
| --- | --- |
| `POST /search` | `{kb_id,question,as_of?}` → 分块数组。问题去除首尾空白后长度为 1–2000 字符。无命中时返回空数组 |
| `GET /sessions` | 只返回本人仍有权限的会话，按创建时间倒序，每项含 `id,kb_id,title,created_at` |
| `GET /sessions/{session_id}/messages` | 消息按时间正序，每项含 `id,role,content,status,citations`。角色为 `user` 或 `assistant` |

[检索实现](../backend/app/rag_search.py) 返回 `chunk_id,version_id,title,locator,content,bm25_rank,vector_rank,rrf_score,rerank_score,in_context`。两路名次从 1 开始，未命中为 `null`。每路最多召回 30 项，每个名次贡献 `1 / (60 + rank)`，相加得到 RRF 分。可选重排只处理前 15 项，未重排时分数为空。对正文去空白后去重，最多 5 项标为 `in_context=true`。该接口用于检查文档检索，不执行报表求和、会话追问或模型生成。

[问答路由](../backend/app/rag.py) 优先尝试 [结构化报表查询](../backend/app/rag_facts.py)。问「2026 年一季度华东 A1001 销售额合计多少」时，示例库按明细计算 180,000 元，排除小计和合计。问题中的季度筛选报表记录，`as_of` 单独决定哪个文档版本可用。规则覆盖部分单指标查询、求和及排名，遇到单位冲突、跨表歧义等情况会要求澄清。不能依靠它执行任意分析或查询实时库存。

文档问答会使用本轮检索证据。追问识别依赖规则，最多回看最近三轮正常完成或降级返回的问题，忽略失败和取消的轮次。遇到独立问题时停止向前补充条件。例如先查华东一季度销售额，再问「那二月呢」，保留地区和指标，并将期间改为二月。历史消息状态包括 `running`、`done`、`fallback` 和 `error`。若本轮依赖的来源已撤回，读取历史时会将相关回答标记为 `hidden` 并隐藏正文和引用。已经发到客户端的内容无法追回。

## WebSocket 问答协议

每个问题建立一条 `WS /chat` 连接，例如同源 HTTPS 页面连接 `wss://<域名>/api/chat`。建连后 15 秒内发送一个 JSON 文本帧。首次提问可以省略 `session_id`，追问时传回上轮的会话 ID。每个新问题使用新的 `request_key`，推荐随机 UUID，最长 128 字符。

```json
{
  "token": "<登录令牌>",
  "kb_id": "<知识库 ID>",
  "question": "质量问题退货运费谁承担？",
  "request_key": "<本轮唯一编号>"
}
```

可选 `as_of` 与普通检索相同。以下帧按发送顺序示意，实际引用内容来自已发布文件。

```jsonl
{"type":"START","session_id":"session-id"}
{"type":"TOKEN","text":"质量问题经核实后，"}
{"type":"TOKEN","text":"店铺承担合理运费。[1]"}
{"type":"DONE","content":"质量问题经核实后，店铺承担合理运费。[1]","citations":[{"ordinal":1,"title":"售后手册.md","version_id":"version-id","locator":"退货规则","excerpt":"质量问题经核实后由店铺承担合理运费。"}]}
```

| 事件 | 客户端处理 |
| --- | --- |
| `START` | 保存 `session_id`。首帧校验失败时可能直接收到 `ERROR` |
| `TOKEN` | 将 `text` 追加到临时草稿。可能没有增量帧，也可能一次收到整段 |
| `DONE` | 用终态的完整 `content` **覆盖草稿**并展示 `citations`。报表结果、澄清和依据不足也可正常结束 |
| `FALLBACK` | 同样覆盖草稿。未启用生成、上游失败或引用编号不合格时，改为展示原文及引用 |
| `ERROR` | 清除草稿，展示 `content`。取消、超时、权限变化和请求冲突均可能进入此状态 |

- 生成期间可发送 `{"type":"CANCEL"}`。单次问答的生成任务与取消监听最多等待 120 秒，单次发送超时为 10 秒。服务端发送终态后关闭连接。若意外断开，应查询历史确认状态。
- `request_key` 在同一用户范围内唯一。用相同参数重连，已结束的问题可重放已保存的终态，仍在处理的问题返回错误。换问题、知识库、适用时间或指定不同会话时不能复用同一编号。没有按字符偏移续传。进程异常退出时，未写入终态的消息可能停留在 `running`。
- [生成模块](../backend/app/rag_stream.py) 从兼容接口读取 SSE，再通过 WebSocket 向浏览器输出。首段前对部分暂时性故障最多尝试三次，开始输出后遇到中断会丢弃未完成答案并尝试回退。引用检查核对编号是否存在，不能自动证明每句结论都由原文支持。
- 引用对外只提供 `ordinal,title,version_id,locator,excerpt`。报表摘录仅展示部分明细，完整参与记录在数据库中通过 `citation_fact` 关联。下载原件时使用 `version_id`。

## 后端配置及排查入口

从 `backend` 目录启动时会读取该目录的 `.env`，同名进程环境变量优先。对照 [配置定义](../backend/app/config.py) 和 [配置模板](../backend/.env.example)。API 与 Worker 应使用相同的数据库、文件目录、模型及索引配置。修改后重启相关进程，密钥只放服务端。

| 变量 | 含义和限制 |
| --- | --- |
| `JWT_SECRET` | 至少 32 个随机字符。更换后原令牌失效 |
| `DATABASE_URL`、`DATA_DIR` | 默认 SQLite 和本地 `data` 目录，也支持 PostgreSQL。先运行数据库迁移，单独启动 Worker |
| `FRONTEND_DIR`、`MAX_UPLOAD_BYTES` | 默认静态目录为 `frontend/dist`，单个文件上限为 104857600 字节，即 100 MiB |
| `API_BASE`、`LLM_MODEL` | 生成服务基址和模型名。后端追加 `/chat/completions`，需支持流式响应 |
| `LLM_API_KEY`、`DEEPSEEK_API_KEY` | 显式设置的非空 `LLM_API_KEY` 优先。仅当基址为 `https://api.deepseek.com` 或其 `/v1` 路径时才回退到 `DEEPSEEK_API_KEY`。兼容服务使用专门的 `LLM_API_KEY`。通用环境变量 `API_KEY` 会被忽略 |
| `LOCAL_EMBEDDING_DIR`、`EMBEDDING_DIM` | 配置本地目录时优先使用本地向量模型。需安装 `local` 可选依赖并提供兼容的 `tokenizer.json`、`model.onnx`。维度须与模型匹配 |
| `EMBEDDING_API_BASE`、`EMBEDDING_MODEL`、`EMBEDDING_API_KEY` | 云端向量配置，后端追加 `/embeddings`。没有可用向量配置时仍可用关键词检索 |
| `RERANK_URL`、`RERANK_MODEL`、`RERANK_API_KEY` | 重排需填写完整接口地址。失败时保留融合顺序 |
| `ES_URL`、`ES_INDEX` | 留空地址使用本地检索。切换索引或向量模型后需安排重新入库，旧向量不会自动迁移 |
| `REDIS_URL`、`KAFKA_BOOTSTRAP`、`KAFKA_TOPIC` | Redis 位图和 Kafka 事件投递均可选。未配置 Kafka 时 Worker 直接轮询数据库 |
| `S3_ENDPOINT`、`S3_BUCKET`、`S3_REGION`、`S3_ACCESS_KEY`、`S3_SECRET_KEY` | 配置端点后使用 S3 兼容存储，需预建桶。默认使用本地文件，切换后旧文件需自行迁移 |

启用云端向量、重排或生成会将相应文本发给所配置的服务，先确认数据使用范围。可选组件的本机启动步骤见 [完整中间件练习](infrastructure.md)。

排查时可沿三条关联查询数据库。上传从 `upload_task.version_id` 找到版本，再看 `ingest_job.stage`、错误和 `outbox_event` 的投递状态。问答按用户与 `request_key` 找到 `qa_run`，从 `route` 和 `detail` 查看本次路径、耗时及可用的用量记录。文档候选保存在 `retrieval_hit`，最终引用保存在 `answer_citation`，两者用途不同。

## 公网接入

新客户端直接调用 `POST /api/login`。已移除 `/api/device` 及其子路由，客户端应删除设备状态查询和配对步骤。旧浏览器 Cookie 无法用于登录或读取资料。

部署时设置 `PUBLIC_URL=https://shop.example.com`。后端校验公网协议和域名，对浏览器 WebSocket 额外检查 Origin。代理应覆盖公网标记与转发头，详见 [Nginx 配置](../deploy/example-rag.conf)。
