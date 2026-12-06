// Offline mode: the whole API runs on the phone. Same route handlers as the server (server/core.ts), over expo-sqlite,
// with the server's MySQL-dialect SQL translated by the same code the server's SQLite backend uses (server/sqlDialect.ts).
// Single user ("you", owner of everything); no login, no exports. AI calls go straight from the phone to the provider set in AI settings.
import * as SQLite from 'expo-sqlite';
import { Directory, File, Paths } from 'expo-file-system';
import { HttpError, coreRoutes, createChannel, createWorkspace, one, recordAttachment, setIdGenerator, threadRoleOf, type Route } from '../../server/core.ts';
import { expand, parseRow, translate, translateSchema, type Param } from '../../server/sqlDialect.ts';
import { MIGRATIONS, SCHEMA } from '../../server/schema.ts';
import { canComment } from './workflow.ts';
import { REPORTS, rows, systemMessage } from '../../server/core.ts';
import { extract, setAiIo, testExtract, transcribe, type AiConfig, type Extraction } from '../../server/aiCore.ts';
import { readReceipt, readSpoken } from './offlineRead.ts';

export const LOCAL_UID = 'local-user';
const uuid = () => 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
  const r = (Math.random() * 16) | 0;
  return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
});
setIdGenerator(uuid);
// stored paths are file:// URIs on the phone; no address guard: this phone's owner is the only one typing addresses
setAiIo({ base64: async p => new File(p).base64(), formFile: async (p, type, name) => ({ uri: p, type, name }) });

const files = () => { const d = new Directory(Paths.document, 'attachments'); d.create({ idempotent: true, intermediates: true }); return d; };
const fileFor = (id: string) => new File(files(), id);

/** mysql2-shaped pool over expo-sqlite (what core.ts expects). One connection: a lock keeps transactions from interleaving. */
function makePool(db: SQLite.SQLiteDatabase) {
  let lock: Promise<void> = Promise.resolve();
  let busy = false;
  const run = async (sql: string, params: Param[] = []) => {
    const { text, values: raw } = expand(translate(sql), params);
    const values = raw as SQLite.SQLiteBindValue[]; // expand() never yields bigint here
    if (/^\s*(SELECT|WITH)\b/i.test(text)) return [(await db.getAllAsync<Record<string, unknown>>(text, values)).map(parseRow)] as [any[]];
    const r = await db.runAsync(text, values);
    return [{ affectedRows: r.changes, insertId: r.lastInsertRowId }] as [any];
  };
  const wrap = (e: any) => { if (/duplicate column name/.test(e?.message)) e.errno = 1060; return e; };
  return {
    async query(sql: string, params?: Param[]) {
      while (busy) await lock;
      try { return await run(sql, params); } catch (e) { throw wrap(e); }
    },
    async getConnection() {
      while (busy) await lock;
      let release!: () => void;
      busy = true; lock = new Promise(r => (release = r));
      return {
        query: async (sql: string, params?: Param[]) => { try { return await run(sql, params); } catch (e) { throw wrap(e); } },
        beginTransaction: () => db.execAsync('BEGIN'),
        commit: () => db.execAsync('COMMIT'),
        rollback: async () => { try { await db.execAsync('ROLLBACK'); } catch { /* none open */ } },
        release: () => { busy = false; release(); },
      };
    },
  };
}

