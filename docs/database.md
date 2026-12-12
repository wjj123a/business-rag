# 从一份报表读懂数据库

本文覆盖知识库的 20 张业务表和 1 张历史表。迁移 0004 新增 [7 张交易表](commerce-schema.md)，迁移 0005 新增 [4 张对客客服表](store-guide.md)。迁移 0006 新增 [4 张 Agent 运行与记忆表](agent-harness.md)。迁移 0007 新增 [9 张工单、知识审核与售后表](commerce-schema.md)，参见[闭环演示](ticket-loop.md)。迁移 0008 新增 [6 张评测与提示词管理表](commerce-schema.md)。另有 Alembic 自己的迁移版本表。部署使用 PostgreSQL，离线练习可以使用 SQLite。[模型](../backend/app/models.py)定义字段，[初始迁移](../backend/migrations/versions/0001_initial.py)创建业务表。为兼容已有数据库，保留[历史迁移](../backend/migrations/versions/0002_device_grant.py)创建的 `device_grant`。业务表都有字符串主键 `id` 和 UTC 创建时间 `created_at`。图中省略部分交叉外键。

```mermaid
erDiagram
  shop ||--o{ knowledge_base : owns
  app_user ||--o{ device_grant : legacy
  app_user ||--o{ kb_member : receives
  knowledge_base ||--o{ kb_member : grants
  app_user ||--o{ upload_task : starts
  knowledge_base ||--o{ upload_task : accepts
  upload_task ||--o{ upload_part : tracks
  shop ||--o{ stored_file : stores
  knowledge_base ||--o{ document : contains
  document ||--o{ document_version : versions
  stored_file ||--o{ document_version : supplies
  document_version ||--o| ingest_job : schedules
  ingest_job ||--o{ outbox_event : emits
  document_version ||--o{ document_chunk : splits
  document_version ||--o{ sheet_table : extracts
  sheet_table ||--o{ sheet_fact : measures
  knowledge_base ||--o{ chat_session : scopes
  app_user ||--o{ chat_session : asks
  chat_session ||--o{ chat_message : records
  chat_message ||--o| qa_run : answer
  qa_run ||--o{ retrieval_hit : ranks
  document_chunk ||--o{ retrieval_hit : matches
  chat_message ||--o{ answer_citation : cites
  document_version ||--o{ answer_citation : locates
  answer_citation ||--o{ citation_fact : aggregates
  sheet_fact ||--o{ citation_fact : contributes
```

[注册迁移](../backend/migrations/versions/0003_registration.py) 给账号和店铺增加 `workspace_id`。旧数据的空值表示原工作空间，只能匹配同样为空的记录。新增空间使用独立随机标识，知识库通过所属店铺归入空间。访问判断先校验空间，再判断管理员身份或成员角色。

## 写入时存什么

