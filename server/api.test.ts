// End-to-end permission + workflow tests over HTTP against a throwaway MySQL database (<db>_test).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import mysql from 'mysql2/promise';
import type { AddressInfo } from 'node:net';
import { readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';

try { process.loadEnvFile(); } catch { /* env from host */ }
const main = process.env.DATABASE_URL ?? 'sqlite:./data/expensechat.db';
const url = process.env.TEST_DATABASE_URL ?? (main.startsWith('sqlite:') ? 'sqlite:./data/expensechat_test.db' : main.replace(/\/(\w+)$/, '/$1_test'));
process.env.UPLOAD_DIR = `${import.meta.dirname}/uploads_test`;

// reset test db
if (url.startsWith('sqlite:')) {
  for (const ext of ['', '-wal', '-shm']) rmSync(url.slice('sqlite:'.length) + ext, { force: true });
} else {
  const c = await mysql.createConnection({ uri: url });
  await c.query('SET FOREIGN_KEY_CHECKS = 0');
  const [tables] = await c.query<any[]>('SHOW TABLES');
  for (const t of tables) await c.query(`DROP TABLE \`${Object.values(t)[0]}\``);
  await c.end();
}

process.env.FX_URL = 'off'; // tests never call the live rate service
const { openDb, createApp, signToken } = await import('./app.ts');
const pool = await openDb(url);
const server = createApp(pool).listen(0);
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(() => { server.close(); pool.end(); });

async function call(token: string | null, method: string, path: string, body?: unknown) {
  const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
    body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, data: await res.json().catch(() => null) as any };
}
const ok = async (...a: Parameters<typeof call>) => { const r = await call(...a); assert.ok(r.status < 300, `${a[1]} ${a[2]} → ${r.status} ${JSON.stringify(r.data)}`); return r.data; };
const denied = async (...a: Parameters<typeof call>) => { const r = await call(...a); assert.ok(r.status >= 400, `${a[1]} ${a[2]} should fail, got ${r.status}`); return r; };

const tok: Record<string, string> = {};
for (const u of ['head', 'acct', 'mem', 'view', 'outsider'])
  tok[u] = (await ok(null, 'POST', '/auth/signup', { email: `${u}@x.com`, password: 'password123', full_name: u })).token;
const ws = (await ok(tok.head, 'POST', '/workspaces', { name: 'Acme' })).id;
const ch = (await ok(tok.head, 'POST', `/workspaces/${ws}/channels`, { name: 'Channel A' })).id;
for (const [u, role] of [['acct', 'approver'], ['mem', 'member'], ['view', 'viewer']])
  await ok(tok.head, 'POST', `/channels/${ch}/members`, { email: `${u}@x.com`, role });

test('auth: bad token and bad password rejected', async () => {
  await denied(null, 'GET', '/workspaces');
  await denied('abc.def.ghi', 'GET', '/workspaces');
  await denied(null, 'POST', '/auth/login', { email: 'head@x.com', password: 'nope' });
  assert.ok((await ok(null, 'POST', '/auth/login', { email: 'HEAD@x.com', password: 'password123' })).token);
});

test('outsiders and viewers are kept out', async () => {
  assert.equal((await ok(tok.outsider, 'GET', '/workspaces')).length, 0);
  await denied(tok.outsider, 'GET', `/channels/${ch}/threads`);
  await denied(tok.view, 'POST', `/channels/${ch}/threads`, { amount: 5 });
  await denied(tok.mem, 'POST', `/channels/${ch}/members`, { email: 'outsider@x.com', role: 'owner' });
  await denied(tok.head, 'DELETE', `/channels/${ch}/members/${(await ok(tok.head, 'GET', '/me')).id}`); // last owner
});

test('full lifecycle with permissions, ledger and lock', async () => {
  const { id } = await ok(tok.mem, 'POST', `/channels/${ch}/threads`, { amount: 2000, vendor: 'PSO', status: 'paid' });
  assert.equal((await ok(tok.mem, 'GET', `/threads/${id}`)).status, 'draft');
  await ok(tok.mem, 'POST', `/threads/${id}/transition`, { to: 'submitted' });
  await denied(tok.mem, 'POST', `/threads/${id}/transition`, { to: 'approved' });
  await denied(tok.view, 'POST', `/threads/${id}/transition`, { to: 'approved' });
  await ok(tok.acct, 'POST', `/threads/${id}/transition`, { to: 'approved', comment: 'ok' });
  const ledger = async () => (await ok(tok.mem, 'GET', '/ledger')).find((l: any) => l.thread_id === id);
  assert.equal((await ledger()).amount, 2000);
  await denied(tok.mem, 'PATCH', `/threads/${id}`, { amount: 1 });           // author locked after approval
  await ok(tok.acct, 'PATCH', `/threads/${id}`, { vendor: 'PSO Lahore' });   // non-money edit keeps the approval
  assert.equal((await ok(tok.mem, 'GET', `/threads/${id}`)).status, 'approved');
  await ok(tok.acct, 'PATCH', `/threads/${id}`, { amount: 2100 });           // money edit: back to review, off the ledger
  assert.equal((await ok(tok.mem, 'GET', `/threads/${id}`)).status, 'under_review');
  assert.equal(await ledger(), undefined);
  await ok(tok.acct, 'POST', `/threads/${id}/transition`, { to: 'approved' });
  assert.equal((await ledger()).amount, 2100);                               // re-approved at the new amount
  await ok(tok.acct, 'POST', `/threads/${id}/transition`, { to: 'paid' });
  await ok(tok.acct, 'POST', `/threads/${id}/transition`, { to: 'closed' });
  await denied(tok.acct, 'PATCH', `/threads/${id}`, { amount: 9 });          // closed = locked
  await denied(tok.head, 'POST', `/threads/${id}/transition`, { to: 'under_review' }); // reason required
  await ok(tok.head, 'POST', `/threads/${id}/transition`, { to: 'under_review', comment: 'wrong vendor' });
  const sys = (await ok(tok.mem, 'GET', `/threads/${id}/messages`)).filter((m: any) => m.type === 'system');
  assert.equal(sys.length, 7);
  assert.match(sys.at(-1).body, /reopened.*wrong vendor/);
  assert.ok((await ok(tok.acct, 'GET', `/audit/${ch}`)).length >= 6);
  await denied(tok.mem, 'GET', `/audit/${ch}`);
});

test('comments, uploads and signed file links', async () => {
  const { id } = await ok(tok.mem, 'POST', `/channels/${ch}/threads`, { amount: 10 });
  await ok(tok.mem, 'POST', `/threads/${id}/messages`, { body: 'hi' });
  await denied(tok.view, 'POST', `/threads/${id}/messages`, { body: 'hi' });
  const up = await fetch(`${base}/threads/${id}/attachments?name=r.pdf`, { method: 'POST',
    headers: { Authorization: `Bearer ${tok.mem}`, 'Content-Type': 'application/pdf' }, body: '%PDF-1.4 test' });
  assert.equal(up.status, 200);
  const bad = await fetch(`${base}/threads/${id}/attachments?name=x.html`, { method: 'POST',
    headers: { Authorization: `Bearer ${tok.mem}`, 'Content-Type': 'text/html' }, body: '<script>' });
  assert.equal(bad.status, 415);
  const file = (await ok(tok.view, 'GET', `/threads/${id}/messages`)).find((m: any) => m.type === 'file');
  assert.equal(await (await fetch(file.attachment.url)).text(), '%PDF-1.4 test');
  assert.equal((await fetch(file.attachment.url.replace(/sig=./, 'sig=X'))).status, 403);
});

test('submit needs an amount', async () => {
  const { id } = await ok(tok.mem, 'POST', `/channels/${ch}/threads`, {});
  const r = await denied(tok.mem, 'POST', `/threads/${id}/transition`, { to: 'submitted' });
  assert.match(r.data.error, /amount is required/);
});

test('line items set the total and are validated', async () => {
  const { id } = await ok(tok.mem, 'POST', `/channels/${ch}/threads`, { line_items: [
    { description: 'Cement bag', qty: 3, amount: 1250.5 }, { description: 'Delivery', amount: 400 }] });
  const t = await ok(tok.mem, 'GET', `/threads/${id}`);
  assert.equal(Number(t.amount), 4151.5);
  assert.equal(t.line_items.length, 2);
  await denied(tok.mem, 'PATCH', `/threads/${id}`, { line_items: [{ description: '', amount: 5 }] });
  await denied(tok.mem, 'PATCH', `/threads/${id}`, { line_items: [{ description: 'x', amount: -1 }] });
  await denied(tok.mem, 'PATCH', `/threads/${id}`, { line_items: [{ description: 'x', amount: 1, category_id: 'nope' }] });
  await ok(tok.mem, 'PATCH', `/threads/${id}`, { line_items: [] });
});

