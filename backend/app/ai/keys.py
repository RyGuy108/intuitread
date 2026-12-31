"""Whose API key pays for a request, when several are saved.

One key is chosen to pay. If the reader wants that, the next one takes over by itself when the maker
says that the account is out of credit or at its spending limit, and the same request is sent again
with it. A busy service, a key that is not accepted or a declined question is no reason to move on
to another account. All the keys go to the same company, so a paper never reaches one that the
reader did not choose.

It can't be done any sooner: neither Anthropic nor OpenAI tells what credit an account has left.
"""

import time
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass
from typing import Any

from app.ai.base import AIProviderError

# How long a key that could not pay is left alone before it is tried first again.
REST_SECONDS = 600.0


@dataclass(frozen=True)
class Payer:
    # Kept with what each call cost. None for the server's own key, where the reader has no say.
    key_id: str | None
    # What the reader calls the key; empty when there is only one.
    name: str
    # The maker's own client, which has the key.
    client: Any


NOBODY = Payer(None, "", None)


class KeyCannotPayError(AIProviderError):
    """The account behind the key has no money for this."""


class Troubles:
    """What went wrong with which key, until it works again."""

    def __init__(self, clock: Callable[[], float] = time.monotonic) -> None:
        self._clock = clock
        self._found: dict[str, tuple[float, str]] = {}

    def add(self, payer: Payer, why: str) -> None:
        if payer.key_id is not None:
            self._found[payer.key_id] = (self._clock(), why)

    def clear(self, key_id: str | None) -> None:
        self._found.pop(key_id or "", None)

    def of(self, key_id: str) -> str | None:
        found = self._found.get(key_id)
        return found[1] if found else None

    def resting(self, payer: Payer) -> bool:
        found = self._found.get(payer.key_id or "")
        return found is not None and self._clock() - found[0] < REST_SECONDS


class Keys:
    """The keys one explainer may use."""

    def __init__(
        self,
        payers: Sequence[Payer],
        *,
        use_others: bool = False,
        troubles: Troubles | None = None,
    ) -> None:
        self._payers = list(payers)
        self._use_others = use_others and len(self._payers) > 1
        self._troubles = troubles or Troubles()
        self._last = self._payers[0].key_id

    @property
    def several(self) -> bool:
        return len(self._payers) > 1

    def order(self) -> list[Payer]:
        """Who is asked to pay now, and who after that."""
        if not self._use_others:
            return self._payers[:1]
        return [p for p in self._payers if not self._troubles.resting(p)] or self._payers

    async def pay[Paid](
        self, request: Callable[[Payer], Awaitable[Paid]], on_change: Callable[[], None]
    ) -> Paid:
        """Make the request with the chosen key, or with the next that can pay. ``on_change`` is
        called before another account than last time is asked: that one has no paper cached."""
        payers = self.order()
        for payer in payers:
            if payer.key_id != self._last:
                self._last = payer.key_id
                on_change()
            try:
                paid = await request(payer)
            except KeyCannotPayError as error:
                self._troubles.add(payer, str(error))
                if payer is not payers[-1]:
                    continue
                raise AIProviderError(self._explain(payer, str(error))) from error
            self._troubles.clear(payer.key_id)
            return paid
        raise AssertionError("there is always a key to try")

    def _explain(self, payer: Payer, why: str) -> str:
        if len(self._payers) < 2:
            return why
        if self._use_others:
            return f"none of the saved API keys can pay for this. The last one, {payer.name}: {why}"
        return f"{payer.name}: {why}. You can also choose another key under AI model"
