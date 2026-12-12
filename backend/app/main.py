from fastapi import FastAPI
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy import text

from . import (
    agent_api,
    auth,
    commerce,
    eval_api,
    guide,
    guide_admin,
    guide_image,
    ingest,
    merchant_overview,
    rag,
    returns,
    ticket_api,
)
from .config import settings
from .db import engine
from .origin import PublicOrigin

app = FastAPI(title="Business RAG", docs_url=None, redoc_url=None, openapi_url=None)
app.add_middleware(PublicOrigin)
# Match the specific /orders/{id}/returns route before the general order action.
for module in (
    agent_api,
    auth,
    returns,
    commerce,
    guide,
    guide_admin,
    guide_image,
    ingest,
    merchant_overview,
    rag,
    ticket_api,
    eval_api,
):
    app.include_router(module.router, prefix="/api")


@app.get("/api/health")
def health():
    with engine.connect() as con:
        con.execute(text("SELECT 1"))
    return {"ok": True}


if settings.frontend_dir.is_dir():
    # Only these document routes share the SPA shell. Missing API/assets stay 404.
    @app.get("/admin")
    @app.get("/admin/")
    @app.get("/login")
    @app.get("/login/")
    @app.get("/register")
    @app.get("/register/")
    @app.get("/shop/{code}/login")
    @app.get("/shop/{code}/login/")
    @app.get("/shop/{code}/register")
    @app.get("/shop/{code}/register/")
    @app.get("/chat")
    @app.get("/chat/")
    @app.get("/shop/{code}")
    @app.get("/shop/{code}/")
    def site_entry():
        return FileResponse(settings.frontend_dir / "index.html")

    app.mount("/", StaticFiles(directory=settings.frontend_dir, html=True), name="ui")
