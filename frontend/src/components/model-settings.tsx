"use client";

import { type ReactNode, useEffect, useRef, useState } from "react";

import {
  client,
  type Effort,
  type Hosted,
  type HostedProvider,
  type HostedTuning,
  type ModelCheck,
  type ModelFound,
  type ModelSettings,
  type Plan,
} from "@/lib/api";
import { CONTEXT_CHOICES, dearer, EFFORTS, MODEL_PRESETS, modelLabel, parseContext, PLAN_USAGE_URL, whereTextGoes } from "@/lib/model-choice";
import { modelName } from "@/lib/paper-cost";

import { Check, Close } from "./icons";

const PICKS: Record<HostedProvider, { name: string; about: string; keys?: string; where?: string }> = {
  anthropic: {
    name: "Claude",
    about: "Anthropic's models. IntuitRead's instructions to the AI were written for these.",
    keys: "https://platform.claude.com/settings/keys",
    where: "platform.claude.com",
  },
  chatgpt: {
    name: "ChatGPT, with your plan",
    about: "OpenAI's models, on your ChatGPT Plus or Pro plan. You sign in, and your use counts toward the plan's limits.",
  },
  openai: {
    name: "ChatGPT, with an API key",
    about: "OpenAI's models, billed by use to an OpenAI API key.",
    keys: "https://platform.openai.com/api-keys",
    where: "platform.openai.com",
  },
};

type Choice = HostedProvider | "own";

/** A provider's settings as edited so far. `key`: null keeps the one it has. */
interface HostedEdit {
  tuning: HostedTuning;
  key: string | null;
}

/**
 * Which AI answers: Claude, ChatGPT or a model of the reader's own, with the model and effort of the
 * first two. Nothing changes until the reader saves.
 */
