"""Asks Google who someone is, with OpenID Connect's code flow.

https://developers.google.com/identity/openid-connect/openid-connect
"""

import json
import logging
import time
from base64 import urlsafe_b64decode
from dataclasses import dataclass
from hmac import compare_digest
from typing import Any
from urllib.parse import urlencode

import httpx

from app.core.config import Settings

logger = logging.getLogger(__name__)
ISSUERS = ("https://accounts.google.com", "accounts.google.com")
# How far this computer's clock may be off.
CLOCK_SECONDS = 120


class GoogleError(Exception):
    """Google didn't say who it is."""


@dataclass(frozen=True)
class GoogleIdentity:
    subject: str
    email: str
    name: str
    # The address is Google's own, or of an organization that has its email there. For any other,
    # Google only knows that it was theirs once.
    runs_the_address: bool


class GoogleSignIn:
    def __init__(self, settings: Settings, http: httpx.AsyncClient) -> None:
        self._settings = settings
        self._http = http

    @property
    def on(self) -> bool:
        return bool(self._settings.google_client_id and self._settings.google_client_secret)

    def url(self, *, redirect_uri: str, state: str, nonce: str) -> str:
        """Where to send the browser."""
        asked = {
            "client_id": self._settings.google_client_id,
            "redirect_uri": redirect_uri,
            "response_type": "code",
            "scope": "openid email profile",
            "state": state,
            "nonce": nonce,
            "prompt": "select_account",
        }
        return f"{self._settings.google_sign_in_url}?{urlencode(asked)}"

    async def identity(self, *, code: str, redirect_uri: str, nonce: str) -> GoogleIdentity:
        """Who came back from Google with this code."""
        secret = self._settings.google_client_secret
        try:
            answer = await self._http.post(
                self._settings.google_token_url,
                data={
                    "code": code,
                    "client_id": self._settings.google_client_id or "",
                    "client_secret": secret.get_secret_value() if secret else "",
                    "redirect_uri": redirect_uri,
                    "grant_type": "authorization_code",
                },
            )
            answer.raise_for_status()
            claims = _claims(answer.json()["id_token"])
            return self._checked(claims, nonce)
        except httpx.HTTPStatusError as error:
            # Google's reason, such as a wrong secret, is for whoever runs this copy.
            logger.warning("google.refused %s", error.response.text[:300])
            raise GoogleError from error
        except (httpx.HTTPError, KeyError, TypeError, ValueError) as error:
            logger.warning("google.no_answer", exc_info=True)
            raise GoogleError from error

    def _checked(self, claims: dict[str, Any], nonce: str) -> GoogleIdentity:
        if claims["iss"] not in ISSUERS or claims["aud"] != self._settings.google_client_id:
            raise ValueError("the token is not from Google, or for another app")
        if claims["exp"] < time.time() - CLOCK_SECONDS:
            raise ValueError("the token is too old")
        if not compare_digest(str(claims["nonce"]), nonce):
            raise ValueError("the token is for another sign-in")
        if claims["email_verified"] is not True:
            raise ValueError("Google has not checked the address")
        email = str(claims["email"])
        return GoogleIdentity(
            subject=str(claims["sub"]),
            email=email,
            name=str(claims.get("name") or "").strip(),
            runs_the_address=email.lower().endswith("@gmail.com") or bool(claims.get("hd")),
        )


def _claims(id_token: str) -> dict[str, Any]:
    """What the token says. Its signature needs no check, as it came straight from Google over
    HTTPS (OpenID Connect Core, 3.1.3.7)."""
    payload = id_token.split(".")[1]
    found = json.loads(urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
    if not isinstance(found, dict):
        raise ValueError("not a token")
    return found
