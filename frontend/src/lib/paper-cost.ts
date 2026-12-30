/** "claude-sonnet-5-6" as "Sonnet 5.6", "gpt-6.2-sol" as "GPT-6.2 Sol"; any other name as it is. */
export function modelName(id: string): string {
  const gpt = /^gpt-(\d+(?:\.\d+)?)-([a-z]+)$/.exec(id);
  if (gpt) return `GPT-${gpt[1]} ${gpt[2][0].toUpperCase()}${gpt[2].slice(1)}`;
  const found = /^claude-([a-z]+)-(\d+(?:-\d{1,2})?)$/.exec(id);
  if (!found) return id;
  return `${found[1][0].toUpperCase()}${found[1].slice(1)} ${found[2].replace("-", ".")}`;
}
