// The phone's report (offline mode): the same layout as the server PDF (server/export.ts), as HTML for expo-print.
// HTML renders Urdu and any other script correctly, which the server's built-in PDF font can't.
const STATUS_HEX: Record<string, string> = { draft: '#7B8490', submitted: '#3B7DD8', under_review: '#8B6CD8', approved: '#2E9E62', rejected: '#D9534F',
  needs_info: '#E08A2E', unpaid: '#C9962B', paid: '#169C8C', closed: '#6B7280' };
const LABEL: Record<string, string> = { submitted: 'Submitted', under_review: 'Under review', needs_info: 'Needs info', approved: 'Approved', unpaid: 'Unpaid', paid: 'Paid', rejected: 'Rejected', closed: 'Closed', draft: 'Draft' };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const dayLabel = (iso?: string) => { const [y, m, d] = String(iso ?? '').slice(0, 10).split('-').map(Number); return y ? `${d} ${MONTHS[m - 1]} ${y}` : ''; };
const esc = (v: unknown) => String(v ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
const fmt = (n: unknown) => Number(n ?? 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const items = (raw: unknown): { description: string; amount: number; qty: number }[] => {
  try { const a = typeof raw === 'string' ? JSON.parse(raw) : raw; return Array.isArray(a) ? a.map((i: any) => ({ description: String(i.description ?? ''), amount: Number(i.amount) || 0, qty: Number(i.qty) || 1 })) : []; }
  catch { return []; }
};
const split = (rows: Record<string, any>[], key: (r: Record<string, any>) => string) => [...rows.reduce<Map<string, { n: number; total: number }>>((m, r) => {
  const k = key(r) || 'Uncategorised', e = m.get(k) ?? { n: 0, total: 0 }; e.n++; e.total += Number(r.amount); return m.set(k, e);
}, new Map())].sort((a, b) => b[1].total - a[1].total);

export function reportHtml(o: { title: string; rows: Record<string, any>[]; from?: string; to?: string; preparedBy?: string; currency?: string; accent?: string }) {
  const today = new Date().toISOString().slice(0, 10), cur = o.currency ?? o.rows[0]?.currency ?? '';
  const exp = o.rows.filter(r => r.kind !== 'advance'), adv = o.rows.filter(r => r.kind === 'advance');
  const total = exp.reduce((s, r) => s + Number(r.amount), 0), advTotal = adv.reduce((s, r) => s + Number(r.amount), 0);
  const byStatus = split(exp, r => LABEL[r.status] ?? r.status).slice(0, 3);
  const bars = (title: string, data: [string, { n: number; total: number }][]) => `<div class="mini"><h3>${title}</h3>${data.slice(0, 8).map(([k, e]) => {
    const share = total ? e.total / total : 0;
    return `<div class="bar"><span class="k">${esc(k)}</span><span class="b"><i style="width:${Math.max(2, share * 100)}%"></i></span><span class="p">${Math.round(share * 100)}%</span><b>${fmt(e.total)}</b></div>`;
  }).join('')}</div>`;
  const org = o.rows[0]?.workspace ?? 'ExpenseChat';
  return `<!doctype html><html><head><meta charset="utf-8"><style>
  @page { size: A4 portrait; margin: 14mm 12mm; }
  /* the person's theme accent, deepened so white header text stays readable */
  :root { --acc: color-mix(in srgb, ${/^#[0-9a-f]{6}$/i.test(o.accent ?? '') ? o.accent : '#0F766E'} 72%, black); --mist: color-mix(in srgb, var(--acc) 14%, white); }
  body { font-family: -apple-system, Roboto, 'Noto Sans', 'Noto Nastaliq Urdu', sans-serif; color: #14171B; font-size: 10px; margin: 0; }
  header { background: var(--acc); color: #fff; padding: 14px 16px; display: flex; justify-content: space-between; border-radius: 6px; }
  header h1 { margin: 0; font-size: 20px; } header p { margin: 4px 0 0; opacity: .9; font-size: 11px; } header .r { text-align: right; font-size: 9px; line-height: 1.6; }
  .tiles { display: flex; gap: 8px; margin: 12px 0; } .tile { flex: 1; background: #F6F8FA; border-radius: 6px; padding: 8px 10px; }
  .tile b { display: block; font-size: 13px; } .tile span { color: #4A525C; font-size: 8px; } .tile.big { background: var(--mist); } .tile.big b { color: var(--acc); font-size: 16px; }
  table { width: 100%; border-collapse: collapse; } th { background: var(--acc); color: #fff; text-align: left; padding: 6px 5px; font-size: 8px; }
  td { padding: 5px; vertical-align: top; } tr:nth-child(even) td { background: #F6F8FA; } .n { text-align: right; white-space: nowrap; } .ref { color: #8A929C; }
  .st { font-weight: 700; } .it { color: #4A525C; font-size: 8.5px; padding-left: 10px; } .tot td { background: var(--mist) !important; font-weight: 700; font-size: 11px; }
  .minis { display: flex; gap: 40px; margin-top: 14px; page-break-inside: avoid; } .mini { flex: 1; } .mini h3 { font-size: 11px; margin: 0 0 6px; }
  .bar { display: flex; align-items: center; gap: 6px; margin: 3px 0; } .bar .k { width: 38%; } .bar .b { flex: 1; } .bar i { display: block; height: 6px; background: var(--acc); }
  .bar .p { width: 30px; color: #4A525C; } .bar b { width: 80px; text-align: right; }
  .sign { display: flex; gap: 40px; margin-top: 30px; page-break-inside: avoid; } .sign div { flex: 1; border-top: .6px solid #8A929C; padding-top: 4px; color: #4A525C; font-size: 8px; }
  </style></head><body>
  <header><div><h1>${esc(org)}</h1><p>${esc(o.title)} report</p></div>
    <div class="r">${o.from ? dayLabel(o.from) : 'From the beginning'} – ${dayLabel(o.to || today)}<br>${o.preparedBy ? `Prepared by ${esc(o.preparedBy)} · ` : ''}${dayLabel(today)}<br>${exp.length} ${exp.length === 1 ? 'expense' : 'expenses'}${adv.length ? ` · ${adv.length} ${adv.length === 1 ? 'advance' : 'advances'}` : ''}</div></header>
  <div class="tiles"><div class="tile big"><b>${esc(cur)} ${fmt(total)}</b><span>Total expenses · ${exp.length}</span></div>
    ${byStatus.map(([k, e]) => `<div class="tile"><b>${esc(cur)} ${fmt(e.total)}</b><span>${esc(k)} · ${e.n}</span></div>`).join('')}
    ${adv.length ? `<div class="tile"><b>${esc(cur)} ${fmt(advTotal)}</b><span>Advances given · ${adv.length}</span></div>` : ''}</div>
  <table><tr><th>Ref</th><th>Date</th><th>Channel</th><th>Category</th><th>Description</th><th>By</th><th>Status</th><th class="n">Files</th><th class="n">Amount</th><th class="n">Paid</th></tr>
  ${o.rows.map(r => `<tr><td class="ref">EX-${esc(String(r.id ?? '').slice(0, 6).toUpperCase())}</td><td>${dayLabel(r.date)}</td>
    <td>${esc(r.parent_channel ? `${r.parent_channel} › ${r.channel}` : r.channel)}</td><td>${esc(r.category)}</td>
    <td>${esc([r.kind === 'advance' ? 'Advance' : '', r.title, r.vendor && r.vendor !== r.title ? r.vendor : ''].filter(Boolean).join(' · '))}
      ${items(r.line_items).length > 1 ? items(r.line_items).map(i => `<div class="it">${i.qty > 1 ? `${i.qty} × ` : ''}${esc(i.description)} — ${fmt(i.amount * i.qty)}</div>`).join('') : ''}</td>
    <td>${esc(r.payer)}</td><td class="st" style="color:${STATUS_HEX[r.status] ?? '#4A525C'}">${r.kind === 'advance' && r.status === 'paid' ? 'Handed over' : LABEL[r.status] ?? esc(r.status)}</td>
    <td class="n">${Number(r.receipts) || '–'}</td><td class="n"><b>${esc(r.currency)} ${fmt(r.amount)}</b></td><td class="n">${Number(r.paid) ? fmt(r.paid) : ''}</td></tr>`).join('')}
  ${o.rows.length ? '' : '<tr><td colspan="10">No entries match this report.</td></tr>'}
  <tr class="tot"><td colspan="10" class="n">Total expenses ${esc(cur)} ${fmt(total)}${adv.length ? ` &nbsp;&nbsp;&nbsp; Advances ${esc(cur)} ${fmt(advTotal)}` : ''}</td></tr></table>
  ${exp.length ? `<div class="minis">${bars('By category', split(exp, r => r.category))}${bars('By person', split(exp, r => r.payer))}</div>` : ''}
  <div class="sign"><div>Prepared by</div><div>Reviewed by</div><div>Approved by</div></div>
  </body></html>`;
}
