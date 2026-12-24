import type { AIStatus, ModelLocation } from "./api";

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
