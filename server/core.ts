// Portable core of the ExpenseChat API: domain rules + the route handlers that only need a database.
// No Node or Express imports, so the same code runs in the server (MySQL or SQLite) and on the phone (expo-sqlite, offline mode).
import { canTransition, canEditFields, canComment, isApprover, type Role, type Status } from '../src/lib/workflow.ts';

/** The slice of a mysql2/promise pool the core uses; server/sqlite.ts and the phone (src/lib/local.ts) provide the same shape. */
export type Conn = { query(sql: string, params?: unknown[]): Promise<any> };
export type PoolConnection = Conn & { beginTransaction(): Promise<unknown>; commit(): Promise<unknown>; rollback(): Promise<unknown>; release(): void };
export type Pool = Conn & { getConnection(): Promise<PoolConnection> };

export class HttpError extends Error {
  status: number;
  constructor(status: number, msg: string) { super(msg); this.status = status; }
}
export const fail = (status: number, msg: string): never => { throw new HttpError(status, msg); };

let newId: () => string = () => globalThis.crypto.randomUUID();
/** The phone has no crypto.randomUUID; it plugs its own generator in. */
export const setIdGenerator = (fn: () => string) => { newId = fn; };
const randomUUID = () => newId();

export const DEFAULT_CATEGORIES = ['Travel', 'Meals', 'Office supplies', 'Utilities', 'Fuel', 'Salaries', 'Rent', 'Software', 'Other'];

export type Q = Pool | PoolConnection;
export async function rows<T = any>(db: Q, sql: string, params: unknown[] = []): Promise<T[]> {
  const [r] = await db.query(sql, params);
  return r as T[];
}
export const one = async <T = any>(db: Q, sql: string, params: unknown[] = []) => (await rows<T>(db, sql, params))[0];

const realRole = async (db: Q, uid: string, channelId: string) =>
  (await one<{ role: Role }>(db, 'SELECT role FROM channel_members WHERE channel_id = ? AND user_id = ?', [channelId, uid]))?.role ?? null;
/** The user's role, raised to approver while someone has delegated their approvals to them. */
/**
 * THE rule for who sees which record; every query returning records uses it (one ? = the viewer).
 * Owners, approvers and active delegates see all. Others by their record_scope: 'all', 'own' (made by or given to them),
 * or 'selected' (own plus the people assigned to them).
 */
/** A delegation counts only while the person who gave it is still an approver or owner of that channel. */
const activeDelegation = (ch: string, to: string) => `EXISTS (SELECT 1 FROM delegations vd JOIN channel_members fm ON fm.channel_id = vd.channel_id
  AND fm.user_id = vd.from_user AND fm.role IN ('owner','approver') WHERE vd.channel_id = ${ch} AND vd.to_user = ${to} AND vd.until_date >= CURDATE())`;
export const visibleSql = (a = 't') => `EXISTS (SELECT 1 FROM channel_members vm WHERE vm.channel_id = ${a}.channel_id AND vm.user_id = ? AND (
  vm.role IN ('owner','approver') OR vm.record_scope = 'all' OR ${a}.created_by = vm.user_id OR ${a}.assigned_to = vm.user_id
  OR (vm.record_scope = 'selected' AND EXISTS (SELECT 1 FROM scope_users su WHERE su.channel_id = vm.channel_id AND su.user_id = vm.user_id AND su.can_see IN (${a}.created_by, ${a}.assigned_to)))
  OR EXISTS (SELECT 1 FROM thread_messages mm WHERE mm.thread_id = ${a}.id AND mm.mentions LIKE CONCAT('%"', vm.user_id, '"%'))
  OR ${activeDelegation('vm.channel_id', 'vm.user_id')}))`;
export const channelRole = async (db: Q, uid: string, channelId: string) => {
  const role = await realRole(db, uid, channelId);
  if (role !== 'member') return role;
  const d = await one(db, `SELECT 1 AS y FROM channels WHERE id = ? AND ${activeDelegation('channels.id', '?')}`, [channelId, uid]);
  return d ? ('approver' as Role) : role;
};
export const wsRole = async (db: Q, uid: string, wsId: string) =>
  (await one<{ role: string }>(db, 'SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?', [wsId, uid]))?.role ?? null;

export async function audit(db: Q, actor: string | null, channelId: string | null, table: string, rowId: string, action: string, oldRow: unknown, newRow: unknown) {
  await db.query('INSERT INTO audit_logs (channel_id, table_name, row_id, action, actor, old_row, new_row) VALUES (?,?,?,?,?,?,?)',
    [channelId, table, rowId, action, actor, oldRow ? JSON.stringify(oldRow) : null, newRow ? JSON.stringify(newRow) : null]);
}

export async function tx<T>(pool: Pool, fn: (c: PoolConnection) => Promise<T>): Promise<T> {
  const c = await pool.getConnection();
  try { await c.beginTransaction(); const r = await fn(c); await c.commit(); return r; }
  catch (e) { await c.rollback(); throw e; }
  finally { c.release(); }
}

// ───────────── domain operations (also used by seed) ─────────────
export async function createWorkspace(pool: Pool, uid: string, name: string) {
  if (!name?.trim() || name.length > 80) fail(400, 'workspace name required');
  return tx(pool, async c => {
    const id = randomUUID();
    await c.query('INSERT INTO workspaces (id, name, created_by) VALUES (?,?,?)', [id, name.trim(), uid]);
    await c.query('INSERT INTO workspace_members VALUES (?,?,?)', [id, uid, 'admin']);
    await c.query('INSERT INTO categories (workspace_id, name) VALUES ?', [DEFAULT_CATEGORIES.map(n => [id, n])]);
    return id;
  });
}

export async function createChannel(pool: Pool, uid: string, wsId: string, name: string, approvalRequired = true, parentId?: string | null) {
  if (parentId) {
    const parent = await one(pool, 'SELECT workspace_id, parent_id FROM channels WHERE id = ?', [parentId]);
    if (!parent || parent.workspace_id !== wsId) fail(400, 'parent channel not found in this workspace');
    if (parent.parent_id) fail(400, 'a sub-channel cannot have its own sub-channels');
    if ((await realRole(pool, uid, parentId)) !== 'owner') fail(403, 'only the channel owner can add sub-channels');
  }
  if (!(await wsRole(pool, uid, wsId))) fail(403, 'not a workspace member');
  if (!name?.trim() || name.length > 80) fail(400, 'channel name required');
  return tx(pool, async c => {
    const id = randomUUID();
    await c.query('INSERT INTO channels (id, workspace_id, name, approval_required, created_by, parent_id) VALUES (?,?,?,?,?,?)',
      [id, wsId, name.trim(), approvalRequired, uid, parentId ?? null]);
    await c.query('INSERT INTO channel_members (channel_id, user_id, role) VALUES (?,?,?)', [id, uid, 'owner']);
    await audit(c, uid, id, 'channel_members', uid, 'INSERT', null, { role: 'owner' });
    if (parentId) await c.query(`INSERT INTO channel_members (channel_id, user_id, role, monthly_limit)
      SELECT ?, user_id, role, monthly_limit FROM channel_members WHERE channel_id = ? AND user_id <> ?`, [id, parentId, uid]); // same people as the parent
    if (parentId) {
      for (const m of await rows(c, 'SELECT user_id, record_scope FROM channel_members WHERE channel_id = ? AND user_id <> ?', [parentId, uid]))
        await c.query('UPDATE channel_members SET record_scope = ? WHERE channel_id = ? AND user_id = ?', [m.record_scope, id, m.user_id]);
      await c.query('INSERT INTO scope_users (channel_id, user_id, can_see) SELECT ?, user_id, can_see FROM scope_users WHERE channel_id = ?', [id, parentId]);
    }
    return id;
  });
}

export const ROLES: Role[] = ['owner', 'approver', 'member', 'viewer'];
export async function addChannelMember(pool: Pool, uid: string, channelId: string, email: string, role: Role) {
  if ((await channelRole(pool, uid, channelId)) !== 'owner') fail(403, 'only the channel owner can add members');
  if (!ROLES.includes(role)) fail(400, 'bad role');
  const u = await one(pool, 'SELECT id FROM users WHERE email = ?', [String(email).trim().toLowerCase()]);
  if (!u) fail(404, 'no user with that email has signed up yet');
  const ch = await one(pool, 'SELECT workspace_id FROM channels WHERE id = ?', [channelId]);
  await tx(pool, async c => {
    await c.query('INSERT IGNORE INTO workspace_members VALUES (?,?,?)', [ch.workspace_id, u.id, 'member']);
    await c.query('INSERT INTO channel_members (channel_id, user_id, role) VALUES (?,?,?) ON DUPLICATE KEY UPDATE role = VALUES(role)', [channelId, u.id, role]);
    await audit(c, uid, channelId, 'channel_members', u.id, 'UPSERT', null, { role });
  });
}

const FIELDS = ['title', 'amount', 'currency', 'category_id', 'vendor', 'expense_date', 'payment_method', 'tag', 'notes', 'due_date', 'fx_rate', 'line_items'] as const;
export function cleanFields(body: any) {
  const out: Record<string, unknown> = {};
  for (const f of FIELDS) if (f in body) out[f] = body[f] === '' ? null : body[f];
  if ('fx_rate' in out && out.fx_rate != null && !(Number(out.fx_rate) > 0)) fail(400, 'bad exchange rate');
  if ('amount' in out && out.amount != null && !(Number.isFinite(Number(out.amount)) && Number(out.amount) >= 0)) fail(400, 'bad amount');
  if ('currency' in out && !/^[A-Z]{3}$/.test(String(out.currency))) fail(400, 'currency must be a 3-letter code');
  for (const d of ['expense_date', 'due_date']) if (out[d] != null && !/^\d{4}-\d{2}-\d{2}$/.test(String(out[d]))) fail(400, `bad ${d}`);
  if ('line_items' in out) out.line_items = cleanItems(out.line_items, out);
  return out;
}

/** Line items: [{ description, amount, qty? }]. When present, the expense amount is their total (server is the source of truth). */
export function cleanItems(raw: unknown, out: Record<string, unknown>) {
  if (raw == null || (Array.isArray(raw) && !raw.length)) return null;
  if (!Array.isArray(raw) || raw.length > 100) fail(400, 'line_items must be a list of at most 100 items');
  const items = (raw as any[]).map(i => {
    const description = String(i?.description ?? '').trim().slice(0, 200);
    const amount = Number(i?.amount), qty = i?.qty == null || i.qty === '' ? 1 : Number(i.qty);
    if (!description) fail(400, 'every line item needs a description');
    if (!(Number.isFinite(amount) && amount >= 0)) fail(400, `bad amount for "${description}"`);
    if (!(Number.isFinite(qty) && qty > 0)) fail(400, `bad quantity for "${description}"`);
    const id = /^[\w-]{1,40}$/.test(String(i?.id ?? '')) ? String(i.id) : randomUUID();
    return { id, description, qty, amount: Math.round(amount * 100) / 100, category_id: i?.category_id ? String(i.category_id) : null, status: 'pending' as ItemStatus }; // amount = unit price
  });
  out.amount = itemsTotal(items);
  return JSON.stringify(items);
}

export type ItemStatus = 'pending' | 'approved' | 'rejected' | 'needs_info';
type Item = { id: string; qty: number; amount: number; status?: ItemStatus; reason?: string | null; decided_by?: string | null };
/** Expense total = items not rejected, so a partial approval posts only what was approved. */
export const itemsTotal = (items: Item[]) => Math.round(items.filter(i => i.status !== 'rejected').reduce((s, i) => s + i.qty * i.amount, 0) * 100) / 100;
export const parseItems = (raw: unknown): Item[] => (typeof raw === 'string' ? JSON.parse(raw) : raw) ?? [];

/** An edit keeps each item's decision unless its quantity or price changed. */
function keepDecisions(next: string, prev: unknown, out: Record<string, unknown>) {
  const old = new Map(parseItems(prev).map(i => [i.id, i]));
  const items = parseItems(next).map(i => {
    const o = old.get(i.id);
    const route = o ? { approver_id: (o as any).approver_id ?? null, route_rule: (o as any).route_rule ?? null } : {}; // routing stays with the item
    return o && o.amount === i.amount && o.qty === i.qty ? { ...i, ...route, status: o.status ?? 'pending', reason: o.reason ?? null, decided_by: o.decided_by ?? null } : { ...i, ...route };
  });
  out.amount = itemsTotal(items);
  return JSON.stringify(items);
}

/** Routing rules (channel.item_routing): the first rule an item matches decides who approves it.
 *  [{ min_amount?: number, category_id?: string, approver_id: string }] — e.g. items over 50,000 go to finance. */
export type RouteRule = { min_amount?: number | null; category_id?: string | null; approver_id: string };
export function routeItems(items: (Item & { category_id?: string | null })[], rules: RouteRule[] | null) {
  for (const i of items) {
    const n = (rules ?? []).findIndex(r => (r.min_amount == null || i.qty * i.amount >= Number(r.min_amount)) && (!r.category_id || r.category_id === i.category_id));
    Object.assign(i, n < 0 ? { approver_id: null, route_rule: null } : { approver_id: rules![n].approver_id, route_rule: n });
  }
  return items;
}

/** Split one line item into parts (e.g. 320 = 200 hardware + 120 warranty). Parts must add up to the item; each is decided on its own. */
export async function splitItem(pool: Pool, uid: string, threadId: string, itemId: string, rawParts: unknown) {
  if (!Array.isArray(rawParts) || rawParts.length < 2 || rawParts.length > 20) fail(400, 'split into 2 to 20 parts');
  return tx(pool, async c => {
    const t = await one(c, 'SELECT * FROM threads WHERE id = ? FOR UPDATE', [threadId]);
    if (!t) fail(404, 'thread not found');
    const role = await channelRole(c, uid, t.channel_id);
    if (!role) fail(404, 'thread not found');
    if (!canEditFields(t.status, role, t.created_by === uid) || ['approved', 'unpaid', 'paid'].includes(t.status)) fail(403, 'this expense can no longer be split');
    const items = parseItems(t.line_items) as (Item & { description: string; category_id?: string | null })[];
    const at = items.findIndex(i => i.id === itemId);
    if (at < 0) fail(404, 'line item not found');
    const orig = items[at];
    const parts = (rawParts as any[]).map(p => {
      const description = String(p?.description ?? '').trim().slice(0, 200), amount = Math.round(Number(p?.amount) * 100) / 100;
      if (!description) fail(400, 'every part needs a description');
      if (!(amount > 0)) fail(400, `bad amount for "${description}"`);
      return { id: randomUUID(), description, qty: 1, amount, category_id: p?.category_id ? String(p.category_id) : orig.category_id ?? null, status: 'pending' as ItemStatus, split_from: orig.id,
        approver_id: (orig as any).approver_id ?? null, route_rule: (orig as any).route_rule ?? null };
    });
    const whole = Math.round(orig.qty * orig.amount * 100) / 100, sum = Math.round(parts.reduce((s, p) => s + p.amount, 0) * 100) / 100;
    if (sum !== whole) fail(400, `the parts add up to ${sum.toFixed(2)}, but the item is ${whole.toFixed(2)}`);
    await assertItemCategories(c, t.channel_id, JSON.stringify(parts));
    items.splice(at, 1, ...parts);
    await c.query('UPDATE threads SET line_items = ?, amount = ? WHERE id = ?', [JSON.stringify(items), itemsTotal(items), threadId]);
    await systemMessage(c, threadId, `${await userName(c, uid)} split "${orig.description}" into ${parts.map(p => `${p.description} ${p.amount.toFixed(2)}`).join(' + ')}`);
    await audit(c, uid, t.channel_id, 'threads', threadId, 'SPLIT', { item: orig }, { parts });
    return { ids: parts.map(p => p.id) };
  });
}

