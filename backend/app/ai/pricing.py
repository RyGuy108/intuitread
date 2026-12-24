"""What a call to Claude costs, from the tokens it used and Claude's list prices.

Prices are from https://platform.claude.com/docs/en/about-claude/pricing, read on 24 December 2026.
Update them there and here when they change; calls already recorded keep the cost they had.
"""

from dataclasses import dataclass


@dataclass(frozen=True)
class Price:
    """US dollars per million tokens."""

    input: float
    cache_write_5m: float
    cache_write_1h: float
    cache_read: float
    output: float


OPUS = Price(4.0, 5.0, 8.0, 0.20, 20.0)
SONNET = Price(2.0, 2.5, 4.0, 0.10, 10.0)
PRICES: dict[str, Price] = {
    "claude-opus-5-6": OPUS,
    "claude-opus-5-5": OPUS,
    "claude-opus-5": Price(5.0, 6.25, 10.0, 0.50, 25.0),
    "claude-sonnet-5-6": SONNET,
    "claude-sonnet-5-5": SONNET,
    "claude-haiku-5-5": Price(0.10, 0.125, 0.20, 0.01, 0.50),
    "claude-fable-5-2": Price(8.0, 10.0, 16.0, 0.20, 40.0),
}
# Haiku 5.5 charges more for the whole request when its prompt is over 100,000 tokens.
LONG_PROMPT_TOKENS = 100_000
LONG_PROMPT_PRICES: dict[str, Price] = {
    "claude-haiku-5-5": Price(0.50, 0.625, 1.0, 0.05, 2.50),
}


@dataclass(frozen=True)
class Tokens:
    input: int = 0
    cache_write_5m: int = 0
    cache_write_1h: int = 0
    cache_read: int = 0
    output: int = 0

    @property
    def prompt(self) -> int:
        return self.input + self.cache_write_5m + self.cache_write_1h + self.cache_read


def cost_usd(model: str, tokens: Tokens) -> float | None:
    """The cost of a call in US dollars, or None for a model whose price is not listed here."""
    price = PRICES.get(model)
    if tokens.prompt > LONG_PROMPT_TOKENS:
        price = LONG_PROMPT_PRICES.get(model, price)
    if price is None:
        return None
    return (
        tokens.input * price.input
        + tokens.cache_write_5m * price.cache_write_5m
        + tokens.cache_write_1h * price.cache_write_1h
        + tokens.cache_read * price.cache_read
        + tokens.output * price.output
    ) / 1_000_000
