"use client";

import { useEffect, useRef, useState } from "react";

import { client, type ModelCheck, type ModelFound, type ModelSettings } from "@/lib/api";
import { CONTEXT_CHOICES, MODEL_PRESETS, parseContext, whereTextGoes } from "@/lib/model-choice";

import { Check, Close } from "./icons";

/**
 * Which AI answers: the one the server is set up with (Claude), or a model of the reader's own.
 * Nothing changes until the reader saves.
 */
export function ModelSettingsDialog({ onClose }: { onClose: () => void }) {
  const [settings, setSettings] = useState<ModelSettings | null>(null);
  const [own, setOwn] = useState(false);
  const [address, setAddress] = useState(MODEL_PRESETS[0].address);
  const [model, setModel] = useState("");
  // Null keeps the saved key.
  const [apiKey, setApiKey] = useState<string | null>(null);
  const [context, setContext] = useState("");
  const [prepareAhead, setPrepareAhead] = useState(false);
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
        setOwn(loaded.active);
        if (!loaded.own) return;
        setAddress(loaded.own.address);
        setModel(loaded.own.model);
        setContext(loaded.own.context_tokens ? String(loaded.own.context_tokens) : "");
        setPrepareAhead(loaded.own.prepare_ahead);
      },
      (caught: Error) => setError(caught.message),
    );
  }, []);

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
        own
          ? client.useOwnModel({ ...server, model: model.trim(), prepare_ahead: prepareAhead })
          : client.useDefaultModel(),
      onClose,
    );

  const defaultName = settings?.default_provider === "demo" ? "Demo mode" : "Claude";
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
              <label>
                <input type="radio" name="model-choice" checked={!own} onChange={() => setOwn(false)} />
                <span>
                  <strong>{defaultName}</strong> {defaultName === "Claude" && "(recommended)"}
                  <small>
                    {defaultName === "Claude"
                      ? `${settings.default_model ?? "Claude"}, billed to the key in your .env file. The most accurate choice for long papers, equations and figures.`
                      : "Placeholder answers. Add ANTHROPIC_API_KEY to your .env file to use Claude."}
                  </small>
                </span>
              </label>
              <label className={settings.enabled ? "" : "disabled"}>
                <input
                  type="radio"
                  name="model-choice"
                  checked={own}
                  disabled={!settings.enabled}
                  onChange={() => setOwn(true)}
                />
                <span>
                  <strong>Your own model</strong> (experimental)
                  <small>
                    {settings.enabled
                      ? "A model on your computer, such as one in Ollama or LM Studio, or a hosted one you have a key for."
                      : "Turned off on this server."}
                  </small>
                </span>
              </label>
            </fieldset>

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
                    {!settings.active && defaultName === "Claude" && (
                      <li>Claude reads each paper as it is added, so switch before you add one you want to keep off the internet.</li>
                    )}
                    <li>
                      Smaller models make more mistakes, most of all with equations and long papers. Quotes are still checked against the
                      paper, but explanations are not.
                    </li>
                    {known?.vision === false && <li>This model can&rsquo;t read images, so Snip won&rsquo;t work on figures or equations.</li>}
                    <li>If your model fails, you see the error. IntuitRead never switches to Claude on its own.</li>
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
              <button type="submit" className="button primary" disabled={busy !== null || (own && (!address.trim() || !model.trim()))}>
                {busy === "save" ? "Saving…" : own ? "Use this model" : `Use ${defaultName === "Claude" ? "Claude" : "demo mode"}`}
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