/** Approver decides one line item while the expense is under review. */
export async function decideItem(pool: Pool, uid: string, threadId: string, itemId: string, status: ItemStatus, reason?: string | null) {
  if (!['pending', 'approved', 'rejected', 'needs_info'].includes(status)) fail(400, 'bad item status');
  if (status !== 'approved' && status !== 'pending' && !reason?.trim()) fail(400, 'a reason is required');
  return tx(pool, async c => {
    const t = await one(c, 'SELECT * FROM threads WHERE id = ? FOR UPDATE', [threadId]);
    if (!t) fail(404, 'thread not found');
    const role = await channelRole(c, uid, t.channel_id);
    if (!role) fail(404, 'thread not found');
    if (!isApprover(role) || t.created_by === uid) fail(403, 'only another approver can decide line items');
    if (!['submitted', 'under_review'].includes(t.status)) fail(400, 'line items can be decided only while the expense is under review');
    const items = parseItems(t.line_items);
    const it = items.find(i => i.id === itemId) ?? fail(404, 'line item not found');
    const routedTo = (it as any).approver_id as string | null | undefined;
    if (routedTo && routedTo !== uid && role !== 'owner') fail(403, 'this item is routed to another approver');
    const prev = it.status ?? 'pending';
    Object.assign(it, { status, reason: reason?.trim() || null, decided_by: status === 'pending' ? null : uid });
    const amount = itemsTotal(items);
    await c.query('UPDATE threads SET line_items = ?, amount = ? WHERE id = ?', [JSON.stringify(items), amount, threadId]);
    const desc = (it as any).description;
    await systemMessage(c, threadId, `${await userName(c, uid)} marked "${desc}" ${status.replace('_', ' ')}${reason?.trim() ? `: ${reason.trim()}` : ''}`);
    if (status !== 'pending') await notify(c, [t.created_by], uid, threadId, 'status', `${t.title ?? t.vendor ?? 'expense'}: "${desc}" ${status.replace('_', ' ')}`);
    await audit(c, uid, t.channel_id, 'threads', threadId, 'ITEM', { item: itemId, status: prev }, { item: itemId, status, reason: reason ?? null });
    return { status, amount };
  });
}

/** Every item category must belong to the channel's workspace. */
async function assertItemCategories(db: Q, channelId: string, lineItems: unknown) {
  if (typeof lineItems !== 'string') return;
  const ids = [...new Set((JSON.parse(lineItems) as { category_id: string | null }[]).map(i => i.category_id).filter(Boolean))];
  if (!ids.length) return;
  const found = await rows(db, 'SELECT k.id FROM categories k JOIN channels ch ON ch.workspace_id = k.workspace_id WHERE ch.id = ? AND k.id IN (?)', [channelId, ids]);
  if (found.length !== ids.length) fail(400, 'unknown item category');
}

/** Advance money trail: handed over (payments) minus spent with evidence minus cash returned. Negative = the holder is owed. */
export async function advanceBalance(db: Q, threadId: string) {
  const sum = async (cond: string) => Number((await one(db, `SELECT COALESCE(SUM(amount),0) AS s FROM settlements WHERE thread_id = ? AND ${cond}`, [threadId])).s);
  const issued = Number((await one(db, 'SELECT COALESCE(SUM(amount),0) AS s FROM payments WHERE thread_id = ?', [threadId])).s);
  const spent = await sum(`kind = 'expense' AND review_status <> 'rejected'`), returned = await sum(`kind = 'returned'`), reimbursed = await sum(`kind = 'reimbursed'`);
  const pending = await sum(`kind = 'expense' AND review_status = 'pending'`);
  return { issued, spent, returned, reimbursed, pending, outstanding: Math.round((issued - spent - returned + reimbursed) * 100) / 100 };
}

async function syncAdvanceLedger(c: Q, t: any, spent: number) {
  if (!spent) { await c.query('DELETE FROM ledger_entries WHERE thread_id = ?', [t.id]); return; }
  const ch = await one(c, 'SELECT c.id, c.workspace_id, w.base_currency FROM channels c JOIN workspaces w ON w.id = c.workspace_id WHERE c.id = ?', [t.channel_id]);
  const fx = t.currency === ch.base_currency ? 1 : Number(t.fx_rate) || 1;
  await c.query(`INSERT INTO ledger_entries (id, thread_id, workspace_id, channel_id, entry_date, category_id, amount, currency, fx_rate, payer, status)
    VALUES (?,?,?,?,?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE amount = VALUES(amount), entry_date = VALUES(entry_date), status = VALUES(status)`,
    [randomUUID(), t.id, ch.workspace_id, ch.id, t.expense_date ?? new Date().toISOString().slice(0, 10), t.category_id, spent, t.currency, fx, t.assigned_to ?? t.created_by, 'paid']);
}

/** The holder (or an approver) accounts for an advance: spending needs an evidence file; returned cash cannot exceed what is outstanding. */
export async function addSettlement(pool: Pool, uid: string, threadId: string, body: any) {
  const kind = ['returned', 'reimbursed'].includes(body.kind) ? body.kind as string : 'expense';
  const amount = Math.round(Number(body.amount) * 100) / 100;
  if (!(amount > 0)) fail(400, 'amount must be more than 0');
  const defaults: Record<string, string> = { returned: 'Cash returned', reimbursed: 'Overspend paid back to holder', expense: '' };
  const description = String(body.description ?? defaults[kind]).trim().slice(0, 200) || defaults[kind];
  if (!description) fail(400, 'say what the money was spent on');
  const spentOn = body.spent_on ?? new Date().toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(spentOn)) fail(400, 'bad date');
  if (kind === 'expense' && !body.attachment_id) fail(400, 'attach the receipt or other evidence');
  return tx(pool, async c => {
    const t = await settlementThread(c, uid, threadId);
    if (kind === 'reimbursed' && !isApprover(await channelRole(c, uid, t.channel_id))) fail(403, 'only an approver can record a reimbursement');
    if (body.attachment_id && !(await one(c, 'SELECT 1 FROM attachments WHERE id = ? AND thread_id = ?', [body.attachment_id, threadId]))) fail(400, 'evidence must be attached to this advance');
    const b = await advanceBalance(c, threadId);
    if (kind === 'returned' && amount > b.outstanding + 0.005) fail(400, `only ${t.currency} ${b.outstanding.toFixed(2)} is outstanding`);
    if (kind === 'reimbursed' && amount > -b.outstanding + 0.005) fail(400, `only ${t.currency} ${Math.max(-b.outstanding, 0).toFixed(2)} is owed to the holder`);
    const id = randomUUID();
    await c.query('INSERT INTO settlements (id, thread_id, kind, description, amount, spent_on, attachment_id, created_by, review_status) VALUES (?,?,?,?,?,?,?,?,?)',
      [id, threadId, kind, description, amount, spentOn, body.attachment_id ?? null, uid, kind === 'expense' ? 'pending' : 'accepted']);
    await syncAdvanceLedger(c, t, b.spent + (kind === 'expense' ? amount : 0));
    const who = await userName(c, uid);
    const said = kind === 'expense' ? `added evidence for ${t.currency} ${amount.toFixed(2)} (${description})` : kind === 'returned' ? `recorded cash returned: ${t.currency} ${amount.toFixed(2)}` : `paid back the holder: ${t.currency} ${amount.toFixed(2)}`;
    await systemMessage(c, threadId, `${who} ${said}`);
    if (kind === 'expense') await notify(c, await approverIds(c, t.channel_id), uid, threadId, 'approval_request', `${who} ${said} on ${t.title ?? 'an advance'}: review it`);
    await audit(c, uid, t.channel_id, 'settlements', id, 'INSERT', null, { kind, description, amount, spent_on: spentOn });
    return { id };
  });
}

/** Approver accepts or rejects one piece of evidence. Rejected spending goes back to "still to account for". */
export async function reviewSettlement(pool: Pool, uid: string, threadId: string, id: string, body: any) {
  const decision = body.decision === 'rejected' ? 'rejected' : 'accepted';
  const note = String(body.note ?? '').trim().slice(0, 200) || null;
  if (decision === 'rejected' && !note) fail(400, 'say why the evidence is rejected');
  await tx(pool, async c => {
    const t = await settlementThread(c, uid, threadId);
    const role = await channelRole(c, uid, t.channel_id);
    if (!isApprover(role)) fail(403, 'only an approver can review evidence');
    const s = await one(c, `SELECT * FROM settlements WHERE id = ? AND thread_id = ? AND kind = 'expense'`, [id, threadId]);
    if (!s) fail(404, 'not found');
    if (s.created_by === uid && role !== 'owner') fail(403, 'someone else has to review your own evidence');
    await c.query('UPDATE settlements SET review_status = ?, review_note = ? WHERE id = ?', [decision, note, id]);
    await syncAdvanceLedger(c, t, (await advanceBalance(c, threadId)).spent);
    await systemMessage(c, threadId, `${await userName(c, uid)} ${decision} evidence: ${s.description}${note ? ` (${note})` : ''}`);
    await notify(c, [s.created_by], uid, threadId, 'status', `Evidence ${decision}: ${s.description}${note ? ` (${note})` : ''}`);
    await audit(c, uid, t.channel_id, 'settlements', id, 'REVIEW', { review_status: s.review_status }, { review_status: decision, note });
  });
}

async function settlementThread(c: Q, uid: string, threadId: string) {
  const t = await one(c, 'SELECT * FROM threads WHERE id = ? FOR UPDATE', [threadId]);
  const role = t ? await channelRole(c, uid, t.channel_id) : null;
  if (!role) fail(404, 'thread not found');
  if (t.kind !== 'advance') fail(400, 'this is not an advance');
  if (!isApprover(role) && (t.assigned_to ?? t.created_by) !== uid) fail(403, 'only the person holding the advance or an approver can do this');
  if (!['unpaid', 'paid'].includes(t.status)) fail(400, 'record the handover first; closed advances cannot change');
  return t;
}

export async function removeSettlement(pool: Pool, uid: string, threadId: string, id: string) {
  await tx(pool, async c => {
    const t = await settlementThread(c, uid, threadId);
    const s = await one(c, 'SELECT * FROM settlements WHERE id = ? AND thread_id = ?', [id, threadId]);
    if (!s) fail(404, 'not found');
    if (s.review_status === 'accepted' && !isApprover(await channelRole(c, uid, t.channel_id))) fail(403, 'accepted evidence can only be removed by an approver');
    await c.query('DELETE FROM settlements WHERE id = ?', [id]);
    await syncAdvanceLedger(c, t, (await advanceBalance(c, threadId)).spent);
    await audit(c, uid, t.channel_id, 'settlements', id, 'DELETE', s, null);
  });
}

export async function createThread(pool: Pool, uid: string, channelId: string, body: any) {
  const role = await channelRole(pool, uid, channelId);
  if (!role || role === 'viewer') fail(403, 'permission denied');
  const f = cleanFields(body);
  await assertItemCategories(pool, channelId, f.line_items);
  if (f.category_id && !(await one(pool, `SELECT 1 AS y FROM categories k JOIN channels ch ON ch.workspace_id = k.workspace_id
    WHERE k.id = ? AND ch.id = ?`, [f.category_id, channelId]))) fail(400, 'unknown category');
  const source = body.source_type ?? 'form';
  if (body.kind === 'advance') {
    f.kind = 'advance';
    if (body.assigned_to) {
      if (!(await channelRole(pool, String(body.assigned_to), channelId))) fail(400, 'the person given the advance must be a channel member');
      f.assigned_to = String(body.assigned_to);
    }
  }
  if (!['form', 'voice', 'photo'].includes(source)) fail(400, 'bad source_type');
  const id = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(body.id)) ? String(body.id).toLowerCase() : randomUUID();
  const existing = await one(pool, 'SELECT created_by FROM threads WHERE id = ?', [id]);
  if (existing) { if (existing.created_by !== uid) fail(409, 'id already used'); return id; } // offline retry
  const cols = Object.keys(f);
  await tx(pool, async c => {
    await c.query(`INSERT INTO threads (id, channel_id, created_by, status, source_type${cols.map(k => `, ${k}`).join('')})
      VALUES (?,?,?,'draft',?${cols.map(() => ',?').join('')})`, [id, channelId, uid, source, ...Object.values(f)]);
    await audit(c, uid, channelId, 'threads', id, 'INSERT', null, f);
  });
  return id;
}