let ready: Promise<{ pool: any; routes: Route[]; db: SQLite.SQLiteDatabase }> | null = null;
/** Open (and on first use create) the on-device database: schema, you as the only user, a starter workspace and channel. */
function engine() {
  ready ??= (async () => {
    const db = await SQLite.openDatabaseAsync('expensechat.db');
    await db.execAsync('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    const pool = makePool(db);
    for (const stmt of translateSchema(SCHEMA).split(/;\s*\n(?!\s*BEGIN|\s*END)/).filter(x => x.trim())) await pool.query(stmt);
    for (const m of MIGRATIONS) await pool.query(m.replace(/JSON NULL/, 'TEXT NULL')).catch((e: any) => { if (e.errno !== 1060) throw e; });
    if (!(await one(pool as any, 'SELECT 1 FROM users WHERE id = ?', [LOCAL_UID]))) {
      await pool.query('INSERT INTO users (id, email, password_hash, full_name) VALUES (?,?,?,?)', [LOCAL_UID, 'you@this.phone', '-', 'You']);
      const ws = await createWorkspace(pool as any, LOCAL_UID, 'My expenses');
      await createChannel(pool as any, LOCAL_UID, ws, 'General', false); // no second person to approve: submit = approved
    }
    const routes = coreRoutes(pool as any, { // the on-device reader always works; a cloud AI only improves it
      ai: async () => ({ extract: true, transcribe: true }), fileUrl: (_req, id) => fileFor(id).uri,
      removeFiles: files => { for (const f of files) try { fileFor(f.id).delete(); } catch { /* already gone */ } } });
    return { pool, routes: [...aiRoutes(pool), ...routes], db };
  })();
  return ready;
}

// ponytail: keys sit in the app's private SQLite file (and in backups); move them to expo-secure-store if the phone is shared
type P = ReturnType<typeof makePool>;
async function aiConfig(pool: P, ws: string): Promise<AiConfig> {
  const r = await one(pool as any, 'SELECT * FROM ai_settings WHERE workspace_id = ?', [ws]);
  if (!r) return { extract: { provider: 'none' }, transcribe: { provider: 'none' } };
  return { extract: { provider: r.extract_provider, url: r.extract_url, model: r.extract_model, key: r.extract_key },
    transcribe: { provider: r.transcribe_provider, url: r.transcribe_url, model: r.transcribe_model, key: r.transcribe_key } };
}
const wsOfThread = async (pool: P, id: string) => (await one(pool as any, 'SELECT c.workspace_id AS w, t.channel_id FROM threads t JOIN channels c ON c.id = t.channel_id WHERE t.id = ?', [id]));
const short = (e: unknown) => String((e as Error)?.message ?? e).slice(0, 200);
function aiRoutes(pool: P): Route[] {
  const merge = async (ws: string, b: any): Promise<AiConfig> => {
    const old = await aiConfig(pool, ws);
    const one_ = (x: any, o: AiConfig['extract'], kinds: string[]) => ({ provider: kinds.includes(x?.provider) ? x.provider : 'none', url: String(x?.url ?? '').trim() || null,
      model: String(x?.model ?? '').trim() || null, key: x?.clear_key ? null : String(x?.key ?? '').trim() || o.key || null });
    return { extract: one_(b.extract, old.extract, ['none', 'anthropic', 'openai', 'gemini']), transcribe: one_(b.transcribe, old.transcribe, ['none', 'openai', 'gemini']) };
  };
  return [
    { m: 'GET', p: '/workspaces/:id/ai', h: async ({ params }) => {
      const c = await aiConfig(pool, params.id);
      const pub = (x: AiConfig['extract']) => ({ provider: x.provider, url: x.url ?? '', model: x.model ?? '', has_key: !!x.key });
      return { extract: pub(c.extract), transcribe: pub(c.transcribe), from_env: false, on_phone: true };
    } },
    { m: 'PUT', p: '/workspaces/:id/ai', h: async ({ params, body }) => {
      const c = await merge(params.id, body);
      await pool.query('DELETE FROM ai_settings WHERE workspace_id = ?', [params.id]);
      await pool.query('INSERT INTO ai_settings (workspace_id, extract_provider, extract_url, extract_model, extract_key, transcribe_provider, transcribe_url, transcribe_model, transcribe_key) VALUES (?,?,?,?,?,?,?,?,?)',
        [params.id, c.extract.provider, c.extract.url, c.extract.model, c.extract.key, c.transcribe.provider, c.transcribe.url, c.transcribe.model, c.transcribe.key]);
      return { ok: true };
    } },
    { m: 'POST', p: '/workspaces/:id/ai/test', h: async ({ params, body }) => {
      const c = await merge(params.id, body);
      if (c.extract.provider === 'none') throw new HttpError(400, 'choose an AI first');
      const t0 = Date.now();
      try { await testExtract(c.extract); return { ok: true, ms: Date.now() - t0 }; } catch (e) { return { ok: false, error: short(e) }; }
    } },
    { m: 'POST', p: '/threads/:id/extract', h: async ({ params }) => {
      const t = await one(pool as any, 'SELECT * FROM threads WHERE id = ?', [params.id]);
      if (!t) throw new HttpError(404, 'thread not found');
      const ai = await aiConfig(pool, (await wsOfThread(pool, params.id)).w);
      const texts = (await rows(pool as any, 'SELECT text FROM transcripts WHERE thread_id = ? ORDER BY created_at', [params.id])).map(r => r.text);
      const notes = (await rows(pool as any, `SELECT body FROM thread_messages WHERE thread_id = ? AND type = 'text' ORDER BY created_at LIMIT 10`, [params.id])).map(r => `Submitter wrote: ${r.body}`);
      const files = (await rows(pool as any, `SELECT storage_path, mime FROM attachments WHERE thread_id = ? AND (mime LIKE 'image/%' OR mime = 'application/pdf') ORDER BY created_at DESC LIMIT 5`, [params.id]))
        .map(a => ({ path: a.storage_path, mime: a.mime }));
      if (!texts.length && !files.length && !notes.length) throw new HttpError(400, 'nothing to extract from: add a voice note, photo or comment first');
      const cats = await rows(pool as any, 'SELECT k.id, k.name FROM categories k JOIN channels c ON c.workspace_id = k.workspace_id WHERE c.id = ?', [t.channel_id]);
      const me = await one(pool as any, 'SELECT default_currency FROM users WHERE id = ?', [LOCAL_UID]);
      const input = { texts: [...texts, ...notes], files, categories: cats.map(c => c.name), defaultCurrency: me?.default_currency ?? 'PKR', today: new Date().toISOString().slice(0, 10) };
      // cloud AI when it is set up and reachable, else the phone reads it itself
      let model = ai.extract.model ?? ai.extract.provider, result: Extraction | null = null, cloudErr = '';
      if (ai.extract.provider !== 'none') result = await extract(ai.extract, input).catch(e => { cloudErr = short(e); return null; });
      if (!result) { model = 'on-device'; result = await readOffline(pool, params.id, input); }
      if (!result) throw new HttpError(502, cloudErr ? `AI: ${cloudErr}` : 'Nothing readable: on this phone only photos of printed receipts and voice notes can be read without internet.');
      await pool.query('INSERT INTO extractions (id, thread_id, fields, line_items, model, created_by) VALUES (?,?,?,?,?,?)',
        [uuid(), params.id, JSON.stringify(result.fields), JSON.stringify(result.line_items), model, LOCAL_UID]);
      const catName = String(result.fields.category.value ?? '').toLowerCase();
      return { ...result, category_id: cats.find(c => c.name.toLowerCase() === catName)?.id ?? null };
    } },
  ];
}

/** On-device reading: ML Kit text from photos (Android), then rules; spoken notes go through the same rules.
 * What the camera read is posted in the thread, so a bad fill can be checked against it. */
async function readOffline(pool: P, threadId: string, i: { texts: string[]; files: { path: string; mime: string }[]; categories: string[]; defaultCurrency: string; today: string }) {
  let why = '';
  const ocr = await import('receipt-ocr').then(m => m.readText).catch(e => { why = `text reader missing (${short(e)})`; return null; });
  for (const f of i.files.filter(x => x.mime.startsWith('image/'))) {
    const text = ocr && await ocr(f.path).catch(e => { why = short(e); return null; });
    if (text?.trim()) {
      await systemMessage(pool as any, threadId, `Text read from the photo:\n${text.trim().slice(0, 1500)}`).catch(() => {});
      return readReceipt(text, i);
    }
    if (ocr && !why) why = 'no text found in the photo';
  }
  if (i.texts.length) return readSpoken(i.texts.join('\n').replace(/^Submitter wrote: /gm, ''), i);
  if (why) throw new HttpError(422, `Could not read the receipt on this phone: ${why}. Type the details, or set up a cloud AI in AI settings.`);
  return null;
}

const OFFLINE_ONLY: Record<string, string> = {
  '/export-link': 'Exports need server mode.',
};

/** Answer one API request on the device, exactly as the server would (same handlers, same errors). */
export async function localRequest(method: string, fullPath: string, body?: unknown) {
  const { routes } = await engine();
  const [path, qs = ''] = fullPath.split('?');
  const query = Object.fromEntries(new URLSearchParams(qs));
  for (const route of routes) {
    if (route.m !== method) continue;
    const keys: string[] = [];
    const re = new RegExp('^' + route.p.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
    const m = re.exec(path);
    if (!m) continue;
    const params = Object.fromEntries(keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
    return (await route.h({ uid: LOCAL_UID, params, query, body: body ?? {} })) ?? { ok: true };
  }
  const known = Object.keys(OFFLINE_ONLY).find(p => new RegExp('^' + p.replace(/:\w+/g, '[^/]+') + '$').test(path));
  throw new HttpError(known ? 503 : 404, known ? OFFLINE_ONLY[known] : `not available offline: ${method} ${path}`);
}

/** Keep a picked/recorded file in the app's storage and attach it to the thread. */
/** transcript: text the phone's own speech recognizer heard while recording; it replaces the cloud transcription. */
export async function localUpload(threadId: string, uri: string, name: string, mime: string, id: string, transcript?: string | null) {
  const { pool } = await engine();
  const { role, channel_id, status } = await threadRoleOf(pool, LOCAL_UID, threadId);
  if (!canComment(role)) throw new HttpError(403, 'viewers cannot upload');
  if (status === 'closed') throw new HttpError(403, 'thread is closed');
  if (await one(pool, 'SELECT 1 FROM attachments WHERE id = ?', [id])) return { id, transcript: null };
  const dest = fileFor(id);
  await new File(uri).copy(dest, { overwrite: true });
  await recordAttachment(pool, LOCAL_UID, threadId, channel_id, {
    id, name: name.replace(/[^\w.-]/g, '_').slice(0, 120), mime, size: dest.size ?? 0, sha256: null, storagePath: dest.uri,
  });
  if (transcript?.trim()) {
    await pool.query('INSERT INTO transcripts (id, thread_id, attachment_id, text, language) VALUES (?,?,?,?,?)', [uuid(), threadId, id, transcript.trim(), 'en']);
    await systemMessage(pool as any, threadId, `Transcript (on this phone): ${transcript.trim()}`);
    return { id, transcript: transcript.trim() };
  }
  const ai = mime.startsWith('audio/') ? await aiConfig(pool, (await wsOfThread(pool, threadId)).w) : null;
  if (ai && ai.transcribe.provider !== 'none') void (async () => { // in the background, like the server: the transcript arrives as a thread message
    try {
      const tr = await transcribe(ai.transcribe, dest.uri, mime, name);
      await pool.query('INSERT INTO transcripts (id, thread_id, attachment_id, text, language) VALUES (?,?,?,?,?)', [uuid(), threadId, id, tr.text, tr.language ?? null]);
      await systemMessage(pool as any, threadId, `Transcript${tr.language ? ` (${tr.language})` : ''}: ${tr.text}`);
    } catch (e) { await systemMessage(pool as any, threadId, `Transcription failed (${short(e)}); fill the form by hand or send the voice note again.`).catch(() => {}); }
  })();
  return { id, transcript: null };
}

const BACKUP_FORMAT = 'expensechat-backup-1';
/** Everything offline mode holds, as one JSON string: every table plus the attachment files. */
export async function dumpBackup() {
  const { db } = await engine();
  const names = (await db.getAllAsync<{ name: string }>(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`, [])).map(t => t.name);
  const tables: Record<string, Record<string, unknown>[]> = {};
  for (const n of names) tables[n] = await db.getAllAsync<Record<string, unknown>>(`SELECT * FROM ${n}`, []);
  const attachments: Record<string, string> = {};
  for (const a of tables.attachments ?? []) {
    const f = fileFor(String(a.id));
    if (f.exists) attachments[String(a.id)] = await f.base64();
  }
  return JSON.stringify({ format: BACKUP_FORMAT, created_at: new Date().toISOString(), tables, attachments });
}

/** Replaces all offline data with a backup. Validated before anything is touched; all-or-nothing for the database. */
export async function restoreBackup(json: string) {
  const data = JSON.parse(json);
  if (data?.format !== BACKUP_FORMAT || !data.tables?.users) throw new HttpError(400, 'That is not an ExpenseChat backup file.');
  const { db } = await engine();
  const known = (await db.getAllAsync<{ name: string }>(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`, [])).map(t => t.name);
  await db.execAsync('PRAGMA foreign_keys = OFF; BEGIN');
  try {
    for (const n of known) await db.execAsync(`DELETE FROM ${n}`);
    for (const n of known) for (const row of data.tables[n] ?? []) {
      // column names come from the file: only the table's real columns are used, never the file's text in SQL
      const real = new Set((await db.getAllAsync<{ name: string }>(`PRAGMA table_info(${n})`, [])).map(c => c.name));
      const cols = Object.keys(row).filter(c => c !== 'base_amount' && real.has(c)); // base_amount is computed by the database
      await db.runAsync(`INSERT INTO ${n} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`, cols.map(c => row[c]) as SQLite.SQLiteBindValue[]);
    }
    await db.execAsync('COMMIT');
  } catch (e) { await db.execAsync('ROLLBACK'); throw e; } finally { await db.execAsync('PRAGMA foreign_keys = ON'); }
  // attachment ids become file names: only plain ids, never paths like ../x
  for (const [id, b64] of Object.entries<string>(data.attachments ?? {})) if (/^[0-9a-f-]{36}$/i.test(id)) fileFor(id).write(b64, { encoding: 'base64' });
}

/** Offline reports: rows for the phone's PDF and spreadsheet (CSV). */
export async function localReportRows(report: string, channel?: string, from?: string, to?: string, thread?: string) {
  const { pool } = await engine();
  const r = REPORTS[report] ?? REPORTS.all;
  const where = ['t.status IN (?)']; const params: unknown[] = [r.statuses];
  const day = 'COALESCE(t.expense_date, SUBSTR(t.created_at, 1, 10))';
  if (channel) { where.push('(t.channel_id = ? OR ch.parent_id = ?)'); params.push(channel, channel); }
  if (thread) { where.push('t.id = ?'); params.push(thread); }
  if (from) { where.push(`${day} >= ?`); params.push(from); }
  if (to) { where.push(`${day} <= ?`); params.push(to); }
  if (r.advances) where.push(`t.kind = 'advance'`);
  const [rows] = await pool.query(`SELECT t.id, ${day} AS date, t.kind, ch.name AS channel, pc.name AS parent_channel, COALESCE(c.name, '') AS category, t.title, t.vendor, t.status,
    t.currency, COALESCE(t.amount, 0) AS amount, t.payment_method, t.line_items, u.full_name AS payer, w.name AS workspace,
    (SELECT COUNT(*) FROM attachments a WHERE a.thread_id = t.id) AS receipts,
    COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.thread_id = t.id), 0) AS paid
    FROM threads t JOIN channels ch ON ch.id = t.channel_id LEFT JOIN channels pc ON pc.id = ch.parent_id JOIN workspaces w ON w.id = ch.workspace_id
    LEFT JOIN users u ON u.id = t.created_by LEFT JOIN categories c ON c.id = t.category_id WHERE ${where.join(' AND ')} ORDER BY date`, params);
  return { title: r.title, rows: rows as Record<string, any>[] };
}