export function ModelSettingsDialog({ onClose }: { onClose: () => void }) {
  const [settings, setSettings] = useState<ModelSettings | null>(null);
  const [choice, setChoice] = useState<Choice>("anthropic");
  const [edits, setEdits] = useState<Partial<Record<HostedProvider, HostedEdit>>>({});
  const [address, setAddress] = useState(MODEL_PRESETS[0].address);
  const [model, setModel] = useState("");
  // Null keeps the saved key.
  const [apiKey, setApiKey] = useState<string | null>(null);
  const [context, setContext] = useState("");
  const [prepareAhead, setPrepareAhead] = useState(false);
  const [planBackground, setPlanBackground] = useState(false);
  // OpenAI's sign-in page is open in another tab.
  const [signingIn, setSigningIn] = useState(false);
  const [found, setFound] = useState<ModelFound | null>(null);
  const [check, setCheck] = useState<ModelCheck | null>(null);
  const [busy, setBusy] = useState<"find" | "check" | "save" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const dialog = useRef<HTMLDivElement>(null);
  // Answers to an earlier address or model must not be shown against a later one.
  const asked = useRef(0);

  useEffect(() => {
    dialog.current?.focus();
    client.modelSettings().then(
      (loaded) => {
        setSettings(loaded);
        setChoice(loaded.active ? "own" : loaded.hosted.find((hosted) => hosted.provider === loaded.default_provider)?.provider ?? "anthropic");
        setEdits(Object.fromEntries(loaded.hosted.map((hosted) => [hosted.provider, { tuning: hosted.chosen, key: null }])));
        setPlanBackground(loaded.plan.background);
        if (!loaded.own) return;
        setAddress(loaded.own.address);
        setModel(loaded.own.model);
        setContext(loaded.own.context_tokens ? String(loaded.own.context_tokens) : "");
        setPrepareAhead(loaded.own.prepare_ahead);
      },
      (caught: Error) => setError(caught.message),
    );
  }, []);

  // Wait for the reader to come back from OpenAI's page, which ends in the other tab.
  useEffect(() => {
    if (!signingIn) return;
    let stopped = false;
    const timer = window.setInterval(() => {
      client.modelSettings().then(
        (loaded) => {
          if (stopped || !(loaded.plan.signed_in || loaded.plan.notice)) return;
          setSettings(loaded);
          setSigningIn(false);
          // The plan has said which models it has.
          const plan = loaded.hosted.find((hosted) => hosted.provider === "chatgpt");
          if (plan) setEdits((current) => ({ ...current, chatgpt: { tuning: plan.chosen, key: null } }));
        },
        () => undefined, // asked again shortly
      );
    }, 1500);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [signingIn]);

  async function signIn(newAccount: boolean) {
    setError(null);
    // Opened at the click: a tab opened after waiting for the server counts as a pop-up.
    const tab = window.open("", "_blank");
    try {
      const { url } = await client.signInWithChatGPT(newAccount);
      if (!tab) throw new Error("Your browser blocked the sign-in page. Allow pop-ups for IntuitRead and try again.");
      tab.opener = null;
      tab.location.href = url;
      setSettings((current) => current && { ...current, plan: { ...current.plan, notice: null } });
      setSigningIn(true);
    } catch (caught) {
      tab?.close();
      setError((caught as Error).message);
    }
  }

  const signOut = () => run("save", client.signOutOfChatGPT, setSettings);

  /** Something the results depend on was changed. */
  function changed() {
    asked.current += 1;
    setCheck(null);
    setError(null);
    setBusy(null);
  }

  function changeAddress(next: string) {
    changed();
    setAddress(next);
    setFound(null);
  }

  const server = {
    address: address.trim(),
    model: model.trim() || undefined,
    api_key: apiKey ?? undefined,
    context_tokens: parseContext(context) ?? undefined,
  };

  async function run<T>(kind: "find" | "check" | "save", work: () => Promise<T>, done: (result: T) => void) {
    const turn = ++asked.current;
    setBusy(kind);
    setError(null);
    try {
      const result = await work();
      if (turn === asked.current) done(result);
    } catch (caught) {
      if (turn === asked.current) setError((caught as Error).message);
    } finally {
      if (turn === asked.current) setBusy(null);
    }
  }

  const find = () =>
    run("find", () => client.findModels({ ...server, model: undefined }), (result) => {
      setFound(result);
      if (!result.models.includes(model.trim())) {
        setModel(result.model);
        setCheck(null);
      }
    });

  const tryOut = () =>
    run("check", () => client.checkModel(server), (result) => {
      setCheck(result);
      setFound(result);
      setModel(result.model);
    });

  const save = () =>
    run(
      "save",
      () =>
        choice === "own" || !edit
          ? client.useOwnModel({ ...server, model: model.trim(), prepare_ahead: prepareAhead })
          : client.useHostedModel({ provider: choice, ...edit.tuning, api_key: edit.key ?? undefined, background: planBackground }),
      onClose,
    );

  const own = choice === "own";
  const hosted = settings?.hosted.find((found) => found.provider === choice);
  const edit = choice === "own" ? undefined : edits[choice];
  const changeHosted = (provider: HostedProvider, next: HostedEdit) => {
    setError(null);
    setEdits((current) => ({ ...current, [provider]: next }));
  };
  // Claude or ChatGPT reads papers as they are added.
  const nowHosted =
    settings?.active || (settings?.default_provider === "chatgpt" && !settings.plan.background)
      ? undefined
      : settings?.hosted.find((found) => found.provider === settings.default_provider);
  const saved = settings?.own;
  const known = check ?? (found?.model === model.trim() ? found : null);
  const location = known?.location ?? (saved?.address === address.trim() && saved.model === model.trim() ? saved.location : null);
  const failed = check?.trials.filter((trial) => !trial.passed).length ?? 0;

  return (
    <div
      className="modalBackdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialog}
        tabIndex={-1}
        className="detailsDialog modelDialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="model-title"
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            onClose();
          }
        }}
      >
        <div className="equationHead">
          <h2 id="model-title">AI model</h2>
          <button type="button" className="iconButton small" onClick={onClose} aria-label="Close">
            <Close />
          </button>
        </div>

        {settings && (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <fieldset className="modelPick">
              <legend className="visuallyHidden">Which AI answers</legend>
              {settings.hosted.map(({ provider }) => (
                <label key={provider} className={settings.enabled ? "" : "disabled"}>
                  <input
                    type="radio"
                    name="model-choice"
                    checked={choice === provider}
                    disabled={!settings.enabled}
                    onChange={() => {
                      changed();
                      setChoice(provider);
                    }}
                  />
                  <span>
                    <strong>{PICKS[provider].name}</strong> {provider === "anthropic" && "(recommended)"}
                    <small>{PICKS[provider].about}</small>
                  </span>
                </label>
              ))}
              <label className={settings.enabled ? "" : "disabled"}>
                <input
                  type="radio"
                  name="model-choice"
                  checked={own}
                  disabled={!settings.enabled}
                  onChange={() => {
                    changed();
                    setChoice("own");
                  }}
                />
                <span>
                  <strong>Your own model</strong> (experimental)
                  <small>
                    {settings.enabled
                      ? "A model on your computer, such as one in Ollama or LM Studio, or a hosted one you have a key for."
                      : "Choosing the AI model is turned off on this server."}
                  </small>
                </span>
              </label>
            </fieldset>

            {settings.default_provider === "demo" && !settings.active && (
              <p className="hint modelNow">Now in demo mode: answers are placeholders until you set one of these up.</p>
            )}

            {choice === "chatgpt" && (
              <PlanAccount
                plan={settings.plan}
                waiting={signingIn}
                disabled={!settings.enabled || busy !== null}
                onSignIn={(newAccount) => void signIn(newAccount)}
                onCancel={() => setSigningIn(false)}
                onSignOut={() => void signOut()}
              />
            )}
            {hosted && edit && (choice !== "chatgpt" || settings.plan.signed_in) && (
              <HostedFields hosted={hosted} edit={edit} disabled={!settings.enabled} onChange={(next) => changeHosted(hosted.provider, next)}>
                {choice === "chatgpt" && (
                  <label className="wide modelToggle">
                    <input type="checkbox" checked={planBackground} onChange={(event) => setPlanBackground(event.target.checked)} />
                    <span>
                      Let IntuitRead use my plan in the background
                      <small>
                        It then prepares each paper as you add it, so the Guide, summary and answers come sooner. Off, it uses your plan
                        only when you ask for something.
                      </small>
                    </span>
                  </label>
                )}
              </HostedFields>
            )}

            {own && (
              <div className="detailsForm">
                <div className="wide modelPresets" role="group" aria-label="Fill in the address for">
                  {MODEL_PRESETS.map((preset) => (
                    <button
                      key={preset.name}
                      type="button"
                      className="button small"
                      aria-pressed={address.trim() === preset.address}
                      onClick={() => changeAddress(preset.address)}
                    >
                      {preset.name}
                    </button>
                  ))}
                </div>
                <label className="wide">
                  <span>Address</span>
                  <input
                    value={address}
                    onChange={(event) => changeAddress(event.target.value)}
                    maxLength={500}
                    spellCheck={false}
                    placeholder="http://localhost:11434"
                    required
                  />
                  <small>For a hosted model, the base URL of its OpenAI-compatible API, usually ending in /v1.</small>
                </label>
                <label className="wide">
                  <span>API key</span>
                  <input
                    type="password"
                    autoComplete="off"
                    value={apiKey ?? ""}
                    onChange={(event) => {
                      changed();
                      setApiKey(event.target.value);
                    }}
                    maxLength={1000}
                    placeholder={saved?.has_key && apiKey === null ? "Saved. Type to replace it." : "Not needed for a model on your computer"}
                  />
                  {saved?.has_key && apiKey === null && (
                    <small>
                      <button type="button" className="textButton" onClick={() => setApiKey("")}>
                        Remove the saved key
                      </button>
                    </small>
                  )}
                </label>
                <div className="wide modelName">
                  <label>
                    <span>Model</span>
                    <input
                      value={model}
                      onChange={(event) => {
                        changed();
                        setModel(event.target.value);
                      }}
                      list="found-models"
                      maxLength={300}
                      spellCheck={false}
                      placeholder="qwen3:4b"
                      required
                    />
                  </label>
                  <datalist id="found-models">{found?.models.map((name) => <option key={name} value={name} />)}</datalist>
                  <button type="button" className="button" disabled={!address.trim() || busy !== null} onClick={() => void find()}>
                    {busy === "find" ? "Looking…" : "Find models"}
                  </button>
                </div>
                {found && !check && (
                  <p className="wide lookupFound" role="status">
                    Found {found.models.length} {found.models.length === 1 ? "model" : "models"}
                    {found.models.length > 0 && `: ${found.models.slice(0, 6).join(", ")}${found.models.length > 6 ? " and more" : ""}`}.
                  </p>
                )}
                <label className="wide">
                  <span>Context size</span>
                  <select
                    value={context}
                    onChange={(event) => {
                      changed();
                      setContext(event.target.value);
                    }}
                  >
                    <option value="">Automatic{known ? ` (${known.context_used.toLocaleString("en-US")} tokens)` : ""}</option>
                    {context && !CONTEXT_CHOICES.includes(Number(context)) && <option value={context}>{context} tokens</option>}
                    {CONTEXT_CHOICES.map((tokens) => (
                      <option key={tokens} value={tokens}>
                        {tokens.toLocaleString("en-US")} tokens
                      </option>
                    ))}
                  </select>
                  <small>
                    How much the model reads at once. A 15-page paper needs about 16,000 to 32,000. More uses more memory. In LM Studio,
                    also load the model with this size.
                  </small>
                </label>
                <label className="wide modelToggle">
                  <input type="checkbox" checked={prepareAhead} onChange={(event) => setPrepareAhead(event.target.checked)} />
                  <span>
                    Prepare papers as soon as they are added
                    <small>Off, the Guide and summary are written when you ask for them. On a laptop, preparing a paper can take many minutes.</small>
                  </span>
                </label>

                <div className="wide modelTest">
                  <button type="button" className="button" disabled={!address.trim() || busy !== null} onClick={() => void tryOut()}>
                    {busy === "check" ? "Testing…" : "Test this model"}
                  </button>
                  <p className="hint" role="status">
                    {busy === "check"
                      ? "Asking it two questions about a short sample text. The first answer can take a few minutes while the model loads."
                      : check
                        ? `${failed ? `${failed} of ${check.trials.length} checks failed` : "Passed all checks"} in ${Math.max(1, Math.round(check.seconds))} s. This is a short, easy text: on a full paper a model is much slower and makes more mistakes.`
                        : "Asks two questions with known answers about a short sample text."}
                  </p>
                  {check && (
                    <ul>
                      {check.trials.map((trial) => (
                        <li key={trial.name} className={trial.passed ? "passed" : "failed"}>
                          {trial.passed ? <Check /> : <Close />}
                          <span>
                            <span className="visuallyHidden">{trial.passed ? "Passed: " : "Failed: "}</span>
                            {trial.name}
                            {!trial.passed && trial.detail && <small>{trial.detail}</small>}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="wide modelLimits">
                  <h3>Before you switch</h3>
                  <ul>
                    <li>{whereTextGoes(location)}</li>
                    {nowHosted && (
                      <li>{nowHosted.label} reads each paper as it is added, so switch before you add one you want to keep off the internet.</li>
                    )}
                    <li>
                      Smaller models make more mistakes, most of all with equations and long papers. Quotes are still checked against the
                      paper, but explanations are not.
                    </li>
                    {known?.vision === false && <li>This model can&rsquo;t read images, so Snip won&rsquo;t work on figures or equations.</li>}
                    <li>If your model fails, you see the error. IntuitRead never switches to Claude or ChatGPT on its own.</li>
                  </ul>
                </div>
              </div>
            )}

            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            <div className="detailsActions">
              <button type="button" className="button" onClick={onClose}>
                Cancel
              </button>
              <button type="submit" className="button primary" disabled={busy !== null || !settings.enabled || (own ? !address.trim() || !model.trim() : !edit || !hosted || !hasKey(hosted, edit))}>
                {busy === "save" ? (own ? "Saving…" : choice === "chatgpt" ? "Checking…" : "Checking the key…") : own ? "Use this model" : `Use ${hosted?.label ?? "it"}`}
              </button>
            </div>
          </form>
        )}
        {!settings && error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}

/** Signing in with ChatGPT, and who is signed in. */
function PlanAccount({
  plan,
  waiting,
  disabled,
  onSignIn,
  onCancel,
  onSignOut,
}: {
  plan: Plan;
  waiting: boolean;
  disabled: boolean;
  onSignIn: (newAccount: boolean) => void;
  onCancel: () => void;
  onSignOut: () => void;
}) {
  const usage = (
    <a href={PLAN_USAGE_URL} target="_blank" rel="noreferrer">
      Manage usage
    </a>
  );
  return (
    <div className="planAccount" role="status">
      {plan.notice && <p className="error">{plan.notice}</p>}
      {plan.signed_in ? (
        <>
          <p>
            Signed in to ChatGPT{plan.email && <> as {plan.email}</>}. What you ask IntuitRead uses your ChatGPT plan, up to its limits.{" "}
            {usage}
          </p>
          <button type="button" className="textButton" disabled={disabled} onClick={onSignOut}>
            Sign out of ChatGPT
          </button>
        </>
      ) : waiting ? (
        <>
          <p>Finish signing in on the ChatGPT page that opened. This page updates by itself.</p>
          <button type="button" className="textButton" onClick={onCancel}>
            Cancel
          </button>
        </>
      ) : plan.available ? (
        <>
          <button type="button" className="button" disabled={disabled} onClick={() => onSignIn(false)}>
            Continue with ChatGPT
          </button>
          {plan.known && (
            <button type="button" className="textButton" disabled={disabled} onClick={() => onSignIn(true)}>
              Use a different account
            </button>
          )}
          <p className="hint">
            The sign-in and your email address are kept on this computer. IntuitRead can&rsquo;t see your ChatGPT conversations. When you use
            it, paper text, notes and questions are sent to OpenAI.
          </p>
        </>
      ) : (
        <p className="hint">This works only on the computer IntuitRead runs on. Open IntuitRead there at its localhost address, or use an API key.</p>
      )}
    </div>
  );
}

/** Whether there will be a key once these edits are saved. */
function hasKey(hosted: Hosted, edit: HostedEdit): boolean {
  if (edit.key === null) return hosted.key_from !== null;
  return edit.key.trim() !== "" || hosted.env_key;
}

/** The models, effort and key of Claude or ChatGPT. */
function HostedFields({
  hosted,
  edit,
  disabled,
  onChange,
  children,
}: {
  hosted: Hosted;
  edit: HostedEdit;
  disabled: boolean;
  onChange: (edit: HostedEdit) => void;
  children?: ReactNode;
}) {
  const { tuning, key } = edit;
  const { recommended } = hosted;
  const tune = (change: Partial<HostedTuning>) => onChange({ ...edit, tuning: { ...tuning, ...change } });
  const changedFrom = (Object.keys(recommended) as Array<keyof HostedTuning>).some((name) => tuning[name] !== recommended[name]);
  const more = dearer(hosted, tuning);
  const { keys, where } = PICKS[hosted.provider];
  const onPlan = hosted.provider === "chatgpt";
  const maker = hosted.provider === "anthropic" ? "Anthropic" : "OpenAI";
  return (
    <fieldset className="detailsForm hostedFields" disabled={disabled}>
      <legend className="visuallyHidden">{hosted.label} settings</legend>
      <label className="wide">
        <span>Model for reading papers</span>
        <select value={tuning.reader_model} onChange={(event) => tune({ reader_model: event.target.value })}>
          {hosted.models.map((model) => (
            <option key={model.id} value={model.id}>
              {modelLabel(model, recommended.reader_model)}
            </option>
          ))}
        </select>
        <small>
          Writes the Guide, summary, explanations and answers.{" "}
          {onPlan ? "Stronger models use up a plan sooner." : <>Prices are per million tokens; a page is about 1,400. {more}</>}
        </small>
      </label>
      <label className="wide">
        <span>Model for harder work</span>
        <select value={tuning.strong_model} onChange={(event) => tune({ strong_model: event.target.value })}>
          {hosted.models.map((model) => (
            <option key={model.id} value={model.id}>
              {modelLabel(model, recommended.strong_model)}
            </option>
          ))}
        </select>
        <small>For Think harder, reading maps and literature reviews.</small>
      </label>
      <label className="wide">
        <span>Effort</span>
        <select value={tuning.effort} onChange={(event) => tune({ effort: event.target.value as Effort })}>
          {EFFORTS.map(({ value, label }) => (
            <option key={value} value={value}>
              {label}
              {value === recommended.effort && value !== "recommended" ? ", set in .env" : ""}
            </option>
          ))}
        </select>
        <small>
          {tuning.effort === "recommended"
            ? "How long the AI thinks before it answers. Recommended is medium for most work, high for Think harder and low for the many quick ratings in a literature review."
            : `How long the AI thinks before it answers. This level is used for everything you see, Think harder included. Higher levels take longer and ${onPlan ? "use more of your plan" : "cost more"}, often for little gain.`}{" "}
          Background notes stay on {modelName(hosted.small_model)}.
        </small>
      </label>
      {changedFrom && (
        <div className="wide">
          <button type="button" className="textButton" onClick={() => tune(recommended)}>
            Use the recommended settings
          </button>
        </div>
      )}
      {children}
      {!onPlan && (
        <label className="wide">
          <span>API key</span>
          <input
            type="password"
            autoComplete="off"
            value={key ?? ""}
            onChange={(event) => onChange({ ...edit, key: event.target.value })}
            maxLength={1000}
            placeholder={
              key !== null || !hosted.key_from
                ? hosted.env_key
                  ? "Using the key in your .env file"
                  : "Paste your key"
                : hosted.key_from === "app"
                  ? "Saved. Type to replace it."
                  : "Using the key in your .env file"
            }
          />
          <small>
            {hosted.key_from === "app" && key === null ? (
              <button type="button" className="textButton" onClick={() => onChange({ ...edit, key: "" })}>
                Remove the saved key
              </button>
            ) : (
              <>
                Get one at{" "}
                <a href={keys} target="_blank" rel="noreferrer">
                  {where}
                </a>
                . It is kept on this computer and sent only to {maker}, which bills your use to it.
              </>
            )}
          </small>
        </label>
      )}
      <p className="wide hint">
        Paper text, notes and questions are sent to {maker}. Guides and summaries already
        written stay as they are.
      </p>
    </fieldset>
  );
}
