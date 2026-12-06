// Ledger exports: CSV, Excel, PDF, and a zip of all receipts for a period.
// The app opens exports in a browser/download, so it can't send the Authorization header:
// it asks for a short-lived HMAC-signed link instead (same idea as the file links).
import type { Express, Request, Response, RequestHandler } from 'express';
import type { Pool } from 'mysql2/promise';
import { ADVANCE_OUTSTANDING, REPORTS, visibleSql } from './core.ts';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import { ZipArchive } from 'archiver';

const KINDS = ['csv', 'xlsx', 'pdf', 'receipts'] as const;
const sign = (payload: string) => createHmac('sha256', process.env.JWT_SECRET!).update(`export:${payload}`).digest('base64url');

// one column set for CSV, Excel and the receipts zip; PDF shows a narrower selection of the same fields
const COLS = [
  ['ref', 'Reference'], ['entry_date', 'Date'], ['type', 'Type'], ['channel_path', 'Channel'], ['category', 'Category'], ['vendor', 'Vendor'], ['title', 'Description'],
  ['payer', 'Submitted by'], ['holder', 'Given to'], ['status', 'Status'], ['payment_method', 'Paid with'], ['currency', 'Currency'], ['amount', 'Amount'], ['fx_rate', 'FX rate'],
  ['base_amount', 'Base amount'], ['paid', 'Paid'], ['accounted', 'Accounted for'], ['outstanding', 'Outstanding'], ['receipts', 'Receipts'],
] as const;
const MONEY = ['amount', 'base_amount', 'paid', 'accounted', 'outstanding'];
const LABELS: Record<string, string> = { submitted: 'Submitted', under_review: 'Under review', needs_info: 'Needs info', approved: 'Approved', unpaid: 'Unpaid', paid: 'Paid', rejected: 'Rejected', closed: 'Closed', draft: 'Draft' };
const PAID_WITH: Record<string, string> = { cash: 'Cash', bank_transfer: 'Bank transfer', card: 'Card', wallet: 'Wallet' };
// same hues as the app's status pills (DESIGN.md: The Fixed Status Rule)
const STATUS_HEX: Record<string, string> = { draft: '7B8490', submitted: '3B7DD8', under_review: '8B6CD8', approved: '2E9E62', rejected: 'D9534F', needs_info: 'E08A2E', unpaid: 'C9962B', paid: '169C8C', closed: '6B7280' };
const TEAL = '0F766E', INK = '14171B', MUTED = '4A525C';
const mixHex = (a: string, b: string, k: number) => [0, 2, 4].map(i => Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - k) + parseInt(b.slice(i, i + 2), 16) * k).toString(16).padStart(2, '0')).join('').toUpperCase();
const lum = (h: string) => [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16) / 255).map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
/** The theme's accent as 6 hex digits, darkened until white text on it reaches 4.5:1; teal when none is given. */
export function accentHex(v: unknown) {
  let h = typeof v === 'string' && /^#?[0-9a-f]{6}$/i.test(v) ? v.replace('#', '').toUpperCase() : TEAL;
  for (let n = 0; n < 10 && 1.05 / (lum(h) + 0.05) < 4.5; n++) h = mixHex(h, '000000', 0.15);
  return h;
}
const fmt = (n: unknown) => Number(n ?? 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayLabel = (iso: string) => { const [y, m, d] = String(iso).slice(0, 10).split('-').map(Number); return y ? `${d} ${MONTHS[m - 1]} ${y}` : ''; };
type Item = { description: string; amount: number; qty: number; status: string };
const itemsOf = (raw: unknown): Item[] => {
  try { const a = typeof raw === 'string' ? JSON.parse(raw) : raw; return Array.isArray(a) ? a.map((i: any) => ({ description: String(i.description ?? ''), amount: Number(i.amount) || 0, qty: Number(i.qty) || 1, status: i.status ?? 'pending' })) : []; }
  catch { return []; }
};
/** totals per key over expenses (base currency), largest first */
const breakdown = (rows: any[], key: (r: any) => string) => [...rows.reduce((m: Map<string, { n: number; total: number }>, r: any) => {
  const k = key(r) || 'Uncategorised', e = m.get(k) ?? { n: 0, total: 0 }; e.n++; e.total += r.base_amount; return m.set(k, e);
}, new Map()) as Map<string, { n: number; total: number }>].sort((a, b) => b[1].total - a[1].total);

const csvCell = (v: unknown) => {
  const s = v == null ? '' : String(v);
  // quote, and neutralise spreadsheet formula injection
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n']/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/** A signed export link that works without signing in, until `ttlMs` runs out. */
export const exportLink = (baseUrl: string, uid: string, kind: string, filters: Record<string, string>, ttlMs = 5 * 60e3) => {
  const payload = Buffer.from(JSON.stringify({ uid, kind, filters, exp: Date.now() + ttlMs })).toString('base64url');
  return `${baseUrl}/export?p=${payload}&sig=${sign(payload)}`;
};

/**
 * On the 1st of each month, email every workspace admin last month's totals with 7-day links to the PDF and Excel.
 * Sent once per workspace per month (app_state marks it). Without SMTP_URL the email is printed to the log.
 */
export async function monthlyReports(pool: Pool, today = new Date()) {
  if (today.getUTCDate() !== 1 || !process.env.PUBLIC_API_URL) return 0;
  const end = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 0)), from = `${end.toISOString().slice(0, 7)}-01`, to = end.toISOString().slice(0, 10);
  const monthName = `${MONTHS[end.getUTCMonth()]} ${end.getUTCFullYear()}`;
  const [admins] = await pool.query(`SELECT w.id AS ws, w.name, w.base_currency, u.id AS uid, u.email, u.full_name FROM workspaces w
    JOIN workspace_members m ON m.workspace_id = w.id AND m.role = 'admin' JOIN users u ON u.id = m.user_id`) as [any[], unknown];
  let sent = 0;
  for (const a of admins) {
    const key = `mr${from.slice(0, 7)}${String(a.ws).slice(0, 8)}${String(a.uid).slice(0, 8)}`; // fits app_state.k (40)
    const [[done]] = await pool.query('SELECT 1 AS y FROM app_state WHERE k = ?', [key]) as [any[], unknown];
    if (done) continue;
    const [[sum]] = await pool.query(`SELECT COUNT(*) AS n, COALESCE(SUM(t.amount * COALESCE(NULLIF(t.fx_rate, 0), 1)), 0) AS total,
        SUM(t.status IN ('submitted','under_review','needs_info')) AS waiting, SUM(t.status IN ('approved','unpaid')) AS unpaid
      FROM threads t JOIN channels ch ON ch.id = t.channel_id WHERE ch.workspace_id = ? AND t.kind = 'expense' AND t.status <> 'draft'
        AND COALESCE(t.expense_date, SUBSTR(t.created_at, 1, 10)) BETWEEN ? AND ?`, [a.ws, from, to]) as [any[], unknown];
    const link = (kind: string) => exportLink(process.env.PUBLIC_API_URL!, a.uid, kind, { workspace: a.ws, from, to }, 7 * 24 * 3600e3);
    const text = [`${a.name}: ${monthName}`, '',
      `${sum.n} expenses, ${a.base_currency} ${fmt(sum.total)} in total.`,
      `${Number(sum.waiting) || 0} still waiting for approval, ${Number(sum.unpaid) || 0} approved but not paid.`, '',
      `PDF report: ${link('pdf')}`, `Excel: ${link('xlsx')}`, '', 'These links work for 7 days.'].join('\n');
    const subject = `${a.name} · expenses for ${monthName}`;
    if (process.env.SMTP_URL) {
      const { createTransport } = await import('nodemailer');
      await createTransport(process.env.SMTP_URL).sendMail({ from: process.env.MAIL_FROM ?? 'ExpenseChat <no-reply@expensechat.app>', to: a.email, subject, text });
    } else console.log(`[monthly report] SMTP_URL not set. To ${a.email}: ${subject}\n${text}`);
    await pool.query('INSERT INTO app_state (k, v) VALUES (?, ?)', [key, 'sent']);
    sent++;
  }
  return sent;
}

