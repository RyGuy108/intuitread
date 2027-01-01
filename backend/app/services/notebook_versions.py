"""Earlier versions of a notebook, to look at and go back to.

What is saved over is kept when the writer had paused before, when much of it is about to go, and
once in a while of someone who writes on without a pause. So each stretch of writing leaves one
version, not each save. Older ones are thinned out; those with a name stay."""

from datetime import UTC, datetime, timedelta

from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Notebook, NotebookVersion
from app.services.notebooks import Node, is_empty, plain_text

# Writing that stood still for this long is a version of its own.
PAUSE = timedelta(minutes=1)
# Someone who never pauses gets one this often.
LONGEST = timedelta(minutes=20)
# Characters that go in one save: more than a slip of the keyboard.
MUCH = 200
# Up to this age, one version is left of each stretch of so long: all of the last day, then one an
# hour, one a day, and after that one a week.
THINNING = (
    (timedelta(days=1), timedelta(0)),
    (timedelta(days=7), timedelta(hours=1)),
    (timedelta(days=60), timedelta(days=1)),
    (timedelta.max, timedelta(days=7)),
)
MAX_VERSIONS = 300


def aware(at: datetime) -> datetime:
    """SQLite gives times back without their zone, which is UTC."""
    return at if at.tzinfo else at.replace(tzinfo=UTC)


async def keep_before_saving(session: AsyncSession, notebook: Notebook, content: Node) -> None:
    """Called with what is about to be saved over the notebook."""
    now = datetime.now(UTC)
    if now - aware(notebook.updated_at) < PAUSE:
        last = await session.scalar(
            select(func.max(NotebookVersion.written_at)).where(
                NotebookVersion.notebook_id == notebook.id
            )
        )
        long_ago = now - aware(last or notebook.created_at) >= LONGEST
        if not long_ago and len(plain_text(notebook.content)) - len(plain_text(content)) < MUCH:
            return
    await keep_version(session, notebook)


async def keep_version(
    session: AsyncSession, notebook: Notebook, name: str = ""
) -> NotebookVersion | None:
    """Keep the notebook as it is now, and thin out the older versions. One that is kept already
    only gets the name. Of an empty notebook there is nothing to keep."""
    kept = await session.scalar(
        select(NotebookVersion).where(
            NotebookVersion.notebook_id == notebook.id,
            NotebookVersion.revision == notebook.revision,
        )
    )
    if kept is not None:
        kept.name = name or kept.name
        return kept
    if is_empty(notebook.content) and not name:
        return None
    version = NotebookVersion(
        notebook_id=notebook.id,
        name=name,
        content=notebook.content,
        words=notebook.words,
        revision=notebook.revision,
        written_at=aware(notebook.updated_at),
    )
    session.add(version)
    await session.flush()
    await _thin_out(session, notebook.id)
    return version


async def _thin_out(session: AsyncSession, notebook_id: str) -> None:
    now = datetime.now(UTC)
    # Not the writing itself, which can be long.
    query = (
        select(NotebookVersion.id, NotebookVersion.written_at)
        .where(NotebookVersion.notebook_id == notebook_id, NotebookVersion.name == "")
        .order_by(NotebookVersion.written_at.desc(), NotebookVersion.revision.desc())
    )
    stretches: set[tuple[timedelta, int]] = set()
    left = 0
    gone: list[str] = []
    for id, written in await session.execute(query):
        at = aware(written)
        apart = next(apart for age, apart in THINNING if now - at < age)
        stretch = (apart, int(at.timestamp() // apart.total_seconds())) if apart else None
        if left >= MAX_VERSIONS or (stretch and stretch in stretches):
            gone.append(id)
            continue
        left += 1
        if stretch:
            stretches.add(stretch)
    if gone:
        await session.execute(delete(NotebookVersion).where(NotebookVersion.id.in_(gone)))
