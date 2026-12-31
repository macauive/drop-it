import { categorySchema } from "../shared/schema.js";

export function poolOptions(
  categories: string[],
  value: string,
  query: string,
) {
  const names = Array.from(
    new Set(value ? [...categories, value] : categories),
  ).sort((a, b) => a.localeCompare(b));
  const text = query.normalize("NFKC").trim().replace(/ +/g, " ").toLowerCase();
  if (!text) return { options: ["", ...names], extra: null };

  const options = names.filter((name) => name.toLowerCase().includes(text));
  const match = options.findIndex((name) => name.toLowerCase() === text);
  if (match > 0) options.unshift(...options.splice(match, 1));

  // A search returns at most 100 pools. Keep exact lookup for unlisted names.
  if (match === -1 && categories.length >= 100) {
    const exact = categorySchema.safeParse(query);
    if (exact.success)
      return { options: [...options, exact.data], extra: exact.data };
  }
  return { options, extra: null };
}
