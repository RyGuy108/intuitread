"""Letters without their accents, for comparing names and titles and for making BibTeX keys."""

import unicodedata

# Unicode does not take these apart into a plain letter and an accent.
_WHOLE = str.maketrans(
    {
        "ł": "l", "Ł": "L", "ø": "o", "Ø": "O", "đ": "d", "Đ": "D", "ð": "d", "Ð": "D", "ı": "i",
        "ß": "ss", "æ": "ae", "Æ": "AE", "œ": "oe", "Œ": "OE", "þ": "th", "Þ": "Th",
    }
)  # fmt: skip


def plain_letters(text: str) -> str:
    taken_apart = unicodedata.normalize("NFKD", text.translate(_WHOLE))
    return "".join(c for c in taken_apart if not unicodedata.combining(c))


def with_accents(ours: tuple[str, ...], theirs: tuple[str, ...]) -> tuple[str, ...]:
    """Our author names, spelled with their accents where another record has the same name with
    them: "Łukasz Kaiser" for arXiv's "Lukasz Kaiser"."""
    accented = {plain_letters(name).casefold(): name for name in theirs if not name.isascii()}
    return tuple(accented.get(name.casefold(), name) if name.isascii() else name for name in ours)
