from app.db.models import Folder


def descendants(folders: list[Folder], folder_id: str) -> set[str]:
    found: set[str] = set()
    frontier = [folder_id]
    while frontier:
        current = frontier.pop()
        for folder in folders:
            if folder.parent_id == current and folder.id not in found:
                found.add(folder.id)
                frontier.append(folder.id)
    return found


def outermost(folders: list[Folder], folder_id: str) -> str:
    parents = {folder.id: folder.parent_id for folder in folders}
    found, seen = folder_id, {folder_id}
    while (parent := parents.get(found)) is not None and parent not in seen:
        seen.add(parent)
        found = parent
    return found


def family(folders: list[Folder], folder_id: str) -> set[str]:
    """Every folder of the same research: the outermost one around this one, and all within it."""
    root = outermost(folders, folder_id)
    return {root} | descendants(folders, root)
