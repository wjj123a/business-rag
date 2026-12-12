# 商知 · 星禾户外商城与电商 RAG 工作台

**[顾客商城](https://shop.example.com/) · [智能客服](https://shop.example.com/chat) · [对客知识与素材](https://shop.example.com/admin#/guide) · [商家后台](https://shop.example.com/admin) · [知识库](https://shop.example.com/admin#/library)**

## 平台文档

- [整体架构与权限边界](docs/platform.md)
- [交易、客服与后续 AI 表设计](docs/commerce-schema.md)及[原知识库表设计](docs/database.md)
- [五阶段开发与验收计划](docs/roadmap.md)
- [第一阶段接口](docs/commerce-api.md)及[测试与上线记录](docs/verification.md)
- [第二阶段客服使用与接口](docs/store-guide.md)及[检索设计与复现实验](docs/guide-retrieval.md)
- [第三阶段 Agent Harness、工具协议与面试演示](docs/agent-harness.md)
- [第四阶段工单、退换货与知识自进化演示](docs/ticket-loop.md)
- [第五阶段评测、提示词版本、线上追踪与性能实验](docs/evaluation.md)

## 体验一次模拟交易

1. 在商城右上角注册顾客账号，选择轻行双肩包，加入购物车。主店初始有 30 款商品、103 个规格。首笔有效订单满 199 元可减 20 元。
2. 保留虚拟收件信息，提交并模拟支付。请勿填写真实地址。系统实际保存订单并扣库存，不收款、不寄送。待付款可取消，超过 30 分钟不能付款，Worker 会关闭超时订单。已付款未发货可全额模拟退款。
3. 商家用独立账号在「订单管理」模拟发货，顾客在「我的订单」查看进度并确认收货。知识库普通成员没有交易管理权限。
4. 要完整演示两端，可以[注册自己的店铺](https://shop.example.com/admin#/register)，在「商品与库存」打开该店专属链接，再在该店注册顾客。主店与分店的顾客、库存、价格和订单独立。商品图片为生成的虚构演示素材。

## 体验多模态客服

五个阶段均已上线。在商城打开客服，问“对比 A1001 和 B2001，有讲解视频吗？”，再追问“第二款多重？”。可以查看对比表、播放视频、点开引用，登录后选择规格并加购。商家可在「对客知识与素材」维护公开内容。原有知识库默认仅供内部使用。

## 体验交易 Agent

登录顾客账号，问“查下 B2001-02 的价格和库存，还有我的首单资格”，展开「查看处理过程」。再说“帮我把 B2001-02 加入购物车”，检查预览后可确认或放弃。若已模拟购买，可以追问上次实付、物流和退款资格。商家在「对客知识与素材」查看脱敏轨迹，在工单队列回复顾客。

## 体验工单与知识改进

用同一家店的两端演示。顾客问一个资料未覆盖的问题，例如“请问可以提供礼盒包装吗？”，在[我的工单](https://shop.example.com/#/tickets)查看回复。商家进入[工单与知识改进](https://shop.example.com/admin#/tickets)，接管、回复、整理候选并审核发布。再问原问题检查引用，然后撤回测试答案。新注册商家请用自己店铺的商城链接。已发货订单还可申请模拟退货或同规格换新。

## 对照评测和调试

在[评测与调试](https://shop.example.com/admin#/eval)分别运行 K=1 和 K=3 两组固定题，选择同题报告对照，复核双商品问题并导出结果。默认关闭付费生成。提示词版本可单独试跑、上线、回滚。线上追踪提供并行工具时间线、首字耗时、用量和可配置费率。详见[复现实验](docs/evaluation.md)。

## 商家知识库

面向客服和运营的内部工作台。上传店铺资料后，可以问规则、查商品、汇总销售额，并打开引用核对原件。Python 自行实现入库、检索、排序、问答路由与流式输出。界面采用 React、TypeScript、Ant Design 和自适应导航，商城与商家端共享[外观设置](frontend/README.md)。

### 第一次使用

1. 在电脑或手机打开 [商家后台](https://shop.example.com/admin)，地址不带 `www`。如果仍看到旧页，请核对完整网址并强制刷新。
2. 新用户可在登录页点「立即注册」，也可以[直接注册](https://shop.example.com/admin#/register)。用户名全站唯一，密码为 12 至 256 个字符。注册后自动登录并成为自己工作空间的管理员。已有账号仍可直接登录。首次使用、换浏览器或换设备都无需额外授权，也无需连接 SSH。公网账号请使用独立强密码，管理员应为每位成员单独分配账号。
3. 打开「电商示例库」。新空间只有随项目提供的 5 份虚构资料，后台会自动处理和发布。可在「知识库管理」查看进度。先试下面的问题，再点回答下的来源查看文档名、位置和摘录。
4. 到「检索测试」用同一个问题检查关键词排名、向量排名和融合结果。报表问答走专门的数值计算流程，检索测试只展示文本候选。

|可以直接问|核对重点|
|---|---|
|七天无理由退货有哪些条件？|售后手册、例外商品和运费承担方|
|A1001 的容量和重量是多少？|商品指南中的 18 升和 460 克|
|如何申请电子发票？|确认收货后申请，查看发票中心|
|会员日优惠能和新人券一起用吗？|活动说明中的叠加限制|
|华东地区2026年第一季度销售额是多少？|30 万元，区域月报 D2 至 D7|
|华东地区2026年第一季度哪个 SKU 销售额最高？|A1001 为 18 万元，B2001 为 12 万元|

希望加入同事的现有知识库时，请让对方在「账户管理」创建成员并授权。自行注册会创建独立空间。不同空间使用同一台服务器和同一个云端模型计费账号，公开注册会增加资源用量。

### 导入自己的资料

- 工作空间管理员在「知识库管理」新建独立知识库，避免示例规则影响真实问答。在「账户管理」创建成员，再到库内「成员权限」授权。只读成员可查阅，编辑可上传和复核，库管理员可发布和撤回。
- 选择「上传文档」，支持 MD、TXT、PDF（含图片扫描页）、DOCX、XLSX。默认单文件上限 100 MiB。中断后在同一库重新选择原文件可续传。处理进度和错误可在任务及文档列表查看。
- PDF 处理完成后，编辑或管理员可点「查看解析」核对文字。没有文字层的图片页会在服务器本地做中文 OCR，引用中标注页码和 OCR。印章覆盖、手写、低清和多栏排版可能漏字。含文字层的页面优先使用已有文字，页内插图不会单独识别。
- 报表建议使用地区、SKU、月份、销售额(元)等清楚的列名。复杂表头可能需要复核，查看恢复出的维度、数值、单位和原始位置。公式请先在 Excel 中重算并保存。识别有误且无法在页面修正时，整理原表并重新上传。
- 处理就绪后点击「发布」。更新规则请从原文档选择「上传新版」，设置生效时间。问答框的规则适用时间用于选择文档版本，销售统计期间写在问题里。
- 撤回后，所有角色都无法再下载该版本，旧链接也会失效。库管理员和工作空间管理员可在「知识库管理」中选择已撤回版本，点击「删除」并核对文件名和版本号。确认后该版本从列表移除，其他版本保持不变。后台保留原件和历史记录，页面不提供恢复操作。
- 本版适合小规模内部试用，内部问答暂不支持任意跨表分析或直接查询商城订单和库存。排名、金额要核对条件和引用。引用编号校验不能保证每句话都正确。

**数据范围**　当前部署在服务器本地完成向量化与报表计算。需要生成回答时，后端把问题、最近的问题上下文和命中片段（含标题、位置）发给 Agnes 国内接口，按供应商计费。原件、会话和引用保存在服务器。先脱敏，再导入业务资料。撤回版本会停止后续检索，历史记录仍可能保留在数据库中。

## 开发与学习

|资料|读完可以做什么|
|---|---|
|[实施计划与架构](docs/plan.md)|对照四份金融资料，理解电商场景下保留的技术点与首版取舍|
|[数据库设计](docs/database.md)|沿上传、发布、问答和引用追踪 20 张业务表，另有 1 张历史表|
|[接口约定](docs/contract.md)|对照 HTTP 路由及 WebSocket 事件调试|
|[验证记录](docs/verification.md)|复现测试，区分实际联调和模拟覆盖|
|[模型与索引](docs/indexing.md) · [扩展中间件](docs/infrastructure.md)|开启本地向量，练习 Elasticsearch、Redis、Kafka 和 S3|
|[前端说明](frontend/README.md) · [服务器运维](docs/operations.md)|了解组件许可、开发代理、重连和备份|
|[初版设计图](docs/architecture-v0.pdf) · [可编辑源图](docs/architecture-v0.drawio)|回看设计阶段方案，实施差异以本仓库代码和计划为准|

建议按 `backend/app/ingest.py → ingest_worker.py → rag_search.py → rag.py` 阅读。从「华东一季度」这个例子继续看 `ingest_excel.py` 和 `rag_facts.py`，再从「七天退货」看 `rag_stream.py` 的超时、重试和引用校验。

## 在另一台机器从源码启动

已部署环境无需执行本节。以下为 Windows PowerShell，准备 Python 3.12、uv、Node.js 24 和 npm。使用 18763 避免和云端隧道冲突。独立开发默认使用 SQLite，云端使用 PostgreSQL。

```powershell
cd frontend
npm ci
npm run build
cd ../backend
uv sync --frozen --extra local --extra ocr
if (!(Test-Path .env)) {
  $secret = uv run --no-sync python -c "import secrets; print(secrets.token_hex(32))"
  $template = (Get-Content -Raw -Encoding utf8 .env.example).Replace('JWT_SECRET=', "JWT_SECRET=$secret")
  [IO.File]::WriteAllText((Join-Path $PWD '.env'), $template, [Text.UTF8Encoding]::new($false))
}
```

在首次导入前选择所需能力。后端读取进程环境变量和 `backend/.env`，进程变量优先。API 和 Worker 要使用相同配置。

- **云端回答**　设置 `LLM_API_KEY`，默认使用 Agnes 国内接口 `https://api.agnes-ai.cn/v1` 和模型 `agnes-3.0-flash`。缺少密钥时仍可检索原文和计算报表。若另配兼容服务，请同时设置 `API_BASE`、`LLM_MODEL` 和独立的 `LLM_API_KEY`。
- **中文向量**　按[模型说明](docs/indexing.md)下载模型，设置 `LOCAL_EMBEDDING_DIR=data/models/bge`、`EMBEDDING_DIM=512` 和 `EMBEDDING_MODEL=bge-small-zh-v1.5`。留空模型目录和向量密钥时仅做关键词检索。后续启用可重建。
- **PostgreSQL**　如需替换 SQLite，在迁移前将 `DATABASE_URL` 指向已创建的专用数据库，使用 `postgresql+psycopg` 驱动。迁移命令仅创建结构，切换数据库不会搬迁旧数据。

在 `backend` 目录启动第一个终端，按提示设置本地应用管理员密码。只创建管理员、默认店铺和商品目录时省略 `--demo`。

```powershell
uv run --no-sync alembic upgrade head
uv run --no-sync python -m app.bootstrap --demo
# 从旧版升级时，也为已存在的其他店铺补齐目录、公开示例问答和素材关联
uv run --no-sync python -m app.init_stores
uv run --no-sync python -m app.worker
```

第二个终端也进入 `backend`，运行以下命令。打开 [本地开发版](http://127.0.0.1:18763/)。

```powershell
uv run --no-sync uvicorn app.main:app --host 127.0.0.1 --port 18763
```

若需要前端热更新，在 `frontend` 另开终端执行以下命令，使用 Vite 输出的地址。

```powershell
$env:VITE_API_TARGET = 'http://127.0.0.1:18763'
npm run dev
```

修改后端配置后同时重启 API 和 Worker。只启动 API 时上传会一直排队。前端生产包更新后若旧标签页加载模块失败，刷新页面即可。