export async function updateThread(pool: Pool, uid: string, threadId: string, body: any) {
  const f = cleanFields(body);
  if (!Object.keys(f).length) fail(400, 'nothing to update');
  await tx(pool, async c => {
    const t = await one(c, 'SELECT * FROM threads WHERE id = ? FOR UPDATE', [threadId]);
    if (!t) fail(404, 'thread not found');
    const role = await channelRole(c, uid, t.channel_id);
    if (!role) fail(404, 'thread not found');
    if (!canEditFields(t.status, role, t.created_by === uid)) fail(403, 'this expense is locked for you');
    // offline edits carry the version they were based on; reject if someone else saved since
    if (body.if_updated_at && body.if_updated_at !== t.updated_at) fail(409, 'this expense was changed by someone else; reload and re-apply');
    await assertItemCategories(c, t.channel_id, f.line_items);
    if (typeof f.line_items === 'string') f.line_items = keepDecisions(f.line_items, t.line_items, f);
    if (f.category_id && !(await one(c, `SELECT 1 FROM categories k JOIN channels ch ON ch.workspace_id = k.workspace_id
      WHERE k.id = ? AND ch.id = ?`, [f.category_id, t.channel_id]))) fail(400, 'unknown category');
    // an approved amount is what was approved: changing the money after approval sends it back for review,
    // so the owner limit, monthly limit and separation of duties run again on the new figure
    const moneyChanged = ('amount' in f && Number(f.amount) !== Number(t.amount)) || ('currency' in f && f.currency !== t.currency)
      || ('fx_rate' in f && Number(f.fx_rate ?? 0) !== Number(t.fx_rate ?? 0));
    if (moneyChanged && t.kind !== 'advance' && ['approved', 'unpaid', 'paid'].includes(t.status)) {
      if (Number((await one(c, 'SELECT COALESCE(SUM(amount),0) AS s FROM payments WHERE thread_id = ?', [threadId])).s) > 0)
        fail(409, 'payments are already recorded on this expense, so its amount can no longer change');
      f.status = 'under_review';
      await c.query('DELETE FROM ledger_entries WHERE thread_id = ?', [threadId]);
      await c.query('DELETE FROM approvals WHERE thread_id = ?', [threadId]);
      await systemMessage(c, threadId, `${await userName(c, uid)} changed the amount after approval: back to review`);
      await notify(c, await approverIds(c, t.channel_id), uid, threadId, 'approval_request', `Amount changed after approval: ${t.title ?? t.vendor ?? 'expense'} needs approving again`);
    }
    await c.query(`UPDATE threads SET ${Object.keys(f).map(k => `${k} = ?`).join(', ')} WHERE id = ?`, [...Object.values(f), threadId]);
    // keep a posted ledger entry in step with approver edits
    // keep the ledger row in step with the edited expense (portable SQL: runs on MySQL and SQLite)
    const nt = await one(c, 'SELECT amount, currency, category_id, expense_date FROM threads WHERE id = ?', [threadId]);
    if (t.kind !== 'advance') await c.query('UPDATE ledger_entries SET amount = ?, currency = ?, category_id = ?, entry_date = COALESCE(?, entry_date) WHERE thread_id = ?',
      [nt.amount, nt.currency, nt.category_id, nt.expense_date, threadId]);
    await audit(c, uid, t.channel_id, 'threads', threadId, 'UPDATE', t, f);
    if (body.edit_note) await systemMessage(c, threadId, `${await userName(c, uid)} ${body.edit_note === 'converted' ? 'converted the receipt to a form' : 'edited the expense details'}`);
  });
}

export /** Best effort through Expo's push service: a failed push must never fail the action, the in-app alert still exists. */
function sendPush(tokens: { token: string }[], body: string, threadId: string | null) {
  if (!tokens.length) return;
  fetch('https://exp.host/--/api/v2/push/send', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(tokens.map(t => ({ to: t.token, title: 'ExpenseChat', body: body.slice(0, 180), data: { threadId }, sound: 'default' }))) }).catch(() => {});
}

async function notify(c: Q, userIds: string[], actor: string, threadId: string | null, kind: string, body: string) {
  const ids = [...new Set(userIds)].filter(u => u && u !== actor);
  if (ids.length) await c.query('INSERT INTO notifications (user_id, thread_id, kind, body) VALUES ?',
    [ids.map(u => [u, threadId, kind, body.slice(0, 500)])]);
  if (ids.length) sendPush(await rows(c, 'SELECT token FROM push_tokens WHERE user_id IN (?)', [ids]), body, threadId);
}
export const approverIds = async (c: Q, channelId: string, owners = false) => (await rows(c,
  `SELECT user_id FROM channel_members WHERE channel_id = ? AND role IN (${owners ? "'owner'" : "'owner','approver'"})`, [channelId])).map(r => r.user_id);

export async function systemMessage(c: Q, threadId: string, body: string) {
  await c.query('INSERT INTO thread_messages (id, thread_id, type, body) VALUES (?,?,"system",?)', [randomUUID(), threadId, body]);
}
export const userName = async (c: Q, uid: string) => (await one(c, 'SELECT COALESCE(full_name, email) AS n FROM users WHERE id = ?', [uid])).n as string;

/** Channel rules checked when an expense is submitted. */
async function submitRules(c: Q, t: any, ch: any) {
  if (ch.receipt_required_above != null && Number(t.amount) > Number(ch.receipt_required_above)
    && !(await one(c, 'SELECT 1 AS y FROM attachments WHERE thread_id = ?', [t.id])) && t.kind !== 'advance')
    fail(400, `a receipt is required above ${ch.base_currency} ${Number(ch.receipt_required_above).toFixed(2)}: attach one first`);
  const holder = t.assigned_to ?? t.created_by;
  if (t.kind === 'advance' && ch.block_new_advance && (await one(c, `SELECT 1 AS y FROM threads t WHERE t.channel_id = ? AND t.kind = 'advance' AND t.id <> ?
    AND COALESCE(t.assigned_to, t.created_by) = ? AND t.status IN ('approved','unpaid','paid') AND ${ADVANCE_OUTSTANDING} > 0.005`, [t.channel_id, t.id, holder])))
    fail(400, 'this person still has an advance to account for; settle it before asking for another');
  const m = await one(c, 'SELECT monthly_limit FROM channel_members WHERE channel_id = ? AND user_id = ?', [t.channel_id, holder]);
  if (m?.monthly_limit != null) {
    const month = new Date().toISOString().slice(0, 7);
    const used = Number((await one(c, `SELECT COALESCE(SUM(amount * COALESCE(fx_rate, 1)),0) AS s FROM threads WHERE channel_id = ? AND COALESCE(assigned_to, created_by) = ? AND id <> ?
      AND status NOT IN ('draft','rejected') AND SUBSTR(COALESCE(expense_date, created_at), 1, 7) = ?`, [t.channel_id, holder, t.id, month])).s);
    const fx = t.currency === ch.base_currency ? 1 : Number(t.fx_rate) || 1;
    if (used + Number(t.amount) * fx > Number(m.monthly_limit) + 0.005)
      fail(400, `over the monthly limit of ${ch.base_currency} ${Number(m.monthly_limit).toFixed(2)} (${used.toFixed(2)} already used this month)`);
  }
}

/** Budgets with what is spent this month. Spending = the ledger (approved money, evidenced advances). */
export async function budgetStatus(db: Q, workspaceId: string) {
  const month = new Date().toISOString().slice(0, 7);
  const list = await rows(db, 'SELECT * FROM budgets WHERE workspace_id = ?', [workspaceId]);
  const out = [];
  for (const b of list) {
    const col = b.scope === 'category' ? 'l.category_id' : b.scope === 'channel' ? 'l.channel_id' : 't.tag';
    const spent = Number((await one(db, `SELECT COALESCE(SUM(l.base_amount),0) AS s FROM ledger_entries l JOIN threads t ON t.id = l.thread_id
      WHERE l.workspace_id = ? AND ${col} = ? AND SUBSTR(l.entry_date, 1, 7) = ?`, [workspaceId, b.target, month])).s);
    const label = b.scope === 'category' ? (await one(db, 'SELECT name FROM categories WHERE id = ? AND workspace_id = ?', [b.target, workspaceId]))?.name
      : b.scope === 'channel' ? `#${(await one(db, 'SELECT name FROM channels WHERE id = ? AND workspace_id = ?', [b.target, workspaceId]))?.name}` : b.target;
    out.push({ id: b.id, scope: b.scope, target: b.target, label: label ?? 'Removed', amount: Number(b.amount), spent });
  }
  return out;
}

/** Tell admins once per budget, per month, per level, when spending reaches 80% and 100%. */
async function budgetWarnings(c: Q, workspaceId: string, threadId: string) {
  const month = new Date().toISOString().slice(0, 7);
  const admins = (await rows(c, `SELECT user_id FROM workspace_members WHERE workspace_id = ? AND role = 'admin'`, [workspaceId])).map(r => r.user_id);
  for (const b of await budgetStatus(c, workspaceId)) {
    const level = b.spent > b.amount ? 'is over' : b.spent >= b.amount * 0.8 ? 'has reached 80% of' : null;
    if (!level) continue;
    const body = `${b.label} ${level} its ${month} budget (${b.spent.toFixed(2)} of ${b.amount.toFixed(2)})`.replace(/\(.*/, '');
    if (await one(c, `SELECT 1 AS y FROM notifications WHERE kind = 'budget' AND body LIKE ?`, [`${body}%`])) continue;
    await notify(c, admins, '', threadId, 'budget', `${body}(${b.spent.toFixed(2)} of ${b.amount.toFixed(2)})`);
  }
}

const addMonth = (iso: string, day: number) => {
  const d = new Date(`${iso.slice(0, 7)}-01T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + 1);
  return `${d.toISOString().slice(0, 7)}-${String(day).padStart(2, '0')}`;
};
const firstRun = (today: string, day: number) => {
  const here = `${today.slice(0, 7)}-${String(day).padStart(2, '0')}`;
  return here >= today ? here : addMonth(today, day);
};

/** Daily housekeeping: recurring expenses become drafts, reminders go out. Runs at most once a day (hourly timer on the server; on app use offline). */
/**
 * A question on a line item that nobody answers: after 24 h the person whose turn it is gets a reminder, after 48 h the
 * channel owners hear about it too. Whose turn: if the last message on the item is not the author's, the author's;
 * otherwise the item's routed approver (or every approver). Each step is sent once per question (app_state marks it).
 */
export async function itemReminders(pool: Pool, now = Date.now()) {
  const msgs = await rows(pool, `SELECT m.id, m.item_id, m.author_id, m.created_at, t.id AS thread_id, t.created_by, t.channel_id, t.title, t.vendor, t.line_items
    FROM thread_messages m JOIN threads t ON t.id = m.thread_id
    WHERE m.item_id IS NOT NULL AND m.type = 'text' AND t.status IN ('draft','submitted','under_review','needs_info') ORDER BY m.created_at`);
  // ages are measured against the database's own clock, so its time zone cancels out
  const dbNow = (await one(pool, 'SELECT NOW() AS n')).n, at = (v: unknown) => new Date(String(v).replace(' ', 'T')).getTime();
  const shift = now - Date.now();
  const lastByItem = new Map<string, any>();
  for (const m of msgs) lastByItem.set(m.item_id, m); // ordered by time: the last one wins
  for (const m of lastByItem.values()) {
    const age = at(dbNow) - at(m.created_at) + shift;
    const item = parseItems(m.line_items).find(i => i.id === m.item_id) as any;
    if (!item || age < 24 * 3600e3) continue;
    const label = `"${item.description}" on ${m.title ?? m.vendor ?? 'an expense'}`;
    const turn: string[] = m.author_id !== m.created_by ? [m.created_by] : item.approver_id ? [item.approver_id] : await approverIds(pool, m.channel_id);
    for (const [step, after, who, text] of [[24, 24, turn, `A question about ${label} is waiting for your answer`],
      [48, 48, await approverIds(pool, m.channel_id, true), `Unanswered for 2 days: a question about ${label}`]] as [number, number, string[], string][]) {
      if (age < after * 3600e3) continue;
      const key = `q${step}${m.id}`; // fits app_state.k (40)
      if (await one(pool, 'SELECT 1 AS y FROM app_state WHERE k = ?', [key])) continue;
      await pool.query('INSERT INTO app_state (k, v) VALUES (?, ?)', [key, String(now)]);
      await notify(pool, who.filter(u => u !== m.author_id), '', m.thread_id, 'reminder', text);
    }
  }
}

export async function runDaily(pool: Pool, today = new Date().toISOString().slice(0, 10)) {
  const last = await one(pool, `SELECT v FROM app_state WHERE k = 'daily'`);
  if (last?.v === today) return;
  await pool.query(`INSERT INTO app_state (k, v) VALUES ('daily', ?) ON DUPLICATE KEY UPDATE v = VALUES(v)`, [today]);
  for (const r of await rows(pool, 'SELECT * FROM recurring WHERE next_run <= ?', [today])) {
    let next = String(r.next_run).slice(0, 10);
    for (let i = 0; i < 12 && next <= today; i++) { // catches up if nothing ran for a while
      try {
        const data = typeof r.data === 'string' ? JSON.parse(r.data) : r.data;
        const id = await createThread(pool, r.created_by, r.channel_id, { ...data, expense_date: next, source_type: 'form', id: undefined });
        await systemMessage(pool, id, 'Created automatically from a monthly recurring expense');
        await notify(pool, [r.created_by], '', id, 'status', `Recurring expense ready to submit: ${r.title ?? 'expense'}`);
      } catch { break; } // the person left the channel: leave the schedule, it can be removed in the app
      next = addMonth(next, r.day_of_month);
    }
    await pool.query('UPDATE recurring SET next_run = ? WHERE id = ?', [next, r.id]);
  }
  const waiting = await rows(pool, `SELECT channel_id, COUNT(*) AS n FROM threads WHERE status IN ('submitted','under_review') AND updated_at < ? GROUP BY channel_id`, [`${today} 00:00:00`]);
  for (const w of waiting) await notify(pool, await approverIds(pool, w.channel_id), '', null, 'reminder', `Reminder: ${w.n} ${Number(w.n) === 1 ? 'expense is' : 'expenses are'} waiting for approval`);
  const late = await rows(pool, `SELECT t.id, t.title, t.channel_id, t.created_by, t.assigned_to FROM threads t WHERE t.kind = 'advance' AND t.status IN ('unpaid','paid')
    AND t.due_date < ? AND ${ADVANCE_OUTSTANDING} > 0.005`, [today]);
  for (const a of late) await notify(pool, [a.assigned_to ?? a.created_by, ...(await approverIds(pool, a.channel_id))], '', a.id, 'reminder', `Reminder: evidence is overdue for ${a.title ?? 'an advance'}`);
}

const fxCache = new Map<string, { day: string; rate: number }>();
/** Today's rate from a free public service (only the two currency codes are sent); null when it can't be reached. FX_URL overrides it ('off' disables). */
export async function fxRate(from: string, to: string): Promise<number | null> {
  const src = process.env.FX_URL ?? 'https://open.er-api.com/v6/latest/{from}';
  if (src === 'off') return null;
  const day = new Date().toISOString().slice(0, 10), key = `${src}|${from}>${to}`, hit = fxCache.get(key);
  if (hit?.day === day) return hit.rate;
  try {
    const url = src.replace('{from}', encodeURIComponent(from));
    const j = await (await fetch(url, { signal: AbortSignal.timeout(5000) })).json() as { rates?: Record<string, number> };
    const rate = Number(j.rates?.[to]);
    if (!(rate > 0)) return null;
    const r = Math.round(rate * 1e6) / 1e6;
    fxCache.set(key, { day, rate: r });
    return r;
  } catch { return null; }
}

export async function transition(pool: Pool, uid: string, threadId: string, to: Status, comment?: string | null) {
  return tx(pool, async c => {
    const t = await one(c, 'SELECT * FROM threads WHERE id = ? FOR UPDATE', [threadId]);
    if (!t) fail(404, 'thread not found');
    const role = await channelRole(c, uid, t.channel_id);
    if (!role) fail(404, 'thread not found');
    if (!canTransition(t.status, to, role, t.created_by === uid, comment ?? undefined))
      fail(403, `transition ${t.status} -> ${to} not allowed${t.status === 'closed' ? ' (reopen needs a reason)' : ''}`);
    if (to === 'submitted' && !(Number(t.amount) > 0)) fail(400, 'amount is required before submitting');
    if (to === 'closed' && t.kind === 'advance' && t.status !== 'rejected') {
      const b = await advanceBalance(c, threadId);
      if (b.outstanding > 0.005) fail(400, `${t.currency} ${b.outstanding.toFixed(2)} of this advance is not accounted for yet: add evidence or record the cash returned`);
      if (b.outstanding < -0.005) fail(400, `${t.currency} ${(-b.outstanding).toFixed(2)} is owed to the holder: record the reimbursement first`);
      if (b.pending > 0) fail(400, 'some evidence has not been reviewed yet');
    }
    const ch = await one(c, `SELECT c.*, w.base_currency FROM channels c JOIN workspaces w ON w.id = c.workspace_id WHERE c.id = ?`, [t.channel_id]);
    if (to === 'submitted') await submitRules(c, t, ch);
    if (to === 'submitted' && t.line_items) {
      const rules = typeof ch.item_routing === 'string' ? JSON.parse(ch.item_routing) : ch.item_routing;
      const items = routeItems(parseItems(t.line_items) as any, rules);
      await c.query('UPDATE threads SET line_items = ? WHERE id = ?', [JSON.stringify(items), threadId]);
      t.line_items = JSON.stringify(items);
      const routed = [...new Set(items.map((i: any) => i.approver_id).filter((u: string | null) => u && u !== uid))] as string[];
      if (routed.length) await notify(c, routed, uid, threadId, 'approval_request', `${await userName(c, uid)} sent you line items to approve on ${t.title ?? t.vendor ?? 'an expense'}`);
    }
    if (to === 'submitted' && !ch.approval_required) to = 'approved';
    if (to === 'approved' && t.currency !== ch.base_currency && !(Number(t.fx_rate) > 0)) {
      // no rate typed in: take today's, record it on the expense (approval fixes it from here on), say so in the thread
      const rate = await fxRate(t.currency, ch.base_currency);
      if (!rate) fail(400, `set the exchange rate ${t.currency} → ${ch.base_currency} before approving (today's rate could not be fetched)`);
      await c.query('UPDATE threads SET fx_rate = ? WHERE id = ?', [rate, threadId]);
      t.fx_rate = rate;
      await systemMessage(c, threadId, `Exchange rate 1 ${t.currency} = ${rate} ${ch.base_currency} (today's rate, fixed at approval)`);
    }
    const actor = await userName(c, uid);
    const note = comment?.trim() ? `: ${comment.trim()}` : '';

    // Multi-step: above the channel's owner limit, an approver's OK is step 1; an owner must give step 2.
    if (to === 'approved' && ch.approval_required) {
      await c.query('INSERT INTO approvals (id, thread_id, approver_id, role) VALUES (?,?,?,?)', [randomUUID(), threadId, uid, role]);
      const ownerDelegate = await one(c, `SELECT 1 AS y FROM delegations d JOIN channel_members m ON m.channel_id = d.channel_id AND m.user_id = d.from_user AND m.role = 'owner'
        WHERE d.channel_id = ? AND d.to_user = ? AND d.until_date >= CURDATE()`, [t.channel_id, uid]);
      const needsOwner = ch.owner_approval_limit != null && Number(t.amount) > Number(ch.owner_approval_limit) && role !== 'owner' && !ownerDelegate;
      if (needsOwner) {
        await c.query('UPDATE threads SET status = "under_review" WHERE id = ?', [threadId]);
        await systemMessage(c, threadId, `${actor} approved (step 1)${note}. Over ${ch.base_currency} ${ch.owner_approval_limit}: awaiting owner approval`);
        await notify(c, await approverIds(c, ch.id, true), uid, threadId, 'approval_request', `Owner approval needed: ${t.title ?? t.vendor ?? 'expense'} (${t.currency} ${t.amount})`);
        await audit(c, uid, t.channel_id, 'threads', threadId, 'APPROVE_STEP', { status: t.status }, { status: 'under_review' });
        return 'under_review' as Status;
      }
    }

    if (to === 'approved' && t.line_items) {
      const items = parseItems(t.line_items).map(i => i.status === 'rejected' ? i : { ...i, status: 'approved' as ItemStatus, decided_by: i.decided_by ?? uid });
      if (!items.some(i => i.status === 'approved')) fail(400, 'every line item is rejected: reject the expense instead');
      t.amount = itemsTotal(items);
      await c.query('UPDATE threads SET line_items = ?, amount = ? WHERE id = ?', [JSON.stringify(items), t.amount, threadId]);
    }
    await c.query('UPDATE threads SET status = ?, closed_at = IF(? = "closed", NOW(), NULL) WHERE id = ?', [to, to, threadId]);
    await systemMessage(c, threadId, `${actor} ${t.status === 'closed' ? 'reopened the thread' : `changed status to ${to}`}${note}`);
    if (to === 'approved' && t.kind === 'advance') {
      // an advance is not an expense: only evidenced spending reaches the ledger (syncAdvanceLedger)
    } else if (to === 'approved') {
      const fx = t.currency === ch.base_currency ? 1 : Number(t.fx_rate);
      await c.query(`INSERT INTO ledger_entries (id, thread_id, workspace_id, channel_id, entry_date, category_id, amount, currency, fx_rate, payer, status)
        VALUES (?,?,?,?,?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE entry_date = VALUES(entry_date), category_id = VALUES(category_id),
        amount = VALUES(amount), currency = VALUES(currency), fx_rate = VALUES(fx_rate), status = VALUES(status)`,
        [randomUUID(), t.id, ch.workspace_id, ch.id, t.expense_date ?? new Date().toISOString().slice(0, 10), t.category_id, t.amount, t.currency, fx, t.created_by, to]);
    } else {
      await c.query('UPDATE ledger_entries SET status = ? WHERE thread_id = ?', [to, threadId]);
    }
    const label = t.title ?? t.vendor ?? 'expense';
    if (to === 'submitted') await notify(c, await approverIds(c, ch.id), uid, threadId, 'approval_request', `${actor} submitted ${label} (${t.currency} ${t.amount}) for approval`);
    else await notify(c, [t.created_by], uid, threadId, 'status', `${label}: ${actor} → ${to}${note}`);
    await audit(c, uid, t.channel_id, 'threads', threadId, 'STATUS', { status: t.status }, { status: to, comment: comment ?? null });
    if (to === 'approved' && t.kind !== 'advance') await budgetWarnings(c, ch.workspace_id, threadId);
    return to;
  });
}