test('line items: per-item decisions, partial approval, item chat', async () => {
  const { id } = await ok(tok.mem, 'POST', `/channels/${ch}/threads`, { title: 'Acme invoice', line_items: [
    { description: 'Stand', amount: 45 }, { description: 'Monitor', amount: 320 }, { description: 'Hub', amount: 29 }] });
  const [stand, monitor, hub] = (await ok(tok.mem, 'GET', `/threads/${id}`)).line_items.map((i: any) => i.id);
  await denied(tok.acct, 'POST', `/threads/${id}/items/${hub}/decision`, { status: 'rejected', reason: 'dup' }); // draft
  await ok(tok.mem, 'POST', `/threads/${id}/transition`, { to: 'submitted' });
  await denied(tok.mem, 'POST', `/threads/${id}/items/${hub}/decision`, { status: 'approved' }); // not an approver
  await denied(tok.acct, 'POST', `/threads/${id}/items/${hub}/decision`, { status: 'rejected' }); // no reason
  await ok(tok.acct, 'POST', `/threads/${id}/items/${hub}/decision`, { status: 'rejected', reason: 'duplicate of Feb 3' });
  await ok(tok.acct, 'POST', `/threads/${id}/items/${stand}/decision`, { status: 'approved' });
  assert.equal(Number((await ok(tok.mem, 'GET', `/threads/${id}`)).amount), 365);
  await ok(tok.acct, 'POST', `/threads/${id}/messages`, { body: 'Why a monitor?', item_id: monitor });
  await denied(tok.acct, 'POST', `/threads/${id}/messages`, { body: 'x', item_id: 'nope' });
  const msgs = await ok(tok.mem, 'GET', `/threads/${id}/messages`);
  assert.equal(msgs.find((m: any) => m.body === 'Why a monitor?').item_id, monitor);
  await ok(tok.acct, 'POST', `/threads/${id}/transition`, { to: 'approved' });
  const t = await ok(tok.mem, 'GET', `/threads/${id}`);
  assert.deepEqual(t.line_items.map((i: any) => i.status), ['approved', 'approved', 'rejected']);
  assert.equal(Number(t.amount), 365);
});

test('only a channel owner or workspace admin deletes an expense', async () => {
  const { id } = await ok(tok.mem, 'POST', `/channels/${ch}/threads`, { title: 'Delete me', amount: 10 });
  await denied(tok.mem, 'DELETE', `/threads/${id}`);
  await denied(tok.acct, 'DELETE', `/threads/${id}`);
  await denied(tok.outsider, 'DELETE', `/threads/${id}`);
  const att = await (await fetch(`${base}/threads/${id}/attachments?name=gone.png`, { method: 'POST', headers: { Authorization: `Bearer ${tok.mem}`, 'Content-Type': 'image/png' }, body: 'bytes' })).json();
  const stored = readdirSync(`${process.env.UPLOAD_DIR}/${ch}/${id}`).filter(f => f.startsWith(att.id));
  assert.equal(stored.length, 1);
  await ok(tok.head, 'DELETE', `/threads/${id}`);
  await denied(tok.head, 'GET', `/threads/${id}`);
  assert.equal(readdirSync(`${process.env.UPLOAD_DIR}/${ch}/${id}`).length, 0); // the receipt file is gone too
});

let tokX = ''; // one extra account for the security tests (signup is rate limited)
test('security: server .env keys never follow a typed AI address', async () => {
  const seen: (string | undefined)[] = [];
  const spy = createServer((rq, rs) => { seen.push(rq.headers.authorization); rq.resume(); rs.setHeader('Content-Type', 'application/json'); rs.end('{"choices":[{"message":{"content":"OK"}}]}'); }).listen(0);
  const before = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = 'sk-operator-secret';
  try {
    tokX = (await ok(null, 'POST', '/auth/signup', { email: 'attacker@x.com', password: 'password123' })).token;
    const wsX = (await ok(tokX, 'POST', '/workspaces', { name: 'Mine' })).id; // anyone can be an admin of their own workspace
    const addr = `http://127.0.0.1:${(spy.address() as AddressInfo).port}/v1`;
    // internal addresses are refused outright (loopback, metadata, IPv4-mapped forms), so nothing is sent at all
    for (const url of [addr, 'http://169.254.169.254/latest', 'http://[::ffff:a9fe:a9fe]/', 'http://10.0.0.5/v1', `http://localhost:${(spy.address() as AddressInfo).port}/v1`])
      await denied(tokX, 'POST', `/workspaces/${wsX}/ai/test`, { extract: { provider: 'openai', url, model: 'x' } });
    await denied(tokX, 'PUT', `/workspaces/${wsX}/ai`, { extract: { provider: 'openai', url: addr }, transcribe: { provider: 'none' } });
    assert.equal(seen.length, 0, 'the server sent a request to an internal address');
    // an operator-allowed local AI is reachable, and still never gets the .env key
    process.env.AI_ALLOWED_HOSTS = '127.0.0.1';
    await ok(tokX, 'POST', `/workspaces/${wsX}/ai/test`, { extract: { provider: 'openai', url: addr, model: 'x' } });
    assert.ok(seen.length > 0 && seen.every(h => !String(h ?? '').includes('sk-operator-secret')), 'the operator key was sent to a typed address');
  } finally { process.env.OPENAI_API_KEY = before; delete process.env.AI_ALLOWED_HOSTS; spy.close(); }
});

test('security: a category of another workspace cannot be deleted', async () => {
  const cat = (await ok(tok.head, 'GET', `/workspaces/${ws}/categories`))[0].id;
  const wsY = (await ok(tokX, 'POST', '/workspaces', { name: 'Other' })).id;
  await denied(tokX, 'DELETE', `/workspaces/${wsY}/categories/${cat}`);
  assert.ok((await ok(tok.head, 'GET', `/workspaces/${ws}/categories`)).some((c: any) => c.id === cat));
});

test('security: deleting the account ends its sessions', async () => {
  const t1 = tokX;
  await ok(t1, 'GET', '/me');
  await new Promise(r => setTimeout(r, 1100)); // tokens carry whole seconds
  await ok(t1, 'DELETE', '/me', { password: 'password123' });
  await denied(t1, 'GET', '/me');
  await denied(t1, 'POST', '/workspaces', { name: 'ghost' });
});

