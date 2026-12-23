/** "Vercel AI Gateway (anthropic/claude-haiku-5-5)" → "Claude Haiku 5.5". For the log and the Playground. */
export function modelName(label: string): string {
  const id = (/\(([^()]+)\)\s*$/.exec(label)?.[1] ?? label).split("/").at(-1)!;
  return id
    .replace(/(\d)-(?=\d\b)/g, "$1.")
    .split(/[-_:]/)
    .map((w) => (/^gpt$/i.test(w) ? "GPT" : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(" ");
}
