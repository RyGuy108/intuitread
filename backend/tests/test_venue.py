from app.api.schemas import PaperSummaryOut
from app.domain.letters import plain_letters, with_accents
from app.domain.paper import PaperMetadata
from app.domain.venue import ACL, EMNLP, NAACL, NEURIPS, proceedings_volume, tidy_venue
from app.services.paper_check import normalize_title


def test_catalogue_names_become_the_name_people_cite() -> None:
    linguistics = "Association for Computational Linguistics"
    for raw, cited in {
        f"Proceedings of the conference - {linguistics}. Meeting": ACL,
        f"Proceedings of the conference. {linguistics}. North American Chapter. Meeting": NAACL,
        "Proceedings of the Conference on Empirical Methods in Natural Language Processing. "
        "Conference on Empirical Methods in Natural Language Processing": EMNLP,
        "neural information processing systems": NEURIPS,
        "Neural Information Processing Systems (NeurIPS) 2020": NEURIPS,
        "Science (Print)": "Science",
        "international conference on machine learning": "International Conference on Machine "
        "Learning",
        # Already right, or another venue: left alone.
        f"Findings of the {linguistics}": f"Findings of the {linguistics}",
        "Nature": "Nature",
        "eLife": "eLife",
    }.items():
        assert tidy_venue(raw) == cited
        assert PaperMetadata(title="T", venue=raw).venue == cited


def test_neurips_volumes_are_numbered_by_year() -> None:
    assert proceedings_volume(NEURIPS, 2017) == "30"
    assert proceedings_volume("Neural Information Processing Systems", 2020) == "33"
    assert proceedings_volume("Nature", 2017) is None
    assert proceedings_volume(NEURIPS, None) is None


def test_accents_come_from_a_record_that_has_them() -> None:
    ours = ("Lukasz Kaiser", "Niki Parmar", "Ada Lovelace")
    theirs = ("Łukasz Kaiser", "Niki Jitendra Parmar", "Ada Lovelace")
    assert with_accents(ours, theirs) == ("Łukasz Kaiser", "Niki Parmar", "Ada Lovelace")
    assert plain_letters("Søren Łódź Müller") == "Soren Lodz Muller"
    assert normalize_title("Łukasz Kaiser") == "lukasz kaiser"


def test_a_saved_conference_paper_gets_its_volume() -> None:
    fields = dict.fromkeys(PaperSummaryOut.model_fields) | {
        "id": "a",
        "title": "Attention Is All You Need",
        "authors": [],
        "page_count": 15,
        "reading_status": "read",
        "saved_note": "",
        "summary_start": "",
        "created_at": "2026-01-01T00:00:00Z",
        "updated_at": "2026-01-01T00:00:00Z",
        "venue": NEURIPS,
        "year": 2017,
    }
    assert PaperSummaryOut.model_validate(fields).volume == "30"
    assert PaperSummaryOut.model_validate(fields | {"details_source": "manual"}).volume is None
