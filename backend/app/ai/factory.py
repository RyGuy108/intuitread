import anthropic

from app.ai.anthropic_explainer import AnthropicExplainer
from app.ai.base import Explainer, UseRecorder
from app.ai.demo_explainer import DemoExplainer
from app.core.config import AIProviderName, Settings


def build_explainer(settings: Settings, record: UseRecorder | None = None) -> Explainer:
    if settings.resolved_ai_provider is AIProviderName.ANTHROPIC:
        if settings.anthropic_api_key is None:
            raise ValueError("AI_PROVIDER=anthropic needs ANTHROPIC_API_KEY")
        client = anthropic.AsyncAnthropic(
            api_key=settings.anthropic_api_key.get_secret_value(),
            timeout=settings.ai_timeout_seconds,
        )
        return AnthropicExplainer(
            client,
            model=settings.anthropic_model,
            reader_model=settings.anthropic_reader_model,
            notes_model=settings.anthropic_notes_model,
            effort=settings.anthropic_effort,
            max_tokens=settings.ai_max_output_tokens,
            cache_ttl=settings.anthropic_cache_ttl,
            screen_model=settings.anthropic_screen_model,
            record=record,
        )
    return DemoExplainer()