test('advance: handover, evidence required, cannot close until accounted, reports', async () => {
  const { id } = await ok(tok.mem, 'POST', `/channels/${ch}/threads`, { kind: 'advance', title: 'Site trip', amount: 1000, currency: 'PKR' });
  await ok(tok.mem, 'POST', `/threads/${id}/transition`, { to: 'submitted' });
  await ok(tok.acct, 'POST', `/threads/${id}/transition`, { to: 'approved' });
  await denied(tok.mem, 'POST', `/threads/${id}/settlements`, { kind: 'returned', amount: 10 }); // not handed over yet
  await ok(tok.acct, 'POST', `/threads/${id}/payments`, { amount: 1000, method: 'cash' });
  assert.equal((await ok(tok.mem, 'GET', `/threads/${id}`)).status, 'paid');
  const before = await ok(tok.acct, 'GET', `/dashboard?channel=${ch}`);

  const bad = await denied(tok.mem, 'POST', `/threads/${id}/settlements`, { description: 'Fuel', amount: 600 });
  assert.match(bad.data.error, /evidence/);
  const res = await fetch(`${base}/threads/${id}/attachments?name=r.png`, { method: 'POST', headers: { Authorization: `Bearer ${tok.mem}`, 'Content-Type': 'image/png' }, body: 'x' });
  const att = await res.json() as any;
  const s = await ok(tok.mem, 'POST', `/threads/${id}/settlements`, { description: 'Fuel', amount: 600, attachment_id: att.id });
  assert.equal((await ok(tok.mem, 'GET', `/threads/${id}`)).balance.outstanding, 400);
  assert.equal(Number((await ok(tok.acct, 'GET', `/dashboard?channel=${ch}`)).spent), Number(before.spent) + 600); // only evidenced spend counts
  assert.match((await denied(tok.acct, 'POST', `/threads/${id}/transition`, { to: 'closed' })).data.error, /not accounted/);
  await denied(tok.mem, 'POST', `/threads/${id}/settlements`, { kind: 'returned', amount: 401 });

  for (const report of ['advances', 'pending', 'all']) for (const kind of ['pdf', 'xlsx', 'csv']) {
    const r = await fetch((await ok(tok.acct, 'POST', '/export-link', { kind, report, channel: ch })).url);
    assert.equal(r.status, 200, `${report} ${kind}`);
    const body = Buffer.from(await r.arrayBuffer());
    assert.ok(body.length > 50);
    if (kind === 'csv' && report === 'advances') assert.match(body.toString(), /Site trip.*400/);
  }

  await ok(tok.mem, 'POST', `/threads/${id}/settlements`, { kind: 'returned', amount: 400 });
  assert.match((await denied(tok.acct, 'POST', `/threads/${id}/transition`, { to: 'closed' })).data.error, /reviewed/);
  await denied(tok.mem, 'POST', `/threads/${id}/settlements/${s.id}/review`, { decision: 'accepted' });      // not an approver
  await denied(tok.acct, 'POST', `/threads/${id}/settlements/${s.id}/review`, { decision: 'rejected' });     // needs a reason
  await ok(tok.acct, 'POST', `/threads/${id}/settlements/${s.id}/review`, { decision: 'rejected', note: 'blurry' });
  assert.equal((await ok(tok.mem, 'GET', `/threads/${id}`)).balance.outstanding, 600);                       // rejected spend counts again
  await ok(tok.acct, 'POST', `/threads/${id}/settlements/${s.id}/review`, { decision: 'accepted' });
  // overspend: 500 more than was left must be paid back before closing
  const res2 = await fetch(`${base}/threads/${id}/attachments?name=r2.png`, { method: 'POST', headers: { Authorization: `Bearer ${tok.mem}`, 'Content-Type': 'image/png' }, body: 'y' });
  const s2 = await ok(tok.mem, 'POST', `/threads/${id}/settlements`, { description: 'Hotel', amount: 500, attachment_id: ((await res2.json()) as any).id });
  await ok(tok.acct, 'POST', `/threads/${id}/settlements/${s2.id}/review`, { decision: 'accepted' });
  assert.equal((await ok(tok.mem, 'GET', `/threads/${id}`)).balance.outstanding, -500);
  assert.match((await denied(tok.acct, 'POST', `/threads/${id}/transition`, { to: 'closed' })).data.error, /owed/);
  await denied(tok.mem, 'POST', `/threads/${id}/settlements`, { kind: 'reimbursed', amount: 500 });
  await denied(tok.acct, 'POST', `/threads/${id}/settlements`, { kind: 'reimbursed', amount: 501 });
  await ok(tok.acct, 'POST', `/threads/${id}/settlements`, { kind: 'reimbursed', amount: 500 });
  await ok(tok.acct, 'POST', `/threads/${id}/transition`, { to: 'closed' });
  await denied(tok.mem, 'DELETE', `/threads/${id}/settlements/${s.id}`);
});

test('invites, delegation, limits, receipt rule, advance block', async () => {
  // a fresh owner channel, so these rules don't disturb the shared one
  const owner = (await ok(null, 'POST', '/auth/signup', { email: `o${Date.now()}@x.co`, password: 'password123', full_name: 'Olga' })).token;
  const joinerU = await ok(null, 'POST', '/auth/signup', { email: `j${Date.now()}@x.co`, password: 'password123', full_name: 'Jan' });
  const joiner = joinerU.token;
  const w = (await ok(owner, 'POST', '/workspaces', { name: 'W' })).id;
  const c2 = (await ok(owner, 'POST', `/workspaces/${w}/channels`, { name: 'C' })).id;
  await denied(joiner, 'POST', `/channels/${c2}/invites`, {});
  const inv = await ok(owner, 'POST', `/channels/${c2}/invites`, { role: 'member' });
  await denied(joiner, 'GET', `/channels/${c2}`);
  assert.equal((await ok(joiner, 'GET', `/invites/${inv.token}`)).channel, 'C');
  assert.equal((await ok(joiner, 'POST', `/invites/${inv.token}/accept`)).channel_id, c2);
  await denied(joiner, 'POST', '/invites/NOPE/accept');

  // delegation lifts a member to approver, only until the date
  const exp = (await ok(joiner, 'POST', `/channels/${c2}/threads`, { title: 'x', amount: 100, currency: 'PKR' })).id;
  await ok(joiner, 'POST', `/threads/${exp}/transition`, { to: 'submitted' });
  await denied(joiner, 'POST', `/threads/${exp}/transition`, { to: 'approved' });
  await denied(joiner, 'POST', `/channels/${c2}/delegation`, { to_user: joinerU.user.id, until: '2099-01-01' });
  await ok(owner, 'POST', `/channels/${c2}/delegation`, { to_user: joinerU.user.id, until: '2099-01-01' });
  assert.ok((await ok(joiner, 'GET', '/search?view=awaiting_me')).some((t: any) => t.id === exp));
  await denied(joiner, 'PATCH', `/channels/${c2}`, { name: 'hack' });          // approvals only, not ownership
  const theirs = (await ok(owner, 'POST', `/channels/${c2}/threads`, { title: 'o', amount: 50, currency: 'PKR' })).id;
  await ok(owner, 'POST', `/threads/${theirs}/transition`, { to: 'submitted' });
  const bulk = await ok(joiner, 'POST', '/threads/bulk-transition', { ids: [theirs, exp, 'missing'], to: 'approved' });
  assert.deepEqual(bulk.results.map((r: any) => r.ok), [true, false, false]); // a delegate can't approve their own
  await ok(owner, 'DELETE', `/channels/${c2}/delegation`);
  await denied(joiner, 'POST', '/threads/bulk-transition', { ids: [exp], to: 'closed' });

  // rules at submit
  await ok(owner, 'PATCH', `/channels/${c2}`, { name: 'C', receipt_required_above: 500, block_new_advance: true });
  const big = (await ok(joiner, 'POST', `/channels/${c2}/threads`, { title: 'big', amount: 600, currency: 'PKR' })).id;
  assert.match((await denied(joiner, 'POST', `/threads/${big}/transition`, { to: 'submitted' })).data.error, /receipt/);
  await ok(owner, 'PATCH', `/channels/${c2}/members/${joinerU.user.id}/limit`, { monthly_limit: 150 });
  const l = (await ok(joiner, 'POST', `/channels/${c2}/threads`, { title: 'l', amount: 100, currency: 'PKR', expense_date: new Date().toISOString().slice(0, 10) })).id;
  assert.match((await denied(joiner, 'POST', `/threads/${l}/transition`, { to: 'submitted' })).data.error, /monthly limit/);
  await ok(owner, 'PATCH', `/channels/${c2}/members/${joinerU.user.id}/limit`, { monthly_limit: null });
  const a1 = (await ok(joiner, 'POST', `/channels/${c2}/threads`, { kind: 'advance', title: 'a1', amount: 50, currency: 'PKR' })).id;
  await ok(joiner, 'POST', `/threads/${a1}/transition`, { to: 'submitted' });
  await ok(owner, 'POST', `/threads/${a1}/transition`, { to: 'approved' });
  await ok(owner, 'POST', `/threads/${a1}/payments`, { amount: 50, method: 'cash' });
  const a2 = (await ok(joiner, 'POST', `/channels/${c2}/threads`, { kind: 'advance', title: 'a2', amount: 50, currency: 'PKR' })).id;
  assert.match((await denied(joiner, 'POST', `/threads/${a2}/transition`, { to: 'submitted' })).data.error, /still has an advance/);
});

test('budgets warn, templates, recurring drafts, daily job runs once', async () => {
  const owner = (await ok(null, 'POST', '/auth/signup', { email: `b${Date.now()}@x.co`, password: 'password123', full_name: 'Bea' })).token;
  const w = (await ok(owner, 'POST', '/workspaces', { name: 'B' })).id;
  const c3 = (await ok(owner, 'POST', `/workspaces/${w}/channels`, { name: 'C', approval_required: false })).id;
  await ok(owner, 'POST', `/workspaces/${w}/budgets`, { scope: 'channel', target: c3, amount: 100 });
  const e = (await ok(owner, 'POST', `/channels/${c3}/threads`, { title: 'e', amount: 90, currency: 'PKR', expense_date: new Date().toISOString().slice(0, 10) })).id;
  await ok(owner, 'POST', `/threads/${e}/transition`, { to: 'submitted' });
  assert.equal((await ok(owner, 'GET', `/workspaces/${w}/budgets`))[0].spent, 90);
  const notes = (await ok(owner, 'GET', '/notifications')).items;
  // the actor is told too: this is a warning for admins, not a message from someone else
  assert.ok(notes.some((n: any) => n.kind === 'budget' && /80%/.test(n.body)));

  const tpl = await ok(owner, 'POST', `/channels/${c3}/templates`, { name: 'Fuel', data: { title: 'Fuel', amount: 10, currency: 'PKR' } });
  assert.equal((await ok(owner, 'GET', `/channels/${c3}/templates`))[0].data.title, 'Fuel');
  await ok(owner, 'DELETE', `/channels/${c3}/templates/${tpl.id}`);

  await denied(owner, 'POST', `/channels/${c3}/recurring`, { day_of_month: 31, data: {} });
  await denied(owner, 'POST', `/channels/${c3}/recurring`, { day_of_month: 5, data: { amount: -1 } });
  await ok(owner, 'POST', `/channels/${c3}/recurring`, { day_of_month: 5, data: { title: 'Rent', amount: 1000, currency: 'PKR' } });
  const count = async () => (await ok(owner, 'GET', `/channels/${c3}/threads`)).filter((t: any) => t.title === 'Rent').length;
  const { runDaily } = await import('./core.ts');
  await runDaily(pool, '2099-03-05');
  const made = await count();
  assert.ok(made >= 12 || made >= 1);
  await runDaily(pool, '2099-03-05');
  assert.equal(await count(), made);                                           // same day: nothing new
});

