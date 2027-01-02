import os
from enum import StrEnum
from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import Field, SecretStr, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

from app.ai.pricing import PRICES

# The desktop app calls it something that opens in any editor.
SETTINGS_FILE = os.environ.get("INTUITREAD_SETTINGS_FILE", ".env")


class AppEnvironment(StrEnum):
    DEVELOPMENT = "development"
    TEST = "test"
    PRODUCTION = "production"


class AIProviderName(StrEnum):
    AUTO = "auto"
    ANTHROPIC = "anthropic"
    OPENAI = "openai"
    DEMO = "demo"


class AccountsMode(StrEnum):
    AUTO = "auto"
    ON = "on"
    OFF = "off"


class SignUps(StrEnum):
    OPEN = "open"
    INVITED = "invited"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        # Notepad may begin a file with a mark that is not part of the text.
        env_file=SETTINGS_FILE,
        env_file_encoding="utf-8-sig",
        extra="ignore",
    )

    app_name: str = "IntuitRead API"
    app_version: str = "0.1.0"
    app_env: AppEnvironment = AppEnvironment.DEVELOPMENT
    api_prefix: str = "/api/v1"
    # Set by the desktop app, whose own address only works while it is open.
    links_url: str | None = None
    cors_origins: list[str] = Field(default_factory=lambda: ["http://localhost:3000"])
    # Whether people sign in. "auto", for one's own computer: once someone has made an account.
    accounts: AccountsMode = AccountsMode.AUTO
    # Who can make an account: anyone who reaches the app, or people with an invitation.
    sign_ups: SignUps = SignUps.OPEN
    # What the AI may cost in a month, and in a day of it, for everyone on Free together. This holds
    # whatever anyone does to get around the limits for one person. Paid plans are not touched by
    # it. Only a hosted copy has it, as it has plans (app.services.free_limits).
    free_monthly_budget_usd: float = Field(default=100.0, ge=0)
    free_daily_budget_usd: float = Field(default=20.0, ge=0)
    # New accounts from one network in a day, on a hosted copy. A whole campus can share one.
    sign_ups_per_network: int = Field(default=30, ge=1)
    # Who can give people credits in Settings, on a hosted copy: addresses with commas between them.
    # It works for an account whose address was confirmed.
    admin_emails: str = ""
    # Turns on Cloudflare Turnstile, a check for bots where people make an account. Both come from
    # the Cloudflare dashboard (docs/hosting.md).
    turnstile_site_key: str | None = None
    turnstile_secret_key: SecretStr | None = None
    # Encrypts the API keys that teams add (app.services.team_keys). Without it they can't add any.
    # With another one than before, those they added can no longer be read.
    team_keys_secret: SecretStr | None = None
    turnstile_url: str = "https://challenges.cloudflare.com/turnstile/v0/siteverify"
    # Asked for with every change while accounts are off.
    write_api_key: SecretStr | None = None

    # Sends invitations and links for forgotten passwords. Without it they are made with
    # app.invite and app.reset_password and passed on by hand.
    smtp_host: str | None = None
    # 465 speaks TLS from the start; any other port changes to it before anything is sent.
    smtp_port: int = Field(default=587, ge=1, le=65535)
    smtp_username: str | None = None
    smtp_password: SecretStr | None = None
    mail_from: str | None = None

    # Turns on "Continue with Google". Both come from the Google Cloud console (docs/hosting.md).
    google_client_id: str | None = None
    google_client_secret: SecretStr | None = None
    google_sign_in_url: str = "https://accounts.google.com/o/oauth2/v2/auth"
    google_token_url: str = "https://oauth2.googleapis.com/token"

    database_url: str = "postgresql+asyncpg://intuitread:intuitread@localhost:5432/intuitread"
    storage_dir: Path = Path("storage")
    max_pdf_bytes: int = Field(default=50 * 1024 * 1024, ge=1024)
    # Of a video, recording or document under Media. Caddyfile lets a little more through.
    max_media_bytes: int = Field(default=200 * 1024 * 1024, ge=1024)
    # The papers one person can store on a hosted copy, in GB: about 2,500 of 2 MB each.
    storage_per_person_gb: float = Field(default=5.0, gt=0)

    # AI, until something else is chosen in the app. "auto" uses Claude when ANTHROPIC_API_KEY is
    # set, else ChatGPT when OPENAI_API_KEY is, and the offline demo explainer otherwise.
    ai_provider: AIProviderName = AIProviderName.AUTO
    anthropic_api_key: SecretStr | None = None
    # The strongest model: "Think harder" questions, reading maps and literature reviews.
    anthropic_model: str = "claude-opus-5-5"
    # Everything a reader sees about one paper: the Guide, summary, explanations, answers, Find.
    # One model for all of it, because Claude's prompt cache is kept per model: a second model
    # would pay to load the paper again.
    anthropic_reader_model: str = "claude-sonnet-5-6"
    # The background reading notes. The cheapest model: they only help the reader model along.
    anthropic_notes_model: str = "claude-haiku-5-5"
    # Writes the first version of a paper's Guide and summary, which anthropic_reader_model rewrites
    # when the reader presses Go deeper. Unset, anthropic_reader_model writes them from the start.
    anthropic_draft_model: str | None = None
    # The level IntuitRead recommends for each task, or one level for everything the reader sees.
    anthropic_effort: str = "recommended"
    # Literature reviews rate many abstracts. This model goes through all of them first, then
    # anthropic_model rates the strongest again. Name anthropic_model here to have it rate them all.
    anthropic_screen_model: str = "claude-haiku-5-5"
    # The same four jobs and effort when ChatGPT (an OpenAI API key) answers.
    openai_api_key: SecretStr | None = None
    openai_model: str = "gpt-6.3-astra"
    openai_reader_model: str = "gpt-6.2-sol"
    openai_notes_model: str = "gpt-6-luna"
    openai_screen_model: str = "gpt-6-luna"
    openai_effort: str = "recommended"
    # Thinking counts towards this too, so a long paper's reading notes need the room.
    ai_max_output_tokens: int = Field(default=32_000, ge=1_024, le=64_000)
    ai_timeout_seconds: float = Field(default=120.0, gt=0, le=600)
    chat_history_limit: int = Field(default=20, ge=2, le=100)
    # How long Claude keeps a paper in its prompt cache after each use: "5m" or "1h". The hour
    # costs more to write but keeps answers fast between a reader's questions.
    anthropic_cache_ttl: Literal["5m", "1h"] = "1h"
    # Ways to spend less that are switched on (names in app.ai.savings, with commas between them, or
    # "all"), until something else is chosen in the app. Only those that have been checked and
    # accepted (app.ai.savings.ACCEPTED) are on by default.
    ai_savings: str = (
        "five-minutes,think-harder,low-effort,map-picks,overnight,plain-terms,at-once,complete"
    )
    # Lets the reader choose the AI in the app: the model, the effort, a key, or a model of their
    # own (experimental). The server then uses whatever key and address they enter, for everyone,
    # so turn it off before hosting IntuitRead for others.
    own_model_enabled: bool = True
    # What this computer is called from inside the container ("localhost" is the container itself).
    localhost_alias: str | None = None

    # Obsidian vaults, where the reader's notes can be kept up to date (app.services.notes_sync).
    # The desktop app reaches any on this computer. A container only reaches the one that
    # docker-compose.yml puts at OBSIDIAN_VAULT_DIR; OBSIDIAN_VAULT is what it is called outside.
    obsidian_anywhere: bool = False
    obsidian_vault_dir: Path | None = None
    obsidian_vault: str | None = None

    # Paper metadata lookup (reused from Research Atlas).
    arxiv_base_url: str = "https://export.arxiv.org"
    arxiv_pdf_base_url: str = "https://arxiv.org"
    openalex_base_url: str = "https://api.openalex.org"
    # Crossref gives the published details of a paper (venue, volume, pages) by DOI or title.
    # It needs no key. CROSSREF_MAILTO, a contact address, moves requests to its faster pool.
    crossref_base_url: str = "https://api.crossref.org"
    crossref_mailto: str | None = None
    # Where arXiv registers its papers: checks a paper's details when arXiv does not answer.
    datacite_base_url: str = "https://api.datacite.org"
    zotero_base_url: str = "https://api.zotero.org"
    openalex_api_key: SecretStr | None = None
    # Used to check that papers the AI recommends exist. Works without a key; a free key from
    # semanticscholar.org/product/api avoids the shared rate limit.
    semantic_scholar_base_url: str = "https://api.semanticscholar.org"
    semantic_scholar_api_key: SecretStr | None = None
    provider_timeout_seconds: float = Field(default=30.0, gt=0, le=120)
    allow_private_pdf_hosts: bool = False

    @field_validator("anthropic_screen_model", mode="before")
    @classmethod
    def blank_screen_model_is_the_default(cls, value: object) -> object:
        # .env files made from an earlier .env.example have the name with nothing after it.
        if isinstance(value, str) and not value.strip():
            return cls.model_fields["anthropic_screen_model"].default
        return value

    @field_validator(
        "anthropic_api_key",
        "openai_api_key",
        "openalex_api_key",
        "semantic_scholar_api_key",
        "write_api_key",
        "smtp_host",
        "smtp_username",
        "smtp_password",
        "mail_from",
        "google_client_id",
        "google_client_secret",
        "turnstile_site_key",
        "turnstile_secret_key",
        "team_keys_secret",
        "localhost_alias",
        "anthropic_draft_model",
        "obsidian_vault_dir",
        "obsidian_vault",
        mode="before",
    )
    @classmethod
    def blank_is_unset(cls, value: object) -> object:
        if isinstance(value, str) and not value.strip():
            return None
        return value

    @property
    def in_production(self) -> bool:
        return self.app_env is AppEnvironment.PRODUCTION

    @property
    def web_url(self) -> str:
        """Where people open the app."""
        return self.cors_origins[0].rstrip("/")

    @property
    def link_base(self) -> str:
        """What links to the app's pages start with in notes that are kept elsewhere."""
        return self.links_url or self.web_url

    def unsafe_to_host(self) -> list[str]:
        """What has to be set otherwise before other people can reach the app."""
        found = []
        if self.accounts is not AccountsMode.ON:
            found.append("ACCOUNTS must be on, or anyone could read the library")
        if self.own_model_enabled:
            found.append("OWN_MODEL_ENABLED must be false, or one person sets everyone's AI")
        if "://intuitread:intuitread@" in self.database_url:
            found.append("the database needs a password of its own (POSTGRES_PASSWORD)")
        if not self.cors_origins or any(not o.startswith("https://") for o in self.cors_origins):
            found.append("CORS_ORIGINS must be the app's https:// address")
        if self.allow_private_pdf_hosts:
            found.append("ALLOW_PRIVATE_PDF_HOSTS must be false")
        if bool(self.smtp_host) != bool(self.mail_from):
            found.append("SMTP_HOST and MAIL_FROM go together")
        if self.sign_ups is SignUps.OPEN and not self.smtp_host:
            found.append("SIGN_UPS must be invited without SMTP_HOST, as addresses go unchecked")
        if bool(self.google_client_id) != bool(self.google_client_secret):
            found.append("GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET go together")
        if bool(self.turnstile_site_key) != bool(self.turnstile_secret_key):
            found.append("TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY go together")
        if self.team_keys_secret and len(self.team_keys_secret.get_secret_value()) < 32:
            found.append("TEAM_KEYS_SECRET must be at least 32 characters, made at random")
        if unpriced := [model for model in self._models_in_use if model not in PRICES]:
            found.append(
                f"the price of {', '.join(unpriced)} is not in app/ai/pricing.py, so what it costs "
                "would not count towards any limit"
            )
        return found

    @property
    def _models_in_use(self) -> list[str]:
        if self.resolved_ai_provider is AIProviderName.ANTHROPIC:
            names = [
                self.anthropic_model,
                self.anthropic_reader_model,
                self.anthropic_notes_model,
                self.anthropic_screen_model,
                self.anthropic_draft_model or self.anthropic_reader_model,
            ]
        elif self.resolved_ai_provider is AIProviderName.OPENAI:
            names = [
                self.openai_model,
                self.openai_reader_model,
                self.openai_notes_model,
                self.openai_screen_model,
            ]
        else:
            names = []
        return sorted(set(names))

    @property
    def resolved_ai_provider(self) -> AIProviderName:
        if self.ai_provider is not AIProviderName.AUTO:
            return self.ai_provider
        if self.anthropic_api_key:
            return AIProviderName.ANTHROPIC
        return AIProviderName.OPENAI if self.openai_api_key else AIProviderName.DEMO


@lru_cache
def get_settings() -> Settings:
    return Settings()
