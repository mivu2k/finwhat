#!/usr/bin/env node
// Visual check: signs in, opens every main screen in a headless browser and saves screenshots
// in light and dark mode at phone and laptop width. Needs the web app and the API running.
//
//   node scripts/screenshots.mjs [--web http://localhost:8081] [--api http://localhost:4000]
//        [--email head@demo.com] [--password password123] [--out screenshots] [--browser /path/to/chrome]
//
// Uses only Node (24+: global WebSocket) and a Chromium binary; Playwright's cached headless shell is found automatically.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const WEB = arg('web', 'http://localhost:8081'), API = arg('api', 'http://localhost:4000');
const OUT = arg('out', 'screenshots');
const findBrowser = () => {
  const pw = join(homedir(), '.cache/ms-playwright');
  for (const d of existsSync(pw) ? readdirSync(pw) : []) for (const p of [`${d}/chrome-headless-shell-linux64/chrome-headless-shell`, `${d}/chrome-linux64/chrome`])
    if (existsSync(join(pw, p))) return join(pw, p);
  return ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find(existsSync);
};
const BROWSER = arg('browser', findBrowser());
if (!BROWSER) { console.error('No Chromium found: pass --browser'); process.exit(1); }

// 1. sign in through the API and pick real ids for the detail screens
const login = await (await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ email: arg('email', 'head@demo.com'), password: arg('password', 'password123') }) })).json();
if (!login.token) { console.error('Login failed:', login.error); process.exit(1); }
const get = path => fetch(`${API}${path}`, { headers: { Authorization: `Bearer ${login.token}` } }).then(r => r.json());
const ws = (await get('/workspaces'))[0];
const ch = ws?.channels?.[0];
const thread = ch ? (await get(`/channels/${ch.id}/threads?limit=5`))[0] : null;
const screens = [['home', '/'], ['dashboard', '/dashboard'], ['alerts', '/alerts'], ['search', '/search'], ['profile', '/profile'],
  ...(ch ? [['channel', `/channel/${ch.id}`], ['new-expense', `/channel/${ch.id}/new`], ['new-sheet', `/channel/${ch.id}/new?view=sheet`],
    ['channel-settings', `/channel/${ch.id}/settings`], ['reports', `/channel/${ch.id}/reports`]] : []),
  ...(thread ? [['thread', `/thread/${thread.id}`]] : []), ...(ws ? [['ai-settings', `/workspace/${ws.id}/ai`]] : [])];

// 2. a headless browser driven over the DevTools protocol
const port = 9300 + Math.floor(Math.random() * 500);
const proc = spawn(BROWSER, ['--headless', '--no-sandbox', '--disable-gpu', `--remote-debugging-port=${port}`, `--user-data-dir=${join(tmpdir(), `shots-${port}`)}`, 'about:blank'], { stdio: 'ignore' });
let target;
for (let i = 0; i < 50 && !target; i++) {
  await new Promise(r => setTimeout(r, 200));
  target = await fetch(`http://127.0.0.1:${port}/json/list`).then(r => r.json()).then(l => l.find(t => t.type === 'page')).catch(() => null);
}
if (!target) { console.error('Browser did not start'); proc.kill(); process.exit(1); }
const sock = new WebSocket(target.webSocketDebuggerUrl);
await new Promise(r => sock.addEventListener('open', r, { once: true }));
let seq = 0; const waiting = new Map();
sock.addEventListener('message', e => { const m = JSON.parse(e.data); if (m.id && waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); } });
const cdp = (method, params = {}) => new Promise((res, rej) => { const id = ++seq; waiting.set(id, m => (m.error ? rej(new Error(m.error.message)) : res(m.result))); sock.send(JSON.stringify({ id, method, params })); });
const sleep = ms => new Promise(r => setTimeout(r, ms));

await cdp('Page.enable');
await cdp('Page.navigate', { url: WEB });
await sleep(2500);
// the app keeps its token where AsyncStorage keeps it on the web: localStorage
await cdp('Runtime.evaluate', { expression: `localStorage.setItem('expensechat.token', ${JSON.stringify(login.token)}); localStorage.setItem('expensechat.apiUrl', ${JSON.stringify(API)});` });

mkdirSync(OUT, { recursive: true });
const sizes = { phone: [390, 844, 3, true], laptop: [1366, 900, 1, false] };
const errors = [];
for (const theme of ['light', 'dark']) {
  await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
  // the app follows the device unless the profile says otherwise
  await cdp('Runtime.evaluate', { expression: `localStorage.setItem('expensechat.theme', JSON.stringify({ mode: 'system', accent: JSON.parse(localStorage.getItem('expensechat.theme') || '{}').accent || 'teal' }))` });
  for (const [size, [width, height, scale, mobile]] of Object.entries(sizes)) {
    await cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile });
    for (const [name, path] of screens) {
      await cdp('Page.navigate', { url: WEB + path });
      await sleep(2500);
      const { result } = await cdp('Runtime.evaluate', { expression: `document.body.innerText.slice(0, 200)` });
      if (/Unmatched Route|Something went wrong|Error:/i.test(result.value ?? '')) errors.push(`${name} ${theme} ${size}: ${result.value.split('\n')[0]}`);
      const shot = await cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      writeFileSync(join(OUT, `${name}-${theme}-${size}.png`), Buffer.from(shot.data, 'base64'));
      process.stdout.write('.');
    }
  }
}
console.log(`\n${screens.length * 4} screenshots in ${OUT}/`);
if (errors.length) console.log('Screens showing an error:\n' + errors.join('\n'));
sock.close(); proc.kill();
