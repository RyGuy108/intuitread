from dataclasses import dataclass

from app.domain.paper import PaperMetadata
from app.providers.arxiv import ArxivProvider
from app.providers.base import ProviderConfigurationError
from app.providers.openalex import OpenAlexProvider
from app.services.link_parser import LinkKind, parse_link
from app.services.pdf_fetcher import PdfDownloadError, PdfFetcher


@dataclass(frozen=True)
class ImportedPdf:
    data: bytes
    metadata: PaperMetadata | None
    source_url: str
    filename: str


class LinkImporter:
    """Turns a pasted arXiv link, DOI or PDF URL into PDF bytes plus whatever metadata exists."""

    def __init__(
        self,
        *,
        arxiv: ArxivProvider,
        openalex: OpenAlexProvider | None,
        fetcher: PdfFetcher,
        arxiv_pdf_base_url: str,
    ) -> None:
        self._arxiv = arxiv
        self._openalex = openalex
        self._fetcher = fetcher
        self._arxiv_pdf_base_url = arxiv_pdf_base_url.rstrip("/")

    async def fetch(self, link: str) -> ImportedPdf:
        parsed = parse_link(link)
        if parsed.kind is LinkKind.ARXIV:
            metadata = await self._arxiv.lookup(parsed.value)
            pdf_url = f"{self._arxiv_pdf_base_url}/pdf/{parsed.value}"
            data = await self._fetcher.fetch(pdf_url)
            return ImportedPdf(
                data, metadata, metadata.landing_page_url or pdf_url, f"{parsed.value}.pdf"
            )
        if parsed.kind is LinkKind.DOI:
            if self._openalex is None:
                raise ProviderConfigurationError(
                    "DOI import needs OPENALEX_API_KEY; create a free key at "
                    "openalex.org/settings/api, or upload the PDF instead"
                )
            metadata = await self._openalex.lookup_doi(parsed.value)
            if metadata.arxiv_id:
                pdf_url = f"{self._arxiv_pdf_base_url}/pdf/{metadata.arxiv_id}"
            elif metadata.pdf_url:
                pdf_url = metadata.pdf_url
            else:
                raise PdfDownloadError(
                    "found the paper, but it has no open-access PDF; download it from the "
                    "publisher and upload the file"
                )
            data = await self._fetcher.fetch(pdf_url)
            return ImportedPdf(data, metadata, f"https://doi.org/{parsed.value}", "paper.pdf")
        data = await self._fetcher.fetch(parsed.value)
        name = parsed.value.rstrip("/").rsplit("/", 1)[-1] or "paper.pdf"
        return ImportedPdf(data, None, parsed.value, name)
