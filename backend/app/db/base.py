from sqlalchemy import MetaData, event
from sqlalchemy.orm import DeclarativeBase

NAMING_CONVENTION = {
    "ix": "ix_%(column_0_label)s",
    "uq": "uq_%(table_name)s_%(column_0_name)s",
    "ck": "ck_%(table_name)s_%(constraint_name)s",
    "fk": "fk_%(table_name)s_%(column_0_name)s_%(referred_table_name)s",
    "pk": "pk_%(table_name)s",
}


class Base(DeclarativeBase):
    metadata = MetaData(naming_convention=NAMING_CONVENTION)


@event.listens_for(Base, "before_insert", propagate=True)
@event.listens_for(Base, "before_update", propagate=True)
def _drop_what_cannot_be_stored(_: object, __: object, row: Base) -> None:
    """A null character, which text copied out of a PDF can have, and half of a character, such as
    an emoji cut in two. A database refuses them, and a note should not be lost for one."""
    for name, value in list(vars(row).items()):
        if isinstance(value, str) and not _storable(value):
            setattr(row, name, value.replace("\x00", "").encode(errors="ignore").decode())


def _storable(text: str) -> bool:
    try:
        text.encode()
    except UnicodeEncodeError:
        return False
    return "\x00" not in text
