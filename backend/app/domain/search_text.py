"""How a page's text and a typed search are brought to the same form, so that they can be compared.

A page is kept beside its text as a line of plain words: " we use self attention ... ". Finding the
start of a word is then a plain LIKE, which the database does without sending the pages over. The
passages to show are cut from the page's own text, which ``fold`` compares letter by letter.
"""

import re
import unicodedata
from dataclasses import dataclass
from functools import lru_cache

# A letter or digit; unlike \w, not an underscore.
_LETTER = r"[^\W_]"
_WORD = re.compile(rf"{_LETTER}+")
_COMPOUND = re.compile(rf"(?<!{_LETTER}){_LETTER}++(?:-\s?{_LETTER}+)+")
_LIGATURES = {
    "\ufb00": "ff",
    "\ufb01": "fi",
    "\ufb02": "fl",
    "\ufb03": "ffi",
    "\ufb04": "ffl",
    "\ufb05": "st",
    "\ufb06": "st",
}
_LIGATURE = re.compile("[\ufb00-\ufb06]")
_NOT_ASCII = re.compile(r"[^\x00-\x7f]")
# Chinese and Japanese are written without spaces, so a word there starts anywhere.
_UNSPACED = re.compile(r"([\u3040-\u30ff\u3400-\u9fff])")
# A word up to this long is matched whole: "GAN" should not find "gang".
WHOLE_WORD = 3
MAX_TERMS = 8
# Dropped from a search, so that "what is layer normalization" finds "layer normalization".
_COMMON = frozenset(
    re.findall(
        r"\w+",
        "a an and are as at be by can do does for from how in is it its of on or that the their "
        "these this to was we were what when where which who why with",
    )
)


def shown_text(text: str) -> str:
    """The page's text as it is shown: accents joined to their letters, ligatures spelled out."""
    text = _LIGATURE.sub(lambda match: _LIGATURES[match.group()], text)
    return unicodedata.normalize("NFC", text)


def fold(shown: str) -> str:
    """Lower case without accents, the same length, so places in it are places in the original."""
    return _NOT_ASCII.sub(lambda match: _plain(match.group()), shown).lower()


@lru_cache(maxsize=4096)
def _plain(char: str) -> str:
    """The plain form of a character, always one character long."""
    if char in "\u00ad\u2010\u2011\u2012\u2013\u2212":
        return "-"
    letters = [c for c in unicodedata.normalize("NFKD", char) if not unicodedata.combining(c)]
    return (letters[0] if letters else char).lower()[0]


def search_text(text: str) -> str:
    """The words of a page with one space around each, then its hyphenated words written as one:
    "pre-training" is found by "training", "pre-training" and "pretraining"."""
    folded = _UNSPACED.sub(r" \1", fold(shown_text(text)))
    joined = [re.sub(r"[-\s]", "", c) for c in _COMPOUND.findall(folded)]
    words = [*_WORD.findall(folded), *dict.fromkeys(joined)]
    return f" {' '.join(words)} " if words else ""


@dataclass(frozen=True)
class Term:
    """One thing searched for: a word, a hyphenated word or a phrase. It matches by the start of
    its last word, so "transformers" finds "transformer" and a word can be found half typed."""

    words: tuple[str, ...]
    # Typed with a hyphen, so it may also be written as one word.
    hyphenated: bool = False
    # Typed in capitals, so "GAN" means the networks before it means Zhe Gan.
    capitals: bool = False

    def patterns(self) -> list[str]:
        """What to look for in ``search_text`` with LIKE. Any of them will do."""
        spellings = [self.words, ("".join(self.words),)] if self.hyphenated else [self.words]
        found: list[str] = []
        for *before, last in spellings:
            for form in _forms(last):
                start = "".join(f" {word}" for word in (*before, form))
                found += [f"%{start} %", f"%{start}s %"] if _whole(form) else [f"%{start}%"]
        return found

    @property
    def regex(self) -> str:
        """The same in the page's folded text, where a word may be split over two lines."""

        def spelled(word: str) -> str:
            return r"(?:-\s?)?".join(word)

        *before, last = self.words
        unspaced = any(map(_UNSPACED.match, self.words))
        gap = r"[\s\-]*" if self.hyphenated else r"[\W_]*" if unspaced else r"[\W_]+"
        ends = "|".join(
            spelled(form)
            + (rf"s?(?!{_LETTER})" if _whole(form) else "" if unspaced else f"{_LETTER}*")
            for form in _forms(last)
        )
        start = "" if _UNSPACED.match(self.words[0]) else f"(?<!{_LETTER})"
        return start + gap.join([*map(spelled, before), f"(?:{ends})"])


def _forms(word: str) -> tuple[str, ...]:
    """The starts to look for, so that a word finds its plural and a plural its word."""
    if word.endswith("ies") and len(word) > 4:
        return word, f"{word[:-3]}y"
    if word.endswith("y") and len(word) > 3 and word[-2] not in "aeiou":
        return word, f"{word[:-1]}ies"
    if len(word) > 3 and word.endswith("s") and not word.endswith(("ss", "us", "is", "as")):
        return (word[:-1],)
    return (word,)


def _whole(word: str) -> bool:
    return len(word) <= WHOLE_WORD and not _UNSPACED.match(word)


@dataclass(frozen=True)
class ParsedSearch:
    terms: tuple[Term, ...]

    @property
    def phrase(self) -> Term | None:
        """The whole search as one phrase, when it has more than one part."""
        if len(self.terms) < 2:
            return None
        return Term(tuple(word for term in self.terms for word in term.words))


def parse_search(query: str) -> ParsedSearch:
    """Words are all required, in any order. Words in quotes are required as a phrase."""
    terms: list[Term] = []
    common: list[Term] = []
    # A quote not closed yet is one still being typed.
    for quoted, bare in re.findall(r'"([^"]*)"?|([^\s"]+)', re.sub("[“”„«»]", '"', query)):
        folded = _UNSPACED.sub(r" \1", fold(shown_text(quoted or bare)))
        words = _WORD.findall(folded)
        if not words:
            continue
        hyphenated = not quoted and "-" in bare.strip("-") and len(words) > 1
        typed = quoted or bare
        term = Term(tuple(words), hyphenated, len(typed) > 1 and typed.isupper())
        target = common if not quoted and len(words) == 1 and words[0] in _COMMON else terms
        if term not in target:
            target.append(term)
    return ParsedSearch(tuple((terms or common)[:MAX_TERMS]))
