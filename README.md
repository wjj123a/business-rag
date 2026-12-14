# Business RAG

基于 RAG（检索增强生成）与 Agent Harness 构建的电商智能客服与知识管理系统，集成电商商城、多模态智能客服、企业知识库、工单系统及 AI 评测平台。

## 在线体验

- 🛒 [电商商城](https://wajjo.top/)
- 💬 [智能客服](https://wajjo.top/chat)
- 📊 [商家管理后台](https://wajjo.top/admin)

支持自行注册体验，商城使用模拟商品及交易数据。

## 核心功能

- **知识库管理**：多文件并发上传、断点续传、PDF OCR、Excel 复杂表格解析、文档版本管理。
- **RAG 检索问答**：查询改写、BM25 与向量混合检索、RRF 融合、重排序、流式输出及引用溯源。
- **多模态智能客服**：商品推荐、图片识别、商品对比、订单查询及上下文管理。
- **Agent Harness**：工具调用、任务编排、操作确认、异常恢复及执行轨迹追踪。
- **知识自进化**：人工工单、知识提取、审核发布及知识反馈闭环。
- **评测与调试**：检索效果评测、Prompt 版本管理、实验对比及请求链路追踪。

## 技术栈

| 模块 | 技术选型 |
|---|---|
| 后端 | Python、FastAPI、SQLAlchemy、Alembic |
| 前端 | React、TypeScript、Ant Design、ECharts |
| 数据库 | PostgreSQL、SQLite |
| 检索与向量化 | Elasticsearch、BM25、BGE |
| 中间件 | Redis、Kafka |
| 对象存储 | S3 兼容存储 |
| 通信协议 | WebSocket、SSE |
| 部署 | Docker Compose、Nginx、systemd |

中间件支持按需启用，轻量模式无需额外部署。

## 快速部署

### 1. 环境准备

- Python 3.12
- Node.js 24
- uv
- Git

### 2. 克隆项目

```bash
git clone https://github.com/wjj123a/business-rag.git
cd business-rag
```

### 3. 构建前端

```bash
cd frontend
npm ci
npm run build
```

### 4. 安装后端依赖

```bash
cd ../backend
uv sync --frozen --extra local --extra ocr
```

### 5. 配置环境变量

复制 `backend/.env.example` 为 `backend/.env`，修改以下配置。

```env
JWT_SECRET=替换为至少32位的随机密钥
DATABASE_URL=sqlite:///data/business.db

LLM_API_KEY=你的模型API密钥
API_BASE=模型服务地址
LLM_MODEL=模型名称
```

模型支持 OpenAI 兼容接口。未配置模型密钥时，仍可使用基础检索功能。

### 6. 初始化数据库

```bash
uv run --no-sync alembic upgrade head
uv run --no-sync python -m app.bootstrap --demo
```

按照提示设置管理员密码，系统将自动创建示例商城及知识库。

### 7. 启动服务

在 `backend` 目录下分别打开两个终端。

**启动后台任务服务**

```bash
uv run --no-sync python -m app.worker
```

**启动 API 服务**

```bash
uv run --no-sync uvicorn app.main:app --host 127.0.0.1 --port 8000
```
