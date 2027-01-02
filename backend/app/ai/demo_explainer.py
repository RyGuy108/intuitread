"""Offline stand-in for Claude, used when no API key is configured and in tests.

It never invents content: it restates the reader's selection and quotes real sentences from the
paper, so every downstream path (quote validation, citations, notes) runs end to end for free.
"""

import re
from collections.abc import Awaitable, Callable

from app.ai.base import (
    LEVEL_GUIDE,
    Change,
    ChangeKind,
    ChatDraft,
    ChatRequest,
    CheckClaimsRequest,
    CiteDraft,
    CiteRequest,
    ClaimCheck,
    ClaimChecksDraft,
    ClaimEvidence,
    ClaimsDraft,
    CompareDraft,
    CompareRequest,
    ConceptDraft,
    ConceptRequest,
    ConnectDraft,
    Connection,
    ConnectRequest,
    DigestRequest,
    DigestStage,
    EvidenceAnswer,
    EvidenceDraft,
    EvidenceRequest,
    ExplainDraft,
    ExplainRequest,
    FindClaimsRequest,
    FolderContext,
    FolderDraft,
    FolderRequest,
    FoundClaim,
    Kept,
    KeyTerm,
    LeftOutSentence,
    Level,
    ListChatDraft,
    ListChatRequest,
    ListContext,
    MapPick,
    NoSourceNeeded,
    OrganizeDraft,
    OrganizeRequest,
    PaperContext,
    PaperRating,
    PaperSuggestion,
    PrereqDraft,
    PrereqRequest,
    ReadingMapDraft,
    ReadingMapRequest,
    Relation,
    ResearchTopic,
    ReviewPlanDraft,
    ReviewPlanRequest,
    ScreenDraft,
    ScreenRequest,
    SimplerIdea,
    Stance,
    SummaryDraft,
    SummaryPoint,
    SummaryRequest,
    SummarySection,
    TakePoint,
    TakeVerdict,
    Target,
    Theme,
    ThemeDraft,
    ThemeRequest,
)
from app.ai.prompts import LONGER_HEADING

DEMO_NOTICE = (
    "_Demo mode: no `ANTHROPIC_API_KEY` is set, so this is a placeholder built from the paper's "
    "own sentences rather than a real explanation._"
)
_SENTENCE = re.compile(r"(?<=[.!?])\s+")


