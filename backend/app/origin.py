"""Check the deployed HTTPS origin independently of account authentication."""

from starlette.requests import HTTPConnection
from starlette.responses import JSONResponse

from .config import settings

LOOPBACK = {"127.0.0.1", "::1", "localhost"}


class PublicOrigin:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] not in ("http", "websocket") or not scope["path"].startswith("/api/"):
            return await self.app(scope, receive, send)

        conn = HTTPConnection(scope)
        public = settings.public_url.rstrip("/")
        # Nginx sets this marker even when it forwards a loopback client.
        if "x-business-public" not in conn.headers and (
            not public
            or (conn.client and conn.client.host in LOOPBACK and conn.url.hostname in LOOPBACK)
        ):
            return await self.app(scope, receive, send)

        websocket = scope["type"] == "websocket"
        if (
            scope["scheme"] == ("wss" if websocket else "https")
            and "https://" + conn.url.netloc == public
            and (not websocket or conn.headers.get("origin", public) == public)
        ):
            return await self.app(scope, receive, send)

        if websocket:
            await send({"type": "websocket.close", "code": 4403})
            return
        await JSONResponse({"detail": "请使用已配置的 HTTPS 域名访问。"}, status_code=403)(
            scope, receive, send
        )
