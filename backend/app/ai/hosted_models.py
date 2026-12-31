"""Claude and ChatGPT: which of them answers, with which models, how much effort and who pays.

ChatGPT is here twice, because its two ways of paying have nothing in common: an OpenAI API key
(``Provider.OPENAI``), or the reader's ChatGPT plan after signing in (``Provider.CHATGPT``).

What is set in .env holds until the reader chooses in the app. Their choice is kept in
``<storage>/settings/assistant.json``, keys included, so the file is readable by its owner only.
"""

import logging
import secrets
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from enum import StrEnum
from pathlib import Path

import anthropic
import httpx2
import openai
from pydantic import BaseModel, SecretStr, ValidationError, field_validator

from app.ai.anthropic_explainer import AnthropicExplainer
from app.ai.base import AIProviderError, Explainer, UseLimiter, UseRecorder
from app.ai.chatgpt_plan import ChatGPTPlan
from app.ai.demo_explainer import DemoExplainer
from app.ai.hosted_explainer import MEDIUM, RECOMMENDED, Models, MoreKeys
from app.ai.keys import Keys, Payer, Troubles
from app.ai.openai_explainer import ChatGPTPlanExplainer, OpenAIExplainer
from app.ai.private_file import write_private
from app.ai.savings import Savings, parse_savings
from app.core.config import SETTINGS_FILE, AIProviderName, Settings

logger = logging.getLogger(__name__)


class Provider(StrEnum):
    ANTHROPIC = "anthropic"
    CHATGPT = "chatgpt"
    OPENAI = "openai"


class Effort(StrEnum):
    # The level IntuitRead picks for each task (see HostedExplainer).
    RECOMMENDED = RECOMMENDED
    LOW = "low"
    MEDIUM = "medium"
    HIGH = "high"
    XHIGH = "xhigh"
    MAX = "max"


@dataclass(frozen=True)
class ModelInfo:
    id: str
    name: str
    note: str


# What can be chosen in the app, strongest first. All of them take every effort. When a new model
# comes out, add it here and its price to pricing.py.
OPENAI_MODELS = (
    ModelInfo("gpt-6.3-astra", "GPT-6.3 Astra", "the strongest"),
    ModelInfo("gpt-6.2-sol", "GPT-6.2 Sol", "balanced"),
    ModelInfo("gpt-6.1-terra", "GPT-6.1 Terra", "cheaper"),
    ModelInfo("gpt-6-luna", "GPT-6 Luna", "the cheapest"),
)
CATALOG: dict[Provider, tuple[ModelInfo, ...]] = {
    Provider.ANTHROPIC: (
        ModelInfo("claude-fable-5-2", "Fable 5.2", "the strongest"),
        ModelInfo("claude-opus-5-6", "Opus 5.6", "strong"),
        ModelInfo("claude-opus-5-5", "Opus 5.5", "strong"),
        ModelInfo("claude-sonnet-5-6", "Sonnet 5.6", "balanced"),
        ModelInfo("claude-haiku-5-5", "Haiku 5.5", "the cheapest"),
    ),
    # Until a sign-in says which models the plan has.
    Provider.CHATGPT: OPENAI_MODELS,
    Provider.OPENAI: OPENAI_MODELS,
}
LABELS = {
    Provider.ANTHROPIC: "Claude",
    Provider.CHATGPT: "ChatGPT",
    Provider.OPENAI: "ChatGPT",
}


class Tuning(BaseModel):
    reader_model: str
    strong_model: str
    effort: str


class SavedKey(BaseModel):
    """An API key entered in the app. Several people's can be kept side by side."""

    id: str
    name: str
    key: str


class SavedAssistant(BaseModel):
    provider: Provider | None = None
    tuning: dict[Provider, Tuning] = {}
    keys: dict[Provider, list[SavedKey]] = {}
    # The id of the key that pays. Without one, the first saved key does, else the one in .env.
    paying: dict[Provider, str] = {}
    # Whether the other keys take over when the one that pays is out of credit. Until the reader has
    # said so, they don't.
    use_others: dict[Provider, bool] = {}

    @field_validator("keys", mode="before")
    @classmethod
    def one_key_became_several(cls, value: object) -> object:
        if not isinstance(value, dict):
            return value
        return {
            provider: [{"id": f"first-{provider}", "name": "Key 1", "key": found}]
            if isinstance(found, str)
            else found
            for provider, found in value.items()
        }


class KeyChange(BaseModel):
    """What the reader changed about a provider's keys. An empty one changes nothing."""

    # A key to add, and what to call it.
    add: str | None = None
    name: str | None = None
    remove: list[str] = []
    rename: dict[str, str] = {}
    # The id of the key that pays from now on; NEW_KEY for the one being added.
    paying: str | None = None
    use_others: bool | None = None


