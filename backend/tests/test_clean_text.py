import json

from fastapi.testclient import TestClient

from app.core.clean_text import clean_json


def test_clean_json_drops_only_what_cannot_be_kept() -> None:
    def cleaned(text: str) -> str:
        return json.loads(clean_json(json.dumps({"t": text}).encode()))["t"]

    assert cleaned("a\x00b") == "ab"
    assert cleaned("cut \ud83d") == "cut "
    assert cleaned("\udca5 cut") == " cut"
    assert cleaned("whole 💥 emoji 𝛼") == "whole 💥 emoji 𝛼"
    assert cleaned("two 💥\ud83d") == "two 💥"
    spelled_out = "the code \\u0000 and \\ud83d"
    assert cleaned(spelled_out) == spelled_out


def test_requests_with_characters_no_database_keeps(client: TestClient) -> None:
    body = json.dumps({"name": "Pasted\x00 from a PDF \ud83d"})
    headers = {"content-type": "application/json"}
    made = client.post("/api/v1/folders", content=body, headers=headers)
    assert made.status_code == 201
    assert made.json()["name"] == "Pasted from a PDF"
    assert client.get("/api/v1/papers/a%00b").status_code == 404
    assert client.get("/api/v1/papers?q=a%00b").status_code == 200


def test_a_password_of_only_spaces_is_refused(client: TestClient) -> None:
    person = {"name": "Ada", "email": "ada@uni.edu", "password": " " * 12}
    refused = client.post("/api/v1/account/sign-up", json=person)
    assert refused.status_code == 422
    assert "at least 10 characters" in refused.json()["detail"]