/** Record a (partial) payment; full coverage moves the thread to paid, partial to unpaid. */
export async function addPayment(pool: Pool, uid: string, threadId: string, body: any) {
  const amount = Number(body.amount);
  if (!(amount > 0)) fail(400, 'payment amount must be > 0');
  if (!['cash', 'bank_transfer', 'card', 'wallet'].includes(body.method)) fail(400, 'bad payment method');
  const paidOn = body.paid_on ?? new Date().toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(paidOn)) fail(400, 'bad paid_on');
  const toStatus = await tx(pool, async c => {
    const t = await one(c, 'SELECT * FROM threads WHERE id = ? FOR UPDATE', [threadId]);
    if (!t) fail(404, 'thread not found');
    const role = await channelRole(c, uid, t.channel_id);
    if (!role) fail(404, 'thread not found');
    if (!isApprover(role)) fail(403, 'only approvers can record payments');
    if (!['approved', 'unpaid'].includes(t.status)) fail(400, 'only approved/unpaid expenses can be paid');
    const paid = Number((await one(c, 'SELECT COALESCE(SUM(amount),0) AS s FROM payments WHERE thread_id = ?', [threadId])).s);
    if (paid + amount > Number(t.amount) + 0.005) fail(400, `payment exceeds the remaining ${t.currency} ${(Number(t.amount) - paid).toFixed(2)}`);
    if (body.attachment_id && !(await one(c, 'SELECT 1 FROM attachments WHERE id = ? AND thread_id = ?', [body.attachment_id, threadId])))
      fail(400, 'proof attachment must belong to this thread');
    await c.query('INSERT INTO payments (id, thread_id, amount, method, reference, paid_on, attachment_id, recorded_by) VALUES (?,?,?,?,?,?,?,?)',
      [randomUUID(), threadId, amount, body.method, String(body.reference ?? '').slice(0, 120) || null, paidOn, body.attachment_id ?? null, uid]);
    await systemMessage(c, threadId, `${await userName(c, uid)} recorded payment ${t.currency} ${amount} via ${body.method.replace('_', ' ')}${body.reference ? ` (ref ${body.reference})` : ''}`);
    await audit(c, uid, t.channel_id, 'payments', threadId, 'INSERT', null, { amount, method: body.method, reference: body.reference ?? null });
    const full = paid + amount >= Number(t.amount) - 0.005;
    return full ? 'paid' : (t.status === 'approved' ? 'unpaid' : null);
  });
  if (toStatus) await transition(pool, uid, threadId, toStatus as Status, toStatus === 'paid' ? 'fully paid' : 'partially paid');
}


export const SEARCH_SELECT = `SELECT t.*, JSON_OBJECT('full_name', u.full_name) AS author,
  IF(c.id IS NULL, NULL, JSON_OBJECT('name', c.name)) AS category, `;

/** WHERE clause over ledger_entries l for the dashboard/export filters; first param is the viewer (channel_members join). */
export function ledgerFilter(uid: string, q: any) {
  const where = [`EXISTS (SELECT 1 FROM threads t WHERE t.id = l.thread_id AND ${visibleSql()})`]; const params: unknown[] = [uid, uid];
  if (q.workspace) { where.push('l.workspace_id = ?'); params.push(q.workspace); }
  if (q.channel) { where.push('l.channel_id = ?'); params.push(q.channel); }
  if (q.from) { where.push('l.entry_date >= ?'); params.push(q.from); }
  if (q.to) { where.push('l.entry_date <= ?'); params.push(q.to); }
  if (q.category) { where.push('l.category_id = ?'); params.push(q.category); }
  if (q.member) { where.push('l.payer = ?'); params.push(q.member); }
  if (q.status) { where.push('l.status IN (?)'); params.push(String(q.status).split(',')); }
  return { where: where.join(' AND '), params };
}

/** SQL: money of advance t still unaccounted for. */
export const ADVANCE_OUTSTANDING = `((SELECT COALESCE(SUM(p.amount),0) FROM payments p WHERE p.thread_id = t.id) - (SELECT COALESCE(SUM(CASE WHEN s.kind = 'reimbursed' THEN -s.amount WHEN s.review_status = 'rejected' THEN 0 ELSE s.amount END),0) FROM settlements s WHERE s.thread_id = t.id))`;
export const THREAD_SELECT = `SELECT t.*, JSON_OBJECT('full_name', u.full_name) AS author,
  IF(c.id IS NULL, NULL, JSON_OBJECT('name', c.name)) AS category,
  (SELECT COUNT(*) FROM thread_messages m WHERE m.thread_id = t.id AND m.type = 'text') AS reply_count,
  (SELECT MAX(m.created_at) FROM thread_messages m WHERE m.thread_id = t.id) AS last_activity,
  (SELECT JSON_OBJECT('full_name', h.full_name) FROM users h WHERE h.id = t.assigned_to) AS holder,
  (SELECT COALESCE(SUM(CASE WHEN s.kind = 'reimbursed' THEN -s.amount WHEN s.review_status = 'rejected' THEN 0 ELSE s.amount END),0) FROM settlements s WHERE s.thread_id = t.id) AS accounted
  FROM threads t JOIN users u ON u.id = t.created_by LEFT JOIN categories c ON c.id = t.category_id`;


export const threadRoleOf = async (pool: Pool, uid: string, threadId: string) => {
  const t = await one(pool, `SELECT t.channel_id, t.status FROM threads t WHERE t.id = ? AND ${visibleSql()}`, [threadId, uid]);
  const role = t ? await channelRole(pool, uid, t.channel_id) : null;
  if (!role) fail(404, 'thread not found');
  return { role: role as Role, ...t };
};

export const userOut = (u: any) => ({ id: u.id, email: u.email, full_name: u.full_name, default_currency: u.default_currency, language: u.language,
  theme_mode: u.theme_mode ?? 'system', accent: u.accent ?? 'teal', ui_style: u.ui_style ?? 'glass', bg_hue: u.bg_hue || null, palette: u.palette || null });

/** Report choices shared by the server export and the phone's offline reports. "all" leaves out drafts. */
export const REPORTS: Record<string, { title: string; statuses: string[]; advances?: boolean }> = {
  all: { title: 'All expenses', statuses: ['submitted', 'under_review', 'needs_info', 'approved', 'unpaid', 'paid', 'rejected', 'closed'] },
  pending: { title: 'Pending approval', statuses: ['submitted', 'under_review', 'needs_info'] },
  approved: { title: 'Approved', statuses: ['approved', 'unpaid', 'paid', 'closed'] },
  unpaid: { title: 'Approved, not yet paid', statuses: ['approved', 'unpaid'] },
  paid: { title: 'Paid', statuses: ['paid', 'closed'] },
  rejected: { title: 'Rejected', statuses: ['rejected'] },
  advances: { title: 'Open advances', statuses: ['approved', 'unpaid', 'paid'], advances: true },
};

/** What a route handler sees: the signed-in user plus the parsed request. */
type LineItemRow = { qty: number; amount: number; category_id?: string | null };
export type Ctx = { uid: string; params: Record<string, string>; query: Record<string, any>; body: any };
export type Route = { m: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; p: string; h: (req: Ctx) => Promise<unknown> };
export type CoreEnv = { ai: (workspaceId: string) => Promise<{ transcribe: boolean; extract: boolean }>; fileUrl: (req: Ctx, attachmentId: string) => string;
  /** best effort: remove stored files after their records are deleted */ removeFiles?: (a: { id: string; storage_path: string }[]) => void };