class DemoExplainer:
    name = "demo"

    async def explain(self, paper: PaperContext, request: ExplainRequest) -> ExplainDraft:
        if request.target is Target.PAPER:
            source = " ".join(text for _, text in paper.pages[:1])
        elif request.text:
            source = request.text
        else:
            page = dict(paper.pages).get(request.page_number or 1, "")
            source = page
        sentences = _sentences(source)
        quotes = sentences[:2]
        heading = {
            Target.PAPER: f"**Summary of _{paper.title}_**",
            Target.SNIP: "**About the snipped region**",
            Target.PARAGRAPH: "**About this paragraph**",
            Target.SELECTION: "**About this passage**",
        }[request.target]
        body = " ".join(quotes) or "The selected region has no extractable text."
        explanation = (
            f"{heading}\n\n{DEMO_NOTICE}\n\nWritten for {LEVEL_GUIDE[request.level]}.\n\n"
            f"In short: {body}"
        )
        if request.level is Level.HIGH_SCHOOL:
            short = f"(demo) In short: {quotes[0] if quotes else body}"
            explanation = f"{short}\n\n{LONGER_HEADING}\n\n{explanation}"
        return ExplainDraft(
            explanation=explanation,
            key_terms=[
                KeyTerm(term=word, meaning="(demo) a key term from the passage")
                for word in _key_terms(source)
            ],
            quotes=quotes,
        )

    async def chat(self, paper: PaperContext, request: ChatRequest) -> ChatDraft:
        words = {w.lower() for w in re.findall(r"[A-Za-z]{4,}", request.question)}
        best: tuple[int, str] = (0, "")
        for _, text in paper.pages:
            for sentence in _sentences(text):
                score = sum(1 for w in re.findall(r"[A-Za-z]{4,}", sentence) if w.lower() in words)
                if score > best[0]:
                    best = (score, sentence)
        if best[0] == 0:
            return ChatDraft(answer=f"{DEMO_NOTICE}\n\nI couldn't find that in the paper.")
        return ChatDraft(
            answer=f'{DEMO_NOTICE}\n\nThe most relevant sentence I found: "{best[1]}"',
            quotes=[best[1]],
        )

    async def cite(self, paper: PaperContext, request: CiteRequest) -> CiteDraft:
        # Without a model, "answers the question" can only mean "shares its words": keep the
        # sentences that share at least two of its words (one for a short question), best first.
        words = _words(request.question)
        need = 1 if len(words) <= 2 else 2
        scored: list[tuple[int, int, str]] = []
        for _, text in paper.pages:
            for sentence in _sentences(text):
                score = len(words & _words(sentence))
                if need and score >= need:
                    scored.append((score, len(scored), sentence))
        scored.sort(key=lambda item: (-item[0], item[1]))
        return CiteDraft(quotes=[sentence for _, _, sentence in scored[:5]])

    async def find_evidence(self, paper: PaperContext, request: EvidenceRequest) -> EvidenceDraft:
        """The sentence that shares the most words with each question, if one shares two."""
        answers = []
        for number, question in enumerate(request.questions, 1):
            found = (await self.cite(paper, CiteRequest(question))).quotes[:1]
            answer = f"(demo) {' '.join(found[0].split()[:8])}…" if found else ""
            answers.append(
                EvidenceAnswer(question=number, reported=bool(found), answer=answer, quotes=found)
            )
        return EvidenceDraft(answers=answers)

    def evidence_cost(self, paper: PaperContext, request: EvidenceRequest) -> float | None:
        return 0.0

    async def structured_summary(
        self, paper: PaperContext, request: SummaryRequest
    ) -> SummaryDraft:
        # Sort the paper's own sentences into sections by telltale words, so every point is a
        # real, citable sentence.
        cues = {
            SummarySection.PROBLEM: ("problem", "struggle", "challenge", "however", "costly"),
            SummarySection.METHOD: ("we propose", "our method", "we introduce", "approach"),
            SummarySection.RESULTS: ("we find", "results", "outperform", "reduces", "improves"),
            SummarySection.LIMITATIONS: ("limitation", "future work", "does not", "fails"),
        }
        points: list[SummaryPoint] = []
        used: set[str] = set()
        sentences = [s for _, text in paper.pages for s in _sentences(text)]
        for section, words in cues.items():
            found = [s for s in sentences if s not in used and any(w in s.lower() for w in words)][
                :2
            ]
            for sentence in found:
                used.add(sentence)
                points.append(
                    SummaryPoint(section=section, text=f"(demo) {sentence}", quotes=[sentence])
                )
        points += _topic_points(paper, request.topic)
        # Words of the points themselves, so that each can be clicked there.
        text = " ".join(point.quotes[0] for point in points)
        return SummaryDraft(points=points, terms=_demo_terms(text))

    async def compare_take(self, paper: PaperContext, request: CompareRequest) -> CompareDraft:
        """Pairs each sentence of the take with the paper's sentence that shares most words with
        it, and lists the paper's first sentence with none of its words as missed."""
        sentences = [s for _, text in paper.pages for s in _sentences(text)]
        points: list[TakePoint] = []
        for claim in _sentences(request.take):
            words = _words(claim)
            best = max(sentences, key=lambda s: len(words & _words(s)), default="")
            if len(words & _words(best)) >= 2:
                points.append(TakePoint(verdict=TakeVerdict.SUPPORTED, claim=claim, quotes=[best]))
            else:
                points.append(
                    TakePoint(
                        verdict=TakeVerdict.NOT_IN_PAPER,
                        claim=claim,
                        text="(demo) No sentence of the paper shares its words.",
                    )
                )
        taken = _words(request.take)
        missed = next((s for s in sentences if not taken & _words(s)), None)
        if missed:
            points.append(
                TakePoint(verdict=TakeVerdict.MISSED, text=f"(demo) {missed}", quotes=[missed])
            )
        return CompareDraft(points=points)

    async def digest(self, paper: PaperContext, request: DigestRequest) -> str:
        if request.stage is DigestStage.MAP:
            lines = [f"## Map of _{paper.title}_", "", DEMO_NOTICE, ""]
            for number, text in paper.pages:
                first = next(iter(_sentences(text)), "(no text on this page)")
                lines.append(f"- p. {number}: {first}")
            return "\n".join(lines)
        terms = _key_terms(" ".join(text for _, text in paper.pages))
        return "## Key terms\n\n" + "\n".join(f"- {t}" for t in terms) if terms else ""

    async def keep_ready(self, saved_as: str, load: Callable[[], Awaitable[Kept]]) -> None:
        return None

    async def prerequisites(self, paper: PaperContext, request: PrereqRequest) -> PrereqDraft:
        text = " ".join(text for _, text in paper.pages)
        return PrereqDraft(
            overview=(
                f"{DEMO_NOTICE}\n\nThe concepts below are long words from the paper, and the "
                "papers are titles quoted in its reference list."
            ),
            concepts=_demo_terms(text),
            papers=[PaperSuggestion(title=title) for title in _reference_titles(paper)[:4]],
            points=_topic_points(paper, request.topic),
        )

    async def teach(self, paper_id: str, request: ConceptRequest) -> ConceptDraft:
        said = "\n\n".join(f"{text} (p. {page})" for page, text in request.passages[:1])
        simpler = "(demo) A simpler explanation. " if request.earlier else ""
        answer = f"{DEMO_NOTICE}\n\n{simpler}The paper on _{request.term}_:\n\n{said}"
        others = [w for w in _key_terms(said) if w.lower() != request.term.lower()]
        return ConceptDraft(
            answer=answer if said else f"{DEMO_NOTICE}\n\nThe paper has no passage on it.",
            builds_on=[
                SimplerIdea(term=word, meaning="(demo) an idea it builds on") for word in others[:2]
            ],
        )

    async def list_chat(self, listed: ListContext, request: ListChatRequest) -> ListChatDraft:
        """The papers that share the most words with the message, or else the first three."""
        words = _words(request.question)
        shared = [
            (len(words & _words(f"{p.title} {p.text}")), -n) for n, p in enumerate(listed.papers, 1)
        ]
        best = [-n for score, n in sorted(shared, reverse=True)[:3] if score]
        intro = "These papers share the most words with your message:"
        if not best:
            best = list(range(1, min(3, len(listed.papers)) + 1))
            intro = "No paper here shares words with your message. The list starts with:"
        quotes = _sentences(listed.papers[best[0] - 1].text)[:1] if best else []
        answer = f"{DEMO_NOTICE}\n\n{intro}\n\n" + "\n".join(f"- [P{n}]" for n in best)
        return ListChatDraft(answer=answer, quotes=quotes)

    async def ask_folder(self, folder: FolderContext, request: FolderRequest) -> FolderDraft:
        """The best passage of each of the first papers that a search of the folder found."""
        best = {e.paper: e for e in reversed(request.excerpts)}
        if not best:
            return FolderDraft(answer=f"{DEMO_NOTICE}\n\nNo paper here shares words with that.")
        lines = [f"- [P{n}] says something on this [E{best[n].first}]." for n in sorted(best)[:5]]
        intro = "These papers share the most words with your question:"
        return FolderDraft(answer=f"{DEMO_NOTICE}\n\n{intro}\n\n" + "\n".join(lines))

    async def organize(self, request: OrganizeRequest) -> OrganizeDraft:
        """A folder for each year. What a paper is about can't be told without a model."""
        years = sorted({paper.year for paper in request.papers if paper.year})
        changes: list[Change] = []
        for n, year in enumerate(years, 1):
            papers = [f"P{i}" for i, p in enumerate(request.papers, 1) if p.year == year]
            changes += [
                Change(kind=ChangeKind.CREATE_FOLDER, name=f"Papers of {year}", target=f"NEW{n}"),
                Change(kind=ChangeKind.MOVE, items=papers, into=f"NEW{n}"),
            ]
        return OrganizeDraft(
            changes=changes,
            answer=f"{DEMO_NOTICE}\n\nSorted by year. With an AI model set up, the folders are by "
            "subject, or however you ask.",
        )

    async def connect(self, paper_id: str, request: ConnectRequest) -> ConnectDraft:
        # Whether two passages agree can't be told without a model: only that they share words.
        return ConnectDraft(
            connections=[
                Connection(
                    sentence=excerpt.first,
                    relation=Relation.ADDS,
                    note="(demo) Shares words with your passage.",
                )
                for excerpt in request.excerpts[:2]
            ]
        )

    async def find_claims(self, request: FindClaimsRequest) -> ClaimsDraft:
        """Sentences that cite something, or that hold a number and do not speak of "we"."""
        claims: list[FoundClaim] = []
        left_out: list[LeftOutSentence] = []
        for number, text in request.sentences:
            cites = bool(re.search(r"\(.*\d{4}.*\)|\[\d|\\\w*cite|et al", text))
            own = re.search(r"\b(?:we|our|this paper)\b", text, re.IGNORECASE)
            if cites or (not own and re.search(r"\d", text)):
                claims.append(FoundClaim(sentence=number, cited_in=number if cites else 0))
            else:
                why = NoSourceNeeded.OWN if own else NoSourceNeeded.KNOWN
                left_out.append(LeftOutSentence(sentence=number, why=why))
        return ClaimsDraft(claims=claims, left_out=left_out)

    async def check_claims(self, request: CheckClaimsRequest) -> ClaimChecksDraft:
        """Takes the sentence that shares the most words as support, if it shares enough."""
        checks: list[ClaimCheck] = []
        for number, claim in enumerate(request.claims, 1):
            words = _words(claim.text)
            shared = [
                (len(words & _words(text)), -n)
                for excerpt in claim.excerpts
                for n, text in enumerate(excerpt.sentences, excerpt.first)
            ]
            most, at = max(shared, default=(0, 0))
            evidence = [ClaimEvidence(sentence=-at, stance=Stance.SUPPORTS)] if most >= 3 else []
            note = "" if evidence else "(demo) No passage shares enough of its words."
            checks.append(ClaimCheck(claim=number, note=note, evidence=evidence))
        return ClaimChecksDraft(checks=checks)

    async def plan_review(self, request: ReviewPlanRequest) -> ReviewPlanDraft:
        """The question's own words, then the same with one word left out at a time."""
        words = _question_words(request.question)[:5] or request.question.split()[:5]
        queries = [" ".join(words)]
        if len(words) > 2:
            queries += [" ".join(words[:i] + words[i + 1 :]) for i in reversed(range(len(words)))]
        return ReviewPlanDraft(
            queries=queries[:5], criteria=["(demo) Shares words with the question"]
        )

    async def screen_papers(self, request: ScreenRequest) -> ScreenDraft:
        """Rates each paper by how many of the question's words its title and abstract share."""
        words = _question_words(request.question) or request.question.lower().split()
        ratings: list[PaperRating] = []
        for number, paper in enumerate(request.candidates, 1):
            text = f"{paper.title} {paper.abstract}".lower()
            shared = [w for w in words if _stem(w) in text]
            quote = max(
                _sentences(paper.abstract),
                key=lambda s: sum(_stem(w) in s.lower() for w in words),
                default="",
            )
            ratings.append(
                PaperRating(
                    number=number,
                    score=round(10 * len(shared) / len(words)) if words else 0,
                    reason=f"(demo) Mentions {', '.join(shared)}." if shared else "(demo)",
                    quote=quote,
                )
            )
        return ScreenDraft(ratings=ratings)

    async def map_themes(self, request: ThemeRequest) -> ThemeDraft:
        """Two groups by year: enough to show how themes look without a model."""
        years = sorted(p.year for p in request.papers if p.year)
        if len(years) < 4:
            return ThemeDraft()
        middle = years[len(years) // 2]
        early = [n for n, p in enumerate(request.papers, 1) if p.year and p.year < middle]
        late = [n for n, p in enumerate(request.papers, 1) if p.year and p.year >= middle]
        themes = [
            Theme(name=f"(demo) Before {middle}", summary="Earlier work.", numbers=early),
            Theme(name=f"(demo) {middle} and later", summary="Recent work.", numbers=late),
        ]
        return ThemeDraft(themes=[t for t in themes if len(t.numbers) >= 2])

    async def reading_map(self, request: ReadingMapRequest) -> ReadingMapDraft:
        """The most cited of the closest matches, which are listed first, oldest first."""
        ranked = sorted(
            enumerate(request.candidates[: 3 * request.count], 1),
            key=lambda item: (-(item[1].citation_count or 0), item[0]),
        )[: request.count]
        ranked.sort(key=lambda item: (item[1].year or 9999, item[0]))
        return ReadingMapDraft(
            picks=[
                MapPick(
                    number=number,
                    reason=(
                        f"(demo) Published {c.year or 'n.d.'}"
                        + (f", cited {c.citation_count:,} times." if c.citation_count else ".")
                    ),
                )
                for number, c in ranked
            ]
        )


_REVIEW_STOP = {
    "about", "affect", "affects", "between", "does", "effect", "effects", "from", "have", "into",
    "paper", "papers", "study", "studies", "than", "that", "their", "there", "these", "this",
    "what", "when", "where", "which", "with", "work", "would",
}  # fmt: skip


def _question_words(text: str) -> list[str]:
    """The question's content words, in order, without repeats."""
    found = (w.lower() for w in re.findall(r"[^\W\d_][\w\-]+", text))
    return [w for w in dict.fromkeys(found) if len(w) > 3 and w not in _REVIEW_STOP]


def _stem(word: str) -> str:
    return word[:6]


_QUOTED_TITLE = re.compile(r"[\u201c\"]([^\u201d\"]{20,200}?)[,.]?[\u201d\"]")


def _reference_titles(paper: PaperContext) -> list[str]:
    """Titles in quotation marks after the paper's References heading (IEEE style)."""
    text = "\n".join(text for _, text in paper.pages)
    start = max(text.rfind("References"), text.rfind("REFERENCES"))
    if start == -1:
        return []
    titles: list[str] = []
    for match in _QUOTED_TITLE.finditer(text[start:]):
        title = " ".join(match.group(1).split())
        if title not in titles:
            titles.append(title)
    return titles


_STOP = {"what", "which", "where", "when", "does", "this", "that", "with", "from", "paper", "they"}


def _words(text: str) -> set[str]:
    return {w.lower() for w in re.findall(r"[A-Za-z]{4,}", text)} - _STOP


def _sentences(text: str) -> list[str]:
    flat = " ".join(text.split())
    return [s.strip() for s in _SENTENCE.split(flat) if len(s.strip()) >= 20]


def _topic_points(paper: PaperContext, topic: ResearchTopic | None) -> list[SummaryPoint]:
    """The sentences that share a word with the reader's topic."""
    words = _words(f"{topic.topic} {topic.why}") if topic else set()
    found = [s for _, text in paper.pages for s in _sentences(text) if words & _words(s)]
    return [
        SummaryPoint(section=SummarySection.TOPIC, text=f"(demo) {sentence}", quotes=[sentence])
        for sentence in found[:2]
    ]


def _demo_terms(text: str) -> list[KeyTerm]:
    return [
        KeyTerm(
            term=word,
            meaning="(demo) what the term means, in plain words",
            example="(demo) a small concrete case",
            in_paper="(demo) where the paper relies on it (p. 1).",
        )
        for word in _key_terms(text)
    ]


def _key_terms(text: str) -> list[str]:
    seen: list[str] = []
    for word in re.findall(r"\b[A-Za-z][A-Za-z\-]{7,}\b", text):
        if word.lower() not in (s.lower() for s in seen):
            seen.append(word)
        if len(seen) == 3:
            break
    return seen
