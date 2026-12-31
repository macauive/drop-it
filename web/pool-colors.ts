const paletteSize = 8;
const normalize = (name: string) => name.trim().toLowerCase();

export function poolTone(category: string, categories: readonly string[]) {
  return (
    poolTones([...categories, category]).get(normalize(category)) ??
    "category-tone-0"
  );
}
export function poolTones(categories: readonly string[]) {
  const tones = new Map<string, string>();
  const names = [...new Set(categories.map(normalize))].sort();
  const uses = Array<number>(paletteSize).fill(0);
  for (const name of names) {
    let hash = 0;
    for (const letter of name) hash = (hash * 31 + letter.charCodeAt(0)) >>> 0;
    const preferred = hash % paletteSize;
    const leastUsed = Math.min(...uses);
    let tone = preferred;
    while (uses[tone] !== leastUsed) tone = (tone + 1) % paletteSize;
    uses[tone]++;
    tones.set(name, `category-tone-${tone}`);
  }
  return tones;
}
