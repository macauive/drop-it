import type { Item } from "../shared/schema.js";

const normalize = (value: string) =>
  value.trim().replace(/\s+/g, " ").toLowerCase();

// Match a heading followed by a separator, not the start of a sentence.
export function dropSummary(
  item: Pick<Item, "title" | "summary" | "notes" | "excerpt" | "sourceUrl">,
) {
  const title = normalize(item.title);
  for (const candidate of [item.summary, item.notes, item.excerpt]) {
    if (!candidate) continue;
    const text = candidate.trim().replace(/\s+/g, " ");
    if (!text || text === item.sourceUrl || normalize(text) === title) continue;
    if (
      title &&
      normalize(text.slice(0, title.length)) === title &&
      (/^\s*[:|•–—-]/.test(text.slice(title.length)) ||
        (candidate.includes("\n") &&
          normalize(candidate.trim().split("\n")[0]) === title))
    ) {
      const rest = text.slice(title.length).replace(/^[\s:|•–—-]+/, "");
      if (rest && rest !== item.sourceUrl) return rest;
      continue;
    }
    return text;
  }
  return "";
}
