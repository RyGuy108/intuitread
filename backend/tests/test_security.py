"""What other websites, strangers' files and mail can't do."""

import asyncio
import time

import pytest
from fastapi.testclient import TestClient

from app.services import pdf_text
from app.services.accounts import AccountError, Accounts, TooManyTriesError, tidy_email
from app.services.pdf_text import InvalidPdfError, extract_pdf, read_pdf
from tests.conftest import PAPER_PAGES
from tests.pdf_factory import make_pdf


def test_another_website_cannot_add_a_paper(client: TestClient) -> None:
    file = {"file": ("a.pdf", make_pdf(PAPER_PAGES), "application/pdf")}
    evil = {"Origin": "https://evil.example"}
    assert client.post("/api/v1/papers/upload", files=file, headers=evil).status_code == 403
    assert client.get("/api/v1/papers").json() == []
    own = {"Origin": "http://localhost:3000"}
    assert client.post("/api/v1/papers/upload", files=file, headers=own).status_code == 201


def test_a_website_that_points_its_name_here_sees_nothing(client: TestClient) -> None:
    for host in ("evil.example", "evil.example:8000", "127.0.0.1.evil.example"):
        assert client.get("/api/v1/papers", headers={"Host": host}).status_code == 403
        assert client.get("/api/v1/account", headers={"Host": host}).status_code == 403
    for host in ("localhost:8000", "127.0.0.1:21737", "[::1]:8000", "192.168.1.20:8000"):
        assert client.get("/api/v1/papers", headers={"Host": host}).status_code == 200


def test_a_pdf_that_takes_too_long_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(pdf_text, "MAX_SECONDS", 0.2)
    data = make_pdf([["x2 " * 30] * 50] * 100)
    started = time.monotonic()
    with pytest.raises(InvalidPdfError, match="too long"):
        extract_pdf(data)
    assert time.monotonic() - started < 2


def test_the_server_goes_on_while_a_pdf_is_read() -> None:
    async def run() -> int:
        reading = asyncio.create_task(read_pdf(make_pdf([["x2 " * 30] * 50] * 30)))
        turns = 0
        while not reading.done():
            await asyncio.sleep(0.005)
            turns += 1
        await reading
        return turns

    assert asyncio.run(run()) > 5


def test_an_address_cannot_name_a_second_one() -> None:
    assert tidy_email(" Ada@Example.org ") == "ada@example.org"
    for email in ("a,b@example.org", "<a@example.org>", "a;b@example.org", '"a"@example.org'):
        with pytest.raises(AccountError):
            tidy_email(email)


def test_invitations_are_counted(client: TestClient) -> None:
    accounts: Accounts = client.app.state.accounts  # type: ignore[attr-defined]
    for _ in range(10):
        accounts.count_invite("me", "one@example.org")
    with pytest.raises(TooManyTriesError):
        accounts.count_invite("me", "one@example.org")
