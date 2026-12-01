import { useEffect, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { api, errMsg } from '../../../lib/api';
import { Alert, Button, Card, Chips, Field, H, Screen, Skeleton, radius, useTheme } from '../../../lib/ui';

type Conf = { provider: string; url: string; model: string; key: string; has_key?: boolean; clear_key?: boolean };
// choices fill in sensible values; everything stays editable
const READ = [
  { id: 'ocria', name: 'Built-in OCR (this server)', provider: 'ocria', url: '', model: '', hint: 'Free and private: OCRia-nano-1 reads receipt photos and PDFs on the server\'s CPU in about 2 seconds, then fills the form by rules. Check the filled values; cloud AIs understand messy receipts better.' },
  { id: 'none', name: 'Off', provider: 'none', url: '', model: '', hint: 'People fill in expenses by hand.' },
  { id: 'claude', name: 'Claude', provider: 'anthropic', url: '', model: 'claude-opus-5-5', hint: 'Cloud. Reads photos and PDFs. Needs an Anthropic API key. Receipts are sent to Anthropic.' },
  { id: 'openai', name: 'ChatGPT (OpenAI)', provider: 'openai', url: 'https://api.openai.com/v1', model: 'gpt-4o-mini', hint: 'Cloud. Needs an OpenAI API key (platform.openai.com). Reads photos; PDFs are not supported here. Receipts are sent to OpenAI.' },
  { id: 'gemini', name: 'Gemini', provider: 'gemini', url: '', model: 'gemini-2.5-flash', hint: 'Cloud, with a free tier. Needs a Google AI Studio API key (aistudio.google.com). Reads photos and PDFs. Receipts are sent to Google.' },
  { id: 'deepseek', name: 'DeepSeek', provider: 'openai', url: 'https://api.deepseek.com/v1', model: 'deepseek-chat', hint: 'Cloud, low cost. Needs a DeepSeek API key. Text only: it reads voice-note transcripts and typed notes, not photos or PDFs.' },
  { id: 'kimi', name: 'Kimi (Moonshot)', provider: 'openai', url: 'https://api.moonshot.ai/v1', model: 'kimi-latest', hint: 'Cloud. Needs a Moonshot API key (platform.moonshot.ai). Reads photos; PDFs are not supported here. Use api.moonshot.cn for a China account.' },
  { id: 'ollama', name: 'Ollama (local)', provider: 'openai', url: 'http://localhost:11434/v1', model: 'llava', hint: 'Runs on your own machine; nothing leaves it. Use a vision model to read photos. PDFs are not supported.' },
  { id: 'lmstudio', name: 'LM Studio (local)', provider: 'openai', url: 'http://localhost:1234/v1', model: '', hint: 'Runs on your own machine; nothing leaves it. Use the model name shown in LM Studio. PDFs are not supported.' },
  { id: 'custom', name: 'Other', provider: 'openai', url: '', model: '', hint: 'Any OpenAI-compatible server: address ending in /v1, a model name, and a key if it needs one.' },
];
const HEAR = [
  { id: 'none', name: 'Off', provider: 'none', url: '', model: '', hint: 'Voice notes stay playable, with no text.' },
  { id: 'openai', name: 'OpenAI Whisper', provider: 'openai', url: 'https://api.openai.com/v1/audio/transcriptions', model: 'whisper-1', hint: 'Cloud. Needs an OpenAI API key. Audio is sent to OpenAI.' },
  { id: 'gemini', name: 'Gemini', provider: 'gemini', url: '', model: 'gemini-2.5-flash', hint: 'Cloud, with a free tier. The same Google AI Studio key as for reading receipts. English and Urdu. Audio is sent to Google.' },
  { id: 'builtin', name: 'Built-in (this server)', provider: 'builtin', url: '', model: '', hint: 'Free and private: Whisper runs inside the ExpenseChat server, English and Urdu. First use downloads the model (about 250 MB); a 20-second note takes roughly 15-30 seconds on a CPU.' },
  { id: 'groq', name: 'Groq Whisper', provider: 'openai', url: 'https://api.groq.com/openai/v1/audio/transcriptions', model: 'whisper-large-v3', hint: 'Cloud, fast and low cost. Needs a Groq API key. Audio is sent to Groq.' },
  { id: 'custom', name: 'Local or other', provider: 'openai', url: 'http://localhost:8000/v1/audio/transcriptions', model: 'whisper-1', hint: 'Any Whisper-compatible server, such as speaches or whisper.cpp. Use its full transcription address.' },
];
const guess = (c: Conf, list: typeof READ) => list.find(x => x.provider === c.provider && x.url === c.url && x.id !== 'custom')?.id
  ?? (c.provider === 'none' ? 'none' : c.provider === 'anthropic' ? 'claude' : 'custom');

function Section({ title, list, conf, choice, onChoose, onChange, keyPlaceholder }: {
  title: string; list: typeof READ; conf: Conf; choice: string; onChoose: (id: string) => void; onChange: (c: Conf) => void; keyPlaceholder: string;
}) {
  const t = useTheme();
  const opt = list.find(x => x.id === choice)!;
  return (
    <Card style={{ gap: 14 }}>
      <H>{title}</H>
      <Chips value={choice} onChange={v => v && onChoose(v)} options={list.map(x => ({ id: x.id, name: x.name }))} />
      <Text style={{ color: t.muted, fontSize: 13 }}>{opt.hint}</Text>
      {conf.provider !== 'none' && conf.provider !== 'builtin' && conf.provider !== 'ocria' && <>
        {choice !== 'claude' && choice !== 'gemini' && <Field label="Server address" icon="server-outline" autoCapitalize="none" autoCorrect={false} keyboardType="url" placeholder="http://192.168.0.10:11434/v1" value={conf.url} onChangeText={url => onChange({ ...conf, url })} />}
        <Field label="Model" icon="hardware-chip-outline" autoCapitalize="none" autoCorrect={false} placeholder="Model name" value={conf.model} onChangeText={model => onChange({ ...conf, model })} />
        <Field label="API key" icon="key-outline" autoCapitalize="none" autoCorrect={false} secureTextEntry
          placeholder={conf.has_key && !conf.clear_key ? 'Saved. Leave empty to keep it' : keyPlaceholder} value={conf.key} onChangeText={key => onChange({ ...conf, key, clear_key: false })} />
        {conf.has_key && !conf.clear_key && <Button small kind="text" title="Remove saved key" onPress={() => onChange({ ...conf, key: '', clear_key: true })} />}
      </>}
    </Card>
  );
}

export default function AiSettings() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const t = useTheme();
  const [read, setRead] = useState<Conf | null>(null);
  const [hear, setHear] = useState<Conf | null>(null);
  const [readChoice, setReadChoice] = useState('none');
  const [hearChoice, setHearChoice] = useState('none');
  const [fromEnv, setFromEnv] = useState(false);
  const [onPhone, setOnPhone] = useState(false); // phone-only mode: this phone calls the AI itself
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false); // the connection test (can take a while)
  const [saving, setSaving] = useState(false); // saving never waits for the test
  const [saved, setSaved] = useState(false);
  const [test, setTest] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    api('GET', `/workspaces/${id}/ai`).then(r => {
      const a = { ...r.extract, key: '' }, b = { ...r.transcribe, key: '' };
      setRead(a); setHear(b); setFromEnv(r.from_env); setOnPhone(!!r.on_phone);
      setReadChoice(guess(a, READ)); setHearChoice(guess(b, HEAR));
    }).catch(e => setError(errMsg(e)));
  }, [id]);
  if (error) return <Screen><Text style={{ color: t.danger, padding: 16 }}>{error}</Text></Screen>;
  if (!read || !hear) return <Screen><Skeleton rows={3} height={140} /></Screen>;

  const pick = (list: typeof READ, conf: Conf, cid: string): Conf => {
    const o = list.find(x => x.id === cid)!;
    return { ...conf, provider: o.provider, url: o.url, model: o.model };
  };
  const body = { extract: read, transcribe: hear };
  async function runTest() {
    setBusy(true); setTest(null);
    try {
      const r = await api('POST', `/workspaces/${id}/ai/test`, body);
      setTest(r.ok ? { ok: true, text: `Connected. The AI answered in ${(r.ms / 1000).toFixed(1)} seconds.` } : { ok: false, text: `Not working: ${r.error}.` });
    } catch (e) { setTest({ ok: false, text: errMsg(e) }); }
    setBusy(false);
  }
  async function save() {
    setSaving(true); setSaved(false);
    try { await api('PUT', `/workspaces/${id}/ai`, body); setFromEnv(false); setSaved(true); }
    catch (e) { Alert.alert('Error', errMsg(e)); }
    setSaving(false);
  }
  return (
    <Screen>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 16, gap: 16, paddingBottom: 48, maxWidth: 640, width: '100%', alignSelf: 'center' }}>
        <Text style={{ color: t.muted, fontSize: 13 }}>
          {onPhone ? 'This phone makes these calls directly, so it needs internet. An Ollama or LM Studio address must be your computer\'s network address, not localhost.'
            : <>The server makes these calls, so &quot;localhost&quot; means the computer running the API, not your phone.{fromEnv ? ' Currently using the server\'s default settings.' : ''}</>}
        </Text>
        <Section title="Reading receipts and voice text" list={onPhone ? READ.filter(x => x.id !== 'ocria') : READ} conf={read} choice={readChoice} keyPlaceholder={readChoice === 'ollama' || readChoice === 'lmstudio' ? 'Usually not needed' : 'Paste your key'}
          onChoose={c => { setReadChoice(c); setRead(pick(READ, read, c)); setTest(null); setSaved(false); }} onChange={c => { setRead(c); setTest(null); setSaved(false); }} />
        {read.provider !== 'none' && <Button kind="ghost" icon="flash-outline" title="Test connection" busy={busy} onPress={runTest} />}
        {test && (
          <View accessibilityLiveRegion="polite" style={{ backgroundColor: test.ok ? t.primarySoft : t.dangerSoft, borderRadius: radius.md, padding: 12 }}>
            <Text style={{ color: test.ok ? t.primaryDark : t.danger, fontWeight: '600' }}>{test.text}</Text>
          </View>
        )}
        <Section title="Voice to text" list={onPhone ? HEAR.filter(x => x.id !== 'builtin') : HEAR} conf={hear} choice={hearChoice} keyPlaceholder={hearChoice === 'custom' ? 'Usually not needed' : 'Paste your key'}
          onChoose={c => { setHearChoice(c); setHear(pick(HEAR, hear, c)); setSaved(false); }} onChange={c => { setHear(c); setSaved(false); }} />
        <Button icon="save-outline" title="Save" busy={saving} onPress={save} />
        {saved && <Text accessibilityLiveRegion="polite" style={{ color: t.primaryDark, fontWeight: '600', textAlign: 'center' }}>Saved. New voice notes and receipts use these settings.</Text>}
      </ScrollView>
    </Screen>
  );
}
