/** Whether a question being typed says enough to look for its passages. */
export function worthLookingUp(question: string): boolean {
  return question.split(/\s+/).filter((word) => /[\p{L}\p{N}]{2,}/u.test(word)).length >= 3;
}

/** The start of a passage, for a line in a list. */
export const clip = (text: string, limit: number) => (text.length > limit ? `${text.slice(0, limit).trimEnd()}…` : text);
