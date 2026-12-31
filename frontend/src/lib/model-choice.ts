import type { AIStatus, Effort, EffortLevel, Hosted, HostedModel, HostedTuning, KeyChange, ModelLocation, Saving } from "./api";
import { modelName } from "./paper-cost";

/** Where ChatGPT shows how much of a plan is used, and by which apps. */
export const PLAN_USAGE_URL = "https://chatgpt.com/settings/usage";

export const EFFORTS: Array<{ value: Effort; label: string }> = [
  { value: "recommended", label: "Recommended: set for each task" },
  { value: "low", label: "Low: quickest and cheapest" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
  { value: "xhigh", label: "Extra high" },
  { value: "max", label: "Max: slowest and dearest" },
];

const EFFORT_NAMES: Record<EffortLevel, string> = { low: "low", medium: "medium", high: "high", xhigh: "extra high", max: "max" };

/** "Sonnet 5.6, medium effort", for the line above a chat. Null when nothing can be tweaked there. */
export function answeredBy(status: AIStatus | null): string | null {
  if (!status?.model) return null;
  const model = status.effort ? `${modelName(status.model)}, ${EFFORT_NAMES[status.effort]} effort` : modelName(status.model);
  return status.paid_by ? `${model}, paid by ${status.paid_by}` : model;
}

/** What the model for harder work does, which depends on the savings that hand its work to the reading model. */
export function strongFor(savings: Saving[]): string {
  const on = new Set(savings.filter((saving) => saving.on).map((saving) => saving.id));
  const tasks = [
    ...(on.has("think-harder") ? [] : ["Think harder"]),
    on.has("map-picks") ? "planning and rating literature reviews" : "reading maps and literature reviews",
    "chats about your library, reviews and maps",
  ];
  return `For ${tasks.join("; ")}.`;
}

/** What ticking "Think harder" does, for its tooltip. */
export function hardHint(status: AIStatus | null): string {
  const model = status?.strong_model ? modelName(status.strong_model) : "the strongest model";
  const effort = status?.hard_effort && status.hard_effort !== status.effort ? ` with ${EFFORT_NAMES[status.hard_effort]} effort` : "";
  if (status?.strong_model && status.strong_model === status.model) {
    return `Tick to have ${model} answer this one question${effort}. Best for proofs, hard derivations and weighing up a method. Slower, and may cost a little more.`;
  }
  return `Tick to have ${model} answer this one question${effort}. Best for proofs, hard derivations and weighing up a method. Slower, and usually costs several times as much.`;
}

const price = (dollars: number) => `$${dollars < 1 ? dollars.toFixed(2) : dollars}`;

/** A model in a list: "Sonnet 5.6 (balanced, $2 in, $10 out)". */
export function modelLabel(model: HostedModel, recommended: string): string {
  const cost = model.input_price !== null && model.output_price !== null ? `, ${price(model.input_price)} in, ${price(model.output_price)} out` : "";
  const about = `${model.note}${cost}`;
  return `${model.name}${model.id === recommended ? ", recommended" : ""}${about ? ` (${about})` : ""}`;
}

/** Roughly how many times the recommended model's price a choice costs, when that is worth saying. */
export function dearer(hosted: Hosted, chosen: HostedTuning): string | null {
  const cost = (id: string) => hosted.models.find((model) => model.id === id)?.output_price ?? null;
  const [usual, picked] = [cost(hosted.recommended.reader_model), cost(chosen.reader_model)];
  if (!usual || !picked || picked < usual * 1.5) return null;
  const times = Math.round((picked / usual) * 10) / 10;
  return `Each token costs about ${times} times what it does with the recommended model.`;
}

export const MODEL_PRESETS = [
  { name: "Ollama", address: "http://localhost:11434" },
  { name: "LM Studio", address: "http://localhost:1234" },
];

export const CONTEXT_CHOICES = [8192, 16384, 32768, 65536, 131072];

export function parseContext(text: string): number | null {
  const tokens = Number(text);
  return text.trim() && Number.isInteger(tokens) ? tokens : null;
}

/** What the reader needs to know about privacy. `null`: the model has not been found yet. */
export function whereTextGoes(location: ModelLocation | null): string {
  const lookups = "Titles, DOIs and search topics still go to paper databases such as arXiv, Crossref and OpenAlex.";
  if (location === "computer")
    return `This address is on your computer. Unless the program there passes them on, the AI sends no paper text, notes or questions off it. ${lookups}`;
  if (location === "network")
    return `This address is on your network, so paper text, notes and questions are sent to that computer. ${lookups}`;
  if (location === "internet")
    return "This model runs online, so paper text, notes and questions are sent to that service.";
  return "Paper text, notes and questions go to the address above. With a model on your own computer, the AI sends none of it anywhere else.";
}

/** The line above a paper when the reader's own model answers, or null when it isn't in use. */
export function ownModelNotice(status: AIStatus): string | null {
  if (status.provider !== "custom") return null;
  const start = `Experimental: answers come from your own model, ${status.model}.`;
  if (!status.pages_read || !status.pages_total) return `${start} Check them against the paper.`;
  const pages = status.pages_read === 1 ? "1 page" : `${status.pages_read} pages`;
  return (
    `${start} It can read about ${pages} of this paper’s ${status.pages_total} at once, chosen for each question, ` +
    "so it can miss things. Find searches every page."
  );
}

export const NEW_KEY = "new";

/** The API keys of Claude or ChatGPT as edited so far. Nothing changes until the reader saves. */
export interface KeyEdits {
  /** The id of the key that pays, or NEW_KEY. */
  paying: string;
  names: Record<string, string>;
  removed: string[];
  /** The key being added; null while none is. */
  adding: { name: string; key: string } | null;
  useOthers: boolean;
}

export function startKeys(hosted: Hosted): KeyEdits {
  return {
    paying: hosted.keys.find((key) => key.pays)?.id ?? NEW_KEY,
    names: Object.fromEntries(hosted.keys.map((key) => [key.id, key.name])),
    removed: [],
    adding: hosted.keys.length ? null : { name: "", key: "" },
    // Someone who adds a second key means it to be used, and can untick this.
    useOthers: hosted.use_others ?? true,
  };
}

export const keptKeys = (hosted: Hosted, edits: KeyEdits) => hosted.keys.filter((key) => !edits.removed.includes(key.id));

export const severalKeys = (hosted: Hosted, edits: KeyEdits) => keptKeys(hosted, edits).length + (edits.adding ? 1 : 0) > 1;

/** Takes a key out, or stops adding one. If it was the one that pays, the first that is left pays. */
export function withoutKey(hosted: Hosted, edits: KeyEdits, id: string): KeyEdits {
  const next = id === NEW_KEY ? { ...edits, adding: null } : { ...edits, removed: [...edits.removed, id] };
  const first = keptKeys(hosted, next)[0]?.id;
  if (!first && !next.adding) next.adding = { name: "", key: "" };
  return { ...next, paying: edits.paying === id ? (first ?? NEW_KEY) : edits.paying };
}

/** Whether the keys can be saved like this: one that is being added has to be there. */
export const keysReady = (hosted: Hosted, edits: KeyEdits) =>
  edits.adding ? edits.adding.key.trim() !== "" : keptKeys(hosted, edits).length > 0;

export function toKeyChange(hosted: Hosted, edits: KeyEdits): KeyChange {
  const renamed = keptKeys(hosted, edits).filter((key) => {
    const name = edits.names[key.id].trim();
    return !key.env && name && name !== key.name;
  });
  return {
    ...(edits.adding?.key.trim() ? { api_key: edits.adding.key.trim(), key_name: edits.adding.name.trim() || undefined } : {}),
    ...(severalKeys(hosted, edits) ? { use_others: edits.useOthers } : {}),
    paying: edits.paying,
    remove_keys: edits.removed,
    rename_keys: Object.fromEntries(renamed.map((key) => [key.id, edits.names[key.id].trim()])),
  };
}