export function exportRoutes(app: Express, pool: Pool, auth: RequestHandler, json: RequestHandler, base: (req: Request) => string) {

  app.post('/export-link', auth, json, (req: Request, res: Response) => {
    const { kind, ...filters } = req.body ?? {};
    if (!KINDS.includes(kind)) return res.status(400).json({ error: 'bad export kind' });
    res.json({ url: exportLink(base(req), (req as Request & { uid: string }).uid, kind, filters) });
  });

  app.get('/export', async (req: Request, res: Response) => {
    const p = String(req.query.p ?? ''), sig = String(req.query.sig ?? ''), good = sign(p);
    if (sig.length !== good.length || !timingSafeEqual(Buffer.from(sig), Buffer.from(good))) return res.status(403).json({ error: 'bad link' });
    const { uid, kind, filters, exp } = JSON.parse(Buffer.from(p, 'base64url').toString());
    if (exp < Date.now()) return res.status(403).json({ error: 'link expired' });
    // exports wear the person's own accent colour (from their theme), deepened if white text would not read on it
    const ACC = accentHex(filters.accent), MIST = mixHex(ACC, 'FFFFFF', 0.86);

    const report = REPORTS[filters.report] ?? REPORTS.all;
    const where = ['t.status IN (?)', visibleSql()]; const params: unknown[] = [uid, report.statuses, uid];
    const day = 'COALESCE(t.expense_date, SUBSTR(t.created_at, 1, 10))';
    if (filters.workspace) { where.push('ch.workspace_id = ?'); params.push(filters.workspace); }
    if (filters.channel) { where.push('(t.channel_id = ? OR ch.parent_id = ?)'); params.push(filters.channel, filters.channel); } // a channel's report includes its sub-channels
    if (filters.from) { where.push(`${day} >= ?`); params.push(filters.from); }
    if (filters.to) { where.push(`${day} <= ?`); params.push(filters.to); }
    if (filters.category) { where.push('t.category_id = ?'); params.push(filters.category); }
    if (filters.thread) { where.push('t.id = ?'); params.push(filters.thread); }
    if (filters.member) { where.push('t.created_by = ?'); params.push(filters.member); }
    if (filters.payout) { where.push('EXISTS (SELECT 1 FROM payments pp WHERE pp.thread_id = t.id AND pp.reference = ?)'); params.push(filters.payout); } // a payout slip
    if (report.advances) where.push(`t.kind = 'advance' AND ${ADVANCE_OUTSTANDING} > 0.005`);
    const [raw] = await pool.query(`SELECT t.id AS thread_id, ${day} AS entry_date, t.kind, ch.name AS channel, pc.name AS parent_channel, COALESCE(c.name, '') AS category,
        t.vendor, t.title, u.full_name AS payer, h.full_name AS holder, t.status, t.currency, t.amount, t.fx_rate, w.base_currency, w.name AS workspace,
        t.payment_method, t.line_items, (SELECT COUNT(*) FROM attachments a WHERE a.thread_id = t.id) AS receipts,
        COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.thread_id = t.id), 0) AS paid,
        COALESCE((SELECT SUM(CASE WHEN s.kind = 'reimbursed' THEN -s.amount WHEN s.review_status = 'rejected' THEN 0 ELSE s.amount END) FROM settlements s WHERE s.thread_id = t.id), 0) AS accounted
      FROM threads t JOIN channel_members cm ON cm.channel_id = t.channel_id AND cm.user_id = ?
      JOIN channels ch ON ch.id = t.channel_id LEFT JOIN channels pc ON pc.id = ch.parent_id JOIN workspaces w ON w.id = ch.workspace_id JOIN users u ON u.id = t.created_by
      LEFT JOIN users h ON h.id = t.assigned_to LEFT JOIN categories c ON c.id = t.category_id
      WHERE ${where.join(' AND ')} ORDER BY entry_date, t.created_at`, params) as [any[], unknown];
    const rows = raw.map((r: any) => {
      const advance = r.kind === 'advance', fx = r.currency === r.base_currency ? 1 : Number(r.fx_rate) || 1;
      return { ...r, ref: `EX-${String(r.thread_id).slice(0, 6).toUpperCase()}`, channel_path: r.parent_channel ? `${r.parent_channel} › ${r.channel}` : r.channel,
        payment_method: PAID_WITH[r.payment_method] ?? r.payment_method ?? '', receipts: Number(r.receipts), items: itemsOf(r.line_items),
        type: advance ? 'Advance' : 'Expense', status: advance && r.status === 'paid' ? 'Handed over' : LABELS[r.status] ?? r.status, raw_status: r.status, fx_rate: fx,
        base_amount: Math.round(Number(r.amount ?? 0) * fx * 100) / 100,
        accounted: advance ? Number(r.accounted) : null, outstanding: advance ? Math.round((Number(r.paid) - Number(r.accounted)) * 100) / 100 : null };
    });
    const stamp = new Date().toISOString().slice(0, 10);
    const period = `${filters.from || 'Beginning'} to ${filters.to || stamp}`;
    const name = `${(filters.report ?? 'all')}-report-${filters.from ?? 'all'}-${filters.to ?? stamp}`;
    const base_currency = rows[0]?.base_currency ?? '';
    const orgName = rows[0]?.workspace ?? 'ExpenseChat';
    // an advance is money handed over, not spending: never added into the expense total
    const expenseRows = rows.filter((r: any) => r.kind !== 'advance'), advanceRows = rows.filter((r: any) => r.kind === 'advance');
    const total = expenseRows.reduce((s: number, r: any) => s + r.base_amount, 0);
    const advanceTotal = advanceRows.reduce((s: number, r: any) => s + r.base_amount, 0);
    const byCategory = breakdown(expenseRows, r => r.category), byPerson = breakdown(expenseRows, r => r.payer);
    const byStatus = [...expenseRows.reduce((m: Map<string, { n: number; total: number }>, r: any) => {
      const e = m.get(r.status) ?? { n: 0, total: 0 }; e.n++; e.total += r.base_amount; return m.set(r.status, e);
    }, new Map()) as Map<string, { n: number; total: number }>];
    const outstanding = rows.reduce((s: number, r: any) => s + Math.max(r.outstanding ?? 0, 0) * r.fx_rate, 0);
    const [{ full_name: preparedBy }] = (await pool.query('SELECT full_name FROM users WHERE id = ?', [uid]) as [any[], unknown])[0];

    if (kind === 'csv') {
      res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}.csv"` });
      // BOM so Excel opens Urdu text correctly
      return res.send('\ufeff' + [COLS.map(c => c[1]).join(','), ...rows.map((r: any) => COLS.map(c => csvCell(r[c[0]])).join(','))].join('\n'));
    }
    if (kind === 'xlsx') {
      const wb = new ExcelJS.Workbook();
      wb.creator = 'ExpenseChat'; wb.created = new Date();
      const argb = (hex: string) => `FF${hex}`;
      const head = (row: ExcelJS.Row) => {
        row.font = { bold: true, color: { argb: 'FFFFFFFF' } }; row.height = 20; row.alignment = { vertical: 'middle' };
        row.eachCell(c => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: argb(ACC) } }; });
      };
      const print = (ws: ExcelJS.Worksheet) => { ws.pageSetup = { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9, margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.5, header: 0.3, footer: 0.3 } };
        ws.headerFooter = { oddFooter: `&L${orgName} · ${report.title} report&RPage &P of &N` }; };
      const money = `#,##0.00`;
      // Summary: what the period cost, by status, category and person
      const sum = wb.addWorksheet('Summary', { properties: { tabColor: { argb: argb(ACC) } } });
      sum.columns = [{ width: 34 }, { width: 10 }, { width: 18 }, { width: 10 }];
      sum.addRow([orgName]).font = { bold: true, size: 18, color: { argb: argb(INK) } };
      sum.addRow([`${report.title} report`]).font = { bold: true, size: 12, color: { argb: argb(ACC) } };
      sum.addRow([`Period: ${filters.from ? dayLabel(filters.from) : 'Beginning'} to ${dayLabel(filters.to || stamp)}`]).font = { color: { argb: argb(MUTED) } };
      sum.addRow([`Prepared by ${preparedBy ?? ''} on ${dayLabel(stamp)}`]).font = { color: { argb: argb(MUTED) } };
      const table = (title: string, data: [string, { n: number; total: number }][], color?: (k: string) => string | undefined) => {
        sum.addRow([]);
        head(sum.addRow([title, 'Entries', `Amount (${base_currency})`, 'Share']));
        const first = sum.rowCount + 1;
        data.forEach(([k, e]) => {
          const r = sum.addRow([k, e.n, e.total, total ? e.total / total : 0]);
          const hex = color?.(k); if (hex) r.getCell(1).font = { bold: true, color: { argb: argb(hex) } };
        });
        const last = sum.rowCount;
        const t = sum.addRow(['Total', data.length ? { formula: `SUM(B${first}:B${last})` } : 0, data.length ? { formula: `SUM(C${first}:C${last})` } : 0, '']);
        t.font = { bold: true }; t.eachCell(c => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: argb(MIST) } }; });
      };
      const statusKey = Object.fromEntries(Object.entries(LABELS).map(([k, v]) => [v, k]));
      table('By status', byStatus, k => STATUS_HEX[statusKey[k]]);
      table('By category', byCategory);
      table('By person', byPerson);
      if (advanceRows.length) { sum.addRow([]); sum.addRow(['Advances given (not counted in expenses)', advanceRows.length, advanceTotal]).font = { bold: true }; }
      if (outstanding) sum.addRow(['Advances not yet accounted for', '', outstanding]).font = { bold: true, color: { argb: argb(STATUS_HEX.needs_info) } };
      sum.getColumn(3).numFmt = money; sum.getColumn(4).numFmt = '0%';
      print(sum);
      // Detail: one row per expense or advance; real dates and numbers so sorting and filtering work
      const ws = wb.addWorksheet('Expenses', { views: [{ state: 'frozen', ySplit: 1, xSplit: 2 }] });
      ws.columns = COLS.map(([key, header]) => ({ key, header,
        width: key === 'title' ? 36 : key === 'channel_path' ? 22 : key === 'vendor' ? 22 : ['fx_rate', 'currency', 'receipts', 'type'].includes(key) ? 10 : key === 'ref' ? 12 : 15,
        style: MONEY.includes(key) ? { numFmt: money } : key === 'entry_date' ? { numFmt: 'd mmm yyyy' } : {} }));
      rows.forEach((r: any) => {
        const row = ws.addRow({ ...r, entry_date: new Date(`${String(r.entry_date).slice(0, 10)}T00:00:00Z`), amount: Number(r.amount ?? 0), paid: Number(r.paid) });
        const hex = STATUS_HEX[r.raw_status];
        if (hex) row.getCell('status').font = { bold: true, color: { argb: argb(hex) } };
      });
      head(ws.getRow(1));
      ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: COLS.length } };
      const n = rows.length + 1, col = (k: string) => ws.getColumn(k).letter;
      // SUBTOTAL(109) totals only the rows a filter leaves visible; expenses and advances are summed apart
      const tot = ws.addRow({ title: `Total expenses (${base_currency})`,
        base_amount: { formula: `SUMIFS(${col('base_amount')}2:${col('base_amount')}${n},${col('type')}2:${col('type')}${n},"Expense")` } as never,
        paid: { formula: `SUBTOTAL(109,${col('paid')}2:${col('paid')}${n})` } as never });
      tot.font = { bold: true }; tot.eachCell(c => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: argb(MIST) } }; });
      if (advanceRows.length) ws.addRow({ title: `Total advances (${base_currency})`,
        base_amount: { formula: `SUMIFS(${col('base_amount')}2:${col('base_amount')}${n},${col('type')}2:${col('type')}${n},"Advance")` } as never }).font = { bold: true };
      print(ws);
      // Line items: every item of every expense, with its own approval status
      const withItems = rows.filter((r: any) => r.items.length);
      if (withItems.length) {
        const li = wb.addWorksheet('Line items', { views: [{ state: 'frozen', ySplit: 1 }] });
        li.columns = [{ header: 'Reference', key: 'ref', width: 12 }, { header: 'Date', key: 'date', width: 13, style: { numFmt: 'd mmm yyyy' } }, { header: 'Expense', key: 'expense', width: 30 },
          { header: 'Item', key: 'item', width: 34 }, { header: 'Qty', key: 'qty', width: 6 }, { header: 'Amount', key: 'amount', width: 14, style: { numFmt: money } },
          { header: 'Line total', key: 'line', width: 14, style: { numFmt: money } }, { header: 'Currency', key: 'currency', width: 9 }, { header: 'Item status', key: 'status', width: 13 }];
        const ITEM: Record<string, string> = { pending: 'Waiting', approved: 'Approved', rejected: 'Rejected', needs_info: 'Needs info' };
        withItems.forEach((r: any) => r.items.forEach((i: Item) => {
          const row = li.addRow({ ref: r.ref, date: new Date(`${String(r.entry_date).slice(0, 10)}T00:00:00Z`), expense: r.title ?? r.vendor ?? '', item: i.description, qty: i.qty, amount: i.amount, currency: r.currency, status: ITEM[i.status] ?? i.status });
          row.getCell('line').value = { formula: `E${row.number}*F${row.number}` } as never;
        }));
        head(li.getRow(1));
        li.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: 9 } };
        print(li);
      }
      const advIds = advanceRows.map((r: any) => r.thread_id);
      if (advIds.length) {
        const [ev] = await pool.query(`SELECT t.title, s.spent_on, s.kind, s.description, t.currency, s.amount, s.review_status, a.file_name FROM settlements s JOIN threads t ON t.id = s.thread_id
          LEFT JOIN attachments a ON a.id = s.attachment_id WHERE s.thread_id IN (?) ORDER BY t.title, s.spent_on`, [advIds]) as [any[], unknown];
        const es = wb.addWorksheet('Advance evidence', { views: [{ state: 'frozen', ySplit: 1 }] });
        es.columns = [{ header: 'Advance', key: 'title', width: 30 }, { header: 'Date', key: 'spent_on', width: 13, style: { numFmt: 'd mmm yyyy' } }, { header: 'Type', key: 'kind', width: 14 }, { header: 'Description', key: 'description', width: 36 },
          { header: 'Currency', key: 'currency', width: 9 }, { header: 'Amount', key: 'amount', width: 15, style: { numFmt: money } }, { header: 'Review', key: 'review_status', width: 11 }, { header: 'Evidence file', key: 'file_name', width: 30 }];
        ev.forEach((e: any) => es.addRow({ ...e, spent_on: e.spent_on ? new Date(`${String(e.spent_on).slice(0, 10)}T00:00:00Z`) : null, amount: Number(e.amount), review_status: ({ accepted: 'Accepted', rejected: 'Rejected', pending: 'Waiting' } as Record<string, string>)[e.review_status] ?? e.review_status, kind: e.kind === 'returned' ? 'Cash returned' : e.kind === 'reimbursed' ? 'Paid back' : 'Spent' }));
        head(es.getRow(1));
        print(es);
      }
      res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="${name}.xlsx"` });
      await wb.xlsx.write(res);
      return res.end();
    }
    if (kind === 'pdf') {
      res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${name}.pdf"` });
      // ponytail: built-in Helvetica has no Urdu glyphs; embed a Noto Nastaliq font when Urdu PDFs matter.
      const doc = new PDFDocument({ size: 'A4', layout: 'portrait', margin: 36, bufferPages: true, info: { Title: `${orgName} · ${report.title} report`, Author: preparedBy ?? '', Creator: 'ExpenseChat' } });
      doc.pipe(res);
      // Urdu/Arabic: the built-in font has no such letters and the PDF library does not reorder mixed right-to-left text,
      // so a line holding any of that script is laid out here: right to left by runs, Urdu runs in Noto Naskh Arabic,
      // runs of Latin words and numbers in Helvetica in their own order.
      const fontDir = join(import.meta.dirname, 'fonts');
      doc.registerFont('urdu', join(fontDir, 'NotoNaskhArabic-Regular.ttf')).registerFont('urdu-bold', join(fontDir, 'NotoNaskhArabic-Bold.ttf'));
      const ARABIC = /[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/;
      const put = (text: string, x: number, y: number, o: { width: number; size: number; bold?: boolean; align?: 'left' | 'right'; color: string }) => {
        const latin = o.bold ? 'Helvetica-Bold' : 'Helvetica';
        doc.fill(o.color);
        if (!ARABIC.test(text)) { doc.font(latin).fontSize(o.size).text(text, x, y, { width: o.width, height: o.size + 3, align: o.align ?? 'left', lineBreak: false, ellipsis: true }); return; }
        const runs: { s: string; urdu: boolean }[] = [];
        for (const w of text.split(/\s+/).filter(Boolean)) {
          const urdu = ARABIC.test(w), last = runs.at(-1);
          if (last && last.urdu === urdu && !urdu) last.s += ` ${w}`; else runs.push({ s: w, urdu });
        }
        const gap = doc.font(latin).fontSize(o.size).widthOfString(' ');
        let cx = x + o.width; // right to left
        for (const r of runs) {
          const w = doc.font(r.urdu ? (o.bold ? 'urdu-bold' : 'urdu') : latin).fontSize(o.size).widthOfString(r.s);
          if (cx - w < x) break; // out of room: drop the rest rather than overprint
          doc.text(r.s, cx - w, r.urdu ? y - o.size * 0.35 : y, { lineBreak: false }); // Naskh sits higher in its line box
          cx -= w + gap;
        }
      };
      const C = { teal: `#${ACC}`, mist: `#${MIST}`, ink: `#${INK}`, muted: `#${MUTED}`, faint: '#8A929C', zebra: '#F6F8FA', rule: '#DDE2E7' };
      const L = 36, W = 523, BOTTOM = 772;
      // header band
      doc.rect(0, 0, 595, 74).fill(C.teal);
      put(orgName, L, 16, { width: 290, size: 20, bold: true, color: '#fff' });
      doc.font('Helvetica').fontSize(11).fillOpacity(0.9).text(`${report.title} report`, L, 44, { width: 290 }).fillOpacity(1);
      doc.fontSize(9).text(`${filters.from ? dayLabel(filters.from) : 'From the beginning'} – ${dayLabel(filters.to || stamp)}`, 330, 22, { width: 229, align: 'right' })
        .text(`Prepared by ${preparedBy ?? ''} · ${dayLabel(stamp)}`, 330, 37, { width: 229, align: 'right' })
        .text(`${expenseRows.length} ${expenseRows.length === 1 ? 'expense' : 'expenses'}${advanceRows.length ? ` · ${advanceRows.length} ${advanceRows.length === 1 ? 'advance' : 'advances'}` : ''}`, 330, 52, { width: 229, align: 'right' });
      // summary tiles: the total first and largest, then what is still open
      let y = 90;
      const tile = (label: string, value: string, x: number, w: number, big = false, color = C.ink) => {
        doc.roundedRect(x, y, w, 50, 6).fill(big ? C.mist : C.zebra);
        doc.fill(color).font('Helvetica-Bold').fontSize(big ? 13 : 10.5).text(value, x + 10, y + 9, { width: w - 20, lineBreak: false, ellipsis: true });
        doc.fill(C.muted).font('Helvetica').fontSize(8).text(label, x + 10, y + (big ? 32 : 30), { width: w - 20, lineBreak: false, ellipsis: true });
      };
      const tiles: [string, string, boolean?, string?][] = [[`Total expenses · ${expenseRows.length}`, `${base_currency} ${fmt(total)}`, true, C.teal]];
      byStatus.slice(0, 3).forEach(([st, e]) => tiles.push([`${st} · ${e.n}`, `${base_currency} ${fmt(e.total)}`]));
      if (advanceRows.length) tiles.push([`Advances given · ${advanceRows.length}`, `${base_currency} ${fmt(advanceTotal)}`]);
      if (outstanding) tiles.push(['Advances not accounted for', `${base_currency} ${fmt(outstanding)}`, false, `#${STATUS_HEX.needs_info}`]);
      tiles.splice(4); // four fit across a portrait page
      const tw = (W - (tiles.length - 1) * 8) / tiles.length;
      tiles.forEach(([lab, val, big, col], i) => tile(lab, val, L + i * (tw + 8), tw, big, col));
      y += 66;
      // the ledger
      // portrait page: the channel joins the description (only when the report spans channels), files count dropped
      const cols: [string, number, string, boolean?][] = [['Ref', 58, 'ref'], ['Date', 60, 'date'], ['Category', 56, 'category'],
        ['Description', 115, 'desc'], ['By', 52, 'who'], ['Status', 52, 'status'], ['Amount', 76, 'amt', true], ['Paid', 54, 'paid_s', true]];
      const header = () => {
        doc.rect(L, y, W, 20).fill(C.teal); let x = L;
        doc.fill('#fff').font('Helvetica-Bold').fontSize(8);
        cols.forEach(([h, w, , right]) => { doc.text(h, x + 5, y + 6, { width: w - 10, align: right ? 'right' : 'left', lineBreak: false }); x += w; });
        y += 20;
      };
      const room = (h: number) => { if (y + h > BOTTOM) { doc.addPage(); y = 36; header(); } };
      header();
      rows.forEach((r: any, i: number) => {
        const lines = r.items.length > 1 ? r.items.length : 0, h = 18 + lines * 12;
        room(h);
        if (i % 2) doc.rect(L, y, W, h).fill(C.zebra);
        const desc = [r.kind === 'advance' ? 'Advance' : '', r.title, r.vendor && r.vendor !== r.title ? r.vendor : '', filters.channel || filters.thread ? '' : `#${r.channel_path}`].filter(Boolean).join(' · ');
        const vals: Record<string, string> = { ...r, date: dayLabel(r.entry_date), desc, rc: r.receipts ? String(r.receipts) : '–', who: r.holder ?? r.payer ?? '',
          amt: `${r.currency} ${fmt(r.amount)}`, paid_s: Number(r.paid) ? fmt(r.paid) : '' };
        let x = L;
        cols.forEach(([, w, k, right]) => {
          const isStatus = k === 'status';
          put(String(vals[k] ?? ''), x + 5, y + 5, { width: w - 10, size: 8, bold: isStatus || k === 'amt', align: right ? 'right' : 'left',
            color: isStatus ? `#${STATUS_HEX[r.raw_status] ?? MUTED}` : k === 'ref' ? C.faint : C.ink });
          x += w;
        });
        // line items under their expense, indented, with their own amounts
        const dx = L + cols.slice(0, 3).reduce((a, c) => a + c[1], 0), ax = L + cols.slice(0, 6).reduce((a, c) => a + c[1], 0);
        if (lines) r.items.forEach((it: Item, j: number) => {
          const iy = y + 17 + j * 12;
          put(`${it.qty > 1 ? `${it.qty} × ` : ''}${it.description}`, dx + 14, iy, { width: 120, size: 7.5, color: C.muted });
          doc.fill(C.muted).font('Helvetica').fontSize(7.5).text(fmt(it.amount * it.qty), ax + 5, iy, { width: 66, align: 'right', lineBreak: false });
        });
        y += h;
      });
      if (!rows.length) { doc.fill(C.muted).font('Helvetica').fontSize(10).text('No entries match this report.', L, y + 10); y += 30; }
      room(24);
      doc.rect(L, y, W, 22).fill(C.mist);
      doc.fill(C.ink).font('Helvetica-Bold').fontSize(9.5).text(`Total expenses  ${base_currency} ${fmt(total)}${advanceRows.length ? `        Advances  ${base_currency} ${fmt(advanceTotal)}` : ''}`, L + 5, y + 7, { width: W - 10, align: 'right' });
      y += 40;
      // where the money went: by category and by person, side by side
      const mini = (title: string, data: [string, { n: number; total: number }][], x: number, w: number, top: number) => {
        let yy = top;
        doc.fill(C.ink).font('Helvetica-Bold').fontSize(10).text(title, x, yy); yy += 18;
        data.slice(0, 8).forEach(([k, e]) => {
          const share = total ? e.total / total : 0;
          put(k, x, yy, { width: w * 0.42, size: 8.5, color: C.ink });
          doc.rect(x + w * 0.44, yy + 2, Math.max(2, w * 0.3 * share), 6).fill(C.teal);
          doc.fill(C.muted).text(`${Math.round(share * 100)}%`, x + w * 0.44 + w * 0.3 + 4, yy, { width: 28, lineBreak: false });
          doc.fill(C.ink).font('Helvetica-Bold').text(fmt(e.total), x + w * 0.8, yy, { width: w * 0.2, align: 'right', lineBreak: false });
          yy += 15;
        });
        return yy;
      };
      const need = 30 + Math.min(8, Math.max(byCategory.length, byPerson.length)) * 15;
      if (expenseRows.length) {
        if (y + need > BOTTOM) { doc.addPage(); y = 36; }
        const end = Math.max(mini('By category', byCategory, L, 245, y), mini('By person', byPerson, L + 278, 245, y));
        y = end + 10;
      }
      // sign-off
      if (y + 36 > 800) { doc.addPage(); y = 60; } // the sign-off fits down to just above the footer
      doc.page.margins.bottom = 0; // lines and labels may sit below the text area; don't let them start new pages
      ['Prepared by', 'Reviewed by', 'Approved by'].forEach((label, i) => {
        const x = L + i * 180;
        doc.moveTo(x, y + 20).lineTo(x + 160, y + 20).lineWidth(0.6).strokeColor(C.faint).stroke();
        doc.fill(C.muted).font('Helvetica').fontSize(8).text(label, x, y + 25);
      });
      const pages = doc.bufferedPageRange();
      for (let i = 0; i < pages.count; i++) {
        doc.switchToPage(i);
        doc.page.margins.bottom = 0; // footer sits below the text area; without this it spills onto a blank page
        doc.fill(C.faint).font('Helvetica').fontSize(7.5)
          .text(`${orgName} · ${report.title} report · generated by ExpenseChat on ${dayLabel(stamp)}`, L, 812, { width: W * 0.75, lineBreak: false })
          .text(`Page ${i + 1} of ${pages.count}`, L + W * 0.75, 812, { width: W * 0.25, align: 'right', lineBreak: false });
      }
      doc.end();
      return;
    }
    // receipts: every attachment on the exported entries, foldered by date + thread
    res.set({ 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="${name}-receipts.zip"` });
    const zip = new ZipArchive();
    zip.pipe(res);
    const ids = rows.map((r: any) => r.thread_id);
    if (ids.length) {
      const [atts] = await pool.query<any[]>(`SELECT a.thread_id, a.storage_path, a.file_name FROM attachments a WHERE a.thread_id IN (?)`, [ids]);
      const uploads = process.env.UPLOAD_DIR ?? join(import.meta.dirname, 'uploads');
      for (const a of atts) {
        const row = rows.find((r: any) => r.thread_id === a.thread_id)!;
        const file = join(uploads, a.storage_path);
        if (existsSync(file)) zip.file(file, { name: `${row.entry_date}_${String(row.vendor ?? row.title ?? 'expense').replace(/[^\w-]/g, '_')}_${a.thread_id.slice(0, 8)}/${a.file_name}` });
      }
    }
    zip.append([COLS.map(c => c[1]).join(','), ...rows.map((r: any) => COLS.map(c => csvCell(r[c[0]])).join(','))].join('\n'), { name: 'report.csv' });
    await zip.finalize();
  });
}
