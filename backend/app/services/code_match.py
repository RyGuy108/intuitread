"""Finds the code that goes with a section or a passage of a paper.

Papers and code name the same things in different ways: "scaled dot-product attention" is
``scaled_dot_product_attention`` or ``ScaledDotProductAttention``. Names are taken apart into their
words, and each function or class is ranked by how many of the passage's rarer words are in its
name, its file's name, its comments and its body, those in the name counting most. No AI is
involved: the reader is shown which words matched and judges for themselves.
"""

import math
import re
from collections import Counter, defaultdict
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field
from functools import cached_property, lru_cache
from pathlib import PurePosixPath

from app.domain.search_text import search_text
from app.services.code_repo import Codebase, Definition, is_aside
from app.services.passages import query_words as passage_stems
from app.services.passages import stem as passage_stem

NAME, FILE, COMMENT, BODY = 4.0, 1.5, 1.2, 1.0
# Two words that stand together in the passage and in the name: "dot product".
TOGETHER = 1.5
# Tests and examples use the method; the reader wants to see where it is.
ASIDE = 0.25
MAX_WORDS = 30
MAX_BODY = 20_000
MAX_SHARED = 6
# Matches much weaker than a section's best one are left out.
CLOSE = 0.5
# A reader who searches looks through more.
CLOSE_ENOUGH = 0.3
# Below this a match is a few common words.
LEAST = 5.0

_PIECES = re.compile(r"[A-Z]+(?![a-z])|[A-Z]?[a-z]+|\d+")
_NAMES = re.compile(r"[A-Za-z_]\w*", re.A)
_COMMENTS = re.compile(
    r'"""(.*?)"""|\'\'\'(.*?)\'\'\'|/\*(.*?)\*/|(?:#|//|--|%)\s([^\n]*)', re.DOTALL
)


@lru_cache(maxsize=65_536)
def stem(word: str) -> str:
    """As in passages, and "interpolate" is "interpolation" too: a function is named for what it
    does, a section for what is done."""
    return _ate(passage_stem(word))


def _ate(root: str) -> str:
    return root[:-2] if len(root) > 6 and root.endswith("at") else root


def query_words(text: str) -> list[str]:
    return [_ate(word) for word in passage_stems(text)]


# Words that code is made of, whatever it does.
_CODE = frozenset(
    stem(word)
    for word in re.findall(
        r"\w+",
        "self return import none true false def class init args kwargs int str float list dict len "
        "range print assert isinstance super call main test util utils get set run name type value "
        "key val var tmp obj func function data input output config num idx index size shape dim "
        "max min sum add new object string bool void const static public private default error "
        "raise param file path code http https www com github org copyright license model method "
        "result experiment problem propose equation appendix setup detail large small low high "
        "better fast faster long longer short real additional extra implementation implement apply "
        "effect algorithm analysis standard performance efficient compare combine extension first "
        "second based single multiple general simple",
    )
)
_NO_CODE = re.compile(
    r"(?i)^(?:introduction|related works?|prior work|conclusions?|discussion|references|"
    r"bibliography|acknowledge?ments?|abstract|broader impacts?|limitations?|future work|"
    r"author contributions|contents|ethic.*|funding|(?:discussion|conclusions?)\s+and\s.*|"
    r"(?:discussion (?:of|on) )?related work.*)$"
)
_NUMBER = re.compile(r"^(?:(?:\d+|[A-Z]|[IVX]+)(?:\.\d+)*\.?\s+)")


@dataclass(frozen=True)
class Match:
    definition: Definition
    score: float
    # The passage's words that this code has too, as the paper writes them, its name's first.
    shared: tuple[str, ...]
    in_name: int


@dataclass(frozen=True)
class Wanted:
    """The words to look for."""

    # Each word's stem, with the word as written and how much it matters.
    words: dict[str, tuple[str, float]]
    pairs: frozenset[tuple[str, str]] = frozenset()
    # The words of a section's heading, which say best what its code may be called.
    heading: frozenset[str] = frozenset()
    # What the whole paper is about. It decides between matches and makes none of its own.
    about: dict[str, float] = field(default_factory=dict)


@dataclass(frozen=True)
class Section:
    title: str
    page: int
    text: str

    @property
    def heading(self) -> str:
        return _NUMBER.sub("", self.title.strip())

    @cached_property
    def counts(self) -> Counter[str]:
        return Counter(query_words(self.text))


@dataclass(frozen=True)
class _Entry:
    definition: Definition
    weights: dict[str, float]
    words: tuple[str, ...]
    in_name: frozenset[str]
    pairs: frozenset[tuple[str, str]]
    factor: float
    lines: int


