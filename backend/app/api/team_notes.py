"""Marking works that teammates have shared notes on, wherever a work comes up."""

from collections.abc import Sequence

from app.api.schemas import TeamNotesOut
from app.domain.paper import PaperMetadata
from app.services.library_copies import Shelf, record_of
from app.services.paper_check import LibraryEntry, library_owner
from app.services.teams import NotedPaper


class TeamNotes:
    def __init__(self, noted: Sequence[NotedPaper]) -> None:
        self._noted = {each.paper.id: each for each in noted}
        # Team by team: two teams may have notes on the same work.
        teams: dict[str, list[NotedPaper]] = {}
        for each in noted:
            teams.setdefault(each.team_id, []).append(each)
        self._shelves = [Shelf([record_of(n.paper) for n in team]) for team in teams.values()]
        self._entries = [
            [LibraryEntry(n.paper.id, n.paper.title, n.paper.doi, n.paper.arxiv_id) for n in team]
            for team in teams.values()
        ]

    def on_reference(self, text: str) -> list[TeamNotesOut]:
        """On the work that an entry of a reference list names."""
        return self._out([copy.id for shelf in self._shelves if (copy := shelf.copy_of(text))])

    def on_record(self, record: PaperMetadata) -> list[TeamNotesOut]:
        owners = [library_owner(entries, record) for entries in self._entries]
        return self._out([owner for owner in owners if owner])

    def _out(self, ids: Sequence[str]) -> list[TeamNotesOut]:
        return [
            TeamNotesOut(
                team_paper_id=each.paper.id,
                folder_id=each.paper.folder_id,
                team_name=each.team,
                names=each.names,
                notes=each.notes,
            )
            for each in (self._noted[name] for name in ids)
        ]
