from app.services.markdown_export import NoteItem
from app.services.note_patch import new_note, patch_note, stands_in


def items(**parts: str) -> list[NoteItem]:
    return [NoteItem(key, text) for key, text in parts.items()]


FIRST = items(title="# Paper", h="## Highlights", a="> one (p. 1)\n\nmy note", m="## Margin notes")


def test_only_what_changed_is_written() -> None:
    note = new_note(FIRST)
    assert note.text == "# Paper\n\n## Highlights\n\n> one (p. 1)\n\nmy note\n\n## Margin notes\n"
    same = patch_note(note.text, note.known, FIRST)
    assert (same.text, same.known, same.left) == (note.text, note.known, 0)

    theirs = note.text.replace("# Paper\n", "# Paper\n#idea [[Mine]]\n").replace(
        "my note\n", "my note\n\nWhat I think of it\n"
    )
    theirs += "\n# My thoughts\n\nA lot\n"
    wanted = items(
        title="# Paper",
        h="## Highlights",
        a="> one (p. 1)\n\nmy better note",
        b="> two (p. 2)",
        m="## Margin notes",
        n="**p. 3.** new",
    )
    patched = patch_note(theirs, note.known, wanted)
    assert patched.text == (
        "# Paper\n#idea [[Mine]]\n\n## Highlights\n\n> one (p. 1)\n\nmy better note\n\n"
        "What I think of it\n\n> two (p. 2)\n\n## Margin notes\n\n**p. 3.** new\n\n"
        "# My thoughts\n\nA lot\n"
    )
    assert patched.left == 0
    # What is gone from IntuitRead goes there too, and nothing else does.
    back = patch_note(patched.text, patched.known, FIRST)
    assert "two" not in back.text and "p. 3" not in back.text
    assert "What I think of it" in back.text and back.text.endswith("# My thoughts\n\nA lot\n")


def test_what_the_reader_changed_is_left_alone() -> None:
    note = new_note(FIRST)
    edited = note.text.replace("my note", "MY note").replace("## Margin notes\n", "")
    wanted = items(title="# Paper", h="## Highlights", a="> one (p. 1)\n\nother", m="## Margins")
    patched = patch_note(edited, note.known, wanted)
    assert patched.text == edited and patched.left == 2
    # Nor is it deleted when it is gone from IntuitRead.
    assert patch_note(edited, patched.known, FIRST[:2]).text == edited
    # It goes on once they undo their change.
    undone = patch_note(note.text, patched.known, wanted)
    assert "other" in undone.text and undone.left == 0


def test_part_of_a_line_is_not_taken_for_an_item() -> None:
    note = new_note(items(a="**p. 1.** see", b="**p. 1.** see this"))
    wanted = items(a="**p. 1.** changed", b="**p. 1.** see this")
    patched = patch_note(note.text, note.known, wanted)
    assert patched.text == "**p. 1.** changed\n\n**p. 1.** see this\n"
    # Of two that read the same, the right one is changed.
    twins = new_note(items(a="same", b="same"))
    assert patch_note(twins.text, twins.known, items(a="same", b="new")).text == "same\n\nnew\n"
    assert patch_note(twins.text, twins.known, items(b="same")).text == "same\n"


def test_windows_line_ends_and_missing_last_line_end() -> None:
    note = new_note(FIRST)
    windows = note.text.replace("\n", "\r\n")
    wanted = [*FIRST, NoteItem("n", "new\nline")]
    text = patch_note(windows, note.known, wanted).text
    assert text == windows + "\r\nnew\r\nline\r\n"
    assert patch_note(note.text.rstrip("\n"), note.known, wanted).text.endswith(
        "## Margin notes\n\nnew\nline\n"
    )
    assert patch_note("", note.known, wanted).text == "new\nline\n"


def test_a_note_from_a_zip_is_taken_over() -> None:
    text = new_note(FIRST).text
    known = stands_in(text, [*FIRST, NoteItem("n", "new")])
    assert list(known) and "n" not in known
    assert patch_note(text, known, [*FIRST, NoteItem("n", "new")]).text == text + "\nnew\n"
