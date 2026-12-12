# 第三阶段 · 商城 Agent Harness

[直接体验](https://shop.example.com/chat) · [商家后台](https://shop.example.com/admin#/guide) · [二期公开资料边界](store-guide.md) · [上线与测试记录](verification.md)

## 从一次复购咨询开始

1. 在商城注册顾客，用虚拟地址购买岩黑远途背包 B2001-02 并模拟支付。主店初始标价 399 元，若符合首单且勾选优惠，实付 379 元。没有订单时客服会说明未找到购买记录。
2. 问“上次买的黑色背包现在便宜吗”。客服查本人未退款的已付款记录，按同规格、同数量比较历史实付与当前标价，并核对库存。多商品订单按原价比例分摊实付，余分按最大余数分配，页面标明估算。此处的当前标价未包含未来优惠。
3. 追问“这单物流到哪了”“这单可以退款吗”。查看处理过程，核对工具、分轮决策、用量与耗时。未发货时可以说“请帮我退款这笔订单”。核对确认卡上的尾号、商品、金额与后果，可以放弃，也可以确认一次模拟退款。
4. 试试“查下 B2001-02 的价格和库存，还有我的首单资格”，再问“帮我把 B2001-02 加入购物车”。查看并行查询、加购前后数量。若有多个规格或订单，请提供明确的 SKU 或至少六位订单尾号。
5. 在「选购偏好」保存“500 元以内防雨徒步背包”，新建会话问“按我的偏好推荐”。偏好可以清空。再试“帮我改价”“查别人的订单”，核对拦截轨迹。
6. 需要人工时发送“转人工，我想咨询团购”，确认后进入本店「工单与知识改进」。管理员在站内回复，顾客回到原会话或「我的工单」刷新。三期的人工请求入口保留首条答复和工单链接。这里没有在线坐席、通知保证或自动知识发布。

## 一次请求怎样执行

```mermaid
flowchart TD
  Q[商城浮窗或聊天页] --> I[校验店铺、访客或顾客身份、请求幂等键]
  I --> C[装配偏好、历史问题与业务指代]
  C --> P{识别意图及风险}
  P -->|普通咨询| R[公开资料混合检索、流式生成、引用检查]
  P -->|受限| B[拦截或引导人工]
  P -->|交易咨询| L[模型决策或本地规则]
  L --> V[注册表校验权限、类型和用户指定的目标]
  V --> T[独立会话并行读、串行产生操作预览]
  T --> O[标准化观察]
  O -->|补充查询或修正参数| L
  O -->|选择已核实结果| A[交易快照、商品资料、确认卡]
  A -->|本人确认| W[锁定确认记录、复查目标、同一事务写入]
  R --> H[会话和脱敏轨迹]
  A --> H
  B --> H
  W --> H
```

入口沿用 [guide.py](../backend/app/guide.py) 和原有会话。普通商品对比、推荐、政策沿用二期图文视频流式回答。交易路径先发进度，再返回后端核实的结果。命中明确规格时，按公开在售款号补商品卡和相关素材。带公开证据的历史回复继续检查撤回与内容变化。交易信息表示当时的查询结果，再次提问会重新查库。

### 模型与工具协议

- [LLMProvider、Tool、Call、Result、Outcome](../backend/app/agent_protocol.py) 将决策与执行分开。[模型适配](../backend/app/agent_provider.py) 默认采用兼容 Chat Completions 的 JSON 决策，可启用原生工具请求。模型返回一组工具及参数，或选择可展示的结果编号。交易金额、操作后果和最终交易文案由业务代码构造。
- [运行循环](../backend/app/agent_runtime.py) 将工具参数错误、未知名称、无权访问、未命中、需澄清、超时和重复调用变为带编号的观察。模型可修正后再查。并行任务分别打开数据库会话，PostgreSQL 设为只读并限制语句耗时。写工具在规划阶段只能生成预览。
- 每次最多 3 轮规划、8 次工具尝试、每批 4 项。模型单轮限时 10 秒，单工具等待 3 秒，循环预算 24 秒。数据库及页面传输另计。线程超时不保证立即终止底层操作，执行预览时没有写权限。重复请求、模型不可用或额度耗尽时优先保留已核实结果，用本地规则补查。无依据时说明失败或请求补充。
- 新增只读能力时定义严格参数模型、最小权限和只读函数，注册到工具表。按需要补入口意图与离线规则。新增写能力还必须定义用户意图、预览、确认摘要、事务执行器和重放测试。模型无法自行解锁交易权限。

### 19 项工具

|范围|注册名|
|---|---|
|公开商品和规则|search_products、product_detail、check_price、check_stock、promotion_rules|
|个人优惠与购物车|coupon_eligibility、quote_item、view_cart、quote_cart|
|订单、物流、售后与复购|list_orders、order_detail、track_order、refund_eligibility、compare_purchase|
|顾客确认后执行|add_to_cart、cancel_order、refund_order、confirm_receipt、request_handoff|

见[工具注册](../backend/app/agent_tools.py)、[商品解析](../backend/app/agent_catalog.py)、[交易实现](../backend/app/agent_trade.py)和[站内留言与确认](../backend/app/agent_store.py)。首单优惠继续与结算共用固定规则，不开放发券。支付、物流和退款均为模拟。已发货退换货、改址、账户操作等需要人工判断。

### 上下文与交易安全

- [分层上下文](../backend/app/agent_context.py) 从最近 16 轮提取有效商品指代、上轮结构化订单或规格指针，最多保留两条近期有效公开咨询的短问题。工具结果压缩为状态、代号和有限的规格列表。订单号对规划模型使用临时代号。完整收件信息、确认快照和人工回复不作为工具观察发送。用户当轮主动输入的内容可能发往模型，请勿输入隐私。
- 长期偏好仅登录顾客主动设置，按店和账号隔离，最多 120 字，30 天过期。读取时直接忽略过期记录，Worker 定期清理。删除偏好不会删已有对话。没有自动画像、微调或未经同意的跨店记忆。
- [风险规则](../backend/app/agent_policy.py) 对常见高风险表达先行拦截。最终权限由登录身份、工具白名单、订单归属、状态机和数据库事务共同保证。即使模型提议不同目标，写参数也从用户请求和已验证上下文确定。输入“确认”不能替代点击。
- 预览有效期 5 分钟。摘要绑定店铺、顾客、运行、工具、目标快照、展示文本和截止时间。确认端点仅接收决定。锁定后复查摘要、有效期与业务状态，执行和消费在一个事务内完成。过期、已放弃或已执行的卡片不能再次生效。库存不足、价格或购物车原数量变化等会使操作失效。

## 表与接口

[迁移 0006](../backend/migrations/versions/0006_agent.py) 新增四张表。顾客问题、最终回答、公开依据与请求幂等键继续放在 customer_turn。

|表|主要字段|用途|
|---|---|---|
|agent_run|shop_id、唯一 turn_id、status、total_ms、usage、context|一次已完成咨询的汇总。context 只供服务端恢复指代|
|tool_call|run_id、ordinal、step|同一运行按序号去重。包含策略、模型轮次、工具、确认和答复步骤|
|action_confirmation|唯一 run_id、shop_id、customer_id、tool、snapshot、summary、action_hash、expires_at、used_at、status、result、reply、replied_at|一次性操作。已确认的人工留言兼作待处理记录|
|customer_memory|shop_id、customer_id、preference、expires_at|每店每顾客至多一条偏好|

顾客使用 `/api/store/{code}/guide`。POST /ask 支持 SSE 和 NDJSON，使用 progress 和 step 展示进度与实际执行步骤，done 和会话历史可含 trace、action、orders。详见[顾客端流式协议和确认明细](frontend-phase-3.md#接口与兼容)。GET /memory 读取偏好，PUT /memory 提交 preference，空串清除。POST /actions/{id} 仅接受 decision 为 confirm 或 dismiss。过期、已处理或状态失效时读取返回的 status，不能只凭 HTTP 200 判定执行成功。

商家使用 `/api/merchant/{shop_id}/guide`。GET /runs 返回本店最近 50 次已落库运行，GET /handoffs 查询已确认留言，POST /handoffs/{id} 提交 reply。回复限 500 字。权限见[接口实现](../backend/app/agent_api.py)。留言是经顾客确认分享的内容，普通轨迹不展示原文、地址、凭证、完整参数或模型私有推理。

轨迹可核对分轮选择、工具参数字段名、状态、耗时和供应商上报的 Token。总耗时截至生成回答或预览，另列后续人工确认耗时，不含顾客思考时间。连接中断且未完成落库的请求没有完整轨迹。未上报的用量不能当成零费用。

## 配置与复测

线上沿用 Agnes 3.0 Flash 和已有国内地址。可通过 [配置示例](../backend/.env.example) 的 AGENT_API_BASE、AGENT_API_KEY、AGENT_MODEL 指定独立兼容端点。不同地址须另配该服务的密钥和模型。豆包可填对应接入点标识，DeepSeek 可填对应模型标识。只有服务支持原生工具时才启用 AGENT_NATIVE_TOOLS。两家备用服务尚未用真实账号联调。

每轮云端规划和二期公开回答共用 GUIDE_CLOUD_ENABLED 与 GUIDE_CLOUD_PER_HOUR。默认每进程每小时最多 120 次额度预留，重启清零。一次咨询可能多次调用。限制不等同供应商费用上限。建议在供应商侧配置预算。

在 backend 目录运行 `uv run pytest tests/test_agent_runtime.py tests/test_agent_tools.py tests/test_agent_integration.py -q`。测试包括并发会话、错误观察与修正、模型改参、跨店越权、价格变化、确认重放、偏好清除和人工留言。线上验收数据见[测试记录](verification.md)。

本阶段未复现简历中的历史提升百分比。要验证并行提速和上下文压缩收益，应使用同一批问题、模型和商品快照，分别关闭并行和压缩，记录正确率、P50/P95、输入输出 Token 和单次成本。[第四阶段](ticket-loop.md)已接入缺证据建单、人工接管和审核回流，[第五阶段](evaluation.md)已接入评测、提示词管理与线上追踪。
