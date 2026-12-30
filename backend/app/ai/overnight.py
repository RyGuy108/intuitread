"""Work that can wait for Claude to have room, at half the price (its Message Batches API).

Whatever is asked of Claude inside ``overnight`` goes into a batch, and the caller simply waits
longer: minutes as a rule, a day at the most. The batches' ids are kept in a file, so that work
which is started again after the app was closed picks its answers up instead of paying twice.
"""

import json
import logging
from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from pathlib import Path

logger = logging.getLogger(__name__)

# How often to look whether a batch is ready, and when to give up: Claude itself gives up on one
# after 24 hours.
LOOK_EVERY = 60.0
GIVE_UP_AFTER = 25 * 3600.0


class Overnight:
    """The batches sent for one piece of work, by a mark of what was asked."""

    def __init__(self, path: Path, *, every: float = LOOK_EVERY) -> None:
        self._path = path
        self.every = every
        self._sent: dict[str, str] = {}
        try:
            self._sent = json.loads(path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            pass
        except (OSError, ValueError):
            logger.warning("overnight.unreadable", exc_info=True)

    def sent(self, mark: str) -> str | None:
        return self._sent.get(mark)

    def keep(self, mark: str, batch_id: str) -> None:
        self._sent[mark] = batch_id
        self._save()

    @property
    def dropped(self) -> bool:
        """Something was sent, and nobody will come for it any more."""
        return bool(self._sent) and not self._path.exists()

    def forget(self, mark: str) -> None:
        """Its answer was of no use, so the same question may be sent again."""
        if self._sent.pop(mark, None) is not None:
            self._save()

    def finish(self) -> None:
        self._path.unlink(missing_ok=True)

    def _save(self) -> None:
        self._path.parent.mkdir(parents=True, exist_ok=True)
        partial = self._path.with_suffix(".tmp")
        partial.write_text(json.dumps(self._sent), encoding="utf-8")
        partial.replace(self._path)


_now: ContextVar[Overnight | None] = ContextVar("overnight", default=None)


def tonight() -> Overnight | None:
    """The overnight work this is part of, if any."""
    return _now.get()


@contextmanager
def overnight(work: Overnight | None) -> Iterator[None]:
    token = _now.set(work)
    try:
        yield
    finally:
        _now.reset(token)