@lru_cache(maxsize=65_536)
def name_words(name: str) -> tuple[str, ...]:
    """ "MultiHeadAttention" and "multi_head_attention" are both multi, head, attention."""
    return tuple(stem(piece.lower()) for piece in _PIECES.findall(name))


@lru_cache(maxsize=65_536)
def _joined(name: str) -> frozenset[str]:
    """Neighbouring words as one, as papers write "LoRA", "feedforward" and "multihead"."""
    pieces = [piece.lower() for piece in _PIECES.findall(name)]
    return frozenset(stem(a + b) for a, b in zip(pieces, pieces[1:], strict=False))


class CodeIndex:
    """One repository's functions and classes, by the words in them."""

    def __init__(self, codebase: Codebase) -> None:
        self.codebase = codebase

    # Sorted out when it is first searched, which takes seconds for a very large repository.
    @cached_property
    def _entries(self) -> list[_Entry]:
        return [self._entry(definition) for definition in self.codebase.definitions]

    @cached_property
    def _having(self) -> dict[str, list[int]]:
        having: dict[str, list[int]] = {}
        for at, entry in enumerate(self._entries):
            for word in entry.weights:
                having.setdefault(word, []).append(at)
        return having

    @cached_property
    def _usual(self) -> float:
        return sum(entry.lines for entry in self._entries) / max(1, len(self._entries))

    def _entry(self, definition: Definition) -> _Entry:
        lines = self.codebase.by_path[definition.path]
        body = "\n".join(lines[definition.line - 1 : definition.end_line])[:MAX_BODY]
        words = name_words(definition.name)
        name = {*words, *_joined(definition.name)}
        stem_of_file = PurePosixPath(definition.path).stem
        file = {*name_words(stem_of_file), *_joined(stem_of_file)}
        counts: Counter[str] = Counter()
        for found, times in Counter(_NAMES.findall(body)).items():
            for word in {*name_words(found), *_joined(found)}:
                counts[word] += times
        comments = set(query_words(" ".join(" ".join(g) for g in _COMMENTS.findall(body))))
        weights = {word: BODY * n / (n + 2) for word, n in counts.items() if len(word) > 1}
        for where, weight in ((comments, COMMENT), (file, FILE), (name, NAME)):
            for word in where:
                weights[word] = weights.get(word, 0) + weight
        return _Entry(
            definition,
            weights,
            words,
            frozenset(name),
            frozenset(zip(words, words[1:], strict=False)),
            ASIDE if is_aside(definition.path) else 1.0,
            definition.end_line - definition.line + 1,
        )

    def rarity(self, word: str) -> float:
        having = len(self._having.get(word, ()))
        total = len(self._entries)
        return math.log(1 + (total - having + 0.5) / (having + 0.5)) if having else 0.0

    def find(self, wanted: Wanted, limit: int, *, sure: bool = False) -> list[Match]:
        """The code that has the most of the words, best first. ``sure`` leaves out what shares
        too little to be more than chance, which for many sections is everything."""
        scores: dict[int, float] = defaultdict(float)
        for word, (_, weight) in wanted.words.items():
            rarity = self.rarity(word)
            for at in self._having.get(word, ()):
                scores[at] += weight * rarity * self._entries[at].weights[word]
        ranked: list[Match] = []
        telling = wanted.heading | wanted.about.keys()
        for at, score in scores.items():
            entry = self._entries[at]
            shared = [word for word in wanted.words if word in entry.weights]
            in_name = [word for word in shared if word in entry.in_name]
            if sure and not (len(in_name) >= 2 or (len(shared) >= 2 and telling & entry.in_name)):
                continue
            score += TOGETHER * sum(
                self.rarity(a) + self.rarity(b) for a, b in entry.pairs & wanted.pairs
            )
            for word, weight in wanted.about.items():
                score += weight * self.rarity(word) * min(3.0, entry.weights.get(word, 0))
            shared.sort(
                key=lambda w: (w not in entry.in_name, -wanted.words[w][1] * self.rarity(w))
            )
            # "encoder_decoder_attention_loss" is about more than an encoder.
            known = sum(w in wanted.words or w in wanted.about for w in entry.words)
            score *= 0.5 + 0.5 * known / max(1, len(entry.words))
            length = 0.8 + 0.2 * entry.lines / max(1.0, self._usual)
            ranked.append(
                Match(
                    entry.definition,
                    score * entry.factor / math.sqrt(max(1.0, length)),
                    _written(wanted.words[word][0] for word in shared),
                    len(in_name),
                )
            )
        if sure:
            ranked = [match for match in ranked if match.score >= LEAST]
        ranked.sort(key=lambda m: (-m.score, m.definition.path, m.definition.line))
        return _distinct(ranked, limit, CLOSE if sure else CLOSE_ENOUGH)


