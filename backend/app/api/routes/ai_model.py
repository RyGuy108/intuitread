"""The AI model setting: Claude, ChatGPT, or a model of the reader's own (experimental)."""

from html import escape

from fastapi import APIRouter, HTTPException, Request, status
from fastapi.responses import HTMLResponse

from app.ai.base import AIProviderError
from app.ai.chatgpt_plan import SignInError
from app.ai.custom_explainer import CustomExplainer
from app.ai.hosted_models import (
    LABELS,
    HostedModels,
    KeyChange,
    KeyChangeError,
    Provider,
    Tuning,
    env_key_id,
)
from app.ai.model_choice import ModelChoice, SavedModel, try_out
from app.ai.model_server import ModelClient, ModelServer, normalize_address, origin
from app.ai.pricing import PRICES
from app.ai.savings import SAVINGS, Savings
from app.api.deps import ExplainerDep, SessionDep
from app.api.schemas import (
    HostedIn,
    HostedKeyOut,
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
    PlanOut,
    PlanSignInIn,
    PlanSignInOut,
    SavingOut,
    SavingsIn,
)
from app.api.security import runs_this_app
from app.core.config import SETTINGS_FILE
from app.services.ai_costs import spent_by_key

router = APIRouter(prefix="/ai/model", tags=["ai"])
# Where OpenAI's page sends the browser back to. That visit can't carry the write key; the state in
# its address, which only the page this app opened knows, takes its place.
callback_router = APIRouter(tags=["ai"])
LOOPBACK = {"localhost", "127.0.0.1", "::1"}


def _hosted_out(hosted: HostedModels, provider: Provider) -> HostedOut:
    chosen, recommended = hosted.tuning(provider), hosted.recommended(provider)
    paying = hosted.paying(provider)
    listed = {info.id: (info.name, info.note) for info in hosted.models(provider)}
    # Another model can be named in .env; it stays on the list.
    for model in (
        chosen.reader_model,
        chosen.strong_model,
        recommended.reader_model,
        recommended.strong_model,
    ):
        listed.setdefault(model, (model, f"set in {SETTINGS_FILE}"))
    on_plan = provider is Provider.CHATGPT
    prices = {model: None if on_plan else PRICES.get(model) for model in listed}
    return HostedOut(
        provider=provider,
        label=LABELS[provider],
        key_from=hosted.key_from(provider),
        keys=[
            HostedKeyOut(
                id=key.id,
                name=key.name,
                env=key.id == env_key_id(provider),
                pays=key.id == paying.id,
                problem=hosted.troubles.of(key.id),
            )
            for key in hosted.keys(provider)
        ]
        if paying is not None and runs_this_app()
        else [],
        use_others=hosted.saved.use_others.get(provider),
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


def _local(request: Request) -> bool:
    """Whether the app is open in a browser on the computer it runs on."""
    return request.url.hostname in LOOPBACK


def _plan_out(request: Request, hosted: HostedModels) -> PlanOut:
    account = hosted.plan.account
    return PlanOut(
        available=_local(request),
        signed_in=account.tokens is not None,
        email=account.email,
        known=account.client_id is not None,
        notice=hosted.plan.notice,
    )


def _savings_out(savings: Savings) -> list[SavingOut]:
    return [
        SavingOut(
            id=saving.value,
            number=info.number,
            title=info.title,
            change=info.change,
            try_it=info.try_it,
            watch_for=info.watch_for,
            on=saving in savings,
        )
        for saving, info in SAVINGS.items()
    ]


def _settings_out(request: Request, choice: ModelChoice) -> ModelSettingsOut:
    hosted: HostedModels = request.app.state.hosted
    if not runs_this_app():
        # What it is set to is the owner's, down to the account they signed in to ChatGPT with.
        nothing = PlanOut(available=False, signed_in=False, email=None, known=False, notice=None)
        return ModelSettingsOut(
            enabled=False,
            active=choice.own is not None,
            default_provider=choice.default.name,
            hosted=[_hosted_out(hosted, provider) for provider in Provider],
            plan=nothing,
            own=None,
            savings=[],
        )
    saved = choice.saved
    return ModelSettingsOut(
        enabled=choice.connector.enabled,
        active=choice.own is not None,
        default_provider=choice.default.name,
        hosted=[_hosted_out(hosted, provider) for provider in Provider],
        plan=_plan_out(request, hosted),
        own=saved
        and OwnModelOut(
            address=saved.address,
            model=saved.model,
            has_key=bool(saved.api_key),
            context_tokens=saved.context_tokens,
            context_used=saved.context_used,
            vision=saved.vision,
            location=saved.location,
        ),
        savings=_savings_out(hosted.savings),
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


@router.put("/savings", response_model=ModelSettingsOut)
async def choose_savings(
    request: Request, payload: SavingsIn, choice: ExplainerDep
) -> ModelSettingsOut:
    """Switch on these ways to spend less, and no others, from the next request on."""
    _allowed(choice)
    hosted: HostedModels = request.app.state.hosted
    hosted.savings.choose(payload.on)
    return _settings_out(request, choice)


@router.get("/keys/spent", response_model=dict[str, float])
async def keys_spent(session: SessionDep) -> dict[str, float]:
    """What each key paid this month, in dollars, by the key's id."""
    return await spent_by_key(session) if runs_this_app() else {}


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
    if provider is Provider.CHATGPT:
        return await _use_plan(request, payload, choice)
    entered = _printable((payload.api_key or "").strip())
    change = KeyChange(
        add=entered or None,
        name=payload.key_name,
        remove=payload.remove_keys,
        rename=payload.rename_keys,
        paying=payload.paying,
        use_others=payload.use_others,
    )
    try:
        paying = hosted.paying(provider, hosted.changed(provider, change))
    except KeyChangeError as error:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(error)) from error
    if paying is None:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, f"{LABELS[provider]} needs an API key"
        )
    tuning = Tuning(
        reader_model=payload.reader_model,
        strong_model=payload.strong_model,
        effort=payload.effort.value,
    )
    try:
        # Any new key is checked, also when it is only there for when another can't pay.
        for key in dict.fromkeys((paying.key, entered or paying.key)):
            await hosted.check(provider, key, tuning)
    except AIProviderError as error:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(error)) from error
    choice.use_hosted(hosted.save(provider, tuning, change))
    return _settings_out(request, choice)


