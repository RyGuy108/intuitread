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
