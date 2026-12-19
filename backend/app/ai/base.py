from collections.abc import Sequence
from dataclasses import dataclass
from enum import StrEnum
from typing import Protocol

from pydantic import BaseModel, ConfigDict, Field


class Level(StrEnum):
    HIGH_SCHOOL = "high_school"
    UNDERGRAD = "undergrad"
    GRAD = "grad"
    EXPERT = "expert"


LEVEL_GUIDE: dict[Level, str] = {
    Level.HIGH_SCHOOL: (
        "a curious high-school student: no jargon without a plain definition, everyday analogies, "
        "and no assumed calculus or field background"
    ),
    Level.UNDERGRAD: (
        "an undergraduate in a related major: define field-specific terms, show the intuition "
        "behind each step, and connect to standard coursework"
    ),
    Level.GRAD: (
        "a PhD student new to this subfield: assume general graduate background, focus on what "
        "is specific to this paper and how it relates to the usual approaches"
    ),
    Level.EXPERT: (
        "an expert in the field: be terse and precise, skip basics, and point out assumptions, "
        "subtleties and limitations"
    ),
}


class Target(StrEnum):
    SELECTION = "selection"
    PARAGRAPH = "paragraph"
    SNIP = "snip"
    PAPER = "paper"


@dataclass(frozen=True)
class PaperContext:
    paper_id: str
    title: str
    authors: Sequence[str]
    pages: Sequence[tuple[int, str]]
    # Reading notes IntuitRead wrote about the paper in the background, right after it was added
    # (see app.services.paper_prep). Empty until the first stage is done.
    digest: str = ""


class DigestStage(StrEnum):
    # A short map of the paper first, so answers can lean on it within a minute of the upload.
    MAP = "map"
    # Then the slow part: every equation, figure and step of the method worked through.
    DEEP = "deep"


@dataclass(frozen=True)
class ExplainRequest:
    target: Target
    level: Level
    page_number: int | None = None
    text: str | None = None
    image_png: bytes | None = None
    # The paper's memory file (reader's notes and the conversation so far), as Markdown.
    memory: str | None = None


@dataclass(frozen=True)
class ChatRequest:
    question: str
    level: Level
    focus_text: str | None = None
    # The paper's memory file: the reader's notes and every earlier explanation and answer.
    memory: str | None = None


@dataclass(frozen=True)
class DigestRequest:
    stage: DigestStage


class KeyTerm(BaseModel):
    model_config = ConfigDict(extra="forbid")

    term: str
    meaning: str


class ExplainDraft(BaseModel):
    model_config = ConfigDict(extra="forbid")

    explanation: str = Field(description="Markdown. Use $...$ / $$...$$ for math.")
    key_terms: list[KeyTerm] = Field(default_factory=list)
    quotes: list[str] = Field(
        default_factory=list,
        description="Exact sentences copied verbatim from the paper that support the explanation.",
    )


class ChatDraft(BaseModel):
    model_config = ConfigDict(extra="forbid")

    answer: str
    quotes: list[str] = Field(default_factory=list)


class AIProviderError(RuntimeError):
    """The model call failed or returned something unusable."""


class AIRefusedError(AIProviderError):
    """The model declined the request."""


class Explainer(Protocol):
    name: str

    async def explain(self, paper: PaperContext, request: ExplainRequest) -> ExplainDraft: ...

    async def chat(self, paper: PaperContext, request: ChatRequest) -> ChatDraft: ...

    async def digest(self, paper: PaperContext, request: DigestRequest) -> str: ...