test('forgot password and account deletion', async () => {
  const email = `f${Date.now()}@x.co`;
  const u = await ok(null, 'POST', '/auth/signup', { email, password: 'password123', full_name: 'Fay' });
  const logs: string[] = []; const orig = console.log; console.log = (m: string) => { logs.push(String(m)); };
  await ok(null, 'POST', '/auth/forgot', { email });
  await ok(null, 'POST', '/auth/forgot', { email: 'nobody@x.co' });            // same answer for unknown emails
  console.log = orig;
  const code = /Code for .*: (\d{6})/.exec(logs.join('\n'))![1];
  await denied(null, 'POST', '/auth/reset', { email, code: '000000', password: 'newpassword1' });
  await denied(null, 'POST', '/auth/reset', { email, code, password: 'short' });
  await ok(null, 'POST', '/auth/reset', { email, code, password: 'newpassword1' });
  await denied(null, 'POST', '/auth/reset', { email, code, password: 'again12345' }); // one use
  const t = (await ok(null, 'POST', '/auth/login', { email, password: 'newpassword1' })).token;
  await denied(t, 'DELETE', '/me', { password: 'wrong' });
  await ok(t, 'DELETE', '/me', { password: 'newpassword1' });
  await denied(null, 'POST', '/auth/login', { email, password: 'newpassword1' });
  assert.ok(u.user.id);
});

test('two-step approval above owner limit', async () => {
  await ok(tok.head, 'PATCH', `/channels/${ch}`, { name: 'Channel A', approval_required: true, owner_approval_limit: 50000 });
  const { id } = await ok(tok.mem, 'POST', `/channels/${ch}/threads`, { amount: 90000, vendor: 'Laptop shop' });
  await ok(tok.mem, 'POST', `/threads/${id}/transition`, { to: 'submitted' });
  assert.equal((await ok(tok.acct, 'POST', `/threads/${id}/transition`, { to: 'approved' })).status, 'under_review');
  assert.ok(!(await ok(tok.mem, 'GET', '/ledger')).some((l: any) => l.thread_id === id));      // not posted yet
  assert.ok((await ok(tok.head, 'GET', '/notifications')).items.some((n: any) => n.kind === 'approval_request' && n.thread_id === id));
  assert.equal((await ok(tok.head, 'POST', `/threads/${id}/transition`, { to: 'approved' })).status, 'approved');
  assert.equal((await ok(tok.mem, 'GET', `/threads/${id}`)).approvals.length, 2);
  await ok(tok.head, 'PATCH', `/channels/${ch}`, { name: 'Channel A', approval_required: true, owner_approval_limit: null });
});

test('partial then full payment', async () => {
  const { id } = await ok(tok.mem, 'POST', `/channels/${ch}/threads`, { amount: 1000, vendor: 'Printer' });
  await ok(tok.mem, 'POST', `/threads/${id}/transition`, { to: 'submitted' });
  await ok(tok.acct, 'POST', `/threads/${id}/transition`, { to: 'approved' });
  await denied(tok.mem, 'POST', `/threads/${id}/payments`, { amount: 400, method: 'cash' });      // members can't pay
  await ok(tok.acct, 'POST', `/threads/${id}/payments`, { amount: 400, method: 'cash' });
  let t = await ok(tok.mem, 'GET', `/threads/${id}`);
  assert.equal(t.status, 'unpaid'); assert.equal(t.paid_total, 400);
  await denied(tok.acct, 'POST', `/threads/${id}/payments`, { amount: 700, method: 'card' });     // overpay
  await ok(tok.acct, 'POST', `/threads/${id}/payments`, { amount: 600, method: 'bank_transfer', reference: 'TX-9' });
  t = await ok(tok.mem, 'GET', `/threads/${id}`);
  assert.equal(t.status, 'paid'); assert.equal(t.payments.length, 2);
});

test('foreign currency needs an exchange rate', async () => {
  const { id } = await ok(tok.mem, 'POST', `/channels/${ch}/threads`, { amount: 100, currency: 'USD', vendor: 'AWS' });
  await ok(tok.mem, 'POST', `/threads/${id}/transition`, { to: 'submitted' });
  await denied(tok.acct, 'POST', `/threads/${id}/transition`, { to: 'approved' });
  await ok(tok.acct, 'PATCH', `/threads/${id}`, { fx_rate: 280 });
  await ok(tok.acct, 'POST', `/threads/${id}/transition`, { to: 'approved' });
  const d = await ok(tok.acct, 'GET', `/dashboard?workspace=${ws}`);
  assert.ok(d.byCategory.length && Number(d.spent) >= 28000);
});

test('mentions notify, reactions toggle, search views, duplicates, export link', async () => {
  const { id } = await ok(tok.mem, 'POST', `/channels/${ch}/threads`, { amount: 2000, vendor: 'PSO', expense_date: '2026-01-05' });
  const { id: id2 } = await ok(tok.mem, 'POST', `/channels/${ch}/threads`, { amount: 2000, vendor: 'pso', expense_date: '2026-01-05' });
  assert.ok((await ok(tok.mem, 'GET', `/threads/${id2}/duplicates`)).some((d: any) => d.id === id));
  await ok(tok.mem, 'POST', `/threads/${id}/messages`, { body: 'please check @acct' });
  assert.ok((await ok(tok.acct, 'GET', '/notifications')).items.some((n: any) => n.kind === 'mention'));
  const msg = (await ok(tok.mem, 'GET', `/threads/${id}/messages`)).find((m: any) => m.type === 'text');
  await ok(tok.acct, 'POST', `/messages/${msg.id}/react`, { emoji: '👍' });
  assert.deepEqual(Object.keys((await ok(tok.mem, 'GET', `/threads/${id}/messages`)).find((m: any) => m.id === msg.id).reactions), ['👍']);
  await ok(tok.mem, 'POST', `/threads/${id}/transition`, { to: 'submitted' });
  assert.ok((await ok(tok.acct, 'GET', '/search?view=awaiting_me')).some((t: any) => t.id === id));
  assert.ok(!(await ok(tok.mem, 'GET', '/search?view=awaiting_me')).some((t: any) => t.id === id));
  assert.ok((await ok(tok.mem, 'GET', '/search?q=pso')).length >= 2);
  assert.equal((await ok(tok.outsider, 'GET', '/search?q=pso')).length, 0);
  const { url } = await ok(tok.acct, 'POST', '/export-link', { kind: 'csv', workspace: ws });
  const csv = await (await fetch(url)).text();
  assert.match(csv, /Date,Type,Channel/);
  // one expense on its own: only its row
  const one1 = await (await fetch((await ok(tok.acct, 'POST', '/export-link', { kind: 'csv', thread: id })).url)).text();
  assert.equal(one1.trim().split('\n').length, 2, one1);
  assert.equal((await fetch(url.replace(/sig=(.)/, (_, c) => 'sig=' + (c === 'X' ? 'Y' : 'X')))).status, 403); // always a changed signature
  for (const kind of ['xlsx', 'pdf', 'receipts']) {
    const r = await fetch((await ok(tok.acct, 'POST', '/export-link', { kind, workspace: ws })).url);
    assert.equal(r.status, 200, kind); assert.ok((await r.arrayBuffer()).byteLength > 100, kind);
  }
});