async def _use_plan(request: Request, payload: HostedIn, choice: ModelChoice) -> ModelSettingsOut:
    hosted: HostedModels = request.app.state.hosted
    if hosted.plan.account.tokens is None:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "sign in with ChatGPT first")
    tuning = Tuning(
        reader_model=payload.reader_model,
        strong_model=payload.strong_model,
        effort=payload.effort.value,
    )
    try:
        await hosted.check_plan(tuning)
    except AIProviderError as error:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(error)) from error
    hosted.plan.notice = None
    choice.use_hosted(hosted.save(Provider.CHATGPT, tuning))
    return _settings_out(request, choice)


@router.post("/chatgpt/sign-in", response_model=PlanSignInOut)
async def sign_in_with_chatgpt(
    request: Request, payload: PlanSignInIn, choice: ExplainerDep
) -> PlanSignInOut:
    """Start signing in, to use the reader's ChatGPT plan. The page to open is OpenAI's."""
    _allowed(choice)
    if not _local(request):
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            "signing in with ChatGPT works only on the computer IntuitRead runs on",
        )
    hosted: HostedModels = request.app.state.hosted
    back = f"http://127.0.0.1:{request.url.port or 80}/auth/callback"
    return PlanSignInOut(url=hosted.plan.begin(back, new_account=payload.new_account))


@router.post("/chatgpt/sign-out", response_model=ModelSettingsOut)
async def sign_out_of_chatgpt(request: Request, choice: ExplainerDep) -> ModelSettingsOut:
    """Forget the sign-in. If the plan was answering, questions fail until the reader signs in
    again or chooses another AI: nothing moves to another company, or to a key, by itself."""
    _allowed(choice)
    hosted: HostedModels = request.app.state.hosted
    await hosted.plan.sign_out()
    return _settings_out(request, choice)


@callback_router.get("/auth/callback", response_class=HTMLResponse, include_in_schema=False)
async def signed_in_with_chatgpt(request: Request, choice: ExplainerDep) -> HTMLResponse:
    _allowed(choice)
    hosted: HostedModels = request.app.state.hosted
    try:
        await hosted.plan.finish(request.query_params)
    except SignInError as error:
        return _page("Not signed in", str(error), status.HTTP_400_BAD_REQUEST)
    return _page("You are signed in", "Close this tab and go back to IntuitRead to finish.")


def _page(title: str, text: str, status_code: int = status.HTTP_200_OK) -> HTMLResponse:
    return HTMLResponse(
        "<!doctype html><html lang=en><meta charset=utf-8>"
        f"<title>{escape(title)} - IntuitRead</title>"
        "<style>body{font:16px/1.5 system-ui,sans-serif;max-width:28rem;margin:20vh auto;"
        "padding:0 1rem;color-scheme:light dark}h1{font-size:1.4rem}</style>"
        f"<h1>{escape(title)}</h1><p>{escape(text)}</p></html>",
        status_code=status_code,
        headers={
            "Cache-Control": "no-store",
            "Referrer-Policy": "no-referrer",
            "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
        },
    )


@router.put("/default", response_model=ModelSettingsOut)
async def use_default_model(request: Request, choice: ExplainerDep) -> ModelSettingsOut:
    """Go back to what .env says, which without a key is demo mode. Everything chosen before
    stays filled in for next time."""
    _allowed(choice)
    hosted: HostedModels = request.app.state.hosted
    if hosted.saved.provider is not None:
        choice.use_hosted(hosted.save(None, None))
    else:
        choice.use_default()
    return _settings_out(request, choice)
