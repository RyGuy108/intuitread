"""The API keys of a team (app.services.team_keys). Only its owners see and change them, and nobody
gets a key back."""

from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Request, Response, status
from pydantic import BaseModel, StringConstraints
from sqlalchemy.ext.asyncio import AsyncSession

from app.ai.base import AIProviderError
from app.ai.hosted_models import HostedModels
from app.api.deps import SessionDep
from app.api.routes.teams import member_of, missing
from app.core.viewer import viewer_id
from app.db.models import TeamKey, User
from app.services.ai_costs import spent_by_key
from app.services.plans import has_team_plan
from app.services.team_keys import MAX_TEAM_KEYS, TeamKeys, keys_of, paid_with

router = APIRouter(tags=["teams"])


class TeamKeyOut(BaseModel):
    id: str
    name: str
    added_by: str
    # In dollars, going by what the calls here cost.
    spent_this_month: float
    # Why it could not pay when it was last tried.
    problem: str | None


class TeamKeysOut(BaseModel):
    # Whether keys can be added: "yes", "plan" when the team isn't on the Team plan, or "off" where
    # this copy of IntuitRead has none.
    available: Literal["yes", "plan", "off"]
    # The company whose keys these are: "anthropic" or "openai".
    provider: str | None
    keys: list[TeamKeyOut]


class TeamKeyIn(BaseModel):
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=60)]
    api_key: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=8, max_length=1_000)
    ]


def _service(request: Request) -> TeamKeys | None:
    service: TeamKeys | None = request.app.state.team_keys
    return service


async def _out(session: AsyncSession, service: TeamKeys, team_id: str) -> TeamKeysOut:
    found = await keys_of(session, team_id, service.provider)
    spent = await spent_by_key(session) if found else {}
    out = []
    for key in found:
        adder = await session.get_one(User, key.added_by)
        out.append(
            TeamKeyOut(
                id=key.id,
                name=key.name,
                added_by=adder.name,
                spent_this_month=spent.get(paid_with(key.id), 0.0),
                problem=service.troubles.of(paid_with(key.id)),
            )
        )
    available = await has_team_plan(session, team_id)
    return TeamKeysOut(
        available="yes" if available else "plan", provider=service.provider, keys=out
    )


@router.get("/teams/{team_id}/keys", response_model=TeamKeysOut)
async def list_team_keys(team_id: str, request: Request, session: SessionDep) -> TeamKeysOut:
    await member_of(session, team_id, owner=True)
    service = _service(request)
    if service is None:
        return TeamKeysOut(available="off", provider=None, keys=[])
    return await _out(session, service, team_id)


@router.post(
    "/teams/{team_id}/keys", response_model=TeamKeysOut, status_code=status.HTTP_201_CREATED
)
async def add_team_key(
    team_id: str, payload: TeamKeyIn, request: Request, session: SessionDep
) -> TeamKeysOut:
    """Save a key after checking it with its maker, which is free."""
    await member_of(session, team_id, owner=True)
    service = _service(request)
    if service is None:
        raise HTTPException(
            status.HTTP_409_CONFLICT, "This copy of IntuitRead can't keep keys for teams."
        )
    if not await has_team_plan(session, team_id):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "API keys need the Team plan.")
    if not (payload.api_key.isascii() and payload.api_key.isprintable()):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, "The key has characters a key can't have."
        )
    saved = await keys_of(session, team_id, service.provider)
    if len(saved) >= MAX_TEAM_KEYS:
        raise HTTPException(
            status.HTTP_409_CONFLICT, f"A team can have up to {MAX_TEAM_KEYS} API keys."
        )
    for key in saved:
        if key.name.casefold() == payload.name.casefold():
            raise HTTPException(status.HTTP_409_CONFLICT, "Another key has this name.")
        if service.lock.open(key.locked) == payload.api_key:
            raise HTTPException(
                status.HTTP_409_CONFLICT, f"This key is already saved, as {key.name}."
            )
    hosted: HostedModels = request.app.state.hosted
    try:
        await hosted.check(service.provider, payload.api_key, hosted.tuning(service.provider))
    except AIProviderError as error:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(error)) from error
    session.add(
        TeamKey(
            team_id=team_id,
            provider=service.provider,
            name=payload.name,
            locked=service.lock.lock(payload.api_key),
            added_by=viewer_id(),
        )
    )
    await session.commit()
    return await _out(session, service, team_id)


@router.delete("/teams/{team_id}/keys/{key_id}", status_code=status.HTTP_204_NO_CONTENT)
async def remove_team_key(
    team_id: str, key_id: str, request: Request, session: SessionDep
) -> Response:
    await member_of(session, team_id, owner=True)
    key = await session.get(TeamKey, key_id)
    if key is None or key.team_id != team_id:
        raise missing("key")
    await session.delete(key)
    await session.commit()
    if (service := _service(request)) is not None:
        service.forget(key_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
