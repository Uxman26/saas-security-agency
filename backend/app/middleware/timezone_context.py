"""Binds the caller's device timezone (``X-Timezone``) to the request.

Pure ASGI middleware, like ``ClientSourceMiddleware``, so the value is set on the task
that runs the endpoint. See ``app.services.timezone_service`` for the resolution order.
"""

from __future__ import annotations

from app.services import timezone_service


class TimezoneMiddleware:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        headers = dict(scope.get("headers") or [])
        raw = headers.get(b"x-timezone", b"").decode("latin-1", "ignore")
        _, token = timezone_service.begin_request(raw)
        try:
            await self.app(scope, receive, send)
        finally:
            timezone_service.end_request(token)
