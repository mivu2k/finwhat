import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Keyboard, KeyboardAvoidingView, Platform, Text, TextInput, View } from 'react-native';
import { router, Stack, useFocusEffect, useLocalSearchParams } from 'expo-router';
import * as ImagePicker from 'expo-image-picker';
import * as DocumentPicker from 'expo-document-picker';
import { api, errMsg, send, uploadFile, uuid, type Thread } from '../../../lib/api';
import { useChannel } from '../../../lib/useChannel';
import { useUserId } from '../../../lib/auth';
import { useT } from '../../../lib/i18n';
import { isApprover, type Status } from '../../../lib/workflow';
import { Press, BottomSheet, Button, Field, LoadFailed, Skeleton, Alert, Chips, Empty, IconButton, Screen, Sheet, confirmAsync, inset, money, okToSubmit, raised, useTheme } from '../../../lib/ui';
import { FeedMessage } from '../../../components/FeedMessage';
import { parseQuickList, quickMeta } from '../../../lib/quickList';
import { Ionicons } from '@expo/vector-icons';
import { useVoiceNote } from '../../../lib/useVoiceNote';
import { LinearGradient } from 'expo-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

const PAGE = 30;
function dayLabel(s: string, tr: (k: string) => string) {
  const d = new Date(s.replace(' ', 'T') + 'Z'), today = new Date();
  const diff = Math.round((new Date(today.toDateString()).getTime() - new Date(d.toDateString()).getTime()) / 864e5);
  return diff === 0 ? tr('Today') : diff === 1 ? tr('Yesterday') : d.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
}
// plain questions, never mixed: what I can approve, what of mine is unfinished, what waits, what to pay, what is done.
// Approvers see To approve; members see Waiting instead (so each person gets four chips that fit a phone).
// what the chat box understands, shown one example at a time as its placeholder
const EXAMPLES = ['lunch 400, taxi 600', 'fuel 2k cash', 'hotel 6500 card', 'chai 120 kal'];
const FILTERS: { id: 'approve' | 'mine' | 'pending' | 'unpaid' | 'done'; name: string; statuses: Status[]; who?: 'approver' | 'member' }[] = [
  { id: 'approve', name: 'To approve', statuses: ['submitted', 'under_review'], who: 'approver' }, // others' only (server)
  { id: 'mine', name: 'Drafts', statuses: ['draft', 'needs_info'] }, // own only (server)
  { id: 'pending', name: 'Waiting', statuses: ['submitted', 'under_review'], who: 'member' },
  { id: 'unpaid', name: 'To pay', statuses: ['approved', 'unpaid'] },
  { id: 'done', name: 'Done', statuses: ['paid', 'closed', 'rejected'] },
];