test('files support range requests, links stay stable while refreshing', async () => {
  const { id } = await ok(tok.mem, 'POST', `/channels/${ch}/threads`, { source_type: 'voice' });
  await fetch(`${base}/threads/${id}/attachments?name=note.wav`, { method: 'POST', headers: { Authorization: `Bearer ${tok.mem}`, 'Content-Type': 'audio/wav' }, body: 'abcdefghij' });
  const url = (await ok(tok.mem, 'GET', `/threads/${id}/messages`)).find((m: any) => m.attachment).attachment.url;
  await new Promise(r => setTimeout(r, 1100));
  assert.equal((await ok(tok.mem, 'GET', `/threads/${id}/messages`)).find((m: any) => m.attachment).attachment.url, url);
  const part = await fetch(url, { headers: { Range: 'bytes=2-4' } });
  assert.equal(part.status, 206);
  assert.equal(await part.text(), 'cde');
});

test('sub-channels: same members, one level, owner only, included in the parent report', async () => {
  const w2 = ws;
  await denied(tok.mem, 'POST', `/workspaces/${w2}/channels`, { name: 'Nope', parent_id: ch });
  const owner = tok.head;
  const sub = (await ok(owner, 'POST', `/workspaces/${w2}/channels`, { name: 'Lahore', parent_id: ch })).id;
  await denied(owner, 'POST', `/workspaces/${w2}/channels`, { name: 'Deep', parent_id: sub });
  assert.ok((await ok(tok.mem, 'GET', `/channels/${ch}`)).subchannels.some((c: any) => c.id === sub));
  assert.equal((await ok(tok.mem, 'GET', `/channels/${sub}`)).my_role, 'member');
  const e = (await ok(tok.mem, 'POST', `/channels/${sub}/threads`, { title: 'SubOnlyItem', amount: 5, currency: 'PKR' })).id;
  await ok(tok.mem, 'POST', `/threads/${e}/transition`, { to: 'submitted' });
  const csv = await (await fetch((await ok(tok.acct, 'POST', '/export-link', { kind: 'csv', report: 'pending', channel: ch })).url)).text();
  assert.match(csv, /SubOnlyItem/);
});

test('AI settings: admin only, keys hidden, a local OpenAI-compatible server fills the form', async () => {
  process.env.AI_ALLOWED_HOSTS = '127.0.0.1'; // the operator allows this local AI server
  const calls: any[] = [];
  const local = createServer((rq, rs) => {
    let b = ''; rq.on('data', d => { b += d; }); rq.on('end', () => {
      calls.push({ url: rq.url, auth: rq.headers.authorization, body: JSON.parse(b || '{}') });
      rs.setHeader('Content-Type', 'application/json');
      rs.end(JSON.stringify({ choices: [{ message: { content: 'Sure! ```json\n{"title":"Fuel","amount":1500,"currency":"PKR","line_items":[{"description":"Petrol","amount":1500}]}\n```' } }] }));
    });
  }).listen(0);
  const url = `http://127.0.0.1:${(local.address() as AddressInfo).port}/v1`;
  const settings = { extract: { provider: 'openai', url, model: 'llava', key: 'sk-secret-123' }, transcribe: { provider: 'none' } };
  await denied(tok.mem, 'PUT', `/workspaces/${ws}/ai`, settings);
  await denied(tok.mem, 'GET', `/workspaces/${ws}/ai`);
  await denied(tok.head, 'PUT', `/workspaces/${ws}/ai`, { extract: { provider: 'openai', url: 'ftp://x' }, transcribe: {} });
  assert.equal((await ok(tok.head, 'POST', `/workspaces/${ws}/ai/test`, settings)).ok, true);
  assert.equal((await ok(tok.head, 'POST', `/workspaces/${ws}/ai/test`, { extract: { provider: 'openai', url: 'http://127.0.0.1:1/v1', model: 'x' }, transcribe: {} })).ok, false);
  await ok(tok.head, 'PUT', `/workspaces/${ws}/ai`, settings);
  const got = await ok(tok.head, 'GET', `/workspaces/${ws}/ai`);
  assert.ok(!JSON.stringify(got).includes('sk-secret-123'));
  assert.equal(got.extract.has_key, true);
  assert.equal((await ok(tok.mem, 'GET', `/channels/${ch}`)).ai.extract, true);

  const { id } = await ok(tok.mem, 'POST', `/channels/${ch}/threads`, { source_type: 'photo' });
  await fetch(`${base}/threads/${id}/attachments?name=r.png`, { method: 'POST', headers: { Authorization: `Bearer ${tok.mem}`, 'Content-Type': 'image/png' }, body: 'img' });
  const r = await ok(tok.mem, 'POST', `/threads/${id}/extract`);
  assert.equal(r.fields.amount.value, 1500);
  assert.equal(r.fields.vendor.value, null);
  assert.equal(r.line_items[0].description, 'Petrol');
  const last = calls.at(-1);
  assert.equal(last.auth, 'Bearer sk-secret-123');                     // saved key decrypted and used
  assert.equal(last.body.model, 'llava');
  assert.ok(last.body.messages[0].content.some((p: any) => p.type === 'image_url'));

  // saving again with a blank key keeps it; off means off
  await ok(tok.head, 'PUT', `/workspaces/${ws}/ai`, { extract: { provider: 'openai', url, model: 'llava' }, transcribe: {} });
  assert.equal((await ok(tok.head, 'GET', `/workspaces/${ws}/ai`)).extract.has_key, true);
  await ok(tok.head, 'PUT', `/workspaces/${ws}/ai`, { extract: { provider: 'none' }, transcribe: {} });
  assert.match((await denied(tok.mem, 'POST', `/threads/${id}/extract`)).data.error, /not set up/);
  local.close(); delete process.env.AI_ALLOWED_HOSTS;
});

test('record scope: own / selected hide others everywhere; only owner or admin can set it', async () => {
  const who = async (n: string) => ({ token: tok[n], user: await ok(tok[n], 'GET', '/me') });
  const [own, a, b, c] = [await who('head'), await who('mem'), await who('acct'), await who('view')];
  const w = (await ok(own.token, 'POST', '/workspaces', { name: 'S' })).id;
  const cid = (await ok(own.token, 'POST', `/workspaces/${w}/channels`, { name: 'C', approval_required: false })).id;
  const inv = await ok(own.token, 'POST', `/channels/${cid}/invites`, { role: 'member' });
  for (const u of [a, b, c]) await ok(u.token, 'POST', `/invites/${inv.token}/accept`);
  const today = new Date().toISOString().slice(0, 10);
  const make = async (u: any, title: string) => { const { id } = await ok(u.token, 'POST', `/channels/${cid}/threads`, { title, amount: 100, currency: 'PKR', expense_date: today });
    await ok(u.token, 'POST', `/threads/${id}/transition`, { to: 'submitted' }); return id; };
  const ta = await make(a, 'AnaItem'), tb = await make(b, 'BoItem'), tc = await make(c, 'CyItem');
  const feed = async (u: any) => (await ok(u.token, 'GET', `/channels/${cid}/threads`)).map((t: any) => t.title).sort();
  assert.equal((await feed(a)).length, 3);                             // default: everyone

  await denied(a.token, 'PATCH', `/channels/${cid}/members/${a.user.id}/scope`, { scope: 'all' });
  await ok(own.token, 'PATCH', `/channels/${cid}/members/${a.user.id}/scope`, { scope: 'own' });
  assert.deepEqual(await feed(a), ['AnaItem']);
  await denied(a.token, 'GET', `/threads/${tb}`);
  await denied(a.token, 'GET', `/threads/${tb}/messages`);
  await denied(a.token, 'POST', `/threads/${tb}/messages`, { body: 'hi' });
  await denied(a.token, 'GET', `/threads/${tb}/duplicates`);
  await denied(a.token, 'POST', `/threads/${tb}/transition`, { to: 'closed' });
  await ok(a.token, 'GET', `/threads/${ta}`);
  assert.deepEqual((await ok(a.token, 'GET', `/search?q=Item&channel=${cid}`)).map((t: any) => t.title), ['AnaItem']);
  assert.equal((await ok(a.token, 'GET', `/ledger?channel=${cid}`)).length, 1);
  assert.equal(Number((await ok(a.token, 'GET', `/dashboard?channel=${cid}`)).spent), 100);
  const wsRow = (await ok(a.token, 'GET', '/workspaces')).find((x: any) => x.id === w).channels[0];
  assert.equal(wsRow.last.title, 'AnaItem');
  const csv = await (await fetch((await ok(a.token, 'POST', '/export-link', { kind: 'csv', channel: cid })).url)).text();
  assert.ok(csv.includes('AnaItem') && !csv.includes('BoItem'));

  await ok(own.token, 'PATCH', `/channels/${cid}/members/${a.user.id}/scope`, { scope: 'selected', users: [b.user.id] });
  assert.deepEqual(await feed(a), ['AnaItem', 'BoItem']);
  await ok(a.token, 'GET', `/threads/${tb}`);
  await denied(a.token, 'GET', `/threads/${tc}`);
  await denied(own.token, 'PATCH', `/channels/${cid}/members/${a.user.id}/scope`, { scope: 'selected', users: ['nobody'] });
  assert.equal((await feed(own)).length, 3);                           // the owner always sees all
  // an advance given to someone is visible to them, even with scope "own"
  await ok(own.token, 'PATCH', `/channels/${cid}/members/${b.user.id}/scope`, { scope: 'own' });
  await ok(own.token, 'POST', `/channels/${cid}/threads`, { kind: 'advance', title: 'ForBo', amount: 5, currency: 'PKR', assigned_to: b.user.id });
  assert.deepEqual(await feed(b), ['BoItem', 'ForBo']);
  // @mentioned in someone else's thread: with scope "own" they still see that one thread
  await ok(own.token, 'POST', `/threads/${tc}/messages`, { body: `@${b.user.email.split('@')[0]} please check this` });
  assert.deepEqual(await feed(b), ['BoItem', 'CyItem', 'ForBo']);
  await ok(b.token, 'GET', `/threads/${tc}`);
  await denied(a.token, 'GET', `/threads/${tc}`);                     // a was not mentioned
});

