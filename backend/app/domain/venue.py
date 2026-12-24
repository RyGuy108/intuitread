"""Venue names as a reference list prints them.

Library catalogues file some conferences under names nobody cites ("Proceedings of the conference -
Association for Computational Linguistics. Meeting"), and the search services pass those on.
"""

import re

NEURIPS = "Advances in Neural Information Processing Systems"
ACL = "Annual Meeting of the Association for Computational Linguistics"
NAACL = "Conference of the North American Chapter of the Association for Computational Linguistics"
EACL = "Conference of the European Chapter of the Association for Computational Linguistics"
EMNLP = "Conference on Empirical Methods in Natural Language Processing"

# Whole names only: "Findings of the Association for Computational Linguistics" is another venue.
_CATALOGUED = (
    (
        re.compile(
            r"(?:advances in )?neural information processing systems"
            r"(?:\W+(?:neurips|nips)\b\W?)?(?:\W+\d{4})?"
        ),
        NEURIPS,
    ),
    (
        re.compile(
            r"proceedings of the conference\W+(?:conference\W+)?association for computational "
            r"linguistics\W+north american chapter(?:\W+meeting)?"
        ),
        NAACL,
    ),
    (
        re.compile(
            r"proceedings of the conference\W+association for computational linguistics\W+"
            r"european chapter(?:\W+(?:meeting|conference))?"
        ),
        EACL,
    ),
    (
        re.compile(
            r"proceedings of the conference\W+association for computational linguistics"
            r"(?:\W+(?:annual )?meeting)?"
        ),
        ACL,
    ),
    (
        re.compile(
            r"proceedings of the conference on empirical methods in natural language processing\W+"
            r"conference on empirical methods in natural language processing"
        ),
        EMNLP,
    ),
)
_MEDIUM = re.compile(r"\s*\((?:print|online|internet|cd-rom)\)$", re.IGNORECASE)
_SMALL = {"a", "an", "and", "at", "for", "in", "of", "on", "the", "to"}


def tidy_venue(name: str) -> str:
    """The name to cite for a venue; one that is fine already comes back as it is."""
    name = _MEDIUM.sub("", " ".join(name.split()))
    plain = name.casefold().rstrip(" .")
    for pattern, cited in _CATALOGUED:
        if pattern.fullmatch(plain):
            return cited
    # OpenAlex keeps a few venues in lower case.
    if name.islower() and " " in name:
        words = name.split()
        name = " ".join(w if i and w in _SMALL else w.capitalize() for i, w in enumerate(words))
    return name


def proceedings_volume(venue: str | None, year: int | None) -> str | None:
    """The volume of a NeurIPS proceedings, which is numbered by year: 30 for 2017."""
    if year is None or year < 1988 or tidy_venue(venue or "") != NEURIPS:
        return None
    return str(year - 1987)
