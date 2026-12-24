import pytest
from fastapi.testclient import TestClient

from app.services.paper_links import Role, find_links, resource_at
from tests.conftest import wait_for_details
from tests.pdf_factory import make_pdf

PAGES = [
    [
        "Sparse attention for long documents.",
        "Our code is available at https://github.com/ada/sparse-attention. We thank all.",
        "We evaluate on the data of https://huggingface.co/datasets/rajpurkar/squad today.",
        "Our implementation is based on the code at github.com/pytorch/fairseq.git here.",
    ],
    [
        "References",
        "[1] B. Author. A tool. https://github.com/bo/tool/tree/main/src, 2020.",
        "[2] Ada. https://github.com/ada/sparse-attention, 2021.",
    ],
]


@pytest.mark.parametrize(
    ("url", "found"),
    [
        ("https://github.com/a/b/blob/main/x.py", "https://github.com/a/b"),
        ("github.com/a/b.git", "https://github.com/a/b"),
        ("https://www.github.com/a/b).", "https://github.com/a/b"),
        ("https://github.com/topics/nlp", None),
        ("https://github.com/a", None),
        ("https://github.com.evil.org/a/b", None),
        ("https://huggingface.co/datasets/squad", "https://huggingface.co/datasets/squad"),
        ("https://huggingface.co/datasets/a/b/viewer", "https://huggingface.co/datasets/a/b"),
        ("https://huggingface.co/google/vit", "https://huggingface.co/google/vit"),
        ("https://huggingface.co/docs/hub", None),
        ("https://zenodo.org/record/123", "https://zenodo.org/records/123"),
        ("https://doi.org/10.5281/zenodo.123", "https://doi.org/10.5281/zenodo.123"),
        ("https://doi.org/10.1000/x", None),
        ("https://www.kaggle.com/datasets/a/b", "https://www.kaggle.com/datasets/a/b"),
        ("http://[", None),
    ],
)
def test_resource_at(url: str, found: str | None) -> None:
    resource = resource_at(url)
    assert (resource.url if resource else None) == found


def test_finds_links_with_what_the_paper_says_of_them() -> None:
    links = find_links(make_pdf(PAGES))
    assert [(link.resource.name, link.role, link.page_number) for link in links] == [
        ("ada/sparse-attention", Role.OWN, 1),
        ("rajpurkar/squad", Role.MENTIONED, 1),
        ("pytorch/fairseq", Role.MENTIONED, 1),
        ("bo/tool", Role.CITED, 2),
    ]
    assert links[0].quote == "Our code is available at https://github.com/ada/sparse-attention."


def test_an_address_over_two_lines() -> None:
    links = find_links(
        make_pdf([["The code is available at https://github.com/", "ada/sparse-", "attention."]])
    )
    assert [link.resource.name for link in links] == ["ada/sparse-attention"]


def test_add_and_remove(client: TestClient) -> None:
    upload = {"file": ("a.pdf", make_pdf(PAGES), "application/pdf")}
    paper = client.post("/api/v1/papers/upload", files=upload).json()["id"]
    wait_for_details(client, paper)
    path = f"/api/v1/papers/{paper}/resources"
    assert [r["role"] for r in client.get(path).json()] == [
        "own",
        "mentioned",
        "mentioned",
        "cited",
    ]

    removed = client.delete(path, params={"url": "https://github.com/ada/sparse-attention"}).json()
    assert "ada/sparse-attention" not in [r["name"] for r in removed]
    back = client.post(path, json={"url": "github.com/Ada/sparse-attention/issues"}).json()
    assert (back[0]["name"], back[0]["role"]) == ("ada/sparse-attention", "own")

    added = client.post(path, json={"url": "https://lab.org/data/"}).json()
    assert (added[0]["name"], added[0]["kind"], added[0]["role"]) == (
        "lab.org/data",
        "other",
        "added",
    )
    assert len(client.delete(path, params={"url": "https://lab.org/data/"}).json()) == 4
    assert client.post(path, json={"url": "javascript:alert(1)"}).status_code == 422
    assert client.get("/api/v1/papers/none/resources").status_code == 404


def test_added_links_survive_a_merge(client: TestClient) -> None:
    ids = []
    for _ in range(2):
        files = {"file": ("a.pdf", make_pdf(PAGES), "application/pdf")}
        response = client.post(
            "/api/v1/papers/upload", files=files, data={"allow_duplicate": "true"}
        )
        ids.append(wait_for_details(client, response.json()["id"]))
    client.post(f"/api/v1/papers/{ids[1]}/resources", json={"url": "https://lab.org/data"})
    merged = client.post(
        "/api/v1/duplicates/merge", json={"keep_id": ids[0], "merge_ids": [ids[1]]}
    )
    assert merged.status_code < 300, merged.text
    assert client.get(f"/api/v1/papers/{ids[0]}/resources").json()[0]["name"] == "lab.org/data"
