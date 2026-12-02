// Offline "AI": rules that turn on-device receipt text (ML Kit) or a spoken note into the same shape the cloud AI returns.
// Confidence stays low (0.3-0.6) so the form asks the person to check every value it filled.
import type { Extraction } from '../../server/aiCore.ts';
import { parseQuickList } from './quickList.ts';

// a number standing alone (not glued to letters like an order no. "H6094", not part of a date or time)
const MONEY = /(?<![\w.])\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?(?![\w/:-])|(?<![\w.,])\d+(?:\.\d{1,2})?(?![\w/:.-])/g;
let cents = false; // set per receipt: when it prints prices with decimals, only those count as prices
const lastMoney = (line: string) => { const m = [...line.replace(/(rs\.?|pkr|usd|aed|\$|€|£)\s*(?=\d)/gi, ' ').matchAll(MONEY)].filter(x => !cents || /\.\d\d$/.test(x[0])).at(-1); return m ? Number(m[0].replace(/,/g, '')) : null; };
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const NOT_ITEM = /total|tax|gst|vat|cash|change|card|visa|master|balance|tender(ed)?\b|paid|discount|service|round|invoice|receipt|bill no|tel|ph\b|phone|ntn|strn|date|time|qty|table|cashier|thank/i;
const f = (value: string | number | null, confidence: number) => ({ value, confidence: value == null ? 0 : confidence });
const iso = (y: number, m: number, d: number) => (m >= 1 && m <= 12 && d >= 1 && d <= 31 ? `${y < 100 ? 2000 + y : y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}` : null);