test('voice upload accepted; stale offline edit rejected', async () => {
  const { id } = await ok(tok.mem, 'POST', `/channels/${ch}/threads`, { source_type: 'voice' });
  const up = await fetch(`${base}/threads/${id}/attachments?name=note.m4a`, { method: 'POST',
    headers: { Authorization: `Bearer ${tok.mem}`, 'Content-Type': 'audio/mp4' }, body: 'fake-audio' });
  assert.equal(up.status, 200);
  const t = await ok(tok.mem, 'GET', `/threads/${id}`);
  assert.equal(t.source_type, 'voice');
  const r = await call(tok.mem, 'POST', `/threads/${id}/extract`);
  if (!process.env.ANTHROPIC_API_KEY) assert.equal(r.status, 503);
  await ok(tok.mem, 'PATCH', `/threads/${id}`, { amount: 5, if_updated_at: t.updated_at });
  await new Promise(res => setTimeout(res, 1100));
  await ok(tok.mem, 'PATCH', `/threads/${id}`, { amount: 6 });
  assert.equal((await call(tok.mem, 'PATCH', `/threads/${id}`, { amount: 7, if_updated_at: t.updated_at })).status, 409);
});

test('security audit regressions: delegation revoke, scoped duplicate notice, foreign category', async () => {
  const me = async (n: string) => (await ok(tok[n], 'GET', '/me')).id;
  const w = (await ok(tok.head, 'POST', '/workspaces', { name: 'Audit' })).id;
  const c = (await ok(tok.head, 'POST', `/workspaces/${w}/channels`, { name: 'A' })).id;
  await ok(tok.head, 'POST', `/channels/${c}/members`, { email: 'acct@x.com', role: 'approver' });
  await ok(tok.head, 'POST', `/channels/${c}/members`, { email: 'mem@x.com', role: 'member' });
  const [acct, mem] = [await me('acct'), await me('mem')];
  await ok(tok.head, 'PATCH', `/channels/${c}/members/${mem}/scope`, { scope: 'own' });

  // a delegation ends when the person who gave it stops being an approver
  await ok(tok.acct, 'POST', `/channels/${c}/delegation`, { to_user: mem, until: '2099-01-01' });
  assert.equal((await ok(tok.mem, 'GET', `/channels/${c}`)).my_role, 'approver');
  await ok(tok.head, 'PATCH', `/channels/${c}/members/${acct}`, { role: 'viewer' });
  assert.equal((await ok(tok.mem, 'GET', `/channels/${c}`)).my_role, 'member');
  const hidden = (await ok(tok.head, 'POST', `/channels/${c}/threads`, { title: 'SECRET-plan', amount: 7 })).id;
  await denied(tok.mem, 'GET', `/threads/${hidden}`);

  // the duplicate-file notice never names a thread the uploader can't see
  const up = (t: string, id: string) => fetch(`${base}/threads/${id}/attachments?name=r.png`, { method: 'POST', headers: { Authorization: `Bearer ${t}`, 'Content-Type': 'image/png' }, body: 'same-bytes-for-audit' });
  assert.equal((await up(tok.head, hidden)).status, 200);
  const mine = (await ok(tok.mem, 'POST', `/channels/${c}/threads`, { title: 'mine', amount: 1 })).id;
  assert.equal((await up(tok.mem, mine)).status, 200);
  const notes = (await ok(tok.mem, 'GET', `/threads/${mine}/messages`)).map((m: any) => m.body).join('\n');
  assert.doesNotMatch(notes, /SECRET-plan/);

  // another workspace's category can't be used on an expense or a budget
  const foreign = (await ok(tok.head, 'GET', `/workspaces/${ws}/categories`))[0].id;
  await denied(tok.head, 'POST', `/channels/${c}/threads`, { title: 'x', amount: 1, category_id: foreign });
  await denied(tok.head, 'POST', `/workspaces/${w}/budgets`, { scope: 'category', target: foreign, amount: 1 });
});

test('a line item can be split into parts that add up to it', async () => {
  const { id } = await ok(tok.mem, 'POST', `/channels/${ch}/threads`, { title: 'Monitor', line_items: [{ description: 'Monitor', amount: 320 }, { description: 'Cable', amount: 10 }] });
  const [mon] = (await ok(tok.mem, 'GET', `/threads/${id}`)).line_items.map((i: any) => i.id);
  await denied(tok.mem, 'POST', `/threads/${id}/items/${mon}/split`, { parts: [{ description: 'Hardware', amount: 200 }, { description: 'Warranty', amount: 100 }] }); // 300 ≠ 320
  await denied(tok.view, 'POST', `/threads/${id}/items/${mon}/split`, { parts: [{ description: 'a', amount: 200 }, { description: 'b', amount: 120 }] });
  await ok(tok.mem, 'POST', `/threads/${id}/items/${mon}/split`, { parts: [{ description: 'Hardware', amount: 200 }, { description: 'Warranty', amount: 120 }] });
  const t = await ok(tok.mem, 'GET', `/threads/${id}`);
  assert.deepEqual(t.line_items.map((i: any) => [i.description, i.amount]), [['Hardware', 200], ['Warranty', 120], ['Cable', 10]]);
  assert.equal(Number(t.amount), 330);
  assert.ok(t.line_items[0].id !== t.line_items[1].id && t.line_items[0].split_from === mon);
});

test('line items are routed to the approver their rule names', async () => {
  const w = (await ok(tok.head, 'POST', '/workspaces', { name: 'Route' })).id;
  const c = (await ok(tok.head, 'POST', `/workspaces/${w}/channels`, { name: 'R' })).id;
  await ok(tok.head, 'POST', `/channels/${c}/members`, { email: 'acct@x.com', role: 'approver' });
  await ok(tok.head, 'POST', `/channels/${c}/members`, { email: 'mem@x.com', role: 'member' });
  const acct = (await ok(tok.acct, 'GET', '/me')).id, mem = (await ok(tok.mem, 'GET', '/me')).id;
  await denied(tok.acct, 'PATCH', `/channels/${c}/routing`, { rules: [{ min_amount: 1, approver_id: acct }] });   // owner only
  await denied(tok.head, 'PATCH', `/channels/${c}/routing`, { rules: [{ min_amount: 1, approver_id: mem }] });    // not an approver
  await ok(tok.head, 'PATCH', `/channels/${c}/routing`, { rules: [{ min_amount: 50000, approver_id: acct }] });
  const { id } = await ok(tok.mem, 'POST', `/channels/${c}/threads`, { title: 'Kit', line_items: [{ description: 'Laptop', amount: 60000 }, { description: 'Mouse', amount: 50 }] });
  await ok(tok.mem, 'POST', `/threads/${id}/transition`, { to: 'submitted' });
  const [laptop, mouse] = (await ok(tok.mem, 'GET', `/threads/${id}`)).line_items;
  assert.deepEqual([laptop.approver_id, mouse.approver_id ?? null], [acct, null]);
  await ok(tok.acct, 'POST', `/threads/${id}/items/${laptop.id}/decision`, { status: 'approved' });  // the routed approver
  await ok(tok.head, 'POST', `/threads/${id}/items/${mouse.id}/decision`, { status: 'approved' });   // unrouted: any approver
});

