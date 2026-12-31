"""Keeps a paper's page in Notion up to date, without touching what the reader wrote there.

The same rules as for a file (app.services.note_patch), by block instead of by line. Notion gives
every block an id, so what is ours is known for certain. A block is only changed or deleted while it
is still as IntuitRead left it; deleted ones stay in Notion's trash.
"""

from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass
from functools import partial
from typing import Any

from app.providers.notion import MAX_BLOCKS, NotionClient, NotionRefusedError
from app.services.markdown_export import NoteItem
from app.services.notion_blocks import Block, blocks_of, shape_of, without_links

# {"markdown": what it was made from, "blocks": [[id, shape], ...]}
type Known = dict[str, Any]


@dataclass
class _Line:
    """A block of the page, in its order."""

    id: str
    shape: str
    kind: str


class NotionPage:
    """``known`` is kept up to date with every request, so that what was done is not lost if a
    later one fails."""

    def __init__(
        self, client: NotionClient, page_id: str, known: dict[str, Known], app_url: str
    ) -> None:
        self.known = known
        self._client = client
        self._page = page_id
        self._app_url = app_url
        self._lines: list[_Line] = []
        self._links_to_app_refused = False

    async def write(self, items: Sequence[NoteItem]) -> int:
        """How many changes were left out because the reader had changed the same part."""
        self._lines = [_line(block) for block in await self._client.blocks(self._page)]
        wanted = {item.key for item in items}
        for key in [key for key in self.known if key not in wanted]:
            if self._intact(key):
                await self._shorten(key, 0)
            del self.known[key]
        left = 0
        waiting: list[tuple[NoteItem, list[Block]]] = []
        for index, item in enumerate(items):
            if item.key not in self.known:
                waiting.append((item, blocks_of(item.markdown)))
                following = items[index + 1] if index + 1 < len(items) else None
                if following is None or following.key in self.known:
                    await self._add(waiting, items[index + 1 :])
                    waiting = []
            elif self.known[item.key]["markdown"] != item.markdown:
                if self._intact(item.key):
                    await self._change(item)
                else:
                    left += 1
        return left

    def _intact(self, key: str) -> bool:
        now = {line.id: line.shape for line in self._lines}
        blocks = self.known[key]["blocks"]
        return bool(blocks) and all(now.get(id_) == shape for id_, shape in blocks)

    async def _add(
        self, new: Sequence[tuple[NoteItem, list[Block]]], later: Sequence[NoteItem]
    ) -> None:
        """Several items that go to the same place, in as few requests as possible."""
        at = self._place(later)
        batch = [(item, block) for item, blocks in new for block in blocks]
        for start in range(0, len(batch), MAX_BLOCKS):
            part = batch[start : start + MAX_BLOCKS]
            added = await self._insert(at, [block for _, block in part])
            for (item, _), line in zip(part, added, strict=True):
                known = self.known.setdefault(item.key, {"markdown": "", "blocks": []})
                known["blocks"].append([line.id, line.shape])
            at += len(added)
        # Only now. One that was cut short is completed the next time, as one that has changed.
        for item, blocks in new:
            if blocks:
                self.known[item.key]["markdown"] = item.markdown

    def _place(self, later: Sequence[NoteItem]) -> int:
        """Before the next of ours, or after the last and what the reader wrote below it, up to a
        heading of theirs."""
        order = {line.id: index for index, line in enumerate(self._lines)}
        for item in later:
            blocks = self.known.get(item.key, {}).get("blocks", [])
            if places := [order[id_] for id_, _ in blocks if id_ in order]:
                return min(places)
        ours = [
            order[id_]
            for known in self.known.values()
            for id_, _ in known["blocks"]
            if id_ in order
        ]
        if not ours:
            return len(self._lines)
        at = max(ours) + 1
        while at < len(self._lines) and not self._lines[at].kind.startswith("heading_"):
            at += 1
        return at

    async def _insert(self, at: int, blocks: list[Block]) -> list[_Line]:
        if at >= len(self._lines):
            position: dict[str, Any] = {"type": "end"}
        elif at == 0:
            position = {"type": "start"}
        else:
            position = {"type": "after_block", "after_block": {"id": self._lines[at - 1].id}}
        added = await self._send(
            blocks, lambda sent: self._client.add_blocks(self._page, sent, position)
        )
        lines = [_line(block) for block in added]
        self._lines[at:at] = lines
        return lines

    async def _change(self, item: NoteItem) -> None:
        """Block by block, so that comments on them stay in Notion."""
        blocks = blocks_of(item.markdown)
        known = self.known[item.key]
        at = self._at(known["blocks"][0][0])
        same = 0
        for block, (id_, _) in zip(blocks, list(known["blocks"]), strict=False):
            at = self._at(id_)
            if block["type"] != self._lines[at].kind:
                break  # Notion can't make one kind into another
            changed = await self._send([block], partial(self._replace, id_))
            self._lines[at] = _line(changed)
            known["blocks"][same] = [id_, self._lines[at].shape]
            same += 1
            at += 1
        await self._shorten(item.key, same)
        for start in range(same, len(blocks), MAX_BLOCKS):
            added = await self._insert(at, blocks[start : start + MAX_BLOCKS])
            known["blocks"] += [[line.id, line.shape] for line in added]
            at += len(added)
        known["markdown"] = item.markdown

    async def _replace(self, block_id: str, sent: list[Block]) -> Block:
        return await self._client.change_block(block_id, sent[0])

    async def _shorten(self, key: str, keep: int) -> None:
        blocks = self.known[key]["blocks"]
        while len(blocks) > keep:
            id_ = blocks[-1][0]
            await self._client.delete_block(id_)
            del self._lines[self._at(id_)]
            blocks.pop()

    def _at(self, block_id: str) -> int:
        return next(index for index, line in enumerate(self._lines) if line.id == block_id)

    async def _send[Answer](
        self, blocks: list[Block], send: Callable[[list[Block]], Awaitable[Answer]]
    ) -> Answer:
        """Rather a note without links than none: Notion may not take one to this computer, or one
        in the reader's own words."""
        for dropped in (None, self._app_url, ""):
            if dropped is None and self._links_to_app_refused:
                continue
            sent = blocks if dropped is None else without_links(blocks, dropped)
            try:
                return await send(sent)
            except NotionRefusedError:
                if dropped == "":
                    raise
                if dropped is None:
                    self._links_to_app_refused = True
        raise AssertionError("the last try returns or raises")


def _line(block: Block) -> _Line:
    return _Line(block["id"], shape_of(block), block["type"])
