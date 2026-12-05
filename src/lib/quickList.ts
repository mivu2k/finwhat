/**
 * Turns typed lines like "lunch 400", "Taxi - Rs 1,200.50" or "600 traveling" into items.
 * The amount is the last number on the line (or the first, when the line starts with it); the rest is the description.
 */
export type QuickItem = { description: string; amount: number };
/** Urdu (۰-۹) and Arabic (٠-٩) digits, the Arabic comma and thousands separator, read as their Latin forms. */
export const latinDigits = (s: string) => s.replace(/[۰-۹]/g, d => String(d.charCodeAt(0) - 0x06F0)).replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x0660)).replace(/[،٬]/g, ',');
export function parseQuickList(text: string): { items: QuickItem[]; bad: string[] } {
  const items: QuickItem[] = [], bad: string[] = [];
  for (const raw of latinDigits(text).split(/\r?\n|;/)) {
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

/** The extras a quick line can carry besides "what amount": when, how it was paid, and a category named in it.
 * Returns the text with those words taken out, so they don't end up in item descriptions. */
const METHOD: [RegExp, string][] = [[/\b(cash|naqad)\b/i, 'cash'], [/\b(card|visa|master ?card|debit|credit)\b/i, 'card'],
  [/\b(bank|transfer|ibft|online)\b/i, 'bank_transfer'], [/\b(jazz ?cash|easy ?paisa|wallet|sadapay|nayapay)\b/i, 'wallet']];
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
export function quickMeta(text: string, today: string, categories: { id: string; name: string }[] = []) {
  let rest = text, date: string | null = null, method: string | null = null, category_id: string | null = null;
  const shift = (days: number) => { const d = new Date(`${today}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - days); return d.toISOString().slice(0, 10); };
  const take = (re: RegExp) => { const m = rest.match(re); if (m) rest = rest.replace(re, ' '); return m; };
  if (take(/\b(yesterday|kal)\b/i)) date = shift(1);
  else if (take(/\b(today|aaj)\b/i)) date = today;
  else {
    const m = take(/\b(\d{1,2})[\s-]*(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/i);
    if (m) date = `${today.slice(0, 4)}-${String(MONTHS.indexOf(m[2].toLowerCase()) + 1).padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  }
  for (const [re, v] of METHOD) if (take(re)) { method = v; break; }
  const cat = categories.find(c => new RegExp(`\\b${c.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(rest));
  if (cat) category_id = cat.id;
  return { rest: rest.replace(/[ \t]{2,}/g, ' ').trim(), date, method, category_id };
}

/** Adds a recognised segment, dropping words it repeats from the end of what was already heard. */
export function joinHeard(prev: string, next: string) {
  const a = prev.trim().split(/\s+/).filter(Boolean), b = next.trim().split(/\s+/).filter(Boolean);
  const w = (x: string) => x.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  if (b.length && a.length >= b.length && a.slice(-b.length).every((x, n) => w(x) === w(b[n]))) return prev.trim(); // whole segment again
  let k = Math.min(a.length, b.length);
  while (k > 0 && !a.slice(-k).every((x, n) => w(x) === w(b[n]))) k--;
  return [...a, ...b.slice(k)].join(' ');
}
