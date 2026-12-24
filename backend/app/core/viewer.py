"""Whose request is being answered.

Set once for each request (app.api.security). Background work started by a request keeps it, since
asyncio tasks copy the context they are made in. The database layer reads it to show each person
only what is theirs (app.db.access) and to mark whose a new row is (app.db.models).
"""

from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar

# The person at the computer the app runs on, before anyone has made an account. The first account
# made there becomes this one, so the library that was there is theirs.
LOCAL_USER_ID = "local"

_viewer: ContextVar[str | None] = ContextVar("viewer", default=None)


class NoViewerError(RuntimeError):
    """Something would be saved without anyone it belongs to."""


def current_viewer() -> str | None:
    return _viewer.get()


def viewer_id() -> str:
    found = _viewer.get()
    if found is None:
        raise NoViewerError("nobody is signed in")
    return found


def set_viewer(user_id: str) -> None:
    """For the rest of this request, and the work it starts."""
    _viewer.set(user_id)


@contextmanager
def acting_as(user_id: str) -> Iterator[None]:
    token = _viewer.set(user_id)
    try:
        yield
    finally:
        _viewer.reset(token)
