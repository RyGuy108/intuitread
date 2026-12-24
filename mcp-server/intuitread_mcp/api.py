"""A small async client for the IntuitRead HTTP API."""

import os
from dataclasses import dataclass
from typing import Any

import httpx

DEFAULT_API_URL = "http://localhost:8000"
DEFAULT_WEB_URL = "http://localhost:3000"


class ApiError(Exception):
    """A request to IntuitRead failed. The message is written for the assistant to relay."""


@dataclass(frozen=True)
class Config:
    api_url: str = DEFAULT_API_URL
    web_url: str = DEFAULT_WEB_URL
    api_key: str | None = None

    @classmethod
    def from_env(cls) -> "Config":
        return cls(
            api_url=os.environ.get("INTUITREAD_API_URL", DEFAULT_API_URL).rstrip("/"),
            web_url=os.environ.get("INTUITREAD_WEB_URL", DEFAULT_WEB_URL).rstrip("/"),
            api_key=os.environ.get("INTUITREAD_API_KEY") or None,
        )


class IntuitReadApi:
    def __init__(self, config: Config, transport: httpx.AsyncBaseTransport | None = None) -> None:
        self.config = config
        headers = {"X-API-Key": config.api_key} if config.api_key else {}
        # Imports download and read a whole PDF, so allow them plenty of time.
        self._client = httpx.AsyncClient(
            base_url=f"{config.api_url}/api/v1",
            headers=headers,
            timeout=httpx.Timeout(120.0, connect=5.0),
            transport=transport,
        )

    async def aclose(self) -> None:
        await self._client.aclose()

    def reader_url(self, paper_id: str) -> str:
        return f"{self.config.web_url}/papers/{paper_id}"

    async def request(
        self,
        method: str,
        path: str,
        *,
        params: dict[str, Any] | None = None,
        json: Any = None,
    ) -> Any:
        try:
            response = await self._client.request(method, path, params=params, json=json)
        except httpx.ConnectError as error:
            raise ApiError(
                f"IntuitRead is not reachable at {self.config.api_url}. Ask the user to start "
                "the app (docker compose up) and try again."
            ) from error
        except httpx.TimeoutException as error:
            raise ApiError("IntuitRead took too long to answer. Try again.") from error
        if response.status_code == 401:
            raise ApiError(
                "IntuitRead asked for a key. Ask the user to open Account settings in IntuitRead, "
                "make a key under Use from Claude, set it as INTUITREAD_API_KEY for this server, "
                "and start Claude again. (Without an account, the key is the app's WRITE_API_KEY.)"
            )
        # The app's own 404s say what is missing. This is its answer to an address it doesn't have.
        if response.status_code == 404 and _detail(response) == "Not Found":
            raise ApiError(
                "The IntuitRead app that is running is older than these tools. Ask the user to "
                "update it (docker compose up --build) and try again."
            )
        if response.is_error:
            raise ApiError(f"IntuitRead returned {response.status_code}: {_detail(response)}")
        if response.status_code == 204 or not response.content:
            return None
        return response.json()

    async def get(self, path: str, **params: Any) -> Any:
        clean = {key: value for key, value in params.items() if value is not None}
        return await self.request("GET", path, params=clean)

    async def post(self, path: str, body: Any) -> Any:
        return await self.request("POST", path, json=body)

    async def patch(self, path: str, body: Any) -> Any:
        return await self.request("PATCH", path, json=body)


def _detail(response: httpx.Response) -> str:
    try:
        detail = response.json().get("detail")
    except ValueError:
        return response.text[:300] or response.reason_phrase
    if isinstance(detail, list):  # FastAPI validation errors
        return "; ".join(str(item.get("msg", item)) for item in detail)[:300]
    return str(detail)[:300]