export function coreRoutes(pool: Pool, env: CoreEnv): Route[] {
  const base = (req: Ctx) => req;
  const signedFileUrl = (req: Ctx, id: string) => env.fileUrl(req, id);
  /** Totals per category; an item with its own category counts there, the rest under the expense's category. */
  const splitByCategory = async (entries: any[]) => {
    const names = new Map((await rows(pool, 'SELECT id, name FROM categories')).map(k => [k.id, k.name]));
    const totals = new Map<string, number>();
    const add = (label: string, n: number) => totals.set(label, (totals.get(label) ?? 0) + n);
    for (const e of entries) {
      const items: LineItemRow[] = (typeof e.line_items === 'string' ? JSON.parse(e.line_items) : e.line_items) ?? [];
      if (!items.some(i => i.category_id)) { add(e.label, Number(e.base)); continue; }
      const rate = Number(e.amount) ? Number(e.base) / Number(e.amount) : 1;
      for (const i of items) add(names.get(i.category_id) ?? e.label, i.qty * i.amount * rate);
    }
    return [...totals].map(([label, total]) => ({ label, total: Math.round(total * 100) / 100 })).sort((a, b) => b.total - a.total);
  };
  const categoryInput = async (req: Ctx, wsId: string, self?: string) => {
    if ((await wsRole(pool, req.uid, wsId)) !== 'admin') fail(403, 'only a workspace admin can change categories');
    const name = String(req.body?.name ?? '').trim();
    if (!name || name.length > 80) fail(400, 'category name required (max 80 characters)');
    const same = await one(pool, 'SELECT id FROM categories WHERE workspace_id = ? AND LOWER(name) = LOWER(?)', [wsId, name]);
    if (same && same.id !== self) fail(409, 'that category already exists');
    return name;
  };
  const threadRole = (uid: string, threadId: string) => threadRoleOf(pool, uid, threadId);
  async function assertNotLastOwner(channelId: string, user: string) {
    const owners = await rows(pool, 'SELECT user_id FROM channel_members WHERE channel_id = ? AND role = "owner"', [channelId]);
    if (owners.length === 1 && owners[0].user_id === user) fail(400, 'a channel needs at least one owner');
  }

  return [
  { m: 'GET', p: '/me', h: async req => userOut(await one(pool, 'SELECT * FROM users WHERE id = ?', [req.uid])) },
  { m: 'PATCH', p: '/me', h: async req => {
    const name = String(req.body.full_name ?? '').trim().slice(0, 120);
    const cur = String(req.body.default_currency ?? '').toUpperCase();
    if (!/^[A-Z]{3}$/.test(cur)) fail(400, 'currency must be a 3-letter code');
    const lang = req.body.language === 'ur' ? 'ur' : 'en';
    await pool.query('UPDATE users SET full_name = ?, default_currency = ?, language = ? WHERE id = ?', [name || null, cur, lang, req.uid]);
  } },
  // appearance follows the person across devices
  { m: 'PATCH', p: '/me/appearance', h: async req => {
    const mode = ['system', 'light', 'dark'].includes(req.body?.theme_mode) ? req.body.theme_mode : null;
    const accent = /^([a-z]{2,20}|h\d{1,3})$/.test(String(req.body?.accent ?? '')) ? String(req.body.accent) : null; // a named accent or a picked hue
    const style = /^[a-z]{2,20}$/.test(String(req.body?.ui_style ?? '')) ? String(req.body.ui_style) : null;
    const bg = req.body?.bg_hue === null ? '' : /^h\d{1,3}$/.test(String(req.body?.bg_hue ?? '')) ? String(req.body.bg_hue) : null; // '' = back to the style's own
    const pal = req.body?.palette === null ? '' : /^#[0-9a-f]{6},#[0-9a-f]{6},#[0-9a-f]{6}$/i.test(String(req.body?.palette ?? '')) ? String(req.body.palette) : null;
    if (!mode && !accent && !style && bg === null && pal === null) fail(400, 'nothing to change');
    await pool.query('UPDATE users SET theme_mode = COALESCE(?, theme_mode), accent = COALESCE(?, accent), ui_style = COALESCE(?, ui_style), bg_hue = COALESCE(?, bg_hue), palette = COALESCE(?, palette) WHERE id = ?',
      [mode, accent, style, bg, pal, req.uid]);
  } },
  { m: 'GET', p: '/workspaces', h: async req => {
    const ws = await rows(pool, `SELECT w.id, w.name, m.role FROM workspace_members m JOIN workspaces w ON w.id = m.workspace_id
      WHERE m.user_id = ? ORDER BY w.name`, [req.uid]);
    const chs = await rows(pool, `SELECT c.id, c.workspace_id, c.parent_id, c.name, c.approval_required, cm.role,
        (SELECT COUNT(*) FROM threads t WHERE t.channel_id = c.id AND t.status IN ('submitted','under_review') AND ${visibleSql()}) AS pending_count,
        (SELECT COUNT(*) FROM threads t WHERE t.channel_id = c.id AND t.status IN ('approved','unpaid') AND ${visibleSql()}) AS unpaid_count,
        (SELECT JSON_OBJECT('title', COALESCE(t.title, t.vendor, 'Expense'), 'amount', t.amount, 'currency', t.currency,
          'status', t.status, 'at', t.updated_at) FROM threads t WHERE t.channel_id = c.id AND ${visibleSql()} ORDER BY t.updated_at DESC LIMIT 1) AS last
      FROM channel_members cm JOIN channels c ON c.id = cm.channel_id WHERE cm.user_id = ?
      ORDER BY (SELECT MAX(t.updated_at) FROM threads t WHERE t.channel_id = c.id) DESC, c.name`, [req.uid, req.uid, req.uid, req.uid]);
    return ws.map(w => ({ ...w, channels: chs.filter(c => c.workspace_id === w.id) }));
  } },
  { m: 'POST', p: '/workspaces', h: async req => ({ id: await createWorkspace(pool, req.uid, req.body.name) }) },
  { m: 'POST', p: '/workspaces/:id/channels', h: async req =>
    ({ id: await createChannel(pool, req.uid, req.params.id as string, req.body.name, req.body.approval_required !== false, req.body.parent_id) }) },
  { m: 'GET', p: '/workspaces/:id/categories', h: async req => {
    if (!(await wsRole(pool, req.uid, req.params.id as string))) fail(404, 'not found');
    return rows(pool, 'SELECT id, name FROM categories WHERE workspace_id = ? ORDER BY name', [req.params.id]);
  } },
  { m: 'POST', p: '/workspaces/:id/categories', h: async req => {
    const name = await categoryInput(req, req.params.id);
    const id = randomUUID();
    await pool.query('INSERT INTO categories (id, workspace_id, name) VALUES (?,?,?)', [id, req.params.id, name]);
    return { id, name };
  } },
  { m: 'PATCH', p: '/workspaces/:id/categories/:cat', h: async req => {
    const name = await categoryInput(req, req.params.id, req.params.cat);
    await pool.query('UPDATE categories SET name = ? WHERE id = ? AND workspace_id = ?', [name, req.params.cat, req.params.id]);
  } },
  { m: 'DELETE', p: '/workspaces/:id/categories/:cat', h: async req => {
    if ((await wsRole(pool, req.uid, req.params.id)) !== 'admin') fail(403, 'only a workspace admin can change categories');
    // expenses keep existing and become uncategorized (FK: ON DELETE SET NULL)
    // the category must belong to this workspace, or an admin of one workspace could clear another's ledger
    if (!(await one(pool, 'SELECT 1 AS y FROM categories WHERE id = ? AND workspace_id = ?', [req.params.cat, req.params.id]))) fail(404, 'category not found');
    await pool.query('UPDATE ledger_entries SET category_id = NULL WHERE category_id = ? AND workspace_id = ?', [req.params.cat, req.params.id]);
    await pool.query('DELETE FROM categories WHERE id = ? AND workspace_id = ?', [req.params.cat, req.params.id]);
  } },
  { m: 'GET', p: '/channels/:id', h: async req => {
    const role = await channelRole(pool, req.uid, req.params.id as string);
    if (!role) fail(404, 'channel not found');
    const ch = await one(pool, `SELECT c.id, c.workspace_id, c.parent_id, c.name, c.approval_required, c.owner_approval_limit, c.receipt_required_above, c.block_new_advance, c.item_routing, w.base_currency
      FROM channels c JOIN workspaces w ON w.id = c.workspace_id WHERE c.id = ?`, [req.params.id]);
    const subchannels = await rows(pool, 'SELECT c.id, c.name FROM channels c JOIN channel_members m ON m.channel_id = c.id AND m.user_id = ? WHERE c.parent_id = ? ORDER BY c.name', [req.uid, req.params.id]);
    const mine = await one(pool, 'SELECT record_scope FROM channel_members WHERE channel_id = ? AND user_id = ?', [req.params.id, req.uid]);
    const can_delete = role === 'owner' || (await wsRole(pool, req.uid, ch.workspace_id)) === 'admin';
    return { ...ch, can_delete, my_scope: isApprover(role) ? 'all' : mine?.record_scope ?? 'all', subchannels, block_new_advance: !!ch.block_new_advance, approval_required: !!ch.approval_required, my_role: role, ai: await env.ai(ch.workspace_id) };
  } },
  { m: 'PATCH', p: '/channels/:id', h: async req => {
    const id = req.params.id as string;
    if ((await channelRole(pool, req.uid, id)) !== 'owner') fail(403, 'only the owner can change channel settings');
    const limit = req.body.owner_approval_limit === '' || req.body.owner_approval_limit == null ? null : Number(req.body.owner_approval_limit);
    if (limit != null && !(limit >= 0)) fail(400, 'bad approval limit');
    const name = String(req.body.name ?? '').trim();
    if (!name || name.length > 80) fail(400, 'channel name required');
    const receipt = req.body.receipt_required_above === '' || req.body.receipt_required_above == null ? null : Number(req.body.receipt_required_above);
    if (receipt != null && !(receipt >= 0)) fail(400, 'bad receipt limit');
    await pool.query('UPDATE channels SET name = ?, approval_required = ?, owner_approval_limit = ?, receipt_required_above = ?, block_new_advance = ? WHERE id = ?',
      [name, req.body.approval_required !== false, limit, receipt, !!req.body.block_new_advance, id]);
    await audit(pool, req.uid, id, 'channels', id, 'UPDATE', null, { name, approval_required: req.body.approval_required !== false, owner_approval_limit: limit });
  } },
  { m: 'PATCH', p: '/channels/:id/routing', h: async req => {
    const id = req.params.id as string;
    if ((await channelRole(pool, req.uid, id)) !== 'owner') fail(403, 'only the owner can change routing');
    const raw = req.body?.rules;
    if (!Array.isArray(raw) || raw.length > 20) fail(400, 'rules must be a list of at most 20');
    const rules: RouteRule[] = [];
    for (const r of raw as any[]) {
      const min = r?.min_amount === '' || r?.min_amount == null ? null : Number(r.min_amount);
      if (min != null && !(min >= 0)) fail(400, 'bad amount in a rule');
      const cat = r?.category_id ? String(r.category_id) : null;
      if (min == null && !cat) fail(400, 'each rule needs an amount or a category');
      if (cat && !(await one(pool, 'SELECT 1 AS y FROM categories k JOIN channels ch ON ch.workspace_id = k.workspace_id WHERE k.id = ? AND ch.id = ?', [cat, id]))) fail(400, 'unknown category');
      if (!isApprover(await realRole(pool, String(r?.approver_id ?? ''), id))) fail(400, 'items can only be routed to an approver or owner of this channel');
      rules.push({ min_amount: min, category_id: cat, approver_id: String(r.approver_id) });
    }
    await pool.query('UPDATE channels SET item_routing = ? WHERE id = ?', [JSON.stringify(rules), id]);
    await audit(pool, req.uid, id, 'channels', id, 'ROUTING', null, { rules });
  } },
  { m: 'GET', p: '/channels/:id/members', h: async req => {
    if (!(await channelRole(pool, req.uid, req.params.id as string))) fail(404, 'channel not found');
    return rows(pool, `SELECT cm.user_id, cm.role, cm.monthly_limit, cm.record_scope, JSON_OBJECT('full_name', u.full_name, 'email', u.email) AS profile
      FROM channel_members cm JOIN users u ON u.id = cm.user_id WHERE cm.channel_id = ? ORDER BY u.full_name`, [req.params.id]);
  } },
  { m: 'POST', p: '/channels/:id/members', h: async req =>
    addChannelMember(pool, req.uid, req.params.id as string, req.body.email, req.body.role) },
  { m: 'PATCH', p: '/channels/:id/members/:user', h: async req => {
    const { id, user } = req.params as Record<string, string>;
    if ((await channelRole(pool, req.uid, id)) !== 'owner') fail(403, 'only the channel owner can change roles');
    if (!ROLES.includes(req.body.role)) fail(400, 'bad role');
    if (req.body.role !== 'owner') await assertNotLastOwner(id, user);
    await pool.query('UPDATE channel_members SET role = ? WHERE channel_id = ? AND user_id = ?', [req.body.role, id, user]);
    if (!['owner', 'approver'].includes(req.body.role)) await pool.query('DELETE FROM delegations WHERE channel_id = ? AND from_user = ?', [id, user]);
    await audit(pool, req.uid, id, 'channel_members', user, 'UPDATE', null, { role: req.body.role });
  } },
  { m: 'DELETE', p: '/channels/:id/members/:user', h: async req => {
    const { id, user } = req.params as Record<string, string>;
    if ((await channelRole(pool, req.uid, id)) !== 'owner') fail(403, 'only the channel owner can remove members');
    await assertNotLastOwner(id, user);
    await pool.query('DELETE FROM channel_members WHERE channel_id = ? AND user_id = ?', [id, user]);
    await pool.query('DELETE FROM delegations WHERE channel_id = ? AND (from_user = ? OR to_user = ?)', [id, user, user]);
    await audit(pool, req.uid, id, 'channel_members', user, 'DELETE', null, null);
  } },
  { m: 'GET', p: '/channels/:id/threads', h: async req => {
    const role = await channelRole(pool, req.uid, req.params.id as string);
    if (!role) fail(404, 'channel not found');
    const limit = Math.min(Number(req.query.limit) || 30, 100), offset = Math.max(Number(req.query.offset) || 0, 0);
    // a filter runs here, not on the loaded page, so its count and its rows always agree
    const STATUS = ['draft', 'submitted', 'under_review', 'needs_info', 'approved', 'unpaid', 'paid', 'rejected', 'closed'];
    const statuses = String(req.query.status ?? '').split(',').filter(x => STATUS.includes(x));
    let filter = '', fparams: unknown[] = [];
    if (req.query.filter === 'you') { // what needs this person: others' expenses to decide on (approvers), their own to finish
      filter = ` AND ((${isApprover(role) ? 1 : 0} = 1 AND t.created_by <> ? AND t.status IN ('submitted','under_review')) OR (t.created_by = ? AND t.status IN ('draft','needs_info')))`;
      fparams = [req.uid, req.uid];
    } else if (req.query.filter === 'approve') { // others' expenses this approver can decide
      filter = ` AND ${isApprover(role) ? 1 : 0} = 1 AND t.created_by <> ? AND t.status IN ('submitted','under_review')`; fparams = [req.uid];
    } else if (req.query.filter === 'mine') { // this person's own expenses still to finish or answer
      filter = " AND t.created_by = ? AND t.status IN ('draft','needs_info')"; fparams = [req.uid];
    } else if (statuses.length) { filter = ' AND t.status IN (?)'; fparams = [statuses]; }
    // channel feed: each expense is a message, with its first photo/voice note, transcript and latest reply as preview;
    // dup marks another visible expense here with the same amount, vendor and date
    const list = await rows(pool, `SELECT x.*,
        (SELECT 1 FROM threads o WHERE o.channel_id = x.channel_id AND o.id <> x.id AND x.amount IS NOT NULL AND o.amount = x.amount
          AND o.expense_date <=> x.expense_date AND SUBSTR(LOWER(COALESCE(o.vendor, '')), 1, 12) = SUBSTR(LOWER(COALESCE(x.vendor, '')), 1, 12) AND o.status <> 'rejected' AND ${visibleSql('o')} LIMIT 1) AS dup,
        (SELECT JSON_OBJECT('id', m.attachment_id, 'type', m.type, 'mime', a.mime) FROM thread_messages m JOIN attachments a ON a.id = m.attachment_id
          WHERE m.thread_id = x.id AND m.type IN ('image','voice','file') AND m.author_id = x.created_by ORDER BY m.created_at LIMIT 1) AS preview_att,
        (SELECT tr.text FROM transcripts tr WHERE tr.thread_id = x.id ORDER BY tr.created_at LIMIT 1) AS transcript,
        (SELECT 1 FROM thread_messages m WHERE m.thread_id = x.id AND m.type = 'system' AND m.body LIKE 'Transcription failed%'
          AND NOT EXISTS (SELECT 1 FROM transcripts tr WHERE tr.thread_id = x.id) LIMIT 1) AS transcribe_failed,
        (SELECT JSON_OBJECT('body', m.body, 'author', u.full_name, 'at', m.created_at) FROM thread_messages m JOIN users u ON u.id = m.author_id
          WHERE m.thread_id = x.id AND m.type = 'text' ORDER BY m.created_at DESC LIMIT 1) AS last_reply
      FROM (${THREAD_SELECT} WHERE t.channel_id = ? AND ${visibleSql()}${filter}
        ORDER BY ${req.query.sort === 'amount' ? 't.amount DESC, ' : ''}t.created_at DESC LIMIT ? OFFSET ?) x`,
      [req.uid, req.params.id, req.uid, ...fparams, limit, offset]);
    return list.map(({ preview_att: p, dup, transcribe_failed: tf, ...t }) => ({ ...t, possible_duplicate: !!dup, transcribe_failed: !!tf,
      preview: p ? { type: p.type, mime: p.mime, url: signedFileUrl(base(req), p.id) } : null,
      transcript: t.transcript ?? null }));
  } },
  // filter-chip counts over every visible expense in the channel, not just the loaded page
  { m: 'GET', p: '/channels/:id/counts', h: async req => {
    const role = await channelRole(pool, req.uid, req.params.id as string);
    if (!role) fail(404, 'channel not found');
    const appr = isApprover(role) ? 1 : 0;
    const r = await one(pool, `SELECT
        SUM(CASE WHEN (? = 1 AND t.created_by <> ? AND t.status IN ('submitted','under_review')) OR (t.created_by = ? AND t.status IN ('draft','needs_info')) THEN 1 ELSE 0 END) AS you,
        SUM(CASE WHEN ? = 1 AND t.created_by <> ? AND t.status IN ('submitted','under_review') THEN 1 ELSE 0 END) AS to_review,
        SUM(CASE WHEN t.created_by = ? AND t.status IN ('draft','needs_info') THEN 1 ELSE 0 END) AS mine,
        SUM(CASE WHEN t.status IN ('draft','submitted','under_review','needs_info','approved','unpaid') THEN 1 ELSE 0 END) AS open,
        SUM(CASE WHEN t.status IN ('submitted','under_review') THEN 1 ELSE 0 END) AS pending,
        SUM(CASE WHEN t.status IN ('approved','unpaid') THEN 1 ELSE 0 END) AS unpaid,
        SUM(CASE WHEN t.status IN ('paid','closed','rejected') THEN 1 ELSE 0 END) AS done,
        -- money, in the channel's base currency: what waits for a decision, and what is approved but not yet paid
        SUM(CASE WHEN t.kind = 'expense' AND t.status IN ('submitted','under_review') THEN t.amount * COALESCE(NULLIF(t.fx_rate, 0), 1) ELSE 0 END) AS waiting_amount,
        SUM(CASE WHEN ? = 1 AND t.created_by <> ? AND t.kind = 'expense' AND t.status IN ('submitted','under_review') THEN t.amount * COALESCE(NULLIF(t.fx_rate, 0), 1) ELSE 0 END) AS approve_amount,
        SUM(CASE WHEN t.kind = 'expense' AND t.status IN ('approved','unpaid')
          THEN (t.amount - COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.thread_id = t.id), 0)) * COALESCE(NULLIF(t.fx_rate, 0), 1) ELSE 0 END) AS to_pay_amount
      FROM threads t WHERE t.channel_id = ? AND ${visibleSql()}`, [appr, req.uid, req.uid, appr, req.uid, req.uid, appr, req.uid, req.params.id, req.uid]);
    const out = Object.fromEntries(Object.entries(r ?? {}).map(([k, v]) => [k, Number(v) || 0]));
    return { ...out, approve: out.to_review, waiting_amount: Math.round(out.waiting_amount * 100) / 100, approve_amount: Math.round(out.approve_amount * 100) / 100, to_pay_amount: Math.round(out.to_pay_amount * 100) / 100 };
  } },
  { m: 'POST', p: '/channels/:id/threads', h: async req => ({ id: await createThread(pool, req.uid, req.params.id as string, req.body) }) },
  { m: 'GET', p: '/threads/:id', h: async req => {
    const t = await one(pool, `${THREAD_SELECT} WHERE t.id = ? AND ${visibleSql()}`, [req.params.id, req.uid]);
    if (!t || !(await channelRole(pool, req.uid, t.channel_id))) fail(404, 'thread not found');
    const [payments, approvals, ext, ws] = await Promise.all([
      rows(pool, `SELECT p.id, p.amount, p.method, p.reference, p.paid_on, p.attachment_id, u.full_name AS recorded_by
        FROM payments p JOIN users u ON u.id = p.recorded_by WHERE p.thread_id = ? ORDER BY p.created_at`, [t.id]),
      rows(pool, `SELECT a.role, a.created_at, u.full_name FROM approvals a JOIN users u ON u.id = a.approver_id
        WHERE a.thread_id = ? ORDER BY a.created_at`, [t.id]),
      one(pool, 'SELECT fields, line_items, created_at FROM extractions WHERE thread_id = ? ORDER BY created_at DESC LIMIT 1', [t.id]),
      one(pool, 'SELECT w.base_currency FROM channels c JOIN workspaces w ON w.id = c.workspace_id WHERE c.id = ?', [t.channel_id]),
    ]);
    const parsed: any[] | null = typeof t.line_items === 'string' ? JSON.parse(t.line_items) : t.line_items;
    const itemCats = new Map((parsed?.some(i => i.category_id) ? await rows(pool, 'SELECT k.id, k.name FROM categories k JOIN channels ch ON ch.workspace_id = k.workspace_id WHERE ch.id = ?', [t.channel_id]) : []).map(k => [k.id, k.name]));
    const settlements = t.kind !== 'advance' ? [] : (await rows(pool, `SELECT s.id, s.kind, s.description, s.amount, s.spent_on, s.attachment_id, s.review_status, s.review_note, s.created_by, a.mime AS att_mime, u.full_name AS by_name
      FROM settlements s JOIN users u ON u.id = s.created_by LEFT JOIN attachments a ON a.id = s.attachment_id WHERE s.thread_id = ? ORDER BY s.spent_on, s.created_at`, [t.id]))
      .map(({ att_mime, ...s }) => ({ ...s, attachment: s.attachment_id ? { url: signedFileUrl(base(req), s.attachment_id), mime: att_mime } : null }));
    return { ...t, settlements, balance: t.kind === 'advance' ? await advanceBalance(pool, t.id) : null, line_items: parsed?.map(i => ({ ...i, category_name: itemCats.get(i.category_id) ?? null })) ?? null, payments, approvals, extraction: ext ?? null, base_currency: ws.base_currency,
      paid_total: payments.reduce((s, p) => s + Number(p.amount), 0) };
  } },
  { m: 'POST', p: '/threads/:id/settlements/:sid/review', h: async req => reviewSettlement(pool, req.uid, req.params.id, req.params.sid, req.body) },
  // Payouts: pay one person everything approved for them in a channel, in one go, under one reference
  { m: 'GET', p: '/channels/:id/payouts', h: async req => {
    if (!isApprover(await channelRole(pool, req.uid, req.params.id as string))) fail(403, 'only approvers can pay out');
    return rows(pool, `SELECT u.id AS user_id, u.full_name, u.email, t.currency, COUNT(*) AS n,
        SUM(t.amount - COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.thread_id = t.id), 0)) AS due
      FROM threads t JOIN users u ON u.id = t.created_by
      WHERE t.channel_id = ? AND t.kind = 'expense' AND t.status IN ('approved','unpaid')
      GROUP BY u.id, u.full_name, u.email, t.currency HAVING due > 0.005 ORDER BY due DESC`, [req.params.id]);
  } },
  { m: 'POST', p: '/channels/:id/payouts', h: async req => {
    const cid = req.params.id as string;
    if (!isApprover(await channelRole(pool, req.uid, cid))) fail(403, 'only approvers can pay out');
    const who = String(req.body?.user_id ?? ''), method = req.body?.method;
    if (!['cash', 'bank_transfer', 'card', 'wallet'].includes(method)) fail(400, 'bad payment method');
    const reference = String(req.body?.reference ?? '').trim().slice(0, 120)
      || `PO-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${newId().slice(0, 4).toUpperCase()}`;
    const due = await rows(pool, `SELECT t.id, t.currency, t.amount - COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.thread_id = t.id), 0) AS left_
      FROM threads t WHERE t.channel_id = ? AND t.created_by = ? AND t.kind = 'expense' AND t.status IN ('approved','unpaid') ORDER BY t.created_at`, [cid, who]);
    const paid: string[] = []; let total = 0;
    for (const d of due) if (Number(d.left_) > 0.005) { // each payment keeps addPayment's own checks
      await addPayment(pool, req.uid, d.id, { amount: Number(d.left_), method, reference });
      paid.push(d.id); total += Number(d.left_);
    }
    if (!paid.length) fail(400, 'nothing approved is waiting to be paid for this person');
    return { reference, count: paid.length, total: Math.round(total * 100) / 100, currency: due[0].currency };
  } },
  { m: 'POST', p: '/threads/bulk-transition', h: async req => {
    const ids: string[] = Array.isArray(req.body?.ids) ? req.body.ids.slice(0, 50).map(String) : [];
    if (!['approved', 'rejected'].includes(req.body?.to)) fail(400, 'bulk action must be approve or reject');
    const results = [];
    for (const id of ids) { // each one keeps its own permission and rule checks; one failure doesn't stop the rest
      try { results.push({ id, ok: true, status: await transition(pool, req.uid, id, req.body.to, req.body.comment) }); }
      catch (e) { results.push({ id, ok: false, error: (e as Error).message }); }
    }
    return { results };
  } },
  { m: 'POST', p: '/me/push-token', h: async req => {
    const token = String(req.body?.token ?? '').slice(0, 255);
    if (!/^Expo(nent)?PushToken\[/.test(token)) fail(400, 'bad push token');
    await pool.query('INSERT INTO push_tokens (token, user_id) VALUES (?,?) ON DUPLICATE KEY UPDATE user_id = VALUES(user_id)', [token, req.uid]);
  } },
  { m: 'DELETE', p: '/me/push-token', h: async req => { await pool.query('DELETE FROM push_tokens WHERE user_id = ? AND token = ?', [req.uid, String(req.body?.token ?? '')]); } },
  // invites: a code the owner shares; whoever signs in and enters it joins the channel
  { m: 'POST', p: '/channels/:id/invites', h: async req => {
    if ((await realRole(pool, req.uid, req.params.id)) !== 'owner') fail(403, 'only the channel owner can invite');
    const role = ['approver', 'member', 'viewer'].includes(req.body?.role) ? req.body.role : 'member';
    const token = (randomUUID() + randomUUID()).replace(/-/g, '').slice(0, 20).toUpperCase();
    const expires = new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10);
    await pool.query('INSERT INTO invites (token, channel_id, role, created_by, expires_on) VALUES (?,?,?,?,?)', [token, req.params.id, role, req.uid, expires]);
    return { token, role, expires_on: expires };
  } },
  { m: 'GET', p: '/invites/:token', h: async req => {
    const i = await one(pool, `SELECT i.role, i.expires_on, c.name AS channel, w.name AS workspace FROM invites i JOIN channels c ON c.id = i.channel_id JOIN workspaces w ON w.id = c.workspace_id
      WHERE i.token = ? AND i.expires_on >= CURDATE()`, [req.params.token.toUpperCase()]);
    if (!i) fail(404, 'this invite is not valid or has expired');
    return i;
  } },
  { m: 'POST', p: '/invites/:token/accept', h: async req => {
    const i = await one(pool, `SELECT i.*, c.workspace_id FROM invites i JOIN channels c ON c.id = i.channel_id WHERE i.token = ? AND i.expires_on >= CURDATE()`, [req.params.token.toUpperCase()]);
    if (!i) fail(404, 'this invite is not valid or has expired');
    await tx(pool, async c => {
      await c.query('INSERT IGNORE INTO workspace_members VALUES (?,?,?)', [i.workspace_id, req.uid, 'member']);
      await c.query('INSERT IGNORE INTO channel_members (channel_id, user_id, role) VALUES (?,?,?)', [i.channel_id, req.uid, i.role]);
      await audit(c, req.uid, i.channel_id, 'channel_members', req.uid, 'JOIN', null, { role: i.role, via: 'invite' });
    });
    return { channel_id: i.channel_id };
  } },
  // who this member can see: everyone, only themselves, or chosen people. Channel owner or workspace admin decides.
  { m: 'GET', p: '/channels/:id/scopes', h: async req => {
    if (!(await realRole(pool, req.uid, req.params.id))) fail(404, 'channel not found');
    const list = await rows(pool, 'SELECT user_id, can_see FROM scope_users WHERE channel_id = ?', [req.params.id]);
    return isApprover(await realRole(pool, req.uid, req.params.id)) ? list : list.filter(x => x.user_id === req.uid);
  } },
  { m: 'PATCH', p: '/channels/:id/members/:user/scope', h: async req => {
    const { id, user } = req.params;
    const ch = await one(pool, 'SELECT workspace_id FROM channels WHERE id = ?', [id]);
    if (!ch) fail(404, 'channel not found');
    if ((await realRole(pool, req.uid, id)) !== 'owner' && (await wsRole(pool, req.uid, ch.workspace_id)) !== 'admin') fail(403, 'only the channel owner or a workspace admin can change this');
    if (!(await realRole(pool, user, id))) fail(404, 'not a member of this channel');
    const scope = String(req.body?.scope);
    if (!['all', 'own', 'selected'].includes(scope)) fail(400, 'bad scope');
    const users: string[] = scope === 'selected' && Array.isArray(req.body?.users) ? [...new Set<string>(req.body.users.map(String))].filter(u => u !== user) : [];
    for (const u of users) if (!(await realRole(pool, u, id))) fail(400, 'everyone chosen must be a member of this channel');
    await tx(pool, async c => {
      await c.query('UPDATE channel_members SET record_scope = ? WHERE channel_id = ? AND user_id = ?', [scope, id, user]);
      await c.query('DELETE FROM scope_users WHERE channel_id = ? AND user_id = ?', [id, user]);
      if (users.length) await c.query('INSERT INTO scope_users (channel_id, user_id, can_see) VALUES ?', [users.map(u => [id, user, u])]);
      await audit(c, req.uid, id, 'channel_members', user, 'UPDATE', null, { record_scope: scope, can_see: users.length });
    });
  } },
  { m: 'PATCH', p: '/channels/:id/members/:user/limit', h: async req => {
    if ((await realRole(pool, req.uid, req.params.id)) !== 'owner') fail(403, 'only the channel owner can set limits');
    const raw = req.body?.monthly_limit;
    const limit = raw === '' || raw == null ? null : Number(raw);
    if (limit != null && !(limit >= 0)) fail(400, 'bad limit');
    await pool.query('UPDATE channel_members SET monthly_limit = ? WHERE channel_id = ? AND user_id = ?', [limit, req.params.id, req.params.user]);
    await audit(pool, req.uid, req.params.id, 'channel_members', req.params.user, 'UPDATE', null, { monthly_limit: limit });
  } },
  { m: 'GET', p: '/channels/:id/delegation', h: async req => {
    if (!(await realRole(pool, req.uid, req.params.id))) fail(404, 'channel not found');
    return rows(pool, `SELECT d.from_user, d.to_user, d.until_date, f.full_name AS from_name, x.full_name AS to_name FROM delegations d JOIN users f ON f.id = d.from_user JOIN users x ON x.id = d.to_user
      WHERE d.channel_id = ? AND d.until_date >= CURDATE()`, [req.params.id]);
  } },
  { m: 'POST', p: '/channels/:id/delegation', h: async req => {
    if (!isApprover(await realRole(pool, req.uid, req.params.id))) fail(403, 'only approvers can delegate their approvals');
    const to = String(req.body?.to_user ?? ''), until = String(req.body?.until ?? '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(until) || until < new Date().toISOString().slice(0, 10)) fail(400, 'pick an end date from today on');
    const target = await realRole(pool, to, req.params.id);
    if (!target || target === 'viewer' || to === req.uid) fail(400, 'pick another member of this channel who is not a viewer');
    await pool.query('INSERT INTO delegations (channel_id, from_user, to_user, until_date) VALUES (?,?,?,?) ON DUPLICATE KEY UPDATE to_user = VALUES(to_user), until_date = VALUES(until_date)', [req.params.id, req.uid, to, until]);
    await audit(pool, req.uid, req.params.id, 'delegations', to, 'UPSERT', null, { until });
    await notify(pool, [to], req.uid, null, 'status', `${await userName(pool, req.uid)} asked you to handle their approvals until ${until}`);
  } },
  { m: 'DELETE', p: '/channels/:id/delegation', h: async req => { await pool.query('DELETE FROM delegations WHERE channel_id = ? AND from_user = ?', [req.params.id, req.uid]); } },
  { m: 'GET', p: '/workspaces/:id/budgets', h: async req => {
    if (!(await wsRole(pool, req.uid, req.params.id))) fail(404, 'not found');
    // a total could reveal records someone isn't allowed to see
    if (await one(pool, `SELECT 1 AS y FROM channel_members m JOIN channels c ON c.id = m.channel_id WHERE c.workspace_id = ? AND m.user_id = ? AND m.record_scope <> 'all' AND m.role NOT IN ('owner','approver')`, [req.params.id, req.uid])) return [];
    return budgetStatus(pool, req.params.id);
  } },
  { m: 'POST', p: '/workspaces/:id/budgets', h: async req => {
    if ((await wsRole(pool, req.uid, req.params.id)) !== 'admin') fail(403, 'only a workspace admin can set budgets');
    const { scope, target } = req.body ?? {}; const amount = Number(req.body?.amount);
    if (!['category', 'channel', 'tag'].includes(scope) || !String(target ?? '').trim() || !(amount > 0)) fail(400, 'pick what the budget is for and an amount above 0');
    if (scope !== 'tag' && !(await one(pool, `SELECT 1 AS y FROM ${scope === 'category' ? 'categories' : 'channels'} WHERE id = ? AND workspace_id = ?`, [target, req.params.id])))
      fail(400, `unknown ${scope}`);
    const id = randomUUID();
    await pool.query('INSERT INTO budgets (id, workspace_id, scope, target, amount) VALUES (?,?,?,?,?)', [id, req.params.id, scope, String(target).trim().slice(0, 120), amount]);
    return { id };
  } },
  { m: 'DELETE', p: '/workspaces/:id/budgets/:bid', h: async req => {
    if ((await wsRole(pool, req.uid, req.params.id)) !== 'admin') fail(403, 'only a workspace admin can change budgets');
    await pool.query('DELETE FROM budgets WHERE id = ? AND workspace_id = ?', [req.params.bid, req.params.id]);
  } },
  { m: 'GET', p: '/channels/:id/templates', h: async req => {
    if (!(await realRole(pool, req.uid, req.params.id))) fail(404, 'channel not found');
    return rows(pool, 'SELECT id, name, data FROM templates WHERE channel_id = ? AND user_id = ? ORDER BY name', [req.params.id, req.uid]);
  } },
  { m: 'POST', p: '/channels/:id/templates', h: async req => {
    if (!canComment(await realRole(pool, req.uid, req.params.id))) fail(403, 'permission denied');
    const name = String(req.body?.name ?? '').trim().slice(0, 80);
    const data = JSON.stringify(req.body?.data ?? {});
    if (!name || data.length > 20000) fail(400, 'template needs a name');
    const id = randomUUID();
    await pool.query('INSERT INTO templates (id, channel_id, user_id, name, data) VALUES (?,?,?,?,?)', [id, req.params.id, req.uid, name, data]);
    return { id };
  } },
  { m: 'DELETE', p: '/channels/:id/templates/:tid', h: async req => { await pool.query('DELETE FROM templates WHERE id = ? AND channel_id = ? AND user_id = ?', [req.params.tid, req.params.id, req.uid]); } },
  { m: 'GET', p: '/channels/:id/recurring', h: async req => {
    if (!(await realRole(pool, req.uid, req.params.id))) fail(404, 'channel not found');
    const m = await one(pool, 'SELECT role, record_scope FROM channel_members WHERE channel_id = ? AND user_id = ?', [req.params.id, req.uid]);
    const list = await rows(pool, `SELECT r.id, r.title, r.data, r.day_of_month, r.next_run, r.created_by, u.full_name AS by_name FROM recurring r JOIN users u ON u.id = r.created_by WHERE r.channel_id = ? ORDER BY r.next_run`, [req.params.id]);
    return isApprover(m.role) || m.record_scope === 'all' ? list : list.filter(r => r.created_by === req.uid);
  } },
  { m: 'POST', p: '/channels/:id/recurring', h: async req => {
    if (!canComment(await realRole(pool, req.uid, req.params.id))) fail(403, 'permission denied');
    const day = Number(req.body?.day_of_month);
    if (!Number.isInteger(day) || day < 1 || day > 28) fail(400, 'pick a day from 1 to 28');
    const data = req.body?.data ?? {};
    cleanFields(data); // same validation as a real expense, now rather than next month
    const id = randomUUID(), next = firstRun(new Date().toISOString().slice(0, 10), day);
    await pool.query('INSERT INTO recurring (id, channel_id, created_by, title, data, day_of_month, next_run) VALUES (?,?,?,?,?,?,?)',
      [id, req.params.id, req.uid, data.title ?? data.vendor ?? null, JSON.stringify(data), day, next]);
    return { id, next_run: next };
  } },
  { m: 'DELETE', p: '/channels/:id/recurring/:rid', h: async req => {
    const r = await one(pool, 'SELECT created_by FROM recurring WHERE id = ? AND channel_id = ?', [req.params.rid, req.params.id]);
    if (!r) fail(404, 'not found');
    if (r.created_by !== req.uid && (await realRole(pool, req.uid, req.params.id)) !== 'owner') fail(403, 'only its creator or the channel owner can stop this');
    await pool.query('DELETE FROM recurring WHERE id = ?', [req.params.rid]);
  } },
  { m: 'POST', p: '/threads/:id/settlements', h: async req => addSettlement(pool, req.uid, req.params.id, req.body) },
  { m: 'DELETE', p: '/threads/:id', h: async req => {
    // Only a channel owner or a workspace admin; the audit log keeps the full deleted record.
    const id = req.params.id as string, gone: { id: string; storage_path: string }[] = [];
    await tx(pool, async c => {
      const t = await one(c, 'SELECT t.*, ch.workspace_id FROM threads t JOIN channels ch ON ch.id = t.channel_id WHERE t.id = ?', [id]);
      const admin = t && (await wsRole(c, req.uid, t.workspace_id)) === 'admin';
      if (!t || (!admin && !(await channelRole(c, req.uid, t.channel_id)))) fail(404, 'thread not found');
      if (!admin && (await realRole(c, req.uid, t.channel_id)) !== 'owner') fail(403, 'only a channel owner or workspace admin can delete an expense');
      gone.push(...await rows(c, 'SELECT id, storage_path FROM attachments WHERE thread_id = ?', [id]));
      await c.query('DELETE FROM ledger_entries WHERE thread_id = ?', [id]);
      await c.query('DELETE FROM threads WHERE id = ?', [id]);
      await audit(c, req.uid, t.channel_id, 'threads', id, 'DELETE', t, null);
    });
    env.removeFiles?.(gone); // after commit: a rolled-back delete keeps its files
  } },
  { m: 'DELETE', p: '/threads/:id/settlements/:sid', h: async req => removeSettlement(pool, req.uid, req.params.id, req.params.sid) },
  { m: 'POST', p: '/threads/:id/payments', h: async req => addPayment(pool, req.uid, req.params.id as string, req.body) },
  { m: 'GET', p: '/threads/:id/duplicates', h: async req => {
    const t = await one(pool, `SELECT t.* FROM threads t WHERE t.id = ? AND ${visibleSql()}`, [req.params.id, req.uid]);
    if (!t || !(await channelRole(pool, req.uid, t.channel_id))) fail(404, 'thread not found');
    return rows(pool, `SELECT DISTINCT o.id, o.title, o.vendor, o.amount, o.currency, o.expense_date, o.status FROM threads o
      LEFT JOIN attachments oa ON oa.thread_id = o.id
      WHERE ${visibleSql('o')} AND o.channel_id = ? AND o.id <> ? AND (
        (o.amount = ? AND LOWER(COALESCE(o.vendor,'')) = LOWER(COALESCE(?,'')) AND o.expense_date <=> ?)
        OR oa.sha256 IN (SELECT sha256 FROM attachments WHERE thread_id = ?)) LIMIT 10`,
      [req.uid, t.channel_id, t.id, t.amount, t.vendor, t.expense_date, t.id]);
  } },
  { m: 'PATCH', p: '/threads/:id', h: async req => updateThread(pool, req.uid, req.params.id as string, req.body) },
  { m: 'POST', p: '/threads/:id/transition', h: async req =>
    ({ status: await transition(pool, req.uid, req.params.id as string, req.body.to, req.body.comment) }) },
  { m: 'POST', p: '/threads/:id/items/:item/split', h: async req => splitItem(pool, req.uid, req.params.id as string, req.params.item as string, req.body?.parts) },
  { m: 'POST', p: '/threads/:id/items/:item/decision', h: async req =>
    decideItem(pool, req.uid, req.params.id as string, req.params.item as string, req.body.status, req.body.reason) },
  { m: 'GET', p: '/threads/:id/messages', h: async req => {
    await threadRole(req.uid, req.params.id as string);
    const msgs = await rows(pool, `SELECT m.*, IF(u.id IS NULL, NULL, JSON_OBJECT('full_name', u.full_name)) AS author,
        a.mime AS att_mime, IF(r.id IS NULL, NULL, JSON_OBJECT('body', r.body, 'author', ru.full_name)) AS reply
        FROM thread_messages m LEFT JOIN users u ON u.id = m.author_id
        LEFT JOIN attachments a ON a.id = m.attachment_id
        LEFT JOIN thread_messages r ON r.id = m.reply_to LEFT JOIN users ru ON ru.id = r.author_id
        WHERE m.thread_id = ? ORDER BY m.created_at`, [req.params.id]);
    return msgs.map(({ att_mime, ...m }) => ({ ...m, attachment: m.attachment_id ? { url: signedFileUrl(base(req), m.attachment_id), mime: att_mime } : null }));
  } },
  { m: 'POST', p: '/threads/:id/messages', h: async req => {
    const { role } = await threadRole(req.uid, req.params.id as string);
    if (!canComment(role)) fail(403, 'viewers cannot comment');
    const body = String(req.body.body ?? '').trim();
    if (!body || body.length > 4000) fail(400, 'message must be 1-4000 characters');
    const threadId = req.params.id as string;
    const itemId = req.body.item_id ? String(req.body.item_id) : null;
    if (itemId && !parseItems((await one(pool, 'SELECT line_items FROM threads WHERE id = ?', [threadId])).line_items).some(i => i.id === itemId)) fail(400, 'unknown line item');
    const reply = req.body.reply_to ? await one(pool, 'SELECT id FROM thread_messages WHERE id = ? AND thread_id = ?', [req.body.reply_to, threadId]) : null;
    // @mentions: match a member's first name or email name, case-insensitive
    const t = await one(pool, 'SELECT channel_id, created_by, title, vendor FROM threads WHERE id = ?', [threadId]);
    const members = await rows(pool, `SELECT u.id, u.full_name, u.email FROM channel_members cm JOIN users u ON u.id = cm.user_id WHERE cm.channel_id = ?`, [t.channel_id]);
    const tags = [...body.matchAll(/@([\p{L}\w.-]+)/gu)].map(m => m[1].toLowerCase());
    const mentioned = members.filter(m => tags.some(tag => tag === String(m.full_name ?? '').split(' ')[0].toLowerCase() || tag === m.email.split('@')[0]))
      .map(m => m.id);
    const msgId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(req.body.id)) ? String(req.body.id).toLowerCase() : randomUUID();
    if (await one(pool, 'SELECT 1 FROM thread_messages WHERE id = ?', [msgId])) return; // offline retry
    await pool.query('INSERT INTO thread_messages (id, thread_id, author_id, type, body, reply_to, mentions, item_id) VALUES (?,?,?,"text",?,?,?,?)',
      [msgId, threadId, req.uid, body, reply?.id ?? null, JSON.stringify(mentioned), itemId]);
    const who = await userName(pool, req.uid);
    const label = t.title ?? t.vendor ?? 'an expense';
    await notify(pool, mentioned, req.uid, threadId, 'mention', `${who} mentioned you on ${label}: ${body}`);
    await notify(pool, [t.created_by].filter(u => !mentioned.includes(u)), req.uid, threadId, 'comment', `${who} commented on ${label}: ${body}`);
  } },
  { m: 'POST', p: '/messages/:id/react', h: async req => {
    const m = await one(pool, 'SELECT thread_id, reactions FROM thread_messages WHERE id = ?', [req.params.id]);
    if (!m) fail(404, 'message not found');
    const { role } = await threadRole(req.uid, m.thread_id);
    if (!canComment(role)) fail(403, 'viewers cannot react');
    const emoji = String(req.body.emoji ?? '');
    if (![...emoji].length || [...emoji].length > 2) fail(400, 'one emoji');
    const rx: Record<string, string[]> = m.reactions ?? {};
    const list = rx[emoji] ?? [];
    rx[emoji] = list.includes(req.uid) ? list.filter(u => u !== req.uid) : [...list, req.uid];
    if (!rx[emoji].length) delete rx[emoji];
    await pool.query('UPDATE thread_messages SET reactions = ? WHERE id = ?', [JSON.stringify(rx), req.params.id]);
  } },
  { m: 'GET', p: '/notifications', h: async req => {
    await runDaily(pool);
    await itemReminders(pool);
    // ponytail: overdue reminders generated lazily on read, not by a scheduler; add a cron when push lands.
    await pool.query(`INSERT INTO notifications (user_id, thread_id, kind, body)
      SELECT ?, t.id, 'overdue', CONCAT('Overdue: ', COALESCE(t.title, t.vendor, 'expense'), ' was due ', t.due_date)
      FROM threads t JOIN channel_members cm ON cm.channel_id = t.channel_id AND cm.user_id = ?
      WHERE t.due_date < CURDATE() AND (t.status IN ('approved','unpaid') OR (t.kind = 'advance' AND t.status = 'paid' AND ${ADVANCE_OUTSTANDING} > 0.005)) AND (t.created_by = ? OR t.assigned_to = ? OR cm.role IN ('owner','approver'))
        AND NOT EXISTS (SELECT 1 FROM notifications n WHERE n.user_id = ? AND n.thread_id = t.id AND n.kind = 'overdue')`,
      [req.uid, req.uid, req.uid, req.uid, req.uid]);
    const [items, unread] = await Promise.all([
      rows(pool, 'SELECT id, thread_id, kind, body, read_at, created_at FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 100', [req.uid]),
      one(pool, 'SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL', [req.uid]),
    ]);
    return { items, unread: Number(unread.n) };
  } },
  { m: 'POST', p: '/notifications/read', h: async req => {
    const ids: number[] = Array.isArray(req.body.ids) ? req.body.ids.map(Number).filter(Number.isFinite) : [];
    await pool.query(`UPDATE notifications SET read_at = NOW() WHERE user_id = ? AND read_at IS NULL${ids.length ? ' AND id IN (?)' : ''}`,
      ids.length ? [req.uid, ids] : [req.uid]);
  } },
  { m: 'GET', p: '/dashboard', h: async req => {
    const { where, params } = ledgerFilter(req.uid, req.query);
    const q = (sel: string, group = '') => rows(pool, `SELECT ${sel} FROM ledger_entries l
      JOIN channel_members cm ON cm.channel_id = l.channel_id AND cm.user_id = ?
      LEFT JOIN categories c ON c.id = l.category_id JOIN users u ON u.id = l.payer
      LEFT JOIN (SELECT thread_id, SUM(amount) AS paid FROM payments GROUP BY thread_id) p ON p.thread_id = l.thread_id
      WHERE ${where} ${group}`, params);
    const [totals, byCategory, byMember, byMonth, pending] = await Promise.all([
      q(`COALESCE(SUM(l.base_amount),0) AS spent,
         COALESCE(SUM(CASE WHEN l.status IN ('paid','closed') THEN l.base_amount ELSE COALESCE(p.paid,0) * l.fx_rate END),0) AS paid,
         COALESCE(SUM(CASE WHEN l.status IN ('approved','unpaid') THEN (l.amount - COALESCE(p.paid,0)) * l.fx_rate ELSE 0 END),0) AS unpaid,
         COUNT(*) AS entries`),
      q(`COALESCE(c.name, 'Uncategorized') AS label, l.base_amount AS base, l.amount AS amount,
        (SELECT x.line_items FROM threads x WHERE x.id = l.thread_id AND x.kind <> 'advance') AS line_items`),
      q(`u.full_name AS label, SUM(l.base_amount) AS total`, 'GROUP BY l.payer, label ORDER BY total DESC'),
      q(`DATE_FORMAT(l.entry_date, '%Y-%m') AS label, SUM(l.base_amount) AS total`, 'GROUP BY label ORDER BY label'),
      one(pool, `SELECT COALESCE(SUM(t.amount),0) AS amount, COUNT(*) AS n FROM threads t
        JOIN channel_members cm ON cm.channel_id = t.channel_id AND cm.user_id = ?
        JOIN channels ch ON ch.id = t.channel_id
        WHERE ${visibleSql()} AND t.status IN ('submitted','under_review','needs_info') ${req.query.channel ? 'AND t.channel_id = ?' : ''} ${req.query.workspace ? 'AND ch.workspace_id = ?' : ''}`,
        [req.uid, req.uid, ...(req.query.channel ? [req.query.channel] : []), ...(req.query.workspace ? [req.query.workspace] : [])]),
    ]);
    const adv = await one(pool, `SELECT COALESCE(SUM(o.out_amt),0) AS amount, COUNT(*) AS n FROM (SELECT ${ADVANCE_OUTSTANDING} AS out_amt
        FROM threads t JOIN channel_members cm ON cm.channel_id = t.channel_id AND cm.user_id = ? JOIN channels ch ON ch.id = t.channel_id
        WHERE ${visibleSql()} AND t.kind = 'advance' AND t.status IN ('unpaid','paid') ${req.query.channel ? 'AND t.channel_id = ?' : ''} ${req.query.workspace ? 'AND ch.workspace_id = ?' : ''}) o WHERE o.out_amt > 0.005`,
      [req.uid, req.uid, ...(req.query.channel ? [req.query.channel] : []), ...(req.query.workspace ? [req.query.workspace] : [])]);
    const ws = req.query.workspace ? await one(pool, 'SELECT base_currency FROM workspaces WHERE id = ?', [req.query.workspace]) : null;
    return { ...totals[0], pending: Number(pending.amount), pending_count: Number(pending.n), base_currency: ws?.base_currency ?? 'PKR',
      advances_outstanding: Number(adv.amount), advances_open: Number(adv.n),
      byCategory: await splitByCategory(byCategory), byMember, byMonth };
  } },
  { m: 'GET', p: '/search', h: async req => {
    const q = req.query as Record<string, string | undefined>;
    const where = [visibleSql()]; const params: unknown[] = [req.uid, req.uid];
    // ponytail: LIKE scan; add a FULLTEXT index on (title, vendor, notes) + transcripts(text) past ~100k threads.
    if (q.q) { where.push(`(t.title LIKE ? OR t.vendor LIKE ? OR t.notes LIKE ? OR t.tag LIKE ?
      OR EXISTS (SELECT 1 FROM transcripts tr WHERE tr.thread_id = t.id AND tr.text LIKE ?))`); params.push(...Array(5).fill(`%${q.q}%`)); }
    if (q.status) { where.push('t.status IN (?)'); params.push(q.status.split(',')); }
    if (q.from) { where.push('t.expense_date >= ?'); params.push(q.from); }
    if (q.to) { where.push('t.expense_date <= ?'); params.push(q.to); }
    if (q.min) { where.push('t.amount >= ?'); params.push(Number(q.min)); }
    if (q.max) { where.push('t.amount <= ?'); params.push(Number(q.max)); }
    if (q.member) { where.push('t.created_by = ?'); params.push(q.member); }
    if (q.category) { where.push('t.category_id = ?'); params.push(q.category); }
    if (q.tag) { where.push('t.tag = ?'); params.push(q.tag); }
    if (q.channel) { where.push('t.channel_id = ?'); params.push(q.channel); }
    if (q.view === 'mine_unpaid') { where.push(`t.created_by = ? AND t.status IN ('approved','unpaid')`); params.push(req.uid); }
    if (q.view === 'awaiting_me') { where.push(`t.status IN ('submitted','under_review') AND (cm.role IN ('owner','approver') OR ${activeDelegation('t.channel_id', '?')})`); params.push(req.uid); }
    if (q.view === 'closed_month') where.push(`t.status = 'closed' AND t.closed_at >= DATE_FORMAT(CURDATE(), '%Y-%m-01')`);
    if (q.view === 'overdue') where.push(`t.due_date < CURDATE() AND t.status NOT IN ('paid','closed','rejected')`);
    if (q.view === 'advances') where.push(`t.kind = 'advance' AND t.status IN ('approved','unpaid','paid') AND ${ADVANCE_OUTSTANDING} > 0.005`);
    if (q.view === 'drafts') { where.push(`t.status = 'draft' AND t.created_by = ?`); params.push(req.uid); }
    const limit = Math.min(Number(q.limit) || 30, 100), offset = Math.max(Number(q.offset) || 0, 0);
    return rows(pool, `${SEARCH_SELECT} JSON_OBJECT('name', ch.name) AS channel
      FROM threads t JOIN channel_members cm ON cm.channel_id = t.channel_id AND cm.user_id = ?
      JOIN users u ON u.id = t.created_by LEFT JOIN categories c ON c.id = t.category_id JOIN channels ch ON ch.id = t.channel_id
      WHERE ${where.join(' AND ')} ORDER BY t.created_at DESC LIMIT ? OFFSET ?`, [...params, limit, offset]);
  } },
  // report by line item: one row per item of every visible expense, each linking to its thread and item chat
  { m: 'GET', p: '/line-items', h: async req => {
    const q = req.query as Record<string, string | undefined>;
    const where = [visibleSql(), 't.line_items IS NOT NULL'], params: unknown[] = [req.uid, req.uid];
    if (q.workspace) { where.push('ch.workspace_id = ?'); params.push(q.workspace); }
    if (q.channel) { where.push('t.channel_id = ?'); params.push(q.channel); }
    if (q.from) { where.push('t.expense_date >= ?'); params.push(q.from); }
    if (q.to) { where.push('t.expense_date <= ?'); params.push(q.to); }
    // ponytail: newest 500 expenses scanned in JS; move items to their own table if reports need more
    const ts = await rows(pool, `SELECT t.id, t.title, t.vendor, t.currency, t.status, t.expense_date, t.created_at, t.line_items, ch.name AS channel_name, u.full_name AS author
      FROM threads t JOIN channel_members cm ON cm.channel_id = t.channel_id AND cm.user_id = ? JOIN channels ch ON ch.id = t.channel_id JOIN users u ON u.id = t.created_by
      WHERE ${where.join(' AND ')} ORDER BY t.created_at DESC LIMIT 500`, params);
    const chats = new Map((ts.length ? await rows(pool, `SELECT item_id, COUNT(*) AS n FROM thread_messages WHERE item_id IS NOT NULL AND thread_id IN (?) GROUP BY item_id`, [ts.map(t => t.id)]) : [])
      .map(r => [r.item_id, Number(r.n)]));
    const want = q.status ? q.status.split(',') : null;
    return ts.flatMap(t => parseItems(t.line_items).map((i: any) => ({ thread_id: t.id, item_id: i.id, description: i.description, amount: Math.round(i.qty * i.amount * 100) / 100,
      currency: t.currency, status: i.status ?? 'pending', reason: i.reason ?? null, approver_id: i.approver_id ?? null, expense: t.title ?? t.vendor ?? 'Expense',
      expense_status: t.status, date: t.expense_date ?? String(t.created_at).slice(0, 10), channel: t.channel_name, author: t.author, messages: chats.get(i.id) ?? 0 })))
      .filter(r => r.item_id && (!want || want.includes(r.status)))
      .slice(0, Math.min(Number(q.limit) || 200, 1000));
  } },
  { m: 'GET', p: '/ledger', h: async req => {
    const limit = Math.min(Number(req.query.limit) || 50, 200), offset = Math.max(Number(req.query.offset) || 0, 0);
    const { where, params } = ledgerFilter(req.uid, req.query);
    return rows(pool, `SELECT l.id, l.thread_id, l.entry_date, l.amount, l.currency, l.status,
        JSON_OBJECT('name', ch.name) AS channel, IF(c.id IS NULL, NULL, JSON_OBJECT('name', c.name)) AS category,
        JSON_OBJECT('full_name', u.full_name) AS payer
      FROM ledger_entries l JOIN channel_members cm ON cm.channel_id = l.channel_id AND cm.user_id = ?
      JOIN channels ch ON ch.id = l.channel_id JOIN users u ON u.id = l.payer LEFT JOIN categories c ON c.id = l.category_id
      WHERE ${where} ORDER BY l.entry_date DESC, l.created_at DESC LIMIT ? OFFSET ?`, [...params, limit, offset]);
  } },
  { m: 'GET', p: '/audit/:channelId', h: async req => {
    if (!isApprover(await channelRole(pool, req.uid, req.params.channelId as string))) fail(403, 'approvers only');
    return rows(pool, `SELECT a.id, a.table_name, a.row_id, a.action, a.old_row, a.new_row, a.at, u.full_name AS actor
      FROM audit_logs a LEFT JOIN users u ON u.id = a.actor WHERE a.channel_id = ? ORDER BY a.at DESC LIMIT 200`, [req.params.channelId]);
  } },
  ];
}

