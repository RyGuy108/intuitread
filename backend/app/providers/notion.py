"""Notion's API, with the reader's own personal access token.

https://developers.notion.com/reference/intro
"""

import asyncio
from collections.abc import Awaitable, Callable, Sequence
from typing import Any

import httpx

NOTION_URL = "https://api.notion.com"
NOTION_VERSION = "2026-03-11"
# As many blocks as one request may add.
MAX_BLOCKS = 100
TRIES = 5
# Notion asks for at most a minute between two requests of one token.
LONGEST_WAIT = 60.0


class NotionError(Exception):
    """In words for the reader."""


class NotionRefusedError(NotionError):
    """Something in the request is not to Notion's liking."""


class NotionGoneError(NotionError):
    """The page is not there, or not for this token."""


class NotionClient:
    def __init__(
        self,
        http: httpx.AsyncClient,
        token: str,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
    ) -> None:
        self._http = http
        self._token = token
        self._sleep = sleep

    async def workspace(self) -> str:
        """The name of the workspace the token is for."""
        me = await self._ask("GET", "/v1/users/me")
        return str((me.get("bot") or {}).get("workspace_name") or "Notion")

    async def is_there(self, page_id: str) -> bool:
        try:
            page = await self._ask("GET", f"/v1/pages/{page_id}")
        except NotionGoneError:
            return False
        return not page.get("in_trash")

    async def add_page(
        self, title: str, *, parent: str | None = None, icon: str | None = None
    ) -> str:
        """Without a parent it goes under Private in the reader's sidebar."""
        page = await self._ask(
            "POST",
            "/v1/pages",
            {
                "parent": (
                    {"type": "page_id", "page_id": parent}
                    if parent
                    else {"type": "workspace", "workspace": True}
                ),
                "properties": {"title": {"title": [{"text": {"content": title[:2000]}}]}},
                **({"icon": {"type": "emoji", "emoji": icon}} if icon else {}),
            },
        )
        return str(page["id"])

    async def blocks(self, page_id: str) -> list[dict[str, Any]]:
        found: list[dict[str, Any]] = []
        cursor = ""
        while True:
            more = f"&start_cursor={cursor}" if cursor else ""
            answer = await self._ask("GET", f"/v1/blocks/{page_id}/children?page_size=100{more}")
            found += answer["results"]
            if not answer.get("has_more"):
                return found
            cursor = answer["next_cursor"]

    async def add_blocks(
        self, page_id: str, blocks: Sequence[dict[str, Any]], position: dict[str, Any]
    ) -> list[dict[str, Any]]:
        """At most MAX_BLOCKS. Gives them back as they are now in Notion."""
        answer = await self._ask(
            "PATCH",
            f"/v1/blocks/{page_id}/children",
            {"children": list(blocks), "position": position},
        )
        added: list[dict[str, Any]] = answer["results"][: len(blocks)]
        if [block.get("type") for block in added] != [block["type"] for block in blocks]:
            raise NotionError("Notion answered in a way IntuitRead doesn’t understand.")
        return added

    async def change_block(self, block_id: str, block: dict[str, Any]) -> dict[str, Any]:
        kind = block["type"]
        return await self._ask("PATCH", f"/v1/blocks/{block_id}", {kind: block[kind]})

    async def delete_block(self, block_id: str) -> None:
        """Notion keeps it in its trash."""
        await self._ask("DELETE", f"/v1/blocks/{block_id}")

    async def _ask(self, method: str, path: str, body: object = None) -> dict[str, Any]:
        for tried in range(1, TRIES + 1):
            try:
                answer = await self._http.request(
                    method,
                    path,
                    json=body,
                    headers={
                        "Authorization": f"Bearer {self._token}",
                        "Notion-Version": NOTION_VERSION,
                    },
                )
            except httpx.HTTPError as error:
                # Not asked again here: it may have been done, and would then be there twice.
                raise NotionError("Notion could not be reached.") from error
            if answer.status_code in (429, 529) and tried < TRIES:
                await self._sleep(_wait(answer))
                continue
            break
        if answer.is_success:
            found = answer.json()
            if isinstance(found, dict):
                return found
            raise NotionError("Notion answered in a way IntuitRead doesn’t understand.")
        match answer.status_code:
            case 400:
                raise NotionRefusedError(f"Notion didn’t take this: {_reason(answer)}")
            case 401:
                raise NotionError(
                    "Notion doesn’t accept the token. It may be incomplete or have expired: make a "
                    "new one and connect again."
                )
            case 403:
                raise NotionError(
                    "The token isn’t allowed to do this. Make a new one with the Notion API "
                    "capability, and connect again."
                )
            case 404:
                raise NotionGoneError("Notion doesn’t have this page any more.")
            case 429 | 529:
                raise NotionError("Notion is busy.")
            case _:
                raise NotionError(f"Notion had a problem ({answer.status_code}).")


def _wait(answer: httpx.Response) -> float:
    try:
        return min(max(float(answer.headers["Retry-After"]), 1.0), LONGEST_WAIT)
    except (KeyError, ValueError):
        return 5.0


def _reason(answer: httpx.Response) -> str:
    try:
        return str(answer.json()["message"])[:300]
    except (ValueError, KeyError, TypeError):
        return "no reason given"
