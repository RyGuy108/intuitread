import httpx

from app.ai.base import Explainer
from app.ai.model_choice import Connector, ModelChoice
from app.core.config import Settings


def build_choice(settings: Settings, http: httpx.AsyncClient, default: Explainer) -> ModelChoice:
    """The AI that answers: the reader's own model if they chose one in the app, else ``default``,
    which is Claude, ChatGPT or demo mode (see HostedModels)."""
    return ModelChoice(
        default,
        settings.storage_dir / "settings" / "model.json",
        Connector(
            http,
            localhost_alias=settings.localhost_alias,
            enabled=settings.own_model_enabled,
        ),
    )
