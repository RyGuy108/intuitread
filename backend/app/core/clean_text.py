import re

from starlette.types import ASGIApp, Message, Receive, Scope, Send

# A backslash that is itself escaped comes first, so what follows it is left alone, and so does a
# whole emoji, written as two halves.
_IN_JSON = re.compile(
    rb"\\\\|\\u[dD][89abAB]..\\u[dD][c-fC-F]..|(?P<drop>\\u0000|\\u[dD][89a-fA-F]..)", re.DOTALL
)


def clean_json(body: bytes) -> bytes:
    """The JSON without null characters and halves of characters. Text copied out of a PDF can have
    the first, and text cut short in the middle of an emoji or a math letter ends in the second."""
    return _IN_JSON.sub(lambda found: b"" if found["drop"] else found[0], body)


class CleanTextMiddleware:
    """Takes out of every request what no database or file can keep, so that a search, a question
    or a note doesn't fail for a character nobody can see."""

    def __init__(self, app: ASGIApp) -> None:
        self._app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self._app(scope, receive, send)
            return
        if "\x00" in scope["path"] or b"%00" in scope.get("query_string", b""):
            scope = {
                **scope,
                "path": scope["path"].replace("\x00", ""),
                "query_string": scope["query_string"].replace(b"%00", b""),
            }
        headers = dict(scope["headers"])
        if not headers.get(b"content-type", b"").startswith(b"application/json"):
            await self._app(scope, receive, send)
            return

        done = False

        async def receive_clean() -> Message:
            nonlocal done
            if done:
                return await receive()
            parts = []
            while not done:
                message = await receive()
                if message["type"] != "http.request":
                    return message
                parts.append(message.get("body", b""))
                done = not message.get("more_body", False)
            return {"type": "http.request", "body": clean_json(b"".join(parts)), "more_body": False}

        await self._app(scope, receive_clean, send)