test('line-item report lists every visible item with its chat count', async () => {
  const { id } = await ok(tok.mem, 'POST', `/channels/${ch}/threads`, { title: 'Report me', line_items: [{ description: 'ItemA-rep', amount: 11 }, { description: 'ItemB-rep', amount: 22 }] });
  const [a] = (await ok(tok.mem, 'GET', `/threads/${id}`)).line_items;
  await ok(tok.mem, 'POST', `/threads/${id}/messages`, { body: 'about A', item_id: a.id });
  const r = (await ok(tok.head, 'GET', `/line-items?channel=${ch}`)).filter((x: any) => x.thread_id === id);
  assert.deepEqual(r.map((x: any) => [x.description, x.amount, x.messages]), [['ItemA-rep', 11, 1], ['ItemB-rep', 22, 0]]);
  assert.equal((await ok(tok.outsider, 'GET', `/line-items?channel=${ch}`)).length, 0);
});

test('unanswered item questions remind after 24 h and escalate to owners after 48 h', async () => {
  const { itemReminders } = await import('./core.ts');
  const { id } = await ok(tok.mem, 'POST', `/channels/${ch}/threads`, { title: 'Ask me', line_items: [{ description: 'Hotel-q', amount: 90 }] });
  const [it] = (await ok(tok.mem, 'GET', `/threads/${id}`)).line_items;
  await ok(tok.acct, 'POST', `/threads/${id}/messages`, { body: 'Which client was this for?', item_id: it.id });
  const mine = async (t: string) => (await ok(t, 'GET', '/notifications')).items.filter((n: any) => n.thread_id === id && /question about "Hotel-q"/.test(n.body)).length;
  await itemReminders(pool as any, Date.now() + 2 * 3600e3);
  assert.equal(await mine(tok.mem), 0);                     // not yet
  await itemReminders(pool as any, Date.now() + 25 * 3600e3);
  await itemReminders(pool as any, Date.now() + 26 * 3600e3);
  assert.equal(await mine(tok.mem), 1);                     // author reminded once
  assert.equal(await mine(tok.head), 0);
  await itemReminders(pool as any, Date.now() + 49 * 3600e3);
  assert.equal(await mine(tok.head), 1);                    // owner told at 48 h
});

test('Gemini reads PDFs and transcribes voice notes with one key', async () => {
  const seen: any[] = [];
  let busy = 1; // the first call is told "overloaded": the server must wait and retry
  const fake = createServer((rq, rs) => {
    let b = ''; rq.on('data', d => { b += d; }); rq.on('end', () => {
      if (busy-- > 0) { rs.statusCode = 503; return rs.end('{}'); }
      const body = JSON.parse(b); const parts = body.contents[0].parts;
      seen.push({ url: rq.url, key: rq.headers['x-goog-api-key'], mimes: parts.filter((p: any) => p.inline_data).map((p: any) => p.inline_data.mime_type) });
      const audio = parts.some((p: any) => p.inline_data?.mime_type?.startsWith('audio/'));
      const text = audio ? '{"text":"taxi 600","language":"en"}' : '{"fields":{"title":{"value":"Invoice","confidence":0.9},"amount":{"value":412,"confidence":0.95}},"line_items":[{"description":"Stand","amount":45}]}';
      rs.setHeader('Content-Type', 'application/json'); rs.end(JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }));
    });
  }).listen(0);
  process.env.GEMINI_BASE_URL = `http://127.0.0.1:${(fake.address() as AddressInfo).port}/v1beta`;
  process.env.GEMINI_RETRY_MS = '5';
  process.env.AI_ALLOWED_HOSTS = '127.0.0.1';
  try {
    const w = (await ok(tok.head, 'POST', '/workspaces', { name: 'Gem' })).id;
    const c = (await ok(tok.head, 'POST', `/workspaces/${w}/channels`, { name: 'G' })).id;
    await denied(tok.head, 'PUT', `/workspaces/${w}/ai`, { extract: { provider: 'gemini' }, transcribe: { provider: 'none' } }); // needs a key
    await ok(tok.head, 'PUT', `/workspaces/${w}/ai`, { extract: { provider: 'gemini', key: 'g-key', model: 'gemini-2.5-flash' }, transcribe: { provider: 'gemini', key: 'g-key' } });
    const { id } = await ok(tok.head, 'POST', `/channels/${c}/threads`, { source_type: 'photo' });
    const up = (mime: string, name: string) => fetch(`${base}/threads/${id}/attachments?name=${name}`, { method: 'POST', headers: { Authorization: `Bearer ${tok.head}`, 'Content-Type': mime }, body: '%PDF-1.4 fake' });
    assert.equal((await up('application/pdf', 'inv.pdf')).status, 200);
    const r = await ok(tok.head, 'POST', `/threads/${id}/extract`);
    assert.equal(r.fields.amount.value, 412);
    assert.equal(r.line_items[0].description, 'Stand');
    assert.equal((await up('audio/webm', 'note.webm')).status, 200);
    for (let i = 0; i < 50 && !(await ok(tok.head, 'GET', `/threads/${id}/messages`)).some((m: any) => /Transcript.*taxi 600/.test(m.body)); i++) await new Promise(res => setTimeout(res, 50));
    assert.ok((await ok(tok.head, 'GET', `/threads/${id}/messages`)).some((m: any) => /Transcript.*taxi 600/.test(m.body)));
    assert.ok(seen.some(x => x.mimes.includes('application/pdf')) && seen.some(x => x.mimes.includes('audio/webm')));
    assert.ok(seen.every(x => x.key === 'g-key' && /gemini-2\.5-flash:generateContent/.test(x.url)));
    // Try again: every voice note is transcribed now, so there is nothing to retry
    assert.equal((await call(tok.head, 'POST', `/threads/${id}/transcribe-again`)).status, 404);
    // switch to Built-in OCR keeping the key: a receipt the OCR can't read (handwriting, here an unreadable file) goes to Gemini
    await ok(tok.head, 'PUT', `/workspaces/${w}/ai`, { extract: { provider: 'ocria' }, transcribe: { provider: 'none' } });
    const n = seen.length;
    assert.equal((await ok(tok.head, 'POST', `/threads/${id}/extract`)).fields.amount.value, 412);
    assert.equal(seen.length, n + 1);
    // a key typed while choosing Built-in OCR has no known owner: it never goes anywhere
    await ok(tok.head, 'PUT', `/workspaces/${w}/ai`, { extract: { provider: 'ocria', key: 'other' }, transcribe: { provider: 'none' } });
    await ok(tok.head, 'POST', `/threads/${id}/extract`).catch(() => {});
    assert.equal(seen.length, n + 1);
  } finally { delete process.env.GEMINI_BASE_URL; delete process.env.GEMINI_RETRY_MS; delete process.env.AI_ALLOWED_HOSTS; fake.close(); }
});

test('appearance is saved with the profile', async () => {
  assert.equal((await ok(tok.view, 'GET', '/me')).theme_mode, 'system');
  await ok(tok.view, 'PATCH', '/me/appearance', { theme_mode: 'dark', accent: 'violet' });
  const me = await ok(tok.view, 'GET', '/me');
  assert.deepEqual([me.theme_mode, me.accent], ['dark', 'violet']);
  await denied(tok.view, 'PATCH', '/me/appearance', { theme_mode: 'neon' });
  await ok(tok.view, 'PATCH', '/me/appearance', { accent: 'h210' });              // a hue picked on the colour bar
  assert.equal((await ok(tok.view, 'GET', '/me')).accent, 'h210');
  await denied(tok.view, 'PATCH', '/me/appearance', { accent: '#ff0000' });
});

test('channel counts cover every visible expense and what waits on me', async () => {
  const w = (await ok(tok.head, 'POST', '/workspaces', { name: 'Counts' })).id;
  const c = (await ok(tok.head, 'POST', `/workspaces/${w}/channels`, { name: 'K' })).id;
  await ok(tok.head, 'POST', `/channels/${c}/members`, { email: 'mem@x.com', role: 'member' });
  for (let i = 0; i < 35; i++) await ok(tok.mem, 'POST', `/channels/${c}/threads`, { title: `d${i}`, amount: 1 }); // more than one page
  const sub = (await ok(tok.mem, 'POST', `/channels/${c}/threads`, { title: 's', amount: 1 })).id;
  await ok(tok.mem, 'POST', `/threads/${sub}/transition`, { to: 'submitted' });
  const mine = await ok(tok.mem, 'GET', `/channels/${c}/counts`), theirs = await ok(tok.head, 'GET', `/channels/${c}/counts`);
  assert.equal(mine.you, 35);           // my drafts to finish
  assert.equal(theirs.to_review, 1);    // the owner reviews the submitted one
  assert.equal(theirs.open, 36);
  await denied(tok.outsider, 'GET', `/channels/${c}/counts`);
});

