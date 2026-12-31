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


def family(folders: list[Folder], folder_id: str) -> set[str]:
    """Every folder of the same research: the outermost one around this one, and all within it."""
    parents = {folder.id: folder.parent_id for folder in folders}
    outermost, seen = folder_id, {folder_id}
    while (parent := parents.get(outermost)) is not None and parent not in seen:
        seen.add(parent)
        outermost = parent
    return {outermost} | descendants(folders, outermost)