/** Shared by the server upload route and the phone: record an already-stored file and post it in the thread. */
export async function recordAttachment(pool: Pool, uid: string, threadId: string, channelId: string,
  a: { id: string; name: string; mime: string; size: number; sha256: string | null; storagePath: string }) {
  await tx(pool, async c => {
    await c.query('INSERT INTO attachments (id, thread_id, storage_path, file_name, mime, size_bytes, sha256, uploaded_by) VALUES (?,?,?,?,?,?,?,?)',
      [a.id, threadId, a.storagePath, a.name, a.mime, a.size, a.sha256, uid]);
    await c.query('INSERT INTO thread_messages (id, thread_id, author_id, type, body, attachment_id) VALUES (?,?,?,?,?,?)',
      [randomUUID(), threadId, uid, a.mime.startsWith('image/') ? 'image' : a.mime.startsWith('audio/') ? 'voice' : 'file', a.name, a.id]);
    await audit(c, uid, channelId, 'attachments', a.id, 'INSERT', null, { name: a.name, mime: a.mime, sha256: a.sha256 });
    if (a.sha256) {
      const dup = await one(c, `SELECT t.id, COALESCE(t.title, t.vendor, 'another expense') AS label FROM attachments x JOIN threads t ON t.id = x.thread_id
        WHERE x.sha256 = ? AND x.id <> ? AND t.channel_id = ? AND ${visibleSql()} LIMIT 1`, [a.sha256, a.id, channelId, uid]);
      if (dup) await systemMessage(c, threadId, `Possible duplicate: this exact file is already attached to "${dup.label}"`);
    }
  });
}
