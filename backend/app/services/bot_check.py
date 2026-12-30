"""Asks Cloudflare Turnstile whether a browser that makes an account is run by a person.

https://developers.cloudflare.com/turnstile/get-started/server-side-validation/
"""

import logging

import httpx

from app.core.config import Settings

logger = logging.getLogger(__name__)
NOT_PASSED = "The check that you’re not a bot didn’t work. Wait for it to finish and try again."


class BotCheck:
    def __init__(self, settings: Settings, http: httpx.AsyncClient) -> None:
        self._settings = settings
        self._http = http

    async def passed(self, token: str | None, address: str) -> bool:
        """Also when it isn't set up. Not when Cloudflare can't be reached: whoever could cause
        that would be let in."""
        secret = self._settings.turnstile_secret_key
        if secret is None:
            return True
        if not token:
            return False
        asked = {"secret": secret.get_secret_value(), "response": token}
        if "/" not in address:  # An IPv6 network, rather than one visitor's address.
            asked["remoteip"] = address
        try:
            answer = await self._http.post(self._settings.turnstile_url, data=asked)
            answer.raise_for_status()
            found = answer.json()
            if found["success"] is True:
                return True
            # Such as a wrong secret, which is for whoever runs this copy.
            logger.info("bot_check.refused %s", found.get("error-codes"))
        except (httpx.HTTPError, KeyError, TypeError, ValueError):
            logger.warning("bot_check.no_answer", exc_info=True)
        return False