|表|每行代表什么|关键列和约束|
|---|---|---|
|app_user|登录账户|username 唯一，password_hash 使用 Argon2，active 控制可用性，is_admin 仅在所属 workspace_id 内有效|
|device_grant|历史浏览器授权记录|仅为兼容保留。应用已停止读写，历史记录不参与登录或权限判断|
|shop|店铺|code 唯一，name 用于展示，workspace_id 限定所属空间|
|knowledge_base|店铺下的资料集合|shop_id 与 name 联合唯一，kind 保存类别|
|kb_member|用户在库内的角色|kb_id 与 user_id 联合唯一，role 取 viewer、editor、admin|
|upload_task|一次可恢复的上传|用户、库、目标文档、文件名、大小、摘要确定复用条件。version_id 是完成后的逻辑引用|
|upload_part|已确认的一个分片|upload_id 与 part_no 联合唯一，保存大小、校验值和对象存储 ETag|
|stored_file|一份原件|shop_id、sha256、size 联合唯一。object_key 指向磁盘或对象存储|
|document|可持续更新的逻辑文档|kb_id、title。通过「上传新版」明确指定目标文档，同名不自动覆盖|
|document_version|一版可发布的内容|document_id 与 version_no 联合唯一，file_id 固定原件，status 与有效期控制召回|
|ingest_job|一个版本当前的处理任务|version_id 唯一。auto_publish 仅对注册时生成的示例任务启用。stage 区分解析和建索引，attempt、next_run_at 控制重试，lease_until、claim_token 校验领取权|
|outbox_event|一次待投递事件|与任务状态一起提交，payload 指向任务。启用 Kafka 后由投递逻辑发送，默认本地轮询数据库|
|document_chunk|可供检索的一段原文或表摘要|version_id 与 chunk_no 联合唯一，content、locator 保存内容和位置，可关联 table_id|
|sheet_table|某版工作簿中的一个区域|version_id、sheet_name、range_addr 联合唯一。headers、issue、approved 用于复核|
|sheet_fact|可定位到单元格的数值|table_id 与 cell_addr 联合唯一。保留指标、地区、SKU、期间、单位、原值、公式、扩展维度与明细/合计标记，value 使用 NUMERIC(30,8)|
|chat_session|一个用户在一个库内的会话|user_id、kb_id、title。会话列表按创建时间排序|
|chat_message|一条问题或回答|session_id、role、content、status。先创建回答记录，再保存终态|
|qa_run|一次问答执行|user_id 与 request_key 联合唯一，关联 question_id 和唯一 answer_id。route、status、detail 记录路径和诊断信息|
|retrieval_hit|一轮问答中的一个候选块|run_id 与 chunk_id 联合唯一，记录两路名次、融合分、重排分及是否入选上下文|
|answer_citation|回答中一个编号对应的证据|message_id 与 ordinal 联合唯一，固定 version_id、位置和摘录，可关联文本块或表格|
|citation_fact|一次引用所用的一项明细|citation_id 与 fact_id 联合唯一，支持从金额追溯所有参与计算的单元格|

## 三个值得演示的设计决定

**内容去重和访问权限分开。** 同店同内容可复用一个原件。读取原件要通过文档版本找到所属知识库并检查成员权限。仅知道文件摘要不能获取下载权限。

**撤回和删除仅作用于指定版本。** `published → withdrawn` 后阻止新下载。管理员确认删除后，`document_version.status` 变为 `deleted`，从列表隐藏。保留行和关联数据使历史引用继续受权限检查，避免复用版本号或误删其他版本共用的原件。逻辑删除不会释放文件占用的磁盘空间。

**发布和处理分开控制。** 版本通常经历 queued、processing、ready、published。解析发现歧义时进入 review，确认后再建索引。失败可以重试。发布时锁定逻辑文档并调整前一版截止时间。查询按左闭右开的有效区间选择版本，撤回后该版本退出检索。要恢复旧规则，明确发布相应内容的新版本。

**报表数字来自完整明细。** 文本问答可以限制上下文片段数。计算销售额时按条件从数据库取出已确认的明细，由 Python 使用 Decimal 汇总，排除合计行。页面只预览部分明细，数据库保留全部关联。默认向量索引保存在服务器文件中，可由分块重建。

## 用一条只读查询核对 30 万元

在示例库问过华东一季度销售额后，以下查询列出最近一条匹配回答涉及的单元格。预期是 D2 至 D7，两个 SKU 合计 300000 元。仅在有权查阅对应数据的数据库中执行。

```sql
WITH last_answer AS (
  SELECT r.answer_id
  FROM qa_run r JOIN chat_message q ON q.id = r.question_id
  WHERE q.content = '华东地区2026年第一季度销售额是多少？'
  ORDER BY r.created_at DESC LIMIT 1
)
SELECT t.sheet_name, f.cell_addr, f.region, f.sku, f.period, f.value, f.unit
FROM last_answer a
JOIN answer_citation c ON c.message_id = a.answer_id
JOIN citation_fact link ON link.citation_id = c.id
JOIN sheet_fact f ON f.id = link.fact_id
JOIN sheet_table t ON t.id = f.table_id
ORDER BY t.sheet_name, f.cell_addr;
```

本版的角色、状态和有效区间主要由服务层校验。直接改表会绕过这些约束。后续多实例扩容时，应结合真实查询计划补索引，并演练并发发布、重复投递和故障恢复。
