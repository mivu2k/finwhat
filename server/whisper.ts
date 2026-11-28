// Built-in speech-to-text: Whisper running inside this server on the CPU (Transformers.js + ONNX), no outside service.
// The model downloads once on first use into WHISPER_CACHE (default ./data/models) and stays loaded afterwards.
import { spawn } from 'node:child_process';
import ffmpegPath from 'ffmpeg-static';

const MODEL = process.env.WHISPER_MODEL || 'onnx-community/whisper-small';
let loading: Promise<any> | null = null;
// One voice note at a time, capped in length: a 20 MB low-bitrate file can decode to gigabytes, and every tenant
// shares this process. Longer notes are cut at the cap; waiting jobs beyond MAX_QUEUE are refused.
const MAX_SECONDS = Number(process.env.WHISPER_MAX_SECONDS) || 600, MAX_QUEUE = Number(process.env.WHISPER_MAX_QUEUE) || 20;
let queue: Promise<unknown> = Promise.resolve(), waiting = 0;

/** Phones record m4a, browsers webm/opus: ffmpeg turns any of them into the 16 kHz mono floats Whisper reads. */
export function decode(path: string): Promise<Float32Array> {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpegPath as unknown as string, ['-v', 'error', '-i', path, '-t', String(MAX_SECONDS), '-f', 'f32le', '-ac', '1', '-ar', '16000', 'pipe:1']);
    const chunks: Buffer[] = [], limit = MAX_SECONDS * 16000 * 4;
    let size = 0;
    let err = '';
    p.stdout.on('data', c => { size += c.length; if (size > limit) { p.kill(); return reject(new Error('the voice note is too long')); } chunks.push(c); });
    p.stderr.on('data', c => { err += c; });
    p.on('error', reject);
    p.on('close', code => {
      if (code !== 0) return reject(new Error(`could not read the audio: ${err.trim().slice(0, 200)}`));
      const buf = Buffer.concat(chunks);
      resolve(new Float32Array(buf.buffer, buf.byteOffset, Math.floor(buf.byteLength / 4)));
    });
  });
}

function model() {
  loading ??= (async () => {
    const { pipeline, env } = await import('@huggingface/transformers');
    env.cacheDir = process.env.WHISPER_CACHE || `${process.cwd()}/data/models`;
    return pipeline('automatic-speech-recognition', MODEL, { dtype: 'q8' });
  })().catch(e => { loading = null; throw e; }); // a failed download is retried next time
  return loading;
}

/** English, Urdu or mixed: Whisper detects the language per note. Runs one note at a time. */
export function transcribeLocal(path: string): Promise<{ text: string; language: string }> {
  if (waiting >= MAX_QUEUE) return Promise.reject(new Error('too many voice notes are waiting to be transcribed; try again later'));
  waiting++;
  const job = queue.then(() => run(path)).finally(() => { waiting--; });
  queue = job.catch(() => {});
  return job;
}
async function run(path: string): Promise<{ text: string; language: string }> {
  const [audio, asr] = await Promise.all([decode(path), model()]);
  if (!audio.length) throw new Error('the voice note is empty');
  const language = await detect(asr, audio);
  const out = await asr(audio, { chunk_length_s: 30, stride_length_s: 5, task: 'transcribe', language });
  return { text: String(Array.isArray(out) ? out.map((o: any) => o.text).join(' ') : out.text).trim(), language };
}

/**
 * Transformers.js has no language detection and silently assumes English, which would turn Urdu into nonsense.
 * Whisper predicts the language as its first token, so run one decoder step on the first 30 s and compare the
 * languages people here speak. Hindi counts as Urdu: spoken they are near-identical and Whisper often says "hi".
 */
const LANGS = (process.env.WHISPER_LANGUAGES || 'en,ur,hi').split(',');
async function detect(asr: any, audio: Float32Array): Promise<string> {
  const { Tensor } = await import('@huggingface/transformers');
  const { input_features } = await asr.processor(audio.slice(0, 16000 * 30));
  const g = asr.model.generation_config;
  const out = await asr.model({ input_features, decoder_input_ids: new Tensor('int64', BigInt64Array.from([BigInt(g.decoder_start_token_id)]), [1, 1]) });
  const logits = out.logits.data as Float32Array;
  const best = LANGS.map(l => ({ l, v: logits[g.lang_to_id[`<|${l}|>`]] ?? -Infinity })).sort((a, b) => b.v - a.v)[0].l;
  return best === 'hi' ? 'ur' : best;
}
