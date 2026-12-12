"""Run the storefront-to-merchant workflow against a new local database, never a deployed host."""

import os
import secrets
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

import uvicorn

FRONTEND = Path(__file__).resolve().parents[1]
BACKEND = FRONTEND.parent / "backend"


def run():
    dist = (FRONTEND / os.getenv("E2E_DIST", "dist")).resolve()
    if not (dist / "index.html").is_file():
        raise SystemExit(
            "Build the frontend first, or set E2E_DIST to its build directory."
        )
    with tempfile.TemporaryDirectory(prefix="business-rag-e2e-") as directory:
        # Do not read a developer's .env or inherit any production service connections.
        previous = Path.cwd()
        os.chdir(directory)
        sys.path.insert(0, str(BACKEND))
        for name in [
            "LLM_API_KEY",
            "DEEPSEEK_API_KEY",
            "EMBEDDING_API_KEY",
            "AGENT_API_KEY",
            "RERANK_API_KEY",
            "RERANK_URL",
            "REDIS_URL",
            "ES_URL",
            "KAFKA_BOOTSTRAP",
            "S3_ENDPOINT",
            "LOCAL_EMBEDDING_DIR",
            "PUBLIC_URL",
        ]:
            os.environ.pop(name, None)
        password = secrets.token_hex(16)
        os.environ.update(
            DATABASE_URL="sqlite:///e2e.db",
            DATA_DIR=directory,
            FRONTEND_DIR=str(dist),
            JWT_SECRET=secrets.token_hex(32),
            INITIAL_ADMIN_PASSWORD=password,
            GUIDE_CLOUD_ENABLED="false",
            API_BASE="http://127.0.0.1:1",
        )
        from app.bootstrap import bootstrap
        from app.db import Base, engine
        from app.main import app

        server = uvicorn.Server(
            uvicorn.Config(app, host="127.0.0.1", port=0, log_level="warning")
        )
        thread = threading.Thread(target=server.run, daemon=True)
        try:
            Base.metadata.create_all(engine)
            bootstrap(demo=True)
            thread.start()
            for _ in range(200):
                if server.started:
                    break
                if not thread.is_alive():
                    raise RuntimeError("Local test server exited")
                time.sleep(0.05)
            else:
                raise TimeoutError("Local test server did not start")
            port = server.servers[0].sockets[0].getsockname()[1]
            subprocess.run(
                ["node", "e2e/flows.mjs", str(port)],
                cwd=FRONTEND,
                check=True,
                timeout=200,
            )
        finally:
            server.should_exit = True
            if thread.is_alive():
                thread.join(timeout=10)
            engine.dispose()
            os.chdir(previous)


if __name__ == "__main__":
    run()
