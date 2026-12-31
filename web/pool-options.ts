import { categorySchema } from "../shared/schema.js";

export function poolOptions(
  categories: string[],
  value: string,
  query: string,
  mode: "pool" | "move" | "tag" = "pool",
) {
  const names = Array.from(
    new Set(value ? [...categories, value] : categories),
  ).sort((a, b) => a.localeCompare(b));
  const text =
    mode === "tag"
      ? query.trim().toLowerCase()
      : query.normalize("NFKC").trim().replace(/ +/g, " ").toLowerCase();
  if (!text)
    return { options: mode === "move" ? names : ["", ...names], extra: null };

  const options = names.filter((name) => name.toLowerCase().includes(text));
  const match = options.findIndex((name) => name.toLowerCase() === text);
  if (match > 0) options.unshift(...options.splice(match, 1));

  // A search returns at most 100 pools. Keep exact lookup for unlisted names.
  if (mode === "tag") {
    const extra = match < 0 && text.length <= 40 ? text : null;
    return { options: extra ? [...options, extra] : options, extra };
  }
  if (match === -1 && (mode === "move" || categories.length >= 100)) {
    const exact = categorySchema.safeParse(query);
    if (exact.success)
      return { options: [...options, exact.data], extra: exact.data };
  }
  return { options, extra: null };
}
