import asyncio

import httpx
import pytest
from fastapi.testclient import TestClient

from app.services.pdf_fetcher import MAX_PAGE_BYTES, PdfDownloadError, PdfFetcher
from app.services.web_page import (
    InvalidWebAddressError,
    WebPageReader,
    read_page,
    same_page_key,
    web_address,
)

PAGE = """<!doctype html><html><head>
<title>Attention? Attention! | Lil'Log</title>
<meta property="og:title" content="Attention? Attention!">
<meta property="og:site_name" content="Lil'Log">
<meta name="description" content="How attention
  came about.">
</head><body>
<script>var a = '<a href="https://arxiv.org/abs/1111.11111">no</a>';</script>
<p>It began with <a href="https://arxiv.org/abs/1409.0473v7">Bahdanau et al., 2015</a>, and
<a href="/about">more</a>.</p>
<h2>References</h2>
<ol>
<li>[1] Vaswani et al. "Attention Is All You Need." NeurIPS 2017.
  [<a href="https://arxiv.org/pdf/1706.03762.pdf">pdf</a>]
  [<a href="https://doi.org/10.5555/3295222.3295349">doi</a>]</li>
<li><a href="https://doi.org/10.1000/Survey">A survey of attention</a>
  (<a href="files/survey.pdf">PDF</a>)</li>
<li><a href="https://arxiv.org/abs/1409.0473">Bahdanau et al., Neural Machine Translation</a></li>
<li><a href="https://doi.org/10.48550/arXiv.1409.0473">DOI</a></li>
</ol>
</body></html>"""


def test_reads_title_and_papers() -> None:
    page = read_page("https://x.org/post", "https://x.org/post", PAGE.encode())
    assert page.title == "Attention? Attention!"
    assert page.site == "Lil'Log"
    assert page.description == "How attention came about."
    assert [(p.label, p.link) for p in page.papers] == [
        ("Bahdanau et al., Neural Machine Translation", "https://arxiv.org/abs/1409.0473"),
        (
            'Vaswani et al. "Attention Is All You Need." NeurIPS 2017.',
            "https://arxiv.org/abs/1706.03762",
        ),
        ("A survey of attention", "https://doi.org/10.1000/survey"),
    ]
    assert page.papers[1].arxiv_id == "1706.03762"
    assert page.papers[2].doi == "10.1000/survey"


def test_several_vague_links_in_a_sentence_are_named_by_their_address() -> None:
    html = b"""<p>Two groups <a href="https://arxiv.org/abs/1706.03762">[1]</a>
      <a href="notes/deep%20sets.pdf">[2]</a> found this.</p>"""
    page = read_page("https://x.org/a/", "https://x.org/a/", html)
    assert [(p.label, p.link) for p in page.papers] == [
        ("arXiv:1706.03762", "https://arxiv.org/abs/1706.03762"),
        ("deep sets.pdf", "https://x.org/a/notes/deep%20sets.pdf"),
    ]


def test_page_of_one_paper_and_a_pdf_itself() -> None:
    html = b"""<title>Deep Sets | Proceedings</title>
      <meta name="citation_title" content="Deep Sets">
      <meta name="citation_pdf_url" content="/deep-sets.pdf"><a href="/deep-sets.pdf">PDF</a>"""
    page = read_page("https://p.org/1", "https://p.org/1", html)
    assert [(p.label, p.link) for p in page.papers] == [
        ("Deep Sets", "https://p.org/deep-sets.pdf")
    ]
    pdf = read_page("https://p.org/x.pdf", "https://p.org/x.pdf", b"%PDF-1.4")
    assert (pdf.title, pdf.papers[0].link) == ("x.pdf", "https://p.org/x.pdf")


def test_old_encodings_and_broken_markup() -> None:
    latin = '<meta charset="iso-8859-1"><title>Schrödinger</title><li><a href="http://[">'
    page = read_page("https://x.org", "https://x.org", latin.encode("latin-1"))
    assert page.title == "Schrödinger"
    assert page.papers == []
    cut = "<title>Größe</title>é".encode()[:-1]
    assert read_page("https://x.org", "https://x.org", cut).title == "Größe"


