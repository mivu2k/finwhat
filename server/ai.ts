// Speech-to-text (Whisper-compatible API) + receipt/voice field extraction (Claude, structured output).
// Both are optional: without keys the app still works, threads just stay "Draft / Needs form".
import { readFileSync } from 'node:fs';
import { BlockList, isIP } from 'node:net';
import { lookup } from 'node:dns/promises';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join as pjoin } from 'node:path';
import { extract as cloudExtract, testExtract as cloudTest, setAiIo, type AiConfig, type Extraction } from './aiCore.ts';
import { readReceipt, readSpoken } from '../src/lib/offlineRead.ts';
export * from './aiCore.ts';

/** OCRia-nano-1 through LiteParse: on this server's CPU, no key, no network. Installed with `npx lit models pull ocria-nano`. */
export const ocriaInstalled = () => existsSync(pjoin(process.env.LITEPARSE_MODEL_DIR ?? pjoin(homedir(), '.cache/liteparse/models'), 'ocria-nano'));
let parser: Promise<{ parse: (p: string) => Promise<{ text: string }> }> | null = null;
async function ocrText(path: string) {
  parser ??= import('@llamaindex/liteparse').then(m => new m.LiteParse({ ocrBackend: 'ocria-nano', outputFormat: 'text' }) as never);
  return (await (await parser).parse(path)).text;
}
export async function testExtract(cfg: AiConfig['extract']) {
  if (cfg.provider !== 'ocria') return cloudTest(cfg);
  if (!ocriaInstalled()) throw new Error('that model was not found'); // aiReason maps this to a fixed message
}
/** Receipt fields: 'ocria' reads the photos/PDFs here and fills the form by rules; any other provider is a cloud or local AI. */
export async function extract(cfg: AiConfig['extract'], input: Parameters<typeof cloudExtract>[1]): Promise<Extraction> {
  if (cfg.provider !== 'ocria') return cloudExtract(cfg, input);
  let weak: Extraction | null = null;
  for (const f of input.files) {
    const text = await ocrText(f.path).catch(() => '');
    if (!text.trim()) continue;
    const r = readReceipt(text, input);
    if ((r.fields.amount.confidence ?? 0) >= 0.6 && Number(r.fields.amount.value) > 0) return r;
    weak ??= r;
  }
  // printed-text OCR can't read handwriting: when no clear total was found, ask the cloud AI whose key this workspace saved
  const fb = (cfg as { fallback?: string | null }).fallback;
  if (fb && cfg.key && input.files.length) return cloudExtract({ provider: fb, key: cfg.key, model: cfg.model }, input); // default address only, never a typed one
  if (weak) return weak;
  if (input.texts.length) return readSpoken(input.texts.join('\n').replace(/^Submitter wrote: /gm, ''), input);
  throw new Error('the AI did not return usable data');
}

/** Which AI to use. Comes from the workspace's AI settings, else from .env. provider: 'none' | 'anthropic' | 'openai' (any OpenAI-compatible server, local or cloud) | 'builtin' (transcription inside this server). */
const G = process.env.GEMINI_API_KEY;
export const envAiConfig = (): AiConfig => ({
  extract: process.env.ANTHROPIC_API_KEY ? { provider: 'anthropic', model: process.env.EXTRACT_MODEL, key: process.env.ANTHROPIC_API_KEY }
    : G ? { provider: 'gemini', model: process.env.GEMINI_MODEL, key: G } : ocriaInstalled() ? { provider: 'ocria' } : { provider: 'none' },
  transcribe: process.env.TRANSCRIBE_PROVIDER === 'builtin' ? { provider: 'builtin' }
    : process.env.OPENAI_API_KEY ? { provider: 'openai', url: process.env.TRANSCRIBE_URL, model: process.env.TRANSCRIBE_MODEL, key: process.env.OPENAI_API_KEY }
    : G ? { provider: 'gemini', model: process.env.GEMINI_MODEL, key: G } : { provider: 'none' },
});

/**
 * Workspace admins type AI addresses, and anyone can create a workspace, so those addresses must not reach the server's
 * own network: loopback, private, link-local and other internal ranges are refused unless the operator lists the host
 * in AI_ALLOWED_HOSTS (e.g. "localhost:11434,192.168.0.10" for a local Ollama). Checked when saved and before every call.
 */
const INTERNAL = new BlockList();
for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4]] as const) INTERNAL.addSubnet(net, bits, 'ipv4');
for (const [net, bits] of [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['64:ff9b::', 96]] as const) INTERNAL.addSubnet(net, bits, 'ipv6');
const internalIp = (ip: string) => {
  const v4 = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i)?.[1]; // IPv4-mapped IPv6
  return v4 ? INTERNAL.check(v4, 'ipv4') : INTERNAL.check(ip, isIP(ip) === 6 ? 'ipv6' : 'ipv4');
};
export async function assertAiAddress(raw: string) {
  let u: URL;
  try { u = new URL(raw); } catch { throw new Error('that is not a valid address'); }
  if (!['http:', 'https:'].includes(u.protocol)) throw new Error('the address must start with http:// or https://');
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const allowed = (process.env.AI_ALLOWED_HOSTS ?? '').split(',').map(h => h.trim().toLowerCase()).filter(Boolean);
  if (allowed.includes(host) || allowed.includes(`${host}:${u.port || (u.protocol === 'https:' ? '443' : '80')}`)) return;
  // ponytail: checks the addresses DNS gives now; pin the resolved IP in the HTTP agent if DNS-rebinding matters
  const ips = isIP(host) ? [host] : (await lookup(host, { all: true }).catch(() => { throw new Error('that address could not be found'); })).map(a => a.address);
  if (ips.some(internalIp)) throw new Error('that address is on an internal network; the server operator can allow it with AI_ALLOWED_HOSTS');
}
/** fetch that refuses redirects, so a checked address can't bounce the request somewhere else. */
const safeFetch = async (url: string | URL | Request, init?: RequestInit) => {
  await assertAiAddress(String(url instanceof Request ? url.url : url));
  const res = await fetch(url, { ...init, redirect: 'manual' });
  if (res.status >= 300 && res.status < 400) throw new Error('the AI server answered with a redirect, which is not followed');
  return res;
};
setAiIo({ fetch: safeFetch, base64: async p => readFileSync(p).toString('base64'), formFile: async (p, mime) => new Blob([readFileSync(p)], { type: mime }),
  builtin: async p => (await import('./whisper.ts')).transcribeLocal(p) });
