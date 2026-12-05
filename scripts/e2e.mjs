#!/usr/bin/env node
// End-to-end smoke test: drives the real web app in headless Chrome through the main path, checks the result through
// the API, then deletes what it made. Needs the web app (:8081) and the API (:4000) running.
//   node scripts/e2e.mjs [--web http://localhost:8081] [--api http://localhost:4000] [--email head@demo.com] [--password password123]
import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const WEB = arg('web', 'http://localhost:8081'), API = arg('api', 'http://localhost:4000');
const pw = join(homedir(), '.cache/ms-playwright');
const BROWSER = arg('browser', (existsSync(pw) ? readdirSync(pw) : []).flatMap(d => [`${pw}/${d}/chrome-headless-shell-linux64/chrome-headless-shell`, `${pw}/${d}/chrome-linux64/chrome`]).find(existsSync)
  ?? ['/usr/bin/chromium', '/usr/bin/google-chrome'].find(existsSync));
if (!BROWSER) { console.error('No Chromium found: pass --browser'); process.exit(1); }
const sleep = ms => new Promise(r => setTimeout(r, ms));
let failed = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failed++; };

const login = await (await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ email: arg('email', 'head@demo.com'), password: arg('password', 'password123') }) })).json();
if (!login.token) { console.error('Login failed:', login.error); process.exit(1); }
const api = (path, o = {}) => fetch(`${API}${path}`, { ...o, headers: { Authorization: `Bearer ${login.token}`, 'Content-Type': 'application/json' } }).then(r => r.json());
const channel = (await api('/workspaces'))[0]?.channels?.[0];
if (!channel) { console.error('The account has no channel to test in'); process.exit(1); }

const port = 9800 + Math.floor(Math.random() * 100);
const proc = spawn(BROWSER, ['--headless', '--no-sandbox', `--remote-debugging-port=${port}`, `--user-data-dir=${join(tmpdir(), `e2e-${port}`)}`, 'about:blank'], { stdio: 'ignore' });
let target;
for (let i = 0; i < 50 && !target; i++) { await sleep(200); target = await fetch(`http://127.0.0.1:${port}/json/list`).then(r => r.json()).then(l => l.find(t => t.type === 'page')).catch(() => null); }
const sock = new WebSocket(target.webSocketDebuggerUrl);
await new Promise(r => sock.addEventListener('open', r, { once: true }));
let seq = 0; const waiting = new Map();
sock.addEventListener('message', e => { const m = JSON.parse(e.data); if (m.id && waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); } });
const cdp = (method, params = {}) => new Promise((res, rej) => { const id = ++seq; waiting.set(id, m => (m.error ? rej(new Error(m.error.message)) : res(m.result))); sock.send(JSON.stringify({ id, method, params })); });
const js = async expr => (await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })).result.value;
const waitFor = async (expr, ms = 20000) => { for (let t = 0; t < ms; t += 250) { if (await js(expr)) return true; await sleep(250); } return false; };
const byLabel = l => `document.querySelector('[aria-label=${JSON.stringify(l)}]')`;
const type = async (label, text) => { await js(`${byLabel(label)}.focus()`); await cdp('Input.insertText', { text }); };
const click = label => js(`${byLabel(label)}?.click()`);

const made = [];
try {
  await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await cdp('Page.navigate', { url: WEB });
  await sleep(2000);
  await js(`localStorage.setItem('expensechat.token', ${JSON.stringify(login.token)}); localStorage.setItem('expensechat.apiUrl', ${JSON.stringify(API)}); true`);

  // 1. home loads with its search
  await cdp('Page.navigate', { url: WEB });
  check(await waitFor(`!!${byLabel('Search expenses')}`, 60000), 'home shows the search field');

  // 2. quick entry in the chat box: what, amount, when and how it was paid in one line
  await cdp('Page.navigate', { url: `${WEB}/channel/${channel.id}` });
  check(await waitFor(`!!${byLabel('Type an expense, like lunch 400')}`), 'channel shows the chat box');
  const word = `e2etaxi${Date.now() % 100000}`;
  await type('Type an expense, like lunch 400', `${word} 607 cash yesterday`);
  await sleep(300);
  await click('Send expense');
  let found = null;
  for (let i = 0; i < 40 && !found; i++) { await sleep(500); found = (await api(`/search?q=${word}`))[0] ?? null; }
  if (found) made.push(found.id);
  const yesterday = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
  check(!!found, 'quick entry created the expense');
  if (found) {
    // quick entry holds 3 s for Undo, creates the expense, then submits it: wait for that last step
    let t = await api(`/threads/${found.id}`);
    for (let i = 0; i < 20 && t.status === 'draft'; i++) { await sleep(500); t = await api(`/threads/${found.id}`); }
    check(Number(t.amount) === 607, `amount is 607 (got ${t.amount})`);
    check(t.payment_method === 'cash', `paid with cash (got ${t.payment_method})`);
    check(String(t.expense_date).slice(0, 10) === yesterday, `dated yesterday (got ${t.expense_date})`);
    check(t.status === 'submitted' || t.status === 'approved', `submitted (got ${t.status})`);
  }

  // 3. the home search finds it in place, and opening it shows the expense
  await cdp('Page.navigate', { url: WEB });
  await waitFor(`!!${byLabel('Search expenses')}`);
  await type('Search expenses', word);
  check(await waitFor(`document.body.innerText.toLowerCase().includes(${JSON.stringify(word)})`), 'home search shows the result');
  if (found) {
    await cdp('Page.navigate', { url: `${WEB}/thread/${found.id}` });
    check(await waitFor(`document.body.innerText.includes('607')`), 'the expense opens with its amount');
  }
} finally {
  for (const id of made) await fetch(`${API}/threads/${id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${login.token}` } });
  sock.close(); proc.kill();
}
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
