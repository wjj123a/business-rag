# 数据库设计 · 商城与 AI 扩展

[架构](platform.md) · [阶段计划](roadmap.md) · [既有 20 张业务表和历史表](database.md)

## 第一阶段

复用 shop、app_user、knowledge_base 和工作空间权限。顾客与商家分别认证。以下为逻辑表，具体列和约束见[迁移 0004](../backend/migrations/versions/0004_commerce.py)。各行使用独立 ID 和创建时间。金额整型分，时间保存 UTC，页面按当地时间展示。

```mermaid
erDiagram
  shop ||--o{ customer : serves
  shop ||--o{ product : sells
  product ||--|{ product_variant : has
  customer ||--o{ cart_item : selects
  product_variant ||--o{ cart_item : in
  customer ||--o{ shop_order : places
  shop_order ||--|{ order_item : snapshots
  product_variant ||--o{ order_item : from
  shop_order ||--|{ order_event : tracks
```

|表|主要字段|约束、索引和用途|
|---|---|---|
|customer|shop_id、username、password_hash|店内用户名唯一。只保留密码哈希|
|product|shop_id、code、name、category、description、image、active|店内货号唯一。按店筛选在售商品，图片使用站内路径。演示分类固定|
|product_variant|product_id、sku、label、price、stock|款内 SKU 唯一，价格为正，库存非负。每种规格独立计价和扣库存|
|cart_item|customer_id、variant_id、quantity|同顾客同规格唯一，数量为正。加入不预占，结算重查|
|shop_order|shop_id、customer_id、request_key、request_hash、status、subtotal、discount、total、recipient、address|顾客和请求键唯一。按店及顾客查时间倒序。收件资料只用模拟信息。订单留存金额快照|
|order_item|order_id、variant_id、name、sku、label、image、price、quantity|索引 order_id。保留成交时名称、规格和单价。下架不影响历史|
|order_event|order_id、status、时间、说明|按订单时间展示模拟物流与状态变化，不接真实承运商|

### 一致性

顾客可选新人优惠，规则由后端计算，不能传任意金额。首次有效订单优惠随取消或全额退款恢复。订单创建按顾客串行，锁定所选规格并检查上架、数量和预览金额。库存不足、价格变化或越权时整笔回滚。按稳定顺序扣减多个规格，同一事务写订单、明细、事件并移除已结算购物车项。网络重试复用请求键。同键不同请求内容返回冲突。按状态和创建时间联合索引扫描待付款订单。

待付款可取消或模拟支付。已付款由商家发货，已发货由顾客确认收货。第一阶段支持未发货全额模拟退款，取消和退款仅回补一次库存。第四阶段已接入发货后的整单退货与同规格换新，换新后订单回到已发货。订单状态变化需校验前置状态与操作者。下架替代物理删除。演示订单没有实际资金流水。待付款超过 30 分钟后，支付接口直接拒绝。Worker 在入库轮次间约每 30 秒扫描一次，每批最多 100 单，复用取消流程释放库存。长时间入库或 Worker 停机会延迟回补。

## 第二阶段

[迁移 0005](../backend/migrations/versions/0005_guide.py) 增加四表。详细列、索引与接口见[对客客服设计](store-guide.md)。

|表|关系与约束|
|---|---|
|public_excerpt|按店审核，可关联商品、指定文档版本和片段。独立 FAQ 可单独停用|
|product_media|按店和商品关联图片或视频，保存说明、对象位置和发布状态|
|customer_session|按店和顾客或访客身份隔离，与内部 chat_session 分开|
|customer_turn|一轮问答保存证据摘要和指标。请求键去重，回放时复查证据|

## 第三阶段

[迁移 0006](../backend/migrations/versions/0006_agent.py) 增加 agent_run、tool_call、action_confirmation、customer_memory。详见 [Agent 表、状态和接口](agent-harness.md)。一次运行绑定一个顾客问答，多条步骤按序号唯一。每次运行最多一个确认目标，身份、摘要、有效期与消费状态共同约束操作。人工留言复用已确认记录，普通轨迹只存脱敏步骤。

首单优惠仍使用同一个结算函数，账号锁和有效订单共同约束资格。独立 promotion 和 coupon 表留待真正支持多活动、发券与核销时再引入，避免同时维护两套金额规则。

## 第四阶段

[迁移 0007](../backend/migrations/versions/0007_tickets.py)新增九张表。[工单与知识改进](ticket-loop.md)说明完整流程。复用 customer_turn、action_confirmation、public_excerpt 和订单表。所有权随店铺、顾客或访客身份校验。

|表|关系与约束|
|---|---|
|ticket|shop_id、owner_key、处理人、来源、状态、确认与重开标记。关联咨询时 turn_id 唯一，转人工可追溯 action_id|
|ticket_message|按工单和时间查看角色、操作者、事件及正文。工单与请求键联合唯一，摘要校验同键内容|
|feedback|每轮一个当前评价，记录原因、创建和修改时间|
|knowledge_candidate|按来源工单递增版本，保留作者、标题、正文、商品范围、审核人和状态。通过后指向独立 public_excerpt|
|candidate_review|按候选追加提交、驳回、发布、替换和撤回记录，保留操作人和备注|
|candidate_hit|候选版本与引用它的问答轮次联合唯一，撤回保留历史统计|
|return_case|关联订单、顾客和唯一工单。顾客与请求键联合唯一，部分唯一索引限制同订单同时仅一个活动申请|
|refund_record|记录实付退款金额，每订单最多一笔。未发货退款可无售后单|
|stock_movement|按规格记录变动、结存、原因，可关联订单与售后。结存非负，增减非零|

旧的已确认人工留言由初始化任务幂等补入，保留原始时间。存量库存沿用原值，不反推历史流水。

## 第五阶段

[迁移 0008](../backend/migrations/versions/0008_evaluation.py)新增六张表。参见[评测工作台](evaluation.md)。

|表|关系与约束|
|---|---|
|prompt_version|店铺内版本号唯一。不可变的导购补充提示词、前缀策略、作者与创建时间|
|eval_settings|每店一行，指向启用版本，空值使用内置版。保存三项可选 Token 单价|
|prompt_activation|按切换追加旧版、新版、操作人和时间。切换前加店铺锁并校验预期线上版本|
|eval_case|店铺自定义题与内置启用状态。内置标识在店内唯一，默认题随代码分发|
|eval_run|保留题目与预期快照、语料和评分指纹、参数、版本、费率、状态与最后进度时间。按店和时间查历史，按状态和时间领取任务|
|eval_result|运行和题序联合唯一。保存实际答案、来源、判定、步骤、耗时和用量。复核结论、备注、操作者与时间独立保存|

线上时间线复用 customer_turn.metrics 的 JSON 与 agent_run、tool_call，节点含父编号、起点、耗时和状态。通过店铺限定运行和关联问答。历史缺失字段留空。独立 span 表可在需要跨请求的大规模步骤聚合时再拆分。
