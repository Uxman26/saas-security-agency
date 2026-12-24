"""Mobile login must present a Turnstile token when the secret is configured."""

from types import SimpleNamespace
from unittest.mock import patch

import pytest
from fastapi import HTTPException

from app.services import turnstile_service


class _Req:
    def __init__(self, headers, path="/auth/login"):
        self.headers = headers
        self.url = SimpleNamespace(path=path)
        self.client = SimpleNamespace(host="127.0.0.1")


def test_mobile_login_requires_token_when_configured():
    req = _Req({"user-agent": "ControlOpsMobile/1.0", "x-client-app": "mobile"})
    with patch.object(turnstile_service.settings, "turnstile_secret_key", "secret"):
        with pytest.raises(HTTPException) as err:
            turnstile_service.require_turnstile(req)
    assert err.value.status_code == 400
    assert "security check" in str(err.value.detail).lower()


def test_mobile_login_accepts_verified_token():
    req = _Req(
        {
            "user-agent": "ControlOpsMobile/1.0",
            "x-client-app": "mobile",
            "x-turnstile-token": "tok",
        }
    )

    class _Resp:
        def json(self):
            return {"success": True}

    class _Client:
        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def post(self, url, data):
            assert data["response"] == "tok"
            assert data["secret"] == "secret"
            return _Resp()

    with patch.object(turnstile_service.settings, "turnstile_secret_key", "secret"):
        with patch.object(turnstile_service.httpx, "Client", return_value=_Client()):
            turnstile_service.require_turnstile(req)


def test_mobile_forgot_password_is_not_challenged():
    req = _Req(
        {"user-agent": "ControlOpsMobile/1.0", "x-client-app": "mobile"},
        path="/auth/forgot-password",
    )
    with patch.object(turnstile_service.settings, "turnstile_secret_key", "secret"):
        turnstile_service.require_turnstile(req)


def test_public_config_hides_key_until_both_are_set():
    with patch.object(turnstile_service.settings, "turnstile_secret_key", "secret"):
        with patch.object(turnstile_service.settings, "turnstile_site_key", ""):
            assert turnstile_service.turnstile_public_config() == {"enabled": False, "site_key": ""}
    with patch.object(turnstile_service.settings, "turnstile_secret_key", "secret"):
        with patch.object(turnstile_service.settings, "turnstile_site_key", "site"):
            assert turnstile_service.turnstile_public_config() == {"enabled": True, "site_key": "site"}
