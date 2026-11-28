/**
 * Turns typed lines like "lunch 400", "Taxi - Rs 1,200.50" or "600 traveling" into items.
 * The amount is the last number on the line (or the first, when the line starts with it); the rest is the description.
 */
export type QuickItem = { description: string; amount: number };
export function parseQuickList(text: string): { items: QuickItem[]; bad: string[] } {
  const items: QuickItem[] = [], bad: string[] = [];
  for (const raw of text.split(/\r?\n|;/)) {
    const line = raw.trim();
    if (!line) continue;
    const nums = [...line.matchAll(/\d[\d,]*(?:\.\d+)?\s*k?\b/gi)];
    const m = /^\d/.test(line) ? nums[0] : nums.at(-1);
    if (!m) { bad.push(line); continue; }
    let amount = Number(m[0].replace(/[,\s]/g, '').replace(/k$/i, ''));
    if (/k$/i.test(m[0].trim())) amount *= 1000;
    const description = (line.slice(0, m.index) + ' ' + line.slice(m.index! + m[0].length))
      .replace(/\b(rs|pkr|usd|aed)\.?/gi, '').replace(/[-–:=@]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!description || !(amount > 0)) { bad.push(line); continue; }
    items.push({ description: description[0].toUpperCase() + description.slice(1), amount: Math.round(amount * 100) / 100 });
  }
  return { items, bad };
}
