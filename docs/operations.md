# 单机运行与维护

> 以下域名、端口、账户和路径均为示例。部署前请按自己的环境修改模板，真实配置和备份清单在仓库外保管。

2026-12-12 13:04（北京时间）已发布六阶段优化版本 `873a152`。本次保留 PostgreSQL 迁移版本 `0008`、原数据和模型配置。[发布记录和回退步骤](frontend-phase-6.md)给出核验与恢复流程，历史版本的回退脚本只适用于对应发布。

## 日常访问

[根域名](https://shop.example.com/)打开星禾户外商城。顾客按店铺注册，使用模拟收件信息和模拟支付。商家请打开 [商知后台](https://shop.example.com/admin)，直接输入原应用账号和密码。新浏览器也无需授权或连接 SSH。如果仍看到旧站或设备码页面，请确认网址不带 `www`，在 Windows 上按 Ctrl + F5 刷新。

登录令牌有效 8 小时。任何知道账号密码的人都能从公网登录，请使用独立强密码。管理员能读取自己空间内各库的资料、分配权限和使用付费模型。需要协作时，由空间管理员创建普通成员并按库授权。

## 公开注册与空间隔离

从登录页选择「立即注册」，也可以打开[注册页](https://shop.example.com/admin#/register)。用户名全站唯一，注册密码长度为 12 至 256 个字符。注册成功后自动登录，新账号管理自己的独立空间。系统只生成 5 份内置示例，后台任务完成索引后自动发布。若持续显示处理中，请检查入库服务。用户自行上传的资料仍需手动发布。

每个 API 进程对同一来源 IP 每 10 分钟最多接受 5 次注册尝试。各空间共用服务器和模型费用，当前没有按账号设置的费用上限。公开推广前请检查原管理员密码、模型供应商预算和磁盘余量。

2026-12-05 已升级至迁移 `0003`，本次升级前的备份位于服务器 `/srv/example-backups/register`。产生新空间后，禁止让旧版 API 连接当前数据库。旧代码把管理员权限应用到所有空间，可能泄露资料。需要回退时先停止对外服务并备份最新数据，优先修复保留空间隔离的版本。恢复旧快照前须单独处理升级后的新增数据。

## 商城发布与恢复

2026-12-05 已上线迁移 `0004`。升级前备份位于服务器 `/srv/example-backups/store`，其中 before.dump 是 PostgreSQL 归档，code.before.tgz、data.before.tgz 分别保存旧代码和应用数据，nginx.before 保存旧站点配置。已检查归档目录，尚未进行整机恢复演练。

根站与 /shop/{code} 由 FastAPI 提供首页外壳，/admin 进入商家端。进程启动前需放好前端 dist。旧店升级时运行 `python -m app.init_stores`，在二期同时补缺失款式、内置问答和素材关联。主店使用 code=main。商家在「商品与库存」复制本店商城地址。顾客账号与商家账号独立。对外分享前请设置独立强密码，并定期轮换模型密钥。

订单提交时扣库存，30 分钟内允许模拟支付。Worker 在入库任务之间检查待付款超时，每批最多处理 100 单。长任务可推迟回补。若积压，检查 Worker 和数据库连接。不要通过手改状态或手工增加库存来重复退款。

回退前暂停写入并保存最新数据。已有商品或顾客时，0004 拒绝直接降级。优先向前修复。若临时恢复 0003 应用，保留交易表、备份和新增订单，暂停交易并核对两端路由。不要直接用升级前快照覆盖已有订单的数据库。

## 对客客服发布与恢复

2026-12-05 升级至 `0005`。升级前的 PostgreSQL 归档、代码、应用数据和站点配置分别保存在 `/srv/example-backups/guide` 下的 before.dump、code.before.tgz、data.before.tgz 和 nginx.before。回退前先暂停写入并备份当前数据。优先保留新增表和素材，恢复兼容的应用版本，避免丢失升级后订单、会话和审核记录。尚未做整机回滚演练。

1. 按下文更新步骤同步锁定依赖（含 Pillow）、迁移、后端和前端。随包保留 backend/app/guide_assets 的图片和视频。用户上传的 objects/guide 随应用数据备份。
2. 执行下文的迁移、结构检查和店铺初始化，再重启 business-rag-api 与 business-rag-worker。检查健康页及 [客服](https://shop.example.com/chat)。公开生成额度和关闭开关见[运行说明](store-guide.md)。
3. 对照 [Nginx 配置](../deploy/example-rag.conf) 核对代理。关闭继承的代理缓存和响应缓冲，转发 Range、If-Range。媒体由 API 检查授权后返回，不能通过静态目录绕过校验。执行 `nginx -t` 成功再重载。对已发布视频请求前 256 字节，应得到 206 和匹配的 Content-Range。

## Agent 发布与恢复

2026-12-05 已升级至 `0006`。升级前备份目录为 `/srv/example-backups/agent`，包含 before.dump、code.before.tgz、data.before.tgz、nginx.before。已检查归档和迁移结构，未做整机恢复演练。本次沿用反向代理和现有模型配置。

按下文同步后端、迁移和前端，暂停写入并备份。执行 `alembic upgrade head`、`alembic check`，重启 API 与 Worker，检查健康页、未登录访问 /api/store/main/guide/memory 返回 401、顾客确认与商家轨迹。发布时先更新带哈希的资源，再切换 index.html。单独切换模型需核对 [Agent 配置与费用](agent-harness.md)。

若需回退，先停止写入并保留最新数据。恢复上一版后端、前端并保留新增表，已确认的订单变化继续有效。存在运行或偏好记录时迁移会拒绝直接降级。不得使用旧数据库快照覆盖新订单。紧急关闭云端生成可以设置 GUIDE_CLOUD_ENABLED=false 并重启 API，本地规则和确认接口仍然可用。

## 工单与知识改进发布和恢复

2026-12-05 已发布第四阶段，PostgreSQL 版本为 `0007`。升级前的服务器备份在 `/srv/example-backups/tickets`，含 before.dump、code.before.tgz、data.before.tgz、nginx.before。已检查归档，未做整机恢复演练。目录限管理员访问，不要放入静态站点或提交到仓库。

按下方更新流程切换代码并执行 `alembic upgrade head` 和 `python -m app.init_stores`。初始化会幂等导入旧的已确认转人工记录，保留时间。默认售后说明仅在匹配旧示例文案时更新，保留停用状态。重启 API 与 Worker，核对 `alembic check`、健康接口和两端工单权限。无需新增云服务或端口。

若公开答案有误，在「知识审核」撤回并修订。若程序异常，先暂停写入，另备份当前库与文件。优先向前修复。已有工单或退款后直接降级会丢失业务记录或破坏账实一致性。确需整套恢复时，在隔离环境验证旧代码、数据库和文件，核对备份时间之后的订单、库存及审核变更，安排补录再切回。详见[验收记录](verification.md)。

## 评测工作台发布与恢复

2026-12-05 已发布第五阶段，数据库为 `0008`。升级前备份在 `/srv/example-backups/eval`，包含数据库、代码、原件、向量与 Nginx 配置。已核对归档，未做整机恢复演练。沿用两个 systemd 服务，评测消费线程在 Worker 内运行。部署后检查 API、Worker、`alembic check`，再从商家后台运行小批离线题。若持续排队，先检查 Worker 日志和队列，重启前留意正在计费的请求。版本切回只需在「提示词版本」操作。

本次迁移只新增表。故障时可以保留新表并恢复成套旧应用和前端，先暂停写入并备份最新数据。降级会删除实验和提示词记录。不要为回滚单条提示词恢复整个数据库。费用、超时与复测口径见[工作台说明](evaluation.md)。

## 可选的本机调试

以下步骤用于打开 [本机工作台](http://127.0.0.1:18000/admin)。数据和计算都在云服务器。Windows 的 SSH 窗口只负责把本机回环地址转到服务器回环地址。关闭窗口、电脑休眠或网络切换可能使隧道断开，云端程序仍会运行。

1. 访问 [健康检查](http://127.0.0.1:18000/api/health)。看到 `{"ok":true}` 表明隧道、API 和数据库可用。此检查不调用模型，也不检查后台任务。
2. 在本机 OpenSSH 配置中创建 `shop-example` 别名，私下设置主机、端口和登录用户。通过可信渠道核对主机指纹并保存至本机。运行 [connect-windows.cmd](../deploy/connect-windows.cmd)，在使用期间保持窗口打开。
3. 页面使用应用账号登录。请使用密码管理器保管凭据。若主机指纹变化，请先通过云控制台核实。
4. 页面右上角可查看已配置的能力。若一直排队，检查 Worker。若提示使用原文，检查模型可用性、额度和回答引用。若搜不到新文档，检查是否已发布、选择的库与生效时间是否匹配。

SSH 隧道继续可用，跨网络段由 SSH 加密。脚本依赖本机 SSH 配置，换电脑时需要独立核对主机并建立隧道。应用账号无法单独建立 SSH 连接。

## 域名和证书

[知识库](https://shop.example.com/admin#/library)位于商家后台。旧的 `/rag/` 和 `/?app=rag#/library` 地址仍能进入后台。对外仅开放必要的站点端口，应用和数据库使用内部连接。

按[站点模板](../deploy/example-rag.conf)配置 Nginx。如果在已有站点内设置 TLS，可参考[证书配置](../deploy/example-tls.conf)。修改前备份现有配置，检查通过后再平滑重载。

知识库 Nginx 覆盖 Host、客户端 IP、转发协议和公网标记。后端按 `PUBLIC_URL=https://shop.example.com` 校验公网协议、域名和浏览器 WebSocket 来源。登录按客户端 IP 限频，业务请求仍检查账号和知识库权限。旧设备码和浏览器 Cookie 已停用。

Certbot 使用网站根目录 `/srv/example-web` 做 HTTP-01 验证。续期依赖域名解析、80 端口和 `/.well-known/acme-challenge/` 路径持续可用。证书位于 `/etc/letsencrypt/live/shop.example.com/`，私钥仅保留在服务器。请定期检查续期日志。

[定时器](../deploy/example-cert-renew.timer)每天两次启动[续期检查](../deploy/example-cert-renew.service)，成功签发后由[部署钩子](../deploy/reload-example-nginx.sh)检查配置并平滑重载Nginx。模拟续期和部署钩子已验证通过。

```sh
systemctl list-timers example-cert-renew.timer
journalctl -u example-cert-renew.service -n 30 --no-pager
/opt/example-acme/venv/bin/certbot certificates --cert-name shop.example.com
```

### 静态资源缓存

首页 HTML 和业务接口返回 `Cache-Control: no-store`。带内容哈希的 Vite 脚本和样式可缓存一年，站点图标、商城 WebP 图片和店铺插画可缓存一天。更新同名插画时如需立即生效，应更换文件名并同步修改引用。发布时先上传新资源，再切换首页，避免覆盖同名哈希资源。遇到旧页面时先核对完整域名，再强制刷新。

## 云服务器上有哪些服务

|项目|当前部署|
|---|---|
|运行方式|systemd 管理独立 PostgreSQL、API、Worker，三个服务已启用开机启动|
|数据库|使用 PostgreSQL 18 示例配置，独立集群位于 `/srv/example-postgres/data`，仅 Unix socket `/run/example-shop-pg`，端口标识 5432，数据库 example_app|
|应用|非特权用户 example_app 运行 Python 3.12，工作目录 `/srv/example-shop/backend`|
|页面|FastAPI 同源提供 `/srv/example-shop/frontend/dist`，HTTP 和 WebSocket 共用 8000|
|数据|原件、分片、向量位于 `/srv/example-data` 下，中文 BGE 模型位于 `/srv/example-shop/model`|
|配置|受限文件 `/etc/example-shop/app.env`，含 Agnes 国内站的 LLM_API_KEY、API_BASE 和 LLM_MODEL。以后更换本机变量不会自动同步|
|服务定义|[数据库](../deploy/business-rag-db.service)、[API](../deploy/business-rag-api.service)、[Worker](../deploy/business-rag-worker.service)|

以下命令在云服务器管理终端运行。日志可能包含业务标识，分享前请脱敏。

```sh
systemctl is-active business-rag-db business-rag-api business-rag-worker
journalctl -u business-rag-worker -u business-rag-api -n 60 --no-pager
curl -fsS http://127.0.0.1:8000/api/health
```

修改服务端配置后执行 `systemctl restart business-rag-api business-rag-worker`。重启会中断正在输出的回答，安排在空闲时操作。系统依赖已有的 PostgreSQL 程序路径，升级或卸载该程序前应先规划数据库迁移。

## PDF 解析和 OCR

普通文字页沿用 pypdf。遇到不兼容的交叉引用表、加密文件或无文字页时改用 PDFium 重新读取整份文档，避免重复入库。无文字层且含图片的页面在 Worker 内逐页渲染，由 RapidOCR 和 ONNX Runtime 在 CPU 上识别。原件保持不变，图片无需交给云端模型。发布后如参与生成问答，命中的文字片段仍可能发送到生成服务。

新环境用 `uv sync --frozen --extra local --extra ocr` 安装依赖。识别模型包含在 RapidOCR 包内。更新后重启 Worker，已有失败版本点「重试」。在「查看解析」中逐页核对，尤其注意签章、数字和日期。当前预览只读，需要修正时请整理原件并上传新版。只含图片且完全无法识别的页面会提示处理失败，以免静默遗漏。

## 之后怎样更新代码

本机项目与云端分开。修改源文件后不会自动上线。先运行[测试与构建](verification.md)，保留旧发布包并备份数据，再通过 SSH 文件传输更新后端的 app、migrations、alembic.ini、pyproject.toml、uv.lock 和前端 dist。不要上传本地 .env、虚拟环境或测试数据。前端先传带哈希的 assets，最后替换 index.html，保留上一版资源便于旧标签页继续工作。

若依赖发生变化，先按原 Python 3.12 环境和锁文件同步，保留 `local` 和 `ocr` 两组额外依赖。数据库迁移和手动维护需要服务配置和正确的系统用户。以下示例在服务器管理员 shell 的子进程中加载当前受信任配置，不会打印密钥。仅在维护窗口执行升级。

```sh
(
  set -e
  cd /srv/example-shop/backend
  set -a
  . /etc/example-shop/app.env
  set +a
  runuser -u example_app --preserve-environment -- env HOME=/srv/example-shop .venv/bin/alembic upgrade head
  runuser -u example_app --preserve-environment -- env HOME=/srv/example-shop .venv/bin/alembic check
  runuser -u example_app --preserve-environment -- env HOME=/srv/example-shop .venv/bin/python -m app.init_stores
)
```

上述命令均成功再重启应用，检查健康页、上传和已知问答。切换向量配置时，在同一子进程环境和用户下执行 `.venv/bin/python -m app.manage_index rebuild`。仅修改前端时，更新构建产物后刷新页面即可。

## 备份边界

尚未配置定时异地备份或进行恢复演练。导入重要资料前先制定保留期。建议在暂停写入且入库任务结束后一起备份数据库和应用数据目录。数据库可用下面的命令导出到管理员私有目录中的新文件。

```sh
umask 077
runuser -u example_app -- /usr/lib/postgresql/18/bin/pg_dump -h /run/example-shop-pg -p 5432 -Fc example_app > "example_app-$(date +%Y%m%d-%H%M%S).dump"
```

检查导出命令成功并验证归档。原件不在数据库里，必须同时保留应用数据。将备份加密后异地保存，受限配置另行安全保管。恢复时先在独立实例还原同批数据，核对版本、原件下载和示例查询，必要时重建索引。当前部署没有多机容灾。
