"""What can be kept beside the papers of a folder: pictures, videos, recordings and documents.

The name says which kind a file is, and how it begins has to agree. Only what a browser shows
without running it is ever sent as what it is; the rest is sent to be saved."""

from pathlib import PurePath

from app.services.pictures import MEDIA_TYPES as PICTURES
from app.services.pictures import picture_kind

_VIDEO = {"mp4": "video/mp4", "m4v": "video/mp4", "mov": "video/quicktime", "webm": "video/webm"}
_AUDIO = {
    "mp3": "audio/mpeg",
    "m4a": "audio/mp4",
    "wav": "audio/wav",
    "ogg": "audio/ogg",
    "oga": "audio/ogg",
}
_ZIPPED = {"docx", "pptx", "xlsx", "odt", "odp", "ods", "epub"}
_OLD_OFFICE = {"doc", "ppt", "xls"}
_TEXT = {"csv", "tsv", "txt", "md", "json", "tex"}

PLAYED = PICTURES | _VIDEO | _AUDIO
BEGINNING = 4096


def name_of(given: str | None) -> str:
    """Without the folders that some browsers send, and without what can't be printed."""
    name = PurePath((given or "").replace("\\", "/")).name
    return "".join(letter for letter in name if letter.isprintable()).strip()[-300:]


def ending_of(name: str) -> str:
    return PurePath(name).suffix.removeprefix(".").lower()


def kind_of(name: str, beginning: bytes) -> tuple[str, str] | None:
    """The kind and the ending a file is kept under, or None for what isn't taken."""
    if picture := picture_kind(beginning):
        return "picture", picture
    ending = ending_of(name)
    if ending in _VIDEO and _is_film(ending, beginning):
        return "video", ending
    if ending in _AUDIO and _is_sound(ending, beginning):
        return "audio", ending
    if (
        (ending in _ZIPPED and beginning.startswith(b"PK\x03\x04"))
        or (ending in _OLD_OFFICE and beginning.startswith(b"\xd0\xcf\x11\xe0"))
        or (ending == "rtf" and beginning.startswith(b"{\\rtf"))
        or (ending in _TEXT and beginning and b"\0" not in beginning)
    ):
        return "document", ending
    return None


def _is_film(ending: str, beginning: bytes) -> bool:
    if ending == "webm":
        return beginning.startswith(b"\x1a\x45\xdf\xa3")
    return beginning[4:8] in (b"ftyp", b"moov", b"mdat", b"wide", b"free", b"skip")


def _is_sound(ending: str, beginning: bytes) -> bool:
    match ending:
        case "mp3":
            return beginning.startswith(b"ID3") or (
                beginning[:1] == b"\xff" and len(beginning) > 1 and beginning[1] & 0xE0 == 0xE0
            )
        case "m4a":
            return beginning[4:8] == b"ftyp"
        case "wav":
            return beginning[:4] == b"RIFF" and beginning[8:12] == b"WAVE"
        case _:
            return beginning.startswith(b"OggS")