test('security audit regression: login limit counts every spelling of the path (runs last)', async () => {
  const codes: number[] = [];
  for (const p of [...Array(20).fill('/auth/login'), '/AUTH/LOGIN', '/auth/login/', '/Auth/Login'])
    codes.push((await call(null, 'POST', p, { email: 'mem@x.com', password: 'wrong-password' })).status);
  assert.deepEqual(codes.slice(-3), [429, 429, 429]);
});

test('sign out other devices: this one keeps working, every other token stops', async () => {
  const id = (await ok(tok.outsider, 'GET', '/me')).id;
  const a = tok.outsider, b = signToken(id); // two devices
  const fresh = (await ok(a, 'POST', '/me/sign-out-others')).token;
  await ok(fresh, 'GET', '/me');
  assert.equal((await call(b, 'GET', '/me')).status, 401);
  assert.equal((await call(a, 'GET', '/me')).status, 401);
});

test('monthly report email: on the 1st, once per admin per month, with working links', async () => {
  const { monthlyReports } = await import('./export.ts');
  process.env.PUBLIC_API_URL = base;
  const logs: string[] = [], log = console.log;
  console.log = (...a: unknown[]) => { logs.push(a.join(' ')); };
  try {
    assert.equal(await monthlyReports(pool as any, new Date('2026-12-02T09:00:00Z')), 0); // not the 1st
    const n = await monthlyReports(pool as any, new Date('2026-12-01T09:00:00Z'));
    assert.ok(n > 0);
    assert.equal(await monthlyReports(pool as any, new Date('2026-12-01T15:00:00Z')), 0); // already sent this month
    const mail = logs.find(l => l.includes('[monthly report]'))!;
    assert.match(mail, /Nov 2026/);
    const pdf = mail.match(/PDF report: (\S+)/)![1];
    const res = await fetch(pdf);
    assert.equal(res.headers.get('content-type'), 'application/pdf');
  } finally { console.log = log; delete process.env.PUBLIC_API_URL; }
});

test('payout: one person paid for everything approved, under one reference, with a slip', async () => {
  const c = (await ok(tok.head, 'POST', `/workspaces/${ws}/channels`, { name: 'Payouts' })).id;
  await ok(tok.head, 'POST', `/channels/${c}/members`, { email: 'mem@x.com', role: 'member' });
  const day = new Date().toISOString().slice(0, 10);
  for (const amount of [100, 250]) {
    const { id } = await ok(tok.mem, 'POST', `/channels/${c}/threads`, { title: `P${amount}`, amount, currency: 'PKR', expense_date: day });
    await ok(tok.mem, 'POST', `/threads/${id}/transition`, { to: 'submitted' });
    await ok(tok.head, 'POST', `/threads/${id}/transition`, { to: 'approved' });
  }
  await denied(tok.mem, 'GET', `/channels/${c}/payouts`);
  const due = await ok(tok.head, 'GET', `/channels/${c}/payouts`);
  assert.deepEqual(due.map((d: any) => [Number(d.n), Number(d.due)]), [[2, 350]]);
  const r = await ok(tok.head, 'POST', `/channels/${c}/payouts`, { user_id: due[0].user_id, method: 'bank_transfer', reference: 'TXN-77' });
  assert.deepEqual([r.reference, r.count, r.total], ['TXN-77', 2, 350]);
  assert.equal((await ok(tok.head, 'GET', `/channels/${c}/payouts`)).length, 0);
  const csv = await (await fetch((await ok(tok.head, 'POST', '/export-link', { kind: 'csv', channel: c, payout: 'TXN-77' })).url)).text();
  assert.ok(csv.includes('P100') && csv.includes('P250'));
});

test('foreign-currency expense: approval fetches today\'s rate when none was typed in, and records it', async () => {
  const fx = createServer((rq, rs) => { rs.setHeader('Content-Type', 'application/json'); rs.end(JSON.stringify({ rates: rq.url!.includes('USD') ? { PKR: 278.5 } : {} })); }).listen(0);
  process.env.FX_URL = `http://127.0.0.1:${(fx.address() as AddressInfo).port}/latest/{from}`;
  try {
    const { id } = await ok(tok.mem, 'POST', `/channels/${ch}/threads`, { title: 'Hotel', amount: 100, currency: 'USD', expense_date: new Date().toISOString().slice(0, 10) });
    await ok(tok.mem, 'POST', `/threads/${id}/transition`, { to: 'submitted' });
    await ok(tok.head, 'POST', `/threads/${id}/transition`, { to: 'approved' });
    assert.equal(Number((await ok(tok.head, 'GET', `/threads/${id}`)).fx_rate), 278.5);
    assert.ok((await ok(tok.head, 'GET', `/threads/${id}/messages`)).some((m: any) => /1 USD = 278\.5 PKR/.test(m.body)));
    // a currency the service doesn't know: still asks for a rate by hand
    const b = await ok(tok.mem, 'POST', `/channels/${ch}/threads`, { title: 'Taxi', amount: 5, currency: 'XYZ', expense_date: new Date().toISOString().slice(0, 10) });
    await ok(tok.mem, 'POST', `/threads/${b.id}/transition`, { to: 'submitted' });
    assert.equal((await call(tok.head, 'POST', `/threads/${b.id}/transition`, { to: 'approved' })).status, 400);
  } finally { process.env.FX_URL = 'off'; fx.close(); }
});

test('channel feed: server-side filters and the possible-duplicate flag', async () => {
  const c = (await ok(tok.head, 'POST', `/workspaces/${ws}/channels`, { name: 'Feedfilter' })).id;
  await ok(tok.head, 'POST', `/channels/${c}/members`, { email: 'mem@x.com', role: 'member' });
  const day = '2026-11-20';
  const a = await ok(tok.mem, 'POST', `/channels/${c}/threads`, { title: 'Fuel', vendor: 'PSO', amount: 900, currency: 'PKR', expense_date: day });
  const b = await ok(tok.mem, 'POST', `/channels/${c}/threads`, { title: 'Fuel again', vendor: 'pso', amount: 900, currency: 'PKR', expense_date: day });
  const d1 = await ok(tok.mem, 'POST', `/channels/${c}/threads`, { title: 'Dinner', vendor: "Chucky's Chicken (DHA)", amount: 3330, currency: 'PKR', expense_date: day });
  const d2 = await ok(tok.mem, 'POST', `/channels/${c}/threads`, { title: 'Dinner 2', vendor: "Chucky's Chicken (foodpanda)", amount: 3330, currency: 'PKR', expense_date: day });
  await ok(tok.mem, 'POST', `/channels/${c}/threads`, { title: 'Draft only', currency: 'PKR' });
  await ok(tok.mem, 'POST', `/threads/${a.id}/transition`, { to: 'submitted' });
  const feed = await ok(tok.head, 'GET', `/channels/${c}/threads`);
  assert.ok(feed.find((t: any) => t.id === a.id).possible_duplicate && feed.find((t: any) => t.id === b.id).possible_duplicate);
  assert.ok(feed.find((t: any) => t.id === d1.id).possible_duplicate && feed.find((t: any) => t.id === d2.id).possible_duplicate); // same start of vendor name
  // "Needs you": the approver sees others' submitted work; the member sees their own drafts
  assert.deepEqual((await ok(tok.head, 'GET', `/channels/${c}/threads?filter=you`)).map((t: any) => t.title), ['Fuel']);
  assert.deepEqual((await ok(tok.mem, 'GET', `/channels/${c}/threads?filter=you`)).map((t: any) => t.title).sort(), ['Dinner', 'Dinner 2', 'Draft only', 'Fuel again']);
  assert.deepEqual((await ok(tok.head, 'GET', `/channels/${c}/threads?status=submitted`)).map((t: any) => t.title), ['Fuel']);
  assert.deepEqual((await ok(tok.head, 'GET', `/channels/${c}/threads?filter=approve`)).map((t: any) => t.title), ['Fuel']);
  assert.deepEqual((await ok(tok.mem, 'GET', `/channels/${c}/threads?filter=mine`)).map((t: any) => t.title).sort(), ['Dinner', 'Dinner 2', 'Draft only', 'Fuel again']);
  const n = await ok(tok.head, 'GET', `/channels/${c}/counts`);
  assert.deepEqual([n.approve, n.mine, n.waiting_amount, n.to_pay_amount], [1, 0, 900, 0]);
});
