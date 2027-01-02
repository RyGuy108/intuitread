"""Giving people credits, for those who run a hosted copy (Settings.admin_emails)."""

from collections import defaultdict
from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.api.deps import SessionDep
from app.api.security import PersonDep
from app.db.models import CreditGrant, User
from app.services.credit_grants import give_credits, is_admin
from app.services.mailboxes import plain_email
from app.services.plans import PLANS

router = APIRouter(prefix="/admin", tags=["admin"])

MOST_ACCOUNTS = 20
GRANTS_EACH = 3


async def require_admin(request: Request, user: PersonDep) -> User:
    """To anyone else there is nothing here."""
    if not is_admin(request.app.state.settings, user):
        raise HTTPException(status.HTTP_404_NOT_FOUND)
    return user


AdminDep = Annotated[User, Depends(require_admin)]


class GrantOut(BaseModel):
    credits: float
    # The name or address of who gave them, if it was done in the app.
    by: str | None
    starter: str | None
    created_at: datetime


class AccountRow(BaseModel):
    id: str
    name: str
    email: str | None
    plan: str
    extra: float
    created_at: datetime
    # The last few, newest first.
    grants: list[GrantOut]


class CreditsIn(BaseModel):
    # Below zero takes some back.
    credits: Annotated[int, Field(ge=-100_000, le=100_000)]


async def _rows(session: AsyncSession, people: list[User]) -> list[AccountRow]:
    giver = aliased(User)
    place = func.row_number().over(
        partition_by=CreditGrant.user_id, order_by=CreditGrant.created_at.desc()
    )
    numbered = (
        select(CreditGrant.id, place.label("place"))
        .where(CreditGrant.user_id.in_([each.id for each in people]))
        .subquery()
    )
    grants: defaultdict[str, list[GrantOut]] = defaultdict(list)
    for grant, name, email in await session.execute(
        select(CreditGrant, giver.name, giver.email)
        .join(numbered, numbered.c.id == CreditGrant.id)
        .outerjoin(giver, giver.id == CreditGrant.given_by)
        .where(numbered.c.place <= GRANTS_EACH)
        .order_by(CreditGrant.created_at.desc())
    ):
        grants[grant.user_id].append(
            GrantOut(
                credits=grant.credits,
                by=name or email,
                starter=grant.starter,
                created_at=grant.created_at,
            )
        )
    return [
        AccountRow(
            id=each.id,
            name=each.name,
            email=each.email,
            plan=PLANS[each.plan].label,
            extra=round(each.extra_credits, 2),
            created_at=each.created_at,
            grants=grants[each.id],
        )
        for each in people
    ]


@router.get("/accounts", response_model=list[AccountRow])
async def find_accounts(
    session: SessionDep, admin: AdminDep, q: Annotated[str, Query(max_length=300)] = ""
) -> list[AccountRow]:
    """Accounts whose address or name has this in it, or the newest ones."""
    found = select(User).where(User.email.is_not(None))
    if asked := plain_email(q):
        found = found.where(
            or_(
                User.email.contains(asked, autoescape=True),
                func.lower(User.name).contains(asked, autoescape=True),
            )
        )
    people = await session.scalars(found.order_by(User.created_at.desc()).limit(MOST_ACCOUNTS))
    return await _rows(session, list(people))


@router.post("/accounts/{user_id}/credits", response_model=AccountRow)
async def add_credits(
    user_id: str, payload: CreditsIn, session: SessionDep, admin: AdminDep
) -> AccountRow:
    """Give someone extra credits, or take some back."""
    user = await give_credits(session, user_id, payload.credits, given_by=admin.id)
    if user is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "This account is no longer there.")
    return (await _rows(session, [user]))[0]
