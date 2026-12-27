import type { AIStatus, Effort, EffortLevel, Hosted, HostedModel, HostedTuning, ModelLocation, Saving } from "./api";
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
  return status.effort ? `${modelName(status.model)}, ${EFFORT_NAMES[status.effort]} effort` : modelName(status.model);
}

/** What the model for harder work does, which depends on the savings that hand its work to the reading model. */
export function strongFor(savings: Saving[]): string {
  const on = new Set(savings.filter((saving) => saving.on).map((saving) => saving.id));
  const tasks = [
    ...(on.has("think-harder") ? [] : ["Think harder"]),
    on.has("map-picks") ? "planning and rating literature reviews" : "reading maps and literature reviews",
    on.has("list-chat") ? "chats about your library" : "chats about your library, reviews and maps",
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