class KeyChangeError(ValueError):
    """Not possible. The message is shown to the reader."""


NEW_KEY = "new"
MAX_KEYS = 20


class HostedModels:
    def __init__(
        self,
        settings: Settings,
        record: UseRecorder | None = None,
        allow: UseLimiter | None = None,
        *,
        http: httpx2.AsyncClient | None = None,
    ) -> None:
        self._settings = settings
        self._record = record
        self._allow = allow
        self._http = http
        # Set where a plan's credits run out, and other keys can take over (app.services.team_keys).
        self.more_keys: MoreKeys | None = None
        self.troubles = Troubles()
        self._path = settings.storage_dir / "settings" / "assistant.json"
        self.plan = ChatGPTPlan(settings.storage_dir / "settings" / "chatgpt.json", http)
        chosen_path = settings.storage_dir / "settings" / "savings.json"
        self.savings = Savings(
            parse_savings(settings.ai_savings.split(",")),
            chosen_path if settings.own_model_enabled else None,
        )
        # With choosing in the app turned off, what was chosen before no longer counts either.
        self.saved = self._load(self._path) if settings.own_model_enabled else SavedAssistant()

    @staticmethod
    def _load(path: Path) -> SavedAssistant:
        try:
            return SavedAssistant.model_validate_json(path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            pass
        except (OSError, ValidationError):
            logger.warning("hosted_models.unreadable", exc_info=True)
        return SavedAssistant()

    def models(self, provider: Provider) -> tuple[ModelInfo, ...]:
        """What can be chosen."""
        found = self.plan.account.models if provider is Provider.CHATGPT else []
        if not found:
            return CATALOG[provider]
        notes = {info.id: info.note for info in OPENAI_MODELS}
        return tuple(ModelInfo(m.slug, m.name, notes.get(m.slug, "")) for m in found)

    def _on_plan(self, model: str, otherwise: str | None = None) -> str:
        """The model if the plan has it, else the other one, else the first the plan lists."""
        listed = [info.id for info in self.models(Provider.CHATGPT)]
        return model if model in listed else otherwise or listed[0]

    def env_key(self, provider: Provider) -> str | None:
        if provider is Provider.CHATGPT:
            return None
        found: SecretStr | None = (
            self._settings.anthropic_api_key
            if provider is Provider.ANTHROPIC
            else self._settings.openai_api_key
        )
        return found.get_secret_value() if found else None

    def keys(self, provider: Provider, saved: SavedAssistant | None = None) -> list[SavedKey]:
        """The keys that can pay: those entered in the app, then the one in .env."""
        found = list((saved or self.saved).keys.get(provider, []))
        if env := self.env_key(provider):
            found.append(SavedKey(id=env_key_id(provider), name=f"Key in {SETTINGS_FILE}", key=env))
        return found

    def paying(self, provider: Provider, saved: SavedAssistant | None = None) -> SavedKey | None:
        saved = saved or self.saved
        found = self.keys(provider, saved)
        chosen = saved.paying.get(provider)
        return next((key for key in found if key.id == chosen), found[0] if found else None)

    def key(self, provider: Provider) -> str | None:
        paying = self.paying(provider)
        return paying.key if paying else None

    def key_from(self, provider: Provider) -> str | None:
        if provider is Provider.CHATGPT:
            return "plan" if self.plan.account.tokens else None
        paying = self.paying(provider)
        if paying is None:
            return None
        return "env" if paying.id == env_key_id(provider) else "app"

    def _payers(self, provider: Provider) -> Keys:
        paying = self.paying(provider)
        if paying is None:
            # A chosen provider whose key has gone is still the chosen one: its calls fail, and say
            # why, rather than send papers to another company.
            return Keys([Payer(None, "", self.connect(provider, "missing"))])
        if not self._settings.own_model_enabled:
            return Keys([Payer(None, "", self.connect(provider, paying.key))])
        others = [key for key in self.keys(provider) if key.id != paying.id]
        return Keys(
            [Payer(key.id, key.name, self.connect(provider, key.key)) for key in (paying, *others)],
            use_others=self.saved.use_others.get(provider, False),
            troubles=self.troubles,
        )

    def small_model(self, provider: Provider) -> str:
        """Writes the background notes. Set in .env, and not worth a choice in the app."""
        s = self._settings
        claude = provider is Provider.ANTHROPIC
        if provider is Provider.CHATGPT:
            return self._on_plan(s.openai_notes_model, self.tuning(provider).reader_model)
        return s.anthropic_notes_model if claude else s.openai_notes_model

    def recommended(self, provider: Provider) -> Tuning:
        """What .env says, or IntuitRead's own choice where it says nothing."""
        s = self._settings
        if provider is Provider.ANTHROPIC:
            return Tuning(
                reader_model=s.anthropic_reader_model,
                strong_model=s.anthropic_model,
                effort=_env_effort(s.anthropic_effort),
            )
        if provider is Provider.CHATGPT:
            return Tuning(
                reader_model=self._on_plan(s.openai_reader_model),
                strong_model=self._on_plan(s.openai_model),
                effort=_env_effort(s.openai_effort),
            )
        return Tuning(
            reader_model=s.openai_reader_model,
            strong_model=s.openai_model,
            effort=_env_effort(s.openai_effort),
        )

    def tuning(self, provider: Provider) -> Tuning:
        return self.saved.tuning.get(provider) or self.recommended(provider)

    @property
    def provider(self) -> Provider | None:
        """Who answers; None in demo mode."""
        if self.saved.provider is not None:
            return self.saved.provider
        resolved = self._settings.resolved_ai_provider
        return None if resolved is AIProviderName.DEMO else Provider(resolved.value)

    def explainer(self) -> Explainer:
        provider = self.provider
        if provider is None:
            return DemoExplainer()
        if provider is Provider.CHATGPT:
            return self._plan_explainer()
        if self.key(provider) is None and self.saved.provider is None:
            name = f"{provider.value.upper()}_API_KEY"
            raise ValueError(f"AI_PROVIDER={provider.value} needs {name}")
        return self._build(provider)

    def _build(self, provider: Provider) -> Explainer:
        s = self._settings
        keys = self._payers(provider)
        tuning = self.tuning(provider)
        if provider is Provider.ANTHROPIC:
            return AnthropicExplainer(
                keys,
                model=tuning.strong_model,
                reader_model=tuning.reader_model,
                notes_model=s.anthropic_notes_model,
                screen_model=s.anthropic_screen_model,
                # Someone who chose another model in the app for reading papers wants that one.
                draft_model=(
                    s.anthropic_draft_model
                    if tuning.reader_model == s.anthropic_reader_model
                    else None
                ),
                effort=tuning.effort,
                max_tokens=s.ai_max_output_tokens,
                cache_ttl=s.anthropic_cache_ttl,
                record=self._record,
                allow=self._allow,
                more_keys=self.more_keys,
                savings=self.savings,
            )
        return OpenAIExplainer(
            keys,
            Models(
                strong=tuning.strong_model,
                reader=tuning.reader_model,
                notes=s.openai_notes_model,
                screen=s.openai_screen_model,
            ),
            effort=tuning.effort,
            max_tokens=s.ai_max_output_tokens,
            record=self._record,
            allow=self._allow,
            more_keys=self.more_keys,
            savings=self.savings,
        )

    def _plan_explainer(self) -> Explainer:
        tuning, small = self.tuning(Provider.CHATGPT), self.small_model(Provider.CHATGPT)
        screen = self._on_plan(self._settings.openai_screen_model, tuning.reader_model)
        return ChatGPTPlanExplainer(
            # Asks for the token at each request. OpenAI wants no automatic repeats here.
            Keys([Payer(None, "", self._chatgpt(self.plan.token, max_retries=0))]),
            Models(
                strong=tuning.strong_model, reader=tuning.reader_model, notes=small, screen=screen
            ),
            effort=tuning.effort,
            max_tokens=self._settings.ai_max_output_tokens,
            record=self._record,
            allow=self._allow,
            savings=self.savings,
        )

    def connect(
        self, provider: Provider, key: str
    ) -> anthropic.AsyncAnthropic | openai.AsyncOpenAI:
        """The maker's own client, with this key."""
        return self._claude(key) if provider is Provider.ANTHROPIC else self._chatgpt(key)

    def _claude(self, key: str) -> anthropic.AsyncAnthropic:
        return anthropic.AsyncAnthropic(
            api_key=key, timeout=self._settings.ai_timeout_seconds, http_client=self._http
        )

    def _chatgpt(
        self, key: str | Callable[[], Awaitable[str]], max_retries: int = 2
    ) -> openai.AsyncOpenAI:
        # Its address is given so that an OPENAI_BASE_URL meant for another program is not used.
        # While ChatGPT thinks it can send nothing for minutes, and the time limit is on silence.
        return openai.AsyncOpenAI(
            api_key=key,
            base_url="https://api.openai.com/v1",
            timeout=max(self._settings.ai_timeout_seconds, 600.0),
            max_retries=max_retries,
            http_client=self._http,
        )

    async def check_plan(self, tuning: Tuning) -> None:
        """Make sure the reader is signed in and their plan has both models. Free too."""
        listed = {model.slug for model in await self.plan.refresh_models()}
        for model in (tuning.reader_model, tuning.strong_model):
            if model not in listed:
                raise AIProviderError(f"your ChatGPT plan can't use {name_of(model)}")

    async def check(self, provider: Provider, key: str, tuning: Tuning) -> None:
        """Make sure the key works and may use both models. Free: it asks about the models, and
        nothing of them. Raises AIProviderError."""
        label = LABELS[provider]
        client = self.connect(provider, key)
        for model in dict.fromkeys((tuning.reader_model, tuning.strong_model)):
            try:
                await client.with_options(timeout=20.0, max_retries=1).models.retrieve(model)
            except (anthropic.AuthenticationError, openai.AuthenticationError) as error:
                raise AIProviderError(f"{label} did not accept this API key") from error
            except (anthropic.PermissionDeniedError, openai.PermissionDeniedError):
                return  # a key can be allowed to ask questions but not to look models up
            except (anthropic.NotFoundError, openai.NotFoundError) as error:
                raise AIProviderError(f"this key can't use {name_of(model)}") from error
            except (anthropic.APIConnectionError, openai.APIConnectionError) as error:
                raise AIProviderError(f"could not reach {label} to check the key") from error
            except (anthropic.APIError, openai.APIError) as error:
                raise AIProviderError(f"{label} could not check the key; try again") from error

    def changed(
        self, provider: Provider, change: KeyChange, saved: SavedAssistant | None = None
    ) -> SavedAssistant:
        """What would be saved with this change to the keys, made in ``saved`` if given. Nothing
        is written. Raises KeyChangeError."""
        if saved is None:
            saved = self.saved.model_copy(deep=True)
        keys = [key for key in saved.keys.get(provider, []) if key.id not in change.remove]
        for key in keys:
            key.name = change.rename.get(key.id, "").strip() or key.name
        env = self.env_key(provider)
        added = None
        if change.add:
            if len(keys) >= MAX_KEYS:
                raise KeyChangeError(f"you can save up to {MAX_KEYS} keys")
            if change.add == env:
                raise KeyChangeError(f"this key is already in {SETTINGS_FILE}")
            if twin := next((key for key in keys if key.key == change.add), None):
                raise KeyChangeError(f"this key is already saved, as {twin.name}")
            taken = {key.name.casefold() for key in keys}
            numbered = (f"Key {n}" for n in range(1, MAX_KEYS + 2))
            name = (change.name or "").strip() or next(
                name for name in numbered if name.casefold() not in taken
            )
            added = SavedKey(id=secrets.token_hex(8), name=name, key=change.add)
            keys.append(added)
        names = [key.name.casefold() for key in keys]
        if len(set(names)) < len(names):
            raise KeyChangeError("two keys have the same name; give each its own")
        saved.keys[provider] = keys
        paying = change.paying
        if paying == NEW_KEY:
            paying = added.id if added else None
        known = {key.id for key in self.keys(provider, saved)}
        if paying is not None:
            if paying not in known:
                raise KeyChangeError("the key you chose is no longer saved; choose another")
            saved.paying[provider] = paying
        elif saved.paying.get(provider) not in known:
            saved.paying.pop(provider, None)
        if change.use_others is not None:
            saved.use_others[provider] = change.use_others
        return saved

    def save(
        self,
        provider: Provider | None,
        tuning: Tuning | None,
        change: KeyChange | None = None,
    ) -> Explainer:
        """Keep the reader's choice and return what now answers. No provider means what .env
        says. Raises KeyChangeError."""
        saved = self.saved.model_copy(deep=True)
        saved.provider = provider
        if provider is not None:
            if tuning is not None:
                saved.tuning[provider] = tuning
            if change is not None:
                self.changed(provider, change, saved)
        if provider is not None and (paying := self.paying(provider, saved)) is not None:
            self.troubles.clear(paying.id)  # it was checked just now
        write_private(self._path, saved.model_dump_json(indent=2))
        self.saved = saved
        return self.explainer()


def env_key_id(provider: Provider) -> str:
    return f"env-{provider}"


def _env_effort(level: str) -> str:
    """Medium was the default that .env.example wrote into every .env, so it says nothing about
    what its owner wants. Medium for everything can be chosen in the app."""
    return RECOMMENDED if level == MEDIUM else level


def name_of(model: str) -> str:
    for info in (info for models in CATALOG.values() for info in models):
        if info.id == model:
            return info.name
    return model