export function findDate(text: string, today: string): string | null {
  let m = text.match(/\b(20\d\d)[-/.](\d{1,2})[-/.](\d{1,2})\b/);
  if (m) return iso(+m[1], +m[2], +m[3]);
  m = text.match(/\b(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})\b/); // receipts here print day first
  if (m) return iso(+m[3], +m[2], +m[1]);
  m = text.match(/\b(\d{1,2})[\s-]*([a-z]{3})[a-z]*[\s,-]*(\d{2,4})\b/i);
  if (m && MONTHS.includes(m[2].toLowerCase())) return iso(+m[3], MONTHS.indexOf(m[2].toLowerCase()) + 1, +m[1]);
  if (/\b(yesterday|kal)\b/i.test(text)) { const d = new Date(`${today}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); }
  return /\btoday|aaj\b/i.test(text) ? today : null;
}
const currencyOf = (text: string, fallback: string) =>
  /\bUSD\b|\$/.test(text) ? 'USD' : /\bAED\b|dirham/i.test(text) ? 'AED' : /€|\bEUR\b/.test(text) ? 'EUR' : /£|\bGBP\b/.test(text) ? 'GBP' : /\b(Rs\.?|PKR|rupees?)\b/i.test(text) ? 'PKR' : fallback;
const categoryOf = (text: string, cats: string[]) => cats.find(c => new RegExp(`\\b${c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(text)) ?? null;

/** Printed receipt text (one printed row per line) → fields and line items. */
export function readReceipt(text: string, o: { categories: string[]; defaultCurrency: string; today: string }): Extraction {
  const raw = text.split('\n').map(l => l.trim()).filter(l => l && !/^-+\s*page \d+\s*-+$/i.test(l));
  // narrow slips wrap a price: "2 × Mac n   Rs1," then "Fries   980.00" is one item, "2 × Mac n Fries" for Rs1,980.00
  const lines: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    const head = raw[i].match(/^(.*?)\s*(?:rs\.?|pkr)\s*(\d{1,3}),?$/i), tail = raw[i + 1]?.match(/^(.*?)\s*(\d{3}(?:\.\d\d)?)$/);
    if (head && tail) { lines.push(`${head[1]} ${tail[1]}  ${head[2]},${tail[2]}`.trim()); i++; } else lines.push(raw[i]);
  }
  cents = (text.match(/\d\.\d\d\b/g) ?? []).length >= 2;
  // the paid total: prefer "grand total / net payable / amount due", never "sub total"
  // the amount actually paid: "grand total / net payable / total inclusive of tax" first, then any plain "total";
  // never a subtotal, a total before tax, a quantity or a "you saved" line
  const notPaid = /sub\s*-?\s*total|excl|qty|quantity|items|saved|discount/i;
  const totalLine = [/grand\s*total|net\s*(total|payable|amount)|amount\s*(due|payable)|total\s*(due|payable)|incl(usive)?\b.*tax|total\s*incl/i,
    /\b[t7]?[o0]ta[l1]?\b/i] // OCR drops letters: "ota", "Tota1"
    .map(re => lines.filter(l => re.test(l) && !notPaid.test(l) && lastMoney(l) != null).at(-1)).find(Boolean);
  const amounts = lines.filter(l => !/\b(ph|tel|phone|ntn|no)\b/i.test(l)).map(lastMoney).filter((n): n is number => n != null && n < 1e8);
  const amount = (totalLine ? lastMoney(totalLine) : amounts.length ? Math.max(...amounts) : null) || null; // 0 is a misread, not a total
  // the tax amount itself, not "total excluding/inclusive of tax"
  const taxLine = lines.find(l => /\b(gst|vat|sales\s*tax|tax)\b/i.test(l) && !/total|excl|incl/i.test(l) && lastMoney(l) != null);
  // the shop's name: the first plain line at the top, skipping delivery apps and "not a receipt" banners
  const named = (l?: string) => !!l && /[a-z]{3}/i.test(l) && !NOT_ITEM.test(l) && !/^\W*\d/.test(l) && !/not a receipt|foodpanda|careem|bykea|uber|daraz/i.test(l);
  const vendor = lines.slice(0, 6).find(l => named(l))?.replace(/\s*\([^)]*$/, m => (m.includes('(') ? `${m})` : m)) ?? null;
  const end = totalLine ? lines.indexOf(totalLine) : lines.length;
  const line_items = lines.slice(vendor ? lines.indexOf(vendor) + 1 : 0, end)
    .filter(l => !NOT_ITEM.test(l) && /[a-z]{2}/i.test(l) && lastMoney(l) != null)
    .map(l => ({ description: l.replace(/^\s*(\d+\s*[x×]|[x×])\s*/i, '').replace(/[\d.,]+\s*$/, '').replace(/\s+\d+\s*[x@]\s*[\d.,]*\s*$/i, '').replace(/[\s:.-]+$/, '').trim(), amount: lastMoney(l) }))
    .filter(i => i.description.length > 1);
  return {
    fields: {
      title: f(vendor, 0.3), amount: f(amount, totalLine ? 0.6 : 0.3), tax: f(taxLine ? lastMoney(taxLine) : null, 0.4),
      currency: f(currencyOf(text, o.defaultCurrency), 0.5), expense_date: f(findDate(text, o.today), 0.5), vendor: f(vendor, 0.4),
      category: f(categoryOf(text, o.categories), 0.4), payment_method: f(/\b(visa|master\s*card|card|debit|credit)\b/i.test(text) ? 'card' : /\bcash\b/i.test(text) ? 'cash' : null, 0.4),
      notes: f(null, 0),
    },
    line_items,
  };
}

/** A spoken or typed note ("lunch 400 and taxi 600 yesterday") → fields; each "thing amount" becomes a line. */
export function readSpoken(text: string, o: { categories: string[]; defaultCurrency: string; today: string }): Extraction {
  const { items } = parseQuickList(text.replace(/\b(and|aur|plus|then)\b/gi, '\n').replace(/\b(yesterday|today|kal|aaj|rupees?|rs)\b/gi, ''));
  const amount = items.reduce((s, i) => s + i.amount, 0) || null;
  const title = items.map(i => i.description).join(', ') || null;
  return {
    fields: {
      title: f(title, 0.4), amount: f(amount, 0.5), tax: f(null, 0), currency: f(currencyOf(text, o.defaultCurrency), 0.5),
      expense_date: f(findDate(text, o.today) ?? o.today, 0.4), vendor: f(null, 0), category: f(categoryOf(text, o.categories), 0.4),
      payment_method: f(/\bcard\b/i.test(text) ? 'card' : /\bcash\b/i.test(text) ? 'cash' : null, 0.4), notes: f(text.trim() || null, 0.6),
    },
    line_items: items.length > 1 ? items : [],
  };
}
