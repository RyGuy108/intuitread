"""The AI model setting: Claude, ChatGPT, or a model of the reader's own (experimental)."""

from fastapi import APIRouter, HTTPException, Request, status

from app.ai.base import AIProviderError
from app.ai.custom_explainer import CustomExplainer
from app.ai.hosted_models import CATALOG, LABELS, HostedModels, Provider, Tuning
from app.ai.model_choice import ModelChoice, SavedModel, try_out
from app.ai.model_server import ModelClient, ModelServer, normalize_address, origin
from app.ai.pricing import PRICES
from app.api.deps import ExplainerDep
from app.api.schemas import (
    HostedIn,
    HostedModelOut,
    HostedOut,
    HostedTuning,
    ModelCheckOut,
    ModelFoundOut,
    ModelServerIn,
    ModelSettingsOut,
    ModelTrialOut,
    OwnModelIn,
    OwnModelOut,
)

router = APIRouter(prefix="/ai/model", tags=["ai"])


def _hosted_out(hosted: HostedModels, provider: Provider) -> HostedOut:
    chosen, recommended = hosted.tuning(provider), hosted.recommended(provider)
    listed = {info.id: (info.name, info.note) for info in CATALOG[provider]}
    # Another model can be named in .env; it stays on the list.
    for model in (
        chosen.reader_model,
        chosen.strong_model,
        recommended.reader_model,
        recommended.strong_model,
    ):
        listed.setdefault(model, (model, "set in .env"))
    prices = {model: PRICES.get(model) for model in listed}
    return HostedOut(
        provider=provider,
        label=LABELS[provider],
        key_from=hosted.key_from(provider),
        env_key=hosted.env_key(provider) is not None,
        models=[
            HostedModelOut(
                id=model,
                name=name,
                note=note,
                input_price=price.input if (price := prices[model]) else None,
                output_price=price.output if price else None,
            )
            for model, (name, note) in listed.items()
        ],
        chosen=HostedTuning.model_validate(chosen.model_dump()),
        recommended=HostedTuning.model_validate(recommended.model_dump()),
        small_model=hosted.small_model(provider),
    )


def _settings_out(request: Request, choice: ModelChoice) -> ModelSettingsOut:
    hosted: HostedModels = request.app.state.hosted
    saved = choice.saved
    return ModelSettingsOut(
        enabled=choice.connector.enabled,
        active=choice.own is not None,
        default_provider=choice.default.name,
        hosted=[_hosted_out(hosted, provider) for provider in Provider],
        own=saved
        and OwnModelOut(
            address=saved.address,
            model=saved.model,
            has_key=bool(saved.api_key),
            context_tokens=saved.context_tokens,
            context_used=saved.context_used,
            prepare_ahead=saved.prepare_ahead,
            vision=saved.vision,
            location=saved.location,
        ),
    )


def _printable(key: str) -> str:
    if not (key.isascii() and key.isprintable()):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, "the key has characters a key can't have"
        )
    return key


def _allowed(choice: ModelChoice) -> None:
    if not choice.connector.enabled:
        raise HTTPException(
            status.HTTP_403_FORBIDDEN, "choosing the AI model is turned off on this server"
        )


def _key(choice: ModelChoice, payload: ModelServerIn, address: str) -> str | None:
    if payload.api_key is not None:
        return payload.api_key.strip() or None
    saved = choice.saved
    # A saved key goes only to the server it was entered for.
    if saved is not None and saved.api_key and origin(saved.address) == origin(address):
        return saved.api_key
    return None


async def _connect(
    choice: ModelChoice, payload: ModelServerIn
) -> tuple[ModelClient, ModelServer, str, str | None]:
    _allowed(choice)
    try:
        address = normalize_address(payload.address)
    except ValueError as error:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(error)) from error
    key = _key(choice, payload, address)
    if key is not None:
        _printable(key)
    client = choice.connector.client(key)
    model = (payload.model or "").strip() or None
    try:
        server = await client.connect(address, model, payload.context_tokens)
    except AIProviderError as error:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(error)) from error
    return client, server, address, key


def _found(server: ModelServer) -> dict[str, object]:
    return {
        "server": server.kind,
        "model": server.model,
        "models": server.models,
        "context_used": server.context_tokens,
        "vision": server.vision,
        "location": server.location,
    }


@router.get("", response_model=ModelSettingsOut)
async def model_settings(request: Request, choice: ExplainerDep) -> ModelSettingsOut:
    return _settings_out(request, choice)


@router.post("/find", response_model=ModelFoundOut)
async def find_models(payload: ModelServerIn, choice: ExplainerDep) -> ModelFoundOut:
    """What is at an address: the models it has, and what is known of the chosen one."""
    _, server, _, _ = await _connect(choice, payload)
    return ModelFoundOut.model_validate(_found(server))


@router.post("/check", response_model=ModelCheckOut)
async def check_model(payload: ModelServerIn, choice: ExplainerDep) -> ModelCheckOut:
    """Ask the model two short questions with known answers. Saves nothing."""
    client, server, _, _ = await _connect(choice, payload)
    report = await try_out(CustomExplainer(client, server))
    return ModelCheckOut.model_validate(
        {
            **_found(server),
            "trials": [
                ModelTrialOut(name=t.name, passed=t.passed, detail=t.detail) for t in report.trials
            ],
            "seconds": round(report.seconds, 1),
        }
    )


@router.put("/own", response_model=ModelSettingsOut)
async def use_own_model(
    request: Request, payload: OwnModelIn, choice: ExplainerDep
) -> ModelSettingsOut:
    """Answer with the reader's own model from now on."""
    _, server, address, key = await _connect(choice, payload)
    choice.save(
        SavedModel(
            active=True,
            address=address,
            model=server.model,
            api_key=key,
            context_tokens=payload.context_tokens,
            prepare_ahead=payload.prepare_ahead,
            kind=server.kind,
            base=server.address,
            context_used=server.context_tokens,
            location=server.location,
            vision=server.vision,
            thinking=server.thinking,
        )
    )
    return _settings_out(request, choice)


@router.put("/hosted", response_model=ModelSettingsOut)
async def use_hosted_model(
    request: Request, payload: HostedIn, choice: ExplainerDep
) -> ModelSettingsOut:
    """Answer with Claude or ChatGPT from now on, with these models and this effort. The key is
    checked first, for free. The reader's own model stays filled in for next time."""
    _allowed(choice)
    hosted: HostedModels = request.app.state.hosted
    provider = payload.provider
    entered = None if payload.api_key is None else _printable(payload.api_key.strip())
    key = entered or (hosted.env_key(provider) if entered == "" else hosted.key(provider))
    if key is None:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, f"{LABELS[provider]} needs an API key"
        )
    tuning = Tuning(
        reader_model=payload.reader_model,
        strong_model=payload.strong_model,
        effort=payload.effort.value,
    )
    try:
        await hosted.check(provider, key, tuning)
    except AIProviderError as error:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(error)) from error
    choice.use_hosted(hosted.save(provider, tuning, entered))
    return _settings_out(request, choice)


@router.put("/default", response_model=ModelSettingsOut)
async def use_default_model(request: Request, choice: ExplainerDep) -> ModelSettingsOut:
    """Go back to what .env says, which without a key is demo mode. Everything chosen before
    stays filled in for next time."""
    _allowed(choice)
    hosted: HostedModels = request.app.state.hosted
    if hosted.saved.provider is not None:
        choice.use_hosted(hosted.save(None, None, None))
    else:
        choice.use_default()
    return _settings_out(request, choice)
