"""What an AI call costs, from the tokens it used and the maker's list prices.

Prices are from https://platform.claude.com/docs/en/about-claude/pricing and
https://developers.openai.com/api/docs/pricing (standard tier), read on 24 December 2026.
Update them there and here when they change; calls already recorded keep the cost they had.
"""

from dataclasses import dataclass


@dataclass(frozen=True)
class Price:
    """US dollars per million tokens. Both makers sell a short and a long cache term: 5 minutes or
    an hour at Anthropic, 30 minutes or 12 hours at OpenAI, which goes in the same two places."""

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
    "claude-opus-4-8": Price(5.0, 6.25, 10.0, 0.50, 25.0),
    "claude-sonnet-5-6": SONNET,
    "claude-sonnet-5-5": SONNET,
    "claude-sonnet-5": Price(2.0, 2.5, 4.0, 0.20, 10.0),
    "claude-haiku-5-5": Price(0.10, 0.125, 0.20, 0.01, 0.50),
    "claude-fable-5-2": Price(8.0, 10.0, 16.0, 0.20, 40.0),
    "gpt-6.3-astra": Price(8.0, 10.0, 20.0, 0.40, 40.0),
    "gpt-6.2-astra": Price(8.0, 10.0, 20.0, 0.40, 40.0),
    "gpt-6.2-sol": Price(2.0, 2.5, 5.0, 0.10, 10.0),
    "gpt-6.1-terra": Price(1.0, 1.25, 2.5, 0.05, 5.0),
    "gpt-6-luna": Price(0.10, 0.125, 0.25, 0.01, 0.50),
}
# Some models charge more for the whole request when its prompt is over so many tokens.
LONG_PROMPT_PRICES: dict[str, tuple[int, Price]] = {
    "claude-haiku-5-5": (100_000, Price(0.50, 0.625, 1.0, 0.05, 2.50)),
    "gpt-6.3-astra": (272_000, Price(16.0, 20.0, 40.0, 0.80, 60.0)),
    "gpt-6.2-astra": (272_000, Price(16.0, 20.0, 40.0, 0.80, 60.0)),
    "gpt-6.2-sol": (272_000, Price(4.0, 5.0, 10.0, 0.20, 15.0)),
    "gpt-6.1-terra": (272_000, Price(2.0, 2.5, 5.0, 0.10, 7.50)),
    "gpt-6-luna": (272_000, Price(0.20, 0.25, 0.50, 0.02, 0.75)),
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


# What Claude takes for work that can wait (app.ai.overnight), as a share of its usual price.
BATCH_SHARE = 0.5


def cost_usd(model: str, tokens: Tokens, *, batch: bool = False) -> float | None:
    """The cost of a call in US dollars, or None for a model whose price is not listed here."""
    price = PRICES.get(model)
    if model in LONG_PROMPT_PRICES:
        threshold, dearer = LONG_PROMPT_PRICES[model]
        if tokens.prompt > threshold:
            price = dearer
    if price is None:
        return None
    whole = (
        tokens.input * price.input
        + tokens.cache_write_5m * price.cache_write_5m
        + tokens.cache_write_1h * price.cache_write_1h
        + tokens.cache_read * price.cache_read
        + tokens.output * price.output
    ) / 1_000_000
    return whole * BATCH_SHARE if batch else whole