export default function ChannelThreads() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const t = useTheme();
  const tr = useT();
  const insets = useSafeAreaInsets();
  const { channel, role } = useChannel(id);
  const uid = useUserId();
  const [rows, setRows] = useState<Thread[]>([]);
  const [done, setDone] = useState(false);
  const [photoSheet, setPhotoSheet] = useState(false);
  const [menu, setMenu] = useState(false);
  const [subName, setSubName] = useState<string | null>(null);
  async function addSub() {
    if (!channel || !subName?.trim()) return;
    try { const r = await api('POST', `/workspaces/${channel.workspace_id}/channels`, { name: subName.trim(), parent_id: id }); setSubName(null); router.push(`/channel/${r.id}`); }
    catch (e) { Alert.alert(tr('Error'), errMsg(e)); }
  }
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [filter, setFilter] = useState<(typeof FILTERS)[number]['id'] | null>(null);
  const [busy, setBusy] = useState(false);
  const [byAmount, setByAmount] = useState(false); // largest first (nearest the chat box), instead of newest
  const [deciding, setDeciding] = useState<Thread | null>(null); // long-pressed expense: decide it without leaving the chat
  /** Approve from the feed: the row updates in place; a short toast confirms (no dialog). */
  const approving = useRef(new Set<string>());
  const approveOne = async (r: Thread) => {
    if (approving.current.has(r.id)) return;
    approving.current.add(r.id);
    try { await api('POST', `/threads/${r.id}/transition`, { to: 'approved' }); Alert.alert(`Approved: ${r.title ?? r.vendor ?? 'expense'}`); fetchPage(0); loadCounts(); }
    catch (e) { Alert.alert(tr('Error'), errMsg(e)); }
    approving.current.delete(r.id);
  };
  const [sending, setSending] = useState<string | null>(null); // what quick entry is posting right now
  const catsRef = useRef<{ id: string; name: string }[] | null>(null); // workspace categories, fetched on the first quick send
  const voice = useVoiceNote(id, tr);
  const [kb, setKb] = useState(false); // no safe-area gap under the chat box while the keyboard is up
  useEffect(() => { const a = Keyboard.addListener('keyboardDidShow', () => setKb(true)), b = Keyboard.addListener('keyboardDidHide', () => setKb(false)); return () => { a.remove(); b.remove(); }; }, []);
  const undoRef = useRef<(() => void) | null>(null); // set during the 5-second hold before a quick line is sent
  const [exampleAt, setExampleAt] = useState(0); // which example the chat box shows; it changes every 6 seconds
  const [typing, setTyping] = useState(false);
  useEffect(() => { if (typing) return; const h = setInterval(() => setExampleAt(n => n + 1), 6000); return () => clearInterval(h); }, [typing]);
  const [hint, setHint] = useState<string | null>(null); // why the last quick line could not be sent

  const fetchPage = useCallback(async (from: number) => {
    const f = FILTERS.find(x => x.id === filter), q = !f ? '' : f.id === 'approve' || f.id === 'mine' ? `&filter=${f.id}` : `&status=${f.statuses.join(',')}`;
    const page = await api<Thread[]>('GET', `/channels/${id}/threads?offset=${from}&limit=${PAGE}${q}${byAmount ? '&sort=amount' : ''}`).then(p => { setFailed(null); return p; }).catch(e => { setFailed(errMsg(e)); return null; });
    if (!page) { setLoaded(true); return; } // keep what is on screen; the empty state says it couldn't load
    setRows(r => (from === 0 ? (JSON.stringify(r.slice(0, page.length)) === JSON.stringify(page) && r.length === page.length ? r : page) : [...r, ...page]));
    setLoaded(true);
    setDone(page.length < PAGE);
  }, [id, filter, byAmount]);
  // ponytail: list refreshes on focus; add polling/WebSocket push if live channel updates matter.
  const [counts, setCounts] = useState<Record<string, number>>({});
  const loadCounts = useCallback(() => { api<Record<string, number>>('GET', `/channels/${id}/counts`).then(setCounts).catch(() => {}); }, [id]);
  useFocusEffect(useCallback(() => { fetchPage(0); loadCounts(); }, [fetchPage, loadCounts]));

  const [quick, setQuick] = useState('');
  const [formMenu, setFormMenu] = useState(false);
  /** One typed message = one claim: a single item becomes the expense, several become its line items. Sent = submitted. */
  async function quickSend() {
    const text = quick.trim();
    if (!text || busy) return;
    const today = new Date().toISOString().slice(0, 10);
    const cats = catsRef.current ?? (catsRef.current = channel ? await api<{ id: string; name: string }[]>('GET', `/workspaces/${channel.workspace_id}/categories`).catch(() => null) : null) ?? [];
    const meta = quickMeta(text, today, cats); // "fuel 2k yesterday cash" -> date, paid with, category
    const { items, bad } = parseQuickList(meta.rest.replace(/,/g, '\n').replace(/(\d)\n(\d{3}\b)/g, '$1,$2'));
    if (!items.length || bad.length) return setHint(bad.length && items.length ? `No amount in "${bad.join('", "')}". Add one, like "lunch 400".` : tr('Add how much, like "lunch 400".'));
    const threadId = uuid();
    const body = items.length === 1 ? { title: items[0].description, amount: items[0].amount }
      : { title: items.map(i => i.description).join(', ').slice(0, 120), line_items: items.map(i => ({ description: i.description, amount: i.amount })) };
    // say back what was understood, and hold it 3 seconds so a typo ("lunch 4000") can be taken back before anyone sees it
    const METHOD: Record<string, string> = { cash: 'cash', card: 'card', bank_transfer: 'bank', wallet: 'wallet' };
    const when = !meta.date || meta.date === today ? 'today' : meta.date;
    const understood = [items.length === 1 ? items[0].description : items.map(i => i.description).join(', '),
      `${channel?.base_currency ?? ''} ${items.reduce((s, i) => s + i.amount, 0).toLocaleString('en-US')}`, when, meta.method ? METHOD[meta.method] : null].filter(Boolean).join(' · ');
    setBusy(true); setQuick(''); setSending(understood); // the box is free again at once; the line above it says what is going out
    const go = await new Promise<boolean>(res => { undoRef.current = () => res(false); setTimeout(() => res(true), 5000); });
    undoRef.current = null;
    if (!go) { setQuick(text); setBusy(false); setSending(null); return; } // taken back: the words return to the box
    try {
      const r = await send('POST', `/channels/${id}/threads`, { ...body, id: threadId, currency: channel?.base_currency, source_type: 'form',
        expense_date: meta.date ?? today, payment_method: meta.method, category_id: meta.category_id });
      // same duplicate check as the form: a match asks before submitting, and Cancel leaves a draft
      if (r.queued || (await okToSubmit(threadId, tr)))
        await send('POST', `/threads/${threadId}/transition`, { to: 'submitted' })
          .catch(e => Alert.alert('Saved as a draft', `It couldn't be sent for approval (${errMsg(e)}). Open it from the feed to fix it and submit.`));
      if (r.queued) Alert.alert(tr('Offline: will sync when back online'));
      fetchPage(0); loadCounts();
    } catch (e) { setQuick(text); Alert.alert(tr('Error'), errMsg(e)); } // nothing typed is lost
    setBusy(false); setSending(null);
  }

  /** Photo/PDF capture: thread is created as a Draft, files attached, then "Convert to form" runs inside the thread. */
  async function capture(source: 'camera' | 'gallery' | 'file') {
    let files: { uri: string; name: string; mime: string }[] = [];
    if (source === 'file') {
      const r = await DocumentPicker.getDocumentAsync({ type: ['image/*', 'application/pdf'], multiple: true });
      if (r.canceled) return;
      files = r.assets.map(a => ({ uri: a.uri, name: a.name, mime: a.mimeType ?? 'application/pdf' }));
    } else {
      if (source === 'camera' && !(await ImagePicker.requestCameraPermissionsAsync()).granted) return Alert.alert(tr('Error'), 'Camera permission denied');
      const opts: ImagePicker.ImagePickerOptions = { mediaTypes: ['images'], quality: 0.7, allowsMultipleSelection: source === 'gallery' };
      const r = source === 'camera' ? await ImagePicker.launchCameraAsync(opts) : await ImagePicker.launchImageLibraryAsync(opts);
      if (r.canceled) return;
      files = r.assets.map((a, i) => ({ uri: a.uri, name: a.fileName ?? `receipt-${Date.now()}-${i}.jpg`, mime: a.mimeType ?? 'image/jpeg' }));
    }
    setBusy(true);
    try {
      const threadId = uuid();
      const created = await send('POST', `/channels/${id}/threads`, { id: threadId, source_type: 'photo' });
      let queued = created.queued;
      for (const f of files) queued = (await uploadFile(threadId, f.uri, f.name, f.mime)).queued || queued;
      if (queued) Alert.alert(tr('Offline: will sync when back online'));
      else router.push(`/thread/${threadId}`);
    } catch (e) { Alert.alert(tr('Error'), errMsg(e)); }
    setBusy(false);
  }

  /** What is waiting on me: approvers review others' submissions; everyone fixes their own drafts, questions and rejections. */
  const match = (f: (typeof FILTERS)[number], r: Thread) => f.statuses.includes(r.status)
    && (f.id === 'approve' ? r.created_by !== uid : f.id === 'mine' ? r.created_by === uid : true);
  // the server already filtered; this keeps a just-changed row from showing under a filter it no longer matches
  const review = Math.max(0, (counts.waiting_amount ?? 0) - (counts.approve_amount ?? 0)); // waiting on someone other than you
  const filtered = filter ? rows.filter(r => match(FILTERS.find(f => f.id === filter)!, r)) : rows;
  const empty = (r: Thread) => r.created_by === uid && r.status === 'draft' && r.amount == null;
  const shown: (Thread & { folded?: number })[] = [];
  for (const r of filtered) { // unfiltered feed only: two or more of your empty drafts in a row become "N drafts need details"
    const last = shown[shown.length - 1];
    if (!filter && !byAmount && last && empty(r) && empty(last)) last.folded = (last.folded ?? 1) + 1; else shown.push({ ...r });
  }
  /** What this approver can approve: other people's submitted expenses (never their own drafts). */
  const approvable = (r: Thread) => isApprover(role) && r.created_by !== uid && ['submitted', 'under_review'].includes(r.status);
  // counts come from the server (every visible expense); the loaded page only decides what is shown
  // "Needs you" leads and, when something waits, wears the warning tint: it replaces the old banner that did the same job
  const chipOptions = FILTERS.filter(f => !f.who || (f.who === 'approver') === isApprover(role)).map(f => {
    const n = counts[f.id] ?? 0;
    return { id: f.id, name: n ? `${tr(f.name)} · ${n}` : tr(f.name), tone: f.id === 'approve' && n ? 'warn' as const : undefined };
  });
  const canCreate = role && role !== 'viewer';
  return (
    <Screen>
      <Stack.Screen options={{ title: channel ? `# ${channel.name}` : '', headerTitle: () => (
        <View style={{ flexShrink: 1 }}>
          <Text accessibilityRole="header" style={{ color: t.text, fontSize: 18, fontWeight: '700' }} numberOfLines={1}>{channel ? `# ${channel.name}` : ''}</Text>
          {!!channel?.subchannels?.length && (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center' }}>
              <Text style={{ color: t.muted, fontSize: 12 }}>{tr('Sub-channels')}: </Text>
              {channel.subchannels.map((c, n) => (
                <Press key={c.id} accessibilityRole="link" accessibilityLabel={`Open sub-channel ${c.name}`} onPress={() => router.push(`/channel/${c.id}`)} hitSlop={12}>
                  <Text style={{ color: t.primary, fontSize: 12, fontWeight: '600' }}>{n ? ', ' : ''}{c.name} ›</Text>
                </Press>
              ))}
            </View>
          )}
        </View>), headerRight: () => (
        <View style={{ flexDirection: 'row' }}>
          <IconButton name="download-outline" label={tr('Export PDF or Excel')} onPress={() => router.push(`/channel/${id}/reports`)} />
          <IconButton name="ellipsis-vertical" label="More" onPress={() => setMenu(true)} />
        </View>) }} />
      <View style={{ paddingHorizontal: 16, paddingVertical: 10, borderBottomWidth: 1, borderColor: t.border, backgroundColor: t.card }}>
        <Chips scroll fade={t.card} options={chipOptions} value={filter} onChange={setFilter} />
        {byAmount && <Button small kind="text" icon="close" title={tr('Largest first')}
          style={{ alignSelf: 'flex-start', marginTop: 6 }} onPress={() => setByAmount(false)} />}
        {channel && ((counts.waiting_amount ?? 0) > 0 || (counts.to_pay_amount ?? 0) > 0) && (
          <Text accessibilityRole="summary" style={{ paddingTop: 10, fontSize: 14, color: t.muted, fontVariant: ['tabular-nums'] }}>
            {(counts.approve_amount ?? 0) > 0 && <Text style={{ color: t.warn, fontWeight: '800' }}>{money(counts.approve_amount, channel.base_currency)}</Text>}
            {(counts.approve_amount ?? 0) > 0 && ` ${tr('waits on you')}`}
            {(counts.approve_amount ?? 0) > 0 && (review > 0 || (counts.to_pay_amount ?? 0) > 0) && '  ·  '}
            {review > 0 && <Text style={{ color: t.text, fontWeight: '800' }}>{money(review, channel.base_currency)}</Text>}
            {review > 0 && ` ${tr('in review')}`}
            {review > 0 && (counts.to_pay_amount ?? 0) > 0 && '  ·  '}
            {(counts.to_pay_amount ?? 0) > 0 && <Text style={{ color: t.text, fontWeight: '800' }}>{money(counts.to_pay_amount, channel.base_currency)}</Text>}
            {(counts.to_pay_amount ?? 0) > 0 && ` ${tr('to pay')}`}
          </Text>
        )}
        {filter === 'unpaid' && isApprover(role) && (counts.to_pay_amount ?? 0) > 0 && (
          <Button small icon="cash-outline" title={`Pay out · ${money(counts.to_pay_amount, channel?.base_currency ?? '')}`} style={{ marginTop: 10, alignSelf: 'flex-start' }}
            onPress={() => router.push(`/channel/${id}/payouts`)} />
        )}
        {filter === 'approve' && shown.some(approvable) && (() => {
          // approve everything of other people's that waits on you here; each expense keeps its own rules (limits, owner sign-off)
          const ids = shown.filter(approvable).map(r => r.id);
          return <Button small icon="checkmark-done" title={`Approve ${ids.length}`} busy={busy} style={{ marginTop: 10, alignSelf: 'flex-start' }} onPress={async () => {
            if (!(await confirmAsync(`Approve ${ids.length} ${ids.length === 1 ? 'expense' : 'expenses'}`,
              `Approve the ${ids.length} ${ids.length === 1 ? 'expense' : 'expenses'} other people submitted in #${channel?.name}? Approval can't be undone in one step; each would need reopening.`, 'Approve', 'Cancel'))) return;
            setBusy(true);
            try {
              const results: { ok: boolean; error?: string }[] = [];
              for (let i = 0; i < ids.length; i += 50) // the server takes 50 at a time
                results.push(...(await api<{ results: { ok: boolean; error?: string }[] }>('POST', '/threads/bulk-transition', { ids: ids.slice(i, i + 50), to: 'approved' })).results);
              const bad = results.filter(x => !x.ok);
              const why = results.map((x, n) => x.ok ? null : `${(() => { const r = shown.find(s => s.id === ids[n]); return r?.title ?? r?.vendor ?? 'Expense'; })()}: ${x.error}`).filter(Boolean);
              Alert.alert(bad.length ? `${results.length - bad.length} approved, ${bad.length} not` : `${results.length} approved`, why.join('\n'));
              fetchPage(0); loadCounts();
            } catch (e) { Alert.alert(tr('Error'), errMsg(e)); }
            setBusy(false);
          }} />;
        })()}
        {channel?.my_scope && channel.my_scope !== 'all' && (
          <Text style={{ color: t.muted, fontSize: 12, paddingTop: 8 }}>{tr(channel.my_scope === 'own' ? 'You see only your own records here.' : 'You see your own records and those of the people assigned to you.')}</Text>
        )}
      </View>
      {/* edge-to-edge Android does not resize for the keyboard: lift the feed and chat box ourselves */}
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'web' ? undefined : 'padding'} keyboardVerticalOffset={insets.top + 56}>
      {/* rows slide under a soft edge at the top, so one cut off mid-group reads as "more above", not as a post with no author */}
      {/^#[0-9a-f]{6}$/i.test(t.bg) && <LinearGradient pointerEvents="none" colors={[t.bg, `${t.bg}00`]} style={{ position: 'absolute', top: 0, left: 0, right: 0, height: 20, zIndex: 1 }} />}
      <FlatList
        inverted // chat order: newest at the bottom, scroll up for older
        data={shown}
        keyExtractor={r => r.id}
        onEndReached={() => !done && fetchPage(rows.length)}
        contentContainerStyle={{ paddingVertical: 12 }}
        renderItem={({ item, index }) => {
          const older = shown[index + 1]; // inverted: next item is the older one
          const day = (s: string) => new Date(s.replace(' ', 'T') + 'Z').toDateString();
          // sorted by amount, dates are mixed: no day separators and no grouping by author
          const newDay = !byAmount && (!older || day(older.created_at) !== day(item.created_at));
          const grouped = !byAmount && !newDay && older.created_by === item.created_by
            && Math.abs(new Date(item.created_at.replace(' ', 'T') + 'Z').getTime() - new Date(older.created_at.replace(' ', 'T') + 'Z').getTime()) < 10 * 60e3;
          return (
            <View>
              {newDay && (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, marginTop: 16, marginBottom: 2 }}>
                  <View style={{ flex: 1, height: 1, backgroundColor: t.border }} />
                  <Text style={{ color: t.muted, fontSize: 12, fontWeight: '600' }}>{dayLabel(item.created_at, tr)}</Text>
                  <View style={{ flex: 1, height: 1, backgroundColor: t.border }} />
                </View>
              )}
              {item.folded ? (
                <Press accessibilityRole="button" accessibilityLabel={`${item.folded} drafts need details. Show them`} onPress={() => setFilter('mine')}
                  style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 10, minHeight: 48 }}>
                  <View style={{ width: 36 }} />
                  <View style={{ width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: t.surface }}>
                    <Ionicons name="layers-outline" size={18} color={t.muted} />
                  </View>
                  <Text style={{ flex: 1, color: t.text, fontSize: 15, fontWeight: '600' }}>{item.folded} {tr('drafts need details')}</Text>
                  <Text style={{ color: t.primary, fontSize: 13, fontWeight: '600' }}>{tr('Show')} ›</Text>
                </Press>
              ) : <FeedMessage item={item} grouped={grouped} onDecide={approvable(item) ? setDeciding : undefined} onApprove={approvable(item) ? approveOne : undefined} />}
            </View>
          );
        }}
        ListEmptyComponent={!loaded ? <Skeleton rows={5} height={64} /> : <View style={{ transform: [{ scaleY: -1 }] }}>{failed ? <LoadFailed error={failed} onRetry={() => fetchPage(0)} /> : filter ? <Empty icon="checkmark-done-outline" title={tr(filter === 'approve' ? 'Nothing is waiting on you' : 'Nothing here')} hint={tr('Clear the filter to see everything.')} />
          : <Empty icon="receipt-outline" title={tr('No expenses yet.')} hint="Post the first one below: fill a form, record a voice note or snap a receipt." />}</View>}
      />
      {canCreate && (sending || hint) && (
        // a status line that sits on the chat box: what is going out, or why it could not
        <View accessibilityLiveRegion="polite" style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 16, paddingVertical: 8, backgroundColor: t.card }}>
          {sending ? <ActivityIndicator size="small" color={t.primary} /> : <Ionicons name="information-circle-outline" size={16} color={t.warn} />}
          <Text style={{ flex: 1, color: sending ? t.text : t.warn, fontSize: 13 }} numberOfLines={2}>{sending ? `${tr('Sending')}: ${sending}` : hint}</Text>
          {sending && <Button small kind="text" title={tr('Undo')} onPress={() => undoRef.current?.()} />}
        </View>
      )}
      {canCreate ? (
        // a chat box: type "lunch 400" (or "lunch 400, taxi 600") and send; camera, mic and the full form sit beside it
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, padding: 10, paddingBottom: 10 + (kb ? 0 : insets.bottom), backgroundColor: t.card }}>
          {voice.recording || voice.busy ? <>
            {/* recording, WhatsApp style: discard on the left, the words as they are heard in the middle, send on the right */}
            <IconButton name="trash-outline" label={tr('Discard voice note')} color={t.danger} onPress={voice.cancel} />
            <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, ...inset(t, 3), borderRadius: 22, paddingHorizontal: 14, minHeight: 44, paddingVertical: 8 }}>
              <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: t.danger }} />
              <Text style={{ color: t.danger, fontVariant: ['tabular-nums'], fontWeight: '700' }}>{Math.floor(voice.secs / 60)}:{String(voice.secs % 60).padStart(2, '0')}</Text>
              <Text accessibilityLiveRegion="polite" style={{ flex: 1, color: voice.heard.final || voice.heard.partial ? t.text : t.muted, fontSize: 15 }} numberOfLines={2}>
                {voice.heard.final || voice.heard.partial ? <>{voice.heard.final} <Text style={{ color: t.muted }}>{voice.heard.partial}</Text></> : tr(voice.onDevice ? 'Say it, like "lunch 400"' : 'Recording…')}
              </Text>
            </View>
            <IconButton name="send" label={tr('Send voice note')} color={t.primaryText} bg={t.primary}
              onPress={async () => { if (!voice.busy && await voice.send()) { fetchPage(0); loadCounts(); } }} />
          </> : <>
          <Press accessibilityRole="button" accessibilityLabel="Open a form: full expense, several at once, or an advance" onPress={() => setFormMenu(true)}
            style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 4, height: 44, paddingHorizontal: 12, borderRadius: 22,
              ...(pressed ? inset(t, 3) : raised(t, 3)) })}>
            <Ionicons name="document-text-outline" size={17} color={t.primary} />
            <Text style={{ color: t.text, fontWeight: '700', fontSize: 13 }}>{tr('Form')}</Text>
          </Press>
          <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', ...inset(t, 3), borderRadius: 22, paddingLeft: 14, paddingRight: 4, minHeight: 44, marginRight: 4 }}>
            <TextInput value={quick} onChangeText={x => { setQuick(x); setHint(null); }} placeholder={tr(EXAMPLES[exampleAt % EXAMPLES.length])} placeholderTextColor={t.faint} multiline onFocus={() => setTyping(true)} onBlur={() => setTyping(false)}
              accessibilityLabel={tr('Type an expense, like lunch 400')}
              style={[{ flex: 1, color: t.text, fontSize: 16, lineHeight: 22, paddingVertical: 10, maxHeight: 120, textAlignVertical: 'center', includeFontPadding: false,
                // Urdu reads right to left: once the line holds Arabic script, it lines up on the right
                textAlign: /[\u0600-\u06FF]/.test(quick) ? 'right' : 'left', writingDirection: /[\u0600-\u06FF]/.test(quick) ? 'rtl' : 'ltr' },
                Platform.OS === 'web' ? ({ outlineStyle: 'none' } as object) : null]} />
            {!quick.trim() && <IconButton name="camera-outline" label="Receipt photo" color={t.muted} onPress={() => setPhotoSheet(true)} />}
          </View>
          {quick.trim()
            ? <IconButton name="send" label="Send expense" color={t.primaryText} bg={t.primary} onPress={quickSend} />
            : <IconButton name="mic" label={tr('Voice note')} color={t.primaryText} bg={t.primary} onPress={voice.start} />}
          </>}
        </View>
      ) : (
        <View style={{ padding: 14, paddingBottom: 14 + insets.bottom, backgroundColor: t.card, borderTopWidth: 1, borderColor: t.border }}>
          <Text style={{ color: t.muted, textAlign: 'center' }}>You can read this channel but not post in it.</Text>
        </View>
      )}
      </KeyboardAvoidingView>
      <BottomSheet visible={subName !== null} onClose={() => setSubName(null)}>
        <Text style={{ color: t.text, fontSize: 18, fontWeight: '800' }}>New sub-channel</Text>
        <Field autoFocus label="Sub-channel name" placeholder="Lahore site" value={subName ?? ''} onChangeText={setSubName} onSubmitEditing={addSub} />
        <Button title="Create" disabled={!subName?.trim()} onPress={addSub} />
      </BottomSheet>
      <Sheet visible={!!deciding} onClose={() => setDeciding(null)} title={deciding ? `${deciding.title ?? deciding.vendor ?? 'Expense'} · ${deciding.currency} ${deciding.amount ?? ''}` : ''} options={deciding ? [
        { icon: 'checkmark-circle-outline', label: tr('Approve'),
          hint: channel?.owner_approval_limit != null && Number(deciding.amount) > Number(channel.owner_approval_limit)
            ? `Over ${money(Number(channel.owner_approval_limit), channel.base_currency)}: the owner signs off next` : 'Approved as soon as you tap', onPress: async () => {
          const d = deciding; setDeciding(null); approveOne(d);
        } },
        // asking and rejecting need a written reason, which the expense's own screen collects
        { icon: 'help-circle-outline', label: 'Ask a question', hint: 'Opens the expense to write it', onPress: () => { const d = deciding; setDeciding(null); router.push(`/thread/${d.id}`); } },
        { icon: 'close-circle-outline', label: 'Reject', hint: 'Opens the expense to give a reason', onPress: () => { const d = deciding; setDeciding(null); router.push(`/thread/${d.id}`); } },
      ] : []} />
      <Sheet visible={formMenu} onClose={() => setFormMenu(false)} title={tr('Open a form')} options={[
        { icon: 'receipt-outline', label: tr('Expense'), hint: tr('One receipt or invoice, with as many lines as it has'), onPress: () => router.push(`/channel/${id}/new`) },
        { icon: 'grid-outline', label: tr('Several at once'), hint: tr('A spreadsheet: one row per expense'), onPress: () => router.push(`/channel/${id}/new?view=sheet`) },
        { icon: 'wallet-outline', label: tr('Advance'), hint: tr('Money given before it is spent'), onPress: () => router.push(`/channel/${id}/new?kind=advance`) },
      ]} />
      <Sheet visible={menu} onClose={() => setMenu(false)} title={channel ? `# ${channel.name}` : ''} options={[
        { icon: byAmount ? 'time-outline' : 'swap-vertical-outline', label: tr(byAmount ? 'Sort by time' : 'Sort by amount'),
          hint: tr(byAmount ? 'Newest next to the chat box' : 'Largest next to the chat box'), onPress: () => setByAmount(v => !v) },
        { icon: 'bar-chart-outline', label: tr('Reports'), hint: tr('PDF and Excel for this channel'), onPress: () => router.push(`/channel/${id}/reports`) },
        { icon: 'people-outline', label: tr('Members'), hint: tr('Invites, limits, delegation'), onPress: () => router.push(`/channel/${id}/members`) },
        { icon: 'repeat-outline', label: tr('Recurring expenses'), onPress: () => router.push(`/channel/${id}/recurring`) },
        ...(isApprover(role) ? [{ icon: 'shield-checkmark-outline' as const, label: tr('Audit log'), onPress: () => router.push(`/channel/${id}/audit`) }] : []),
        ...(role === 'owner' && channel && !channel.parent_id ? [{ icon: 'git-branch-outline' as const, label: tr('New sub-channel'), hint: tr('Starts with the same members'), onPress: () => setSubName('') }] : []),
        ...(role === 'owner' ? [{ icon: 'settings-outline' as const, label: tr('Settings'), onPress: () => router.push(`/channel/${id}/settings`) }] : []),
      ]} />
      <Sheet visible={photoSheet} onClose={() => setPhotoSheet(false)} title={tr('Photo')} options={[
        ...(Platform.OS !== 'web' ? [{ icon: 'camera-outline' as const, label: tr('Camera'), onPress: () => capture('camera') }] : []),
        { icon: 'images-outline', label: tr('Gallery'), hint: 'Pick one or more images', onPress: () => capture('gallery') },
        { icon: 'document-attach-outline', label: tr('PDF / file'), hint: 'Invoices as PDF', onPress: () => capture('file') },
      ]} />
    </Screen>
  );
}