def test_web_address() -> None:
    assert web_address(" distill.pub/2016/x ") == "https://distill.pub/2016/x"
    assert web_address("localhost:3000/a") == "https://localhost:3000/a"
    for bad in [
        "javascript:alert(1)",
        "file:///etc/passwd",
        "attention",
        "two words.com",
        "http://[",
    ]:
        with pytest.raises(InvalidWebAddressError):
            web_address(bad)
    assert same_page_key("http://www.x.org/a/?utm_source=t") == same_page_key("https://x.org/a")
    assert same_page_key("https://x.org/a?id=1") != same_page_key("https://x.org/a?id=2")


def test_long_pages_are_cut_and_private_ones_refused() -> None:
    body = b"<title>Long</title>" + b" " * MAX_PAGE_BYTES
    transport = httpx.MockTransport(lambda _: httpx.Response(200, content=body))

    async def run(allow_private: bool) -> bytes:
        fetcher = PdfFetcher(
            httpx.AsyncClient(transport=transport), max_bytes=10, allow_private_hosts=allow_private
        )
        return (await fetcher.page("http://127.0.0.1/a"))[1]

    assert asyncio.run(run(True)) == body[:MAX_PAGE_BYTES]
    with pytest.raises(PdfDownloadError, match="private"):
        asyncio.run(run(False))


@pytest.fixture
def web(client: TestClient) -> TestClient:
    async def download(url: str) -> tuple[str, bytes]:
        if "down" in url:
            raise PdfDownloadError("download failed with HTTP 403")
        return url, PAGE.encode()

    client.app.state.web_pages = WebPageReader(download)  # type: ignore[attr-defined]
    return client


def _folder(client: TestClient, name: str, parent: str | None = None) -> str:
    made = client.post("/api/v1/folders", json={"name": name, "parent_id": parent})
    return str(made.json()["id"])


def test_save_read_edit_move_delete(web: TestClient) -> None:
    folder = _folder(web, "Attention")
    saved = web.post(
        "/api/v1/web-links", json={"url": "x.org/post", "folder_id": folder, "note": "Good intro"}
    )
    assert saved.status_code == 201
    link = saved.json()
    assert (link["url"], link["title"], link["status"]) == ("https://x.org/post", None, "pending")

    path = f"/api/v1/web-links/{link['id']}"
    read = web.post(f"{path}/read").json()
    assert (read["title"], read["status"], read["note"]) == (
        "Attention? Attention!",
        "read",
        "Good intro",
    )
    assert len(read["papers"]) == 3

    web.patch(path, json={"title": "Weng on attention", "note": ""})
    assert web.post(f"{path}/read").json()["title"] == "Weng on attention"

    again = web.post("/api/v1/web-links", json={"url": "http://x.org/post/", "folder_id": folder})
    assert (again.status_code, again.json()["already_saved"]) == (200, True)
    assert web.post("/api/v1/web-links", json={"url": "x.org/post"}).status_code == 201

    assert web.patch(path, json={"move_to_root": True}).json()["folder_id"] is None
    assert web.patch(path, json={"folder_id": "nope"}).status_code == 404
    assert web.delete(path).status_code == 204
    assert web.post(f"{path}/read").status_code == 404
    assert len(web.get("/api/v1/web-links").json()) == 1


def test_a_page_that_cannot_be_read_is_kept(web: TestClient) -> None:
    link = web.post("/api/v1/web-links", json={"url": "https://down.org"}).json()
    read = web.post(f"/api/v1/web-links/{link['id']}/read")
    assert (read.status_code, read.json()["status"], read.json()["title"]) == (200, "failed", None)
    bad = web.post("/api/v1/web-links", json={"url": "javascript:alert(1)"})
    assert bad.status_code == 422


def test_websites_outlive_their_folder(web: TestClient) -> None:
    parent = _folder(web, "Thesis")
    child = _folder(web, "Attention", parent)
    web.post("/api/v1/web-links", json={"url": "https://x.org", "folder_id": child})
    web.delete(f"/api/v1/folders/{child}")
    assert web.get("/api/v1/web-links").json()[0]["folder_id"] == parent
    web.delete(f"/api/v1/folders/{parent}")
    assert web.get("/api/v1/web-links").json()[0]["folder_id"] is None
