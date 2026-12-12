# 星禾户外商城与商知工作台

主店客服入口为 `/chat`，分店为 `/shop/{code}#/guide`。商城浮窗与聊天页共享当前身份的会话。商家在 `/admin#/guide` 维护对客知识与素材。详见[二期接口与权限](../docs/store-guide.md)及[三期交易确认、偏好、人工留言与轨迹](../docs/agent-harness.md)。

## 在客服里使用 Agent

1. 登录本店顾客账号，在输入框下方打开「选购偏好」。可以保存预算、颜色和用途，30 天内用于本店咨询，也可随时删除。请勿填写隐私信息。
2. 问“我的最近一笔订单到哪了？”或“上次买的黑色背包现在便宜吗？”。展开「查看处理过程」可核对步骤、耗时和记录编号。对话保留当时查询结果，最新交易状态需重新查询。
3. 问“帮我把 B2001-02 加入购物车”。核对操作卡后选择「确认执行」或「放弃操作」。如果提交途中断网，先刷新操作状态。客户端只提交操作编号和决定，服务端重新核对身份与交易条件。
4. 需要商家答复时，点「人工留言」，写明问题并确认。店铺管理员在「对客知识与素材」的「人工请求」页签回复。顾客在原会话点「刷新商家回复」。这是站内留言，商家可能稍后答复。
5. 管理员在同页的「运行轨迹」中按编号或步骤查找最近 50 条记录，查看脱敏步骤、耗时及模型返回的 Token 统计。

顾客侧入口见 [Guide.tsx](src/store/Guide.tsx)，进度和操作接口见 [guideApi.ts](src/store/guideApi.ts)，确认与偏好见 [GuideControls.tsx](src/store/GuideControls.tsx)。商家端见 [GuideOperations.tsx](src/GuideOperations.tsx)。双方共用 [AgentTrace.tsx](src/AgentTrace.tsx) 展示轨迹。

`src/entry.tsx` 按路径分别加载商城与商家端，两个应用各自使用哈希导航。商城使用 React、TypeScript 和独立响应式 CSS，不加载后台布局。`public/store-media/` 为本项目生成的虚构户外商品和场景 WebP 图片，编号与后端目录一致。顾客登录保存在按店区分的 sessionStorage 中。

前端使用 React、TypeScript 和 Vite。工作台复用 [Ant Design ProLayout](https://procomponents.ant.design/components/layout/) 的响应式布局与导航，表单、表格、抽屉等来自 [Ant Design](https://ant.design/)。两者采用 MIT 许可。仓库保留了 [Pro Components 许可](public/PRO-COMPONENTS-LICENSE.txt)，生产构建另生成 `dist/third-party-licenses.txt`。品牌图形、配色与业务页面在本项目中实现。

## 本地开发

使用 Node.js 22.12 或更高的 22.x 版本，在本目录执行以下命令。

```sh
npm ci
npm run dev
```

先按项目根目录说明初始化并启动 Python 服务。开发服务器将 `/api` 下的 HTTP 和 WebSocket 请求转给 `http://127.0.0.1:8000`。如需改地址，可在启动前设置环境变量 `VITE_API_TARGET`。当前标签页的会话凭据保存在 sessionStorage。云模型密钥只在后端配置。

商家登录页点「立即注册」，或直接访问 `/admin#/register`。注册成功后自动登录新工作空间，注册者是该空间的管理员。5 份内置示例文档会自动处理和发布，可在「知识库管理」查看进度。要加入已有空间，请使用该空间管理员在「账户管理」创建的成员账号。

## 操作流程

1. 选择已有知识库，或由管理员创建知识库并分配权限。
2. 在文档页上传文件。浏览器同时处理两份文件，每份文件最多并行传两个分片。中断后可以重试。刷新后，在同一个知识库中重选同一文件即可复用服务端保留的分片。上传新版本时仍从原文档的版本入口进入。
3. 查看处理状态。若 Excel 需要复核，展开单元格查看原始值与公式，逐表确认。对于待发布或已发布的 PDF，编辑者和管理员可在文件名下点击“查看解析”，按片段核对文字。带 OCR 标记的内容尤其需要对照原件检查金额、日期和商品名称。核对完成后由管理员发布版本。
4. 在问答页查看回答与引用，也可通过检索测试核对召回结果。右上角可查看模型与服务配置。

## 验证与部署

- `npm test` 运行 Vitest 和 jsdom 测试。测试使用模拟接口，实际模型、网络与数据库需要另行联调。
- `npm run build` 执行 TypeScript 检查并生成 `dist/`。
- 部署时将 `dist/` 内容放在站点根目录，资源使用站点绝对路径。FastAPI 将 `/admin` 和 `/shop/{code}` 返回同一入口 HTML，后端接口位于 `/api/`。反向代理需支持 WebSocket 升级，并允许上传完整分片。公网使用 HTTPS，浏览器会自动选用 WSS。