def _written(words: Iterable[str]) -> tuple[str, ...]:
    """Without "dotproduct" beside "dot" and "product"."""
    chosen: list[str] = []
    every = list(words)
    for word in every:
        if not any(word == a + b for a in every for b in every):
            chosen.append(word)
    return tuple(chosen[:MAX_SHARED])


def _distinct(ranked: Sequence[Match], limit: int, close: float) -> list[Match]:
    """Without a class beside its own methods, or the same function in a second copy."""
    chosen: list[Match] = []
    for match in ranked:
        if len(chosen) == limit or match.score < close * ranked[0].score:
            break
        here = match.definition
        if not any(_overlap(here, other.definition) for other in chosen):
            chosen.append(match)
    return chosen


def _overlap(a: Definition, b: Definition) -> bool:
    if a.path != b.path:
        return a.name == b.name and "." in a.name
    return a.line <= b.end_line and b.line <= a.end_line


def passage_wanted(text: str) -> Wanted:
    """What to look for in code for a passage of the paper, or for words the reader typed."""
    spelled = " ".join(_apart(word) for word in text.split())
    written = _as_written(spelled)
    ordered = query_words(spelled)
    counts = Counter(word for word in ordered if word not in _CODE and len(word) > 1)
    # A search for "loss function" means both words.
    if not counts:
        counts = Counter(word for word in ordered if len(word) > 1)
    words = {
        word: (written.get(word, word), 1 + math.log(n))
        for word, n in counts.most_common(MAX_WORDS)
    }
    return Wanted(words, frozenset(zip(ordered, ordered[1:], strict=False)))


def _apart(word: str) -> str:
    """A name from the code, as its words. "LoRA" and "BERTs" are words of the paper."""
    pieces = _PIECES.findall(word)
    if "_" in word or (len(pieces) > 1 and all(len(piece) > 2 for piece in pieces)):
        return " ".join(pieces)
    return word


def _as_written(text: str) -> dict[str, str]:
    written: dict[str, str] = {}
    for word in search_text(text).split():
        written.setdefault(stem(word), word)
    return written


def has_code(section: Section) -> bool:
    """Whether a section may have code of its own: an introduction has none."""
    return not _NO_CODE.match(section.heading)


def sections_wanted(title: str, sections: Sequence[Section]) -> list[Wanted]:
    """What to look for in code for each section: the words of its heading that it goes on to
    use, and the words it uses more than the other sections do."""
    used_in = Counter(word for section in sections for word in section.counts)
    about = {word: 0.3 for word in query_words(title) if word not in _CODE}
    found: list[Wanted] = []
    for section in sections:
        written = _as_written(f"{section.heading} {section.text}")
        scored = {
            word: (1 + math.log(n)) * math.log(1 + len(sections) / used_in[word])
            for word, n in section.counts.items()
            if n > 1 and len(word) > 2 and word.isalpha() and word not in _CODE
        }
        best = sorted(scored, key=lambda word: (-scored[word], word))[:12]
        most = scored[best[0]] if best else 1.0
        words = {w: (written.get(w, w), 0.5 * scored[w] / most) for w in best}
        heading = query_words(section.heading)
        for word in heading:
            if word not in _CODE and len(word) > 1:
                # Once is the heading itself.
                uses = min(4, max(0, section.counts[word] - 1))
                words[word] = (written.get(word, word), 0.5 + 0.375 * uses)
        pairs = frozenset(zip(heading, heading[1:], strict=False))
        named = frozenset(word for word in heading if word in words)
        found.append(Wanted(words, pairs, named, about))
    return found


def cut_sections(
    pages: Sequence[tuple[int, str]], outline: Iterable[tuple[str, int]]
) -> list[Section]:
    """A paper's text at the headings of its outline."""
    texts = dict(pages)
    places: list[tuple[str, int, int]] = []
    for title, page in outline:
        if page not in texts:
            continue
        words = [re.escape(word) for word in _NUMBER.sub("", title.strip()).split()]
        after = places[-1][2] if places and places[-1][1] == page else 0
        heading = re.compile(rf"(?im)^\W*(?:[\dA-Z.]+\s+)?{r'\s+'.join(words)}")
        match = heading.search(texts[page], after) or heading.search(texts[page])
        places.append((title, page, match.start() if match else after))
    numbers = sorted(texts)
    found: list[Section] = []
    for at, (title, page, start) in enumerate(places):
        last, end = numbers[-1], len(texts[numbers[-1]])
        if at + 1 < len(places):
            last, end = places[at + 1][1], places[at + 1][2]
        if last <= page:
            text = texts[page][start : max(start, end)] if last == page else texts[page][start:]
        else:
            between = [texts[n] for n in numbers if page < n < last]
            text = "\n".join([texts[page][start:], *between, texts[last][:end]])
        found.append(Section(title, page, text[:60_000]))
    return found
