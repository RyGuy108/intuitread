"""A stand-in for Claude that caches as Anthropic says Claude does, and bills accordingly.

https://platform.claude.com/docs/en/build-with-claude/prompt-caching: the prompt is matched from its
start, block by block, for the same model, effort and output format; it is written only where a
block is marked; a mark finds what was written up to 20 blocks before it; under 512 tokens nothing
is kept; every use starts the time again.
"""

import json
from collections.abc import Callable
from types import SimpleNamespace
from typing import Any

LIFE = {"5m": 300.0, "1h": 3600.0}
LEAST = 512
LOOK_BACK = 20


def tokens_in(text: str) -> int:
    return len(text) // 4


class CachingClaude:
    def __init__(self, now: Callable[[], float], *replies: dict[str, Any]) -> None:
        self._now = now
        self.replies = list(replies)
        self.calls: list[dict[str, Any]] = []
        self.kept: dict[tuple[str, ...], tuple[float, float]] = {}
        self.beta = SimpleNamespace(messages=SimpleNamespace(stream=self._stream))

    def _usage(self, request: dict[str, Any]) -> SimpleNamespace:
        said = request["messages"][0]["content"]
        said = [{"type": "text", "text": said}] if isinstance(said, str) else said
        blocks = [*request["system"], *said]
        prefix: tuple[str, ...] = (
            request["model"],
            json.dumps(request["output_config"], sort_keys=True),
        )
        size, ends, marks = 0, [], []
        for n, block in enumerate(blocks):
            size += tokens_in(block["text"])
            prefix = (*prefix, block["text"])
            ends.append((prefix, size))
            if "cache_control" in block:
                marks.append((n, LIFE[block["cache_control"]["ttl"]]))
        assert len(marks) <= 4, "Claude takes four at most"
        assert [life for _, life in marks] == sorted((life for _, life in marks), reverse=True)
        now, read = self._now(), 0
        for mark, _ in marks:
            for n in range(mark, max(-1, mark - LOOK_BACK), -1):
                until, life = self.kept.get(ends[n][0], (0.0, 0.0))
                if until > now:
                    self.kept[ends[n][0]] = (now + life, life)
                    read = max(read, ends[n][1])
                    break
        written = {"5m": 0, "1h": 0}
        done = read
        for mark, life in marks:
            whole, end = ends[mark]
            if end > done and end >= LEAST:
                written["5m" if life == LIFE["5m"] else "1h"] += end - done
                self.kept[whole] = (now + life, life)
                done = end
        return SimpleNamespace(
            input_tokens=size - done,
            cache_creation_input_tokens=sum(written.values()),
            cache_creation=SimpleNamespace(ephemeral_1h_input_tokens=written["1h"]),
            cache_read_input_tokens=read,
            output_tokens=1 if request["max_tokens"] == 1 else 400,
            iterations=None,
        )

    def _stream(self, **request: Any) -> Any:
        self.calls.append(request)
        renewal = request["max_tokens"] == 1
        reply = {"answer": ""}
        if not renewal:
            reply = self.replies.pop(0) if len(self.replies) > 1 else self.replies[0]
        message = SimpleNamespace(
            stop_reason="end_turn",
            stop_details=None,
            model=request["model"],
            content=[SimpleNamespace(type="text", text=json.dumps(reply))],
            usage=self._usage(request),
        )

        class Stream:
            current_message_snapshot = message

            async def __aenter__(self) -> "Stream":
                return self

            async def __aexit__(self, *_: object) -> None:
                return None

            async def __aiter__(self) -> Any:
                yield SimpleNamespace(type="message_start")

            async def get_final_message(self) -> Any:
                return message

        return Stream()
