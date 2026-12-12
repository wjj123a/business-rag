from pathlib import Path

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")
    data_dir: Path = Path("data")
    database_url: str = "sqlite:///data/business.db"
    jwt_secret: str = ""
    public_url: str = ""
    redis_url: str = ""
    kafka_bootstrap: str = ""
    kafka_topic: str = "business-rag-ingest"
    s3_endpoint: str = ""
    s3_bucket: str = "business-rag"
    s3_access_key: str = ""
    s3_secret_key: str = ""
    s3_region: str = "us-east-1"
    es_url: str = ""
    es_index: str = "business-rag-v1"
    api_base: str = "https://api.agnes-ai.cn/v1"
    api_key: str = Field(default="", validation_alias="LLM_API_KEY")
    deepseek_api_key: str = ""
    llm_model: str = "agnes-3.0-flash"
    embedding_api_base: str = "https://dashscope.aliyuncs.com/compatible-mode/v1"
    embedding_api_key: str = ""
    rerank_api_key: str = ""
    embedding_model: str = "text-embedding-v4"
    embedding_dim: int = 1024
    local_embedding_dir: str = ""
    rerank_url: str = ""
    rerank_model: str = "qwen3-rerank"
    guide_cloud_enabled: bool = True
    guide_cloud_per_hour: int = 120
    agent_native_tools: bool = False
    agent_api_base: str = ""
    agent_api_key: str = ""
    agent_model: str = ""
    max_upload_bytes: int = 104857600
    frontend_dir: Path = Path(__file__).resolve().parents[2] / "frontend" / "dist"

    def model_post_init(self, context, /):
        if not self.api_key and self.api_base.rstrip("/") in (
            "https://api.deepseek.com",
            "https://api.deepseek.com/v1",
        ):
            self.api_key = self.deepseek_api_key


settings = Settings()
