import { ReportsCard } from '../../components/ReportsCard';
import { useCallback, useEffect, useRef, useState } from 'react';
import { FlatList, Image, KeyboardAvoidingView, Platform, ScrollView, Text, View } from 'react-native';
import { Stack, router, useLocalSearchParams } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import * as DocumentPicker from 'expo-document-picker';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { VoicePlayer } from '../../components/VoicePlayer';
import { ImageViewer, openFile } from '../../components/AttachmentViewer';
import { AdvancePanel } from '../../components/AdvancePanel';
import { LineItems } from '../../components/LineItems';
import { Composer, MentionText, type Mentionable } from '../../components/Composer';
import { api, errMsg, send, uploadFile, uuid, type Field as AiField, type Member, type Message, type Thread } from '../../lib/api';
import { useUserId } from '../../lib/auth';
import { useChannel } from '../../lib/useChannel';
import { useT } from '../../lib/i18n';
import { ExpenseForm, type FormValues } from '../../components/ExpenseForm';
import { Press, IconButton, BottomSheet, Empty, Skeleton, Alert, Avatar, DateField, Button, Chips, Field, OutboxBanner, STATUS_COLOR, StatusPill, money, okToSubmit, confirmAsync, radius, shadow, useTheme, ago,
  Screen, type IconName } from '../../lib/ui';
import { LABEL, allowedTransitions, canComment, canEditFields, isApprover, type Status } from '../../lib/workflow';

const ACTION: Partial<Record<Status, { label: string; icon: IconName }>> = {
  submitted: { label: 'Submit', icon: 'send' }, under_review: { label: 'Start review', icon: 'eye' },
  approved: { label: 'Approve', icon: 'checkmark-circle' }, rejected: { label: 'Reject', icon: 'close-circle' },
  needs_info: { label: 'Ask for info', icon: 'help-circle' }, unpaid: { label: 'Mark unpaid', icon: 'time' }, closed: { label: 'Close', icon: 'lock-closed' },
};
const REACTIONS = ['👍', '✅', '❓', '🙏', '🔥', '😀'];

function PaymentForm({ thread, onDone }: { thread: Thread; onDone: () => void }) {
  const t = useTheme();
  const tr = useT();
  const remaining = Number(thread.amount) - Number(thread.paid_total ?? 0);
  const [amount, setAmount] = useState(remaining.toFixed(2));
  const [method, setMethod] = useState<string | null>(thread.payment_method ?? 'cash');
  const [reference, setReference] = useState('');
  const [paidOn, setPaidOn] = useState(new Date().toISOString().slice(0, 10));
  const [proof, setProof] = useState<{ id: string; name: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function attachProof() {
    const r = await DocumentPicker.getDocumentAsync({ type: ['image/*', 'application/pdf'] });
    if (r.canceled) return;
    const f = r.assets[0];
    try {
      const up = await uploadFile(thread.id, f.uri, f.name, f.mimeType ?? 'application/pdf');
      if (up.queued) Alert.alert(tr('Offline: will sync when back online')); else setProof({ id: (up as { id?: string }).id!, name: f.name });
    } catch (e) { Alert.alert(tr('Error'), errMsg(e)); }
  }
  async function save() {
    setBusy(true);
    try { await api('POST', `/threads/${thread.id}/payments`, { amount: Number(amount), method, reference, paid_on: paidOn, attachment_id: proof?.id }); onDone(); }
    catch (e) { Alert.alert(tr('Error'), errMsg(e)); }
    setBusy(false);
  }
  return (
    <View style={{ gap: 14, backgroundColor: t.surface, borderRadius: radius.md, padding: 14 }}>
      <Text accessibilityRole="header" style={{ color: t.text, fontSize: 16, fontWeight: '700' }}>{thread.kind === 'advance' ? 'Record handover' : tr('Record payment')}</Text>
      <Field icon="cash-outline" label={`${tr('Amount')} (up to ${money(remaining, thread.currency)})`} placeholder="0.00" value={amount} onChangeText={setAmount} keyboardType="decimal-pad" />
      <Chips grid label="Paid by" options={[['cash', 'Cash', 'cash-outline'], ['bank_transfer', 'Bank', 'business-outline'], ['card', 'Card', 'card-outline'], ['wallet', 'Wallet', 'wallet-outline']]
        .map(([id, name, icon]) => ({ id, name, icon: icon as IconName }))} value={method} onChange={setMethod} />
      <Field label={tr('Reference no.')} placeholder="Optional" value={reference} onChangeText={setReference} />
      <DateField label={tr('Paid on')} value={paidOn} onChangeText={setPaidOn} />
      <Button kind="ghost" icon="attach" title={proof ? proof.name : 'Attach proof (optional)'} onPress={attachProof} />
      <Button icon="checkmark" title={tr('Record payment')} busy={busy} disabled={!(Number(amount) > 0) || !method} onPress={save} />
    </View>
  );
}


export default function ThreadScreen() {
  const { id, item: initialItem } = useLocalSearchParams<{ id: string; item?: string }>();
  const uid = useUserId();
  const t = useTheme();
  const tr = useT();
  const [thread, setThread] = useState<Thread | null>(null);
  const [msgs, setMsgs] = useState<Message[]>([]);
  const [text, setText] = useState('');
  const [editing, setEditing] = useState<null | { initial: Partial<FormValues>; confidence?: Record<string, AiField> }>(null);
  const [paying, setPaying] = useState(false);
  const [busy, setBusy] = useState(false);
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const [exporting, setExporting] = useState(false);
  const [asking, setAsking] = useState<{ to: Status; required: boolean } | null>(null);
  const [reason, setReason] = useState('');
  const [picked, setPicked] = useState<string | null>(null);
  const [error, setError] = useState('');
  const list = useRef<FlatList<Message>>(null);
  const { channel, role, ready } = useChannel(thread?.channel_id);
  const [viewing, setViewing] = useState<string | null>(null);
  const insets = useSafeAreaInsets();
  const [members, setMembers] = useState<Mentionable[]>([]);
  useEffect(() => {
    if (!thread?.channel_id) return;
    api<Member[]>('GET', `/channels/${thread.channel_id}/members`)
      .then(r => setMembers(r.filter(m => m.user_id !== uid).map(m => ({ id: m.user_id, name: m.profile?.full_name ?? '', email: m.profile?.email ?? '' }))))
      .catch(() => {});
  }, [thread?.channel_id, uid]);

  const loadThread = useCallback(async () => {
    try { const n = await api<Thread>('GET', `/threads/${id}`); setThread(o => (JSON.stringify(o) === JSON.stringify(n) ? o : n)); setError(''); } catch (e) { setError(errMsg(e)); }
  }, [id]);
  // a failed refresh keeps what's on screen; an unchanged one doesn't re-render
  const loadMsgs = useCallback(async () => { const n = await api<Message[]>('GET', `/threads/${id}/messages`).catch(() => null); if (n) setMsgs(o => (JSON.stringify(o) === JSON.stringify(n) ? o : n)); }, [id]);

  useEffect(() => {
    loadThread(); loadMsgs();
    // ponytail: 5s polling instead of push; swap for WebSocket/SSE if load or latency matters.
    const timer = setInterval(() => { loadThread(); loadMsgs(); }, 5000);
    return () => clearInterval(timer);
  }, [loadThread, loadMsgs]);

  if (!thread) return error ? <Empty icon="alert-circle-outline" title="Couldn't open this expense" hint={error} /> : <Skeleton rows={4} height={110} />;
  if (!ready) return <Skeleton rows={4} height={110} />; // so the buttons don't pop in after the page
  const isAuthor = thread.created_by === uid;
  const editable = canEditFields(thread.status, role, isAuthor);
  const actions = allowedTransitions(thread.status, role, isAuthor).filter(a => a.to !== 'paid'); // paid comes from payments
  const canPay = isApprover(role) && ['approved', 'unpaid'].includes(thread.status);
  const needsForm = editable && thread.amount == null; // nothing to approve yet: the only sensible step is filling it in
  const refresh = () => { loadThread(); loadMsgs(); };
  const paidPct = thread.amount ? Math.min(Number(thread.paid_total ?? 0) / Number(thread.amount), 1) : 0;

  /** Reopen, reject and ask-for-info need a reason: ask for it right there, not in the reply box. */
  async function transition(to: Status, reasonRequired?: boolean, reason?: string) {
    const note = (reason ?? text).trim();
    if (reason == null && (reasonRequired || to === 'rejected' || to === 'needs_info') && !note) { setAsking({ to, required: !!reasonRequired || to !== 'rejected' }); setReason(''); return; }
    if (to === 'closed' && !(await confirmAsync(tr('Close'), `Close "${thread!.title ?? 'this expense'}"? People can still read it, and an approver can reopen it with a reason.`, tr('Close'), tr('Cancel')))) return;
    if (to === 'submitted' && !(await okToSubmit(id, tr))) return;
    setBusy(true); setAsking(null);
    try { await api('POST', `/threads/${id}/transition`, { to, comment: note || null }); if (reason == null) setText(''); }
    catch (e) { Alert.alert(tr('Error'), errMsg(e)); }
    setBusy(false); refresh();
  }

  async function convertToForm() {
    setBusy(true);
    try {
      const r = await api<{ fields: Record<string, AiField>; category_id: string | null; line_items?: { description: string; amount: number | null }[] }>('POST', `/threads/${id}/extract`);
      const f = r.fields, val = (k: string) => f[k]?.value ?? null;
      const method = ['cash', 'bank_transfer', 'card', 'wallet'].includes(String(val('payment_method'))) ? String(val('payment_method')) : null;
      setEditing({
        confidence: f,
        initial: {
          title: (val('title') as string) ?? thread!.title, amount: val('amount') as number | null, currency: (val('currency') as string) ?? thread!.currency,
          expense_date: (val('expense_date') as string) ?? thread!.expense_date, vendor: val('vendor') as string | null,
          category_id: r.category_id, payment_method: method,
          line_items: r.line_items?.filter(i => i.description && i.amount != null).map(i => ({ description: i.description, qty: 1, amount: i.amount! })) || thread!.line_items,
          notes: [val('notes'), f.tax?.value != null ? `Tax: ${f.tax.value}` : null].filter(Boolean).join('\n') || null,
        },
      });
    } catch (e) {
      Alert.alert('AI', `${errMsg(e)}\n\nYou can fill the form manually.`);
      setEditing({ initial: thread! });
    }
    setBusy(false);
  }

  async function remove() {
    if (!(await confirmAsync('Delete this expense?', `"${thread?.title ?? thread?.vendor ?? 'This expense'}" and all its messages, receipts and payments will be removed for everyone. This cannot be undone.`, 'Delete', 'Cancel'))) return;
    try { await api('DELETE', `/threads/${id}`); router.back(); }
    catch (e) { Alert.alert(tr('Error'), errMsg(e)); }
  }

  async function sendComment() {
    const body = text.trim();
    if (!body) return;
    try {
      const r = await send('POST', `/threads/${id}/messages`, { id: uuid(), body, reply_to: replyTo?.id });
      setText(''); setReplyTo(null);
      if (r.queued) Alert.alert(tr('Offline: will sync when back online')); else { await loadMsgs(); setTimeout(() => list.current?.scrollToEnd(), 100); }
    } catch (e) { Alert.alert(tr('Error'), errMsg(e)); }
  }

  async function attach() {
    const res = await DocumentPicker.getDocumentAsync({ type: ['image/*', 'application/pdf'], multiple: true });
    if (res.canceled) return;
    setBusy(true);
    try { for (const f of res.assets) await uploadFile(id, f.uri, f.name, f.mimeType ?? 'application/octet-stream'); }
    catch (e) { Alert.alert(tr('Error'), errMsg(e)); }
    setBusy(false); loadMsgs();
  }

  async function react(m: Message, emoji: string) {
    setPicked(null);
    await api('POST', `/messages/${m.id}/react`, { emoji }).catch(e => Alert.alert(tr('Error'), errMsg(e)));
    loadMsgs();
  }

  if (editing && channel) {
    return (
      <Screen><KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'web' ? undefined : 'padding'} keyboardVerticalOffset={insets.top + 56}>
      <ScrollView contentContainerStyle={{ padding: 16, gap: 12, maxWidth: 640, width: '100%', alignSelf: 'center' }} keyboardShouldPersistTaps="handled">
        <Stack.Screen options={{ title: tr(editing.confidence ? 'Convert to form' : 'Edit') }} />
        {editing.confidence && (
          <View style={{ flexDirection: 'row', gap: 10, alignItems: 'center', backgroundColor: t.primarySoft, padding: 14, borderRadius: radius.md }}>
            <Ionicons name="sparkles" size={20} color={t.primaryDark} />
            <Text style={{ color: t.primaryDark, flex: 1, fontWeight: '600' }}>AI filled this form. Review highlighted fields, then save.</Text>
          </View>
        )}
        <ExpenseForm workspaceId={channel.workspace_id} baseCurrency={channel.base_currency} initial={editing.initial}
          confidence={editing.confidence} submitLabel={tr('Save changes')} onSubmit={async v => {
            try { await api('PATCH', `/threads/${id}`, { ...v, if_updated_at: thread!.updated_at, edit_note: editing.confidence ? 'converted' : 'edited' }); }
            catch (e) { return Alert.alert(tr('Error'), errMsg(e)); }
            setEditing(null); refresh();
          }} />
        <Button kind="text" title={tr('Cancel edit')} onPress={() => setEditing(null)} />
      </ScrollView>
      </KeyboardAvoidingView></Screen>
    );
  }

  const title = thread.title || thread.vendor || (thread.source_type === 'voice' ? 'Voice note' : thread.source_type === 'photo' ? 'Receipt photo' : tr('Draft'));
  // Voice/photo expenses: the author's opening media (and its transcript) is the body of post #1, chat-style, not a reply.
  const origin = new Set<string>();
  if (thread.source_type !== 'form') {
    for (const m of msgs) {
      const media = ['image', 'voice', 'file'].includes(m.type) && m.author_id === thread.created_by;
      const transcript = m.type === 'system' && /^(\S+ )?Transcri/.test(m.body ?? '');
      if (media || transcript) origin.add(m.id);
      else if (m.type === 'text') break; // the discussion has started
    }
  }
  const originMsgs = msgs.filter(m => origin.has(m.id));
  // evidence files live in the advance account, not in the discussion
  const evidence = new Set((thread.settlements ?? []).map(s => s.attachment_id));
  const shownMsgs = msgs.filter(m => !origin.has(m.id) && !(m.attachment_id && evidence.has(m.attachment_id)));
  const ids = new Set(shownMsgs.map(m => m.id));
  const root = (m: Message): string => { let r = m, n = 0; while (r.reply_to && ids.has(r.reply_to) && n++ < 50) r = shownMsgs.find(x => x.id === r.reply_to)!; return r.id; };
  const feed: (Message & { nested?: boolean })[] = [];
  for (const m of shownMsgs) if (!m.reply_to || !ids.has(m.reply_to)) {
    feed.push(m);
    for (const r of shownMsgs) if (r !== m && r.reply_to && ids.has(r.reply_to) && root(r) === m.id) feed.push({ ...r, nested: true });
  }
  const replies = feed.filter(m => m.type !== 'system').length;
  const myTurn = actions.length > 0 || canPay;
  const NEXT: Record<Status, [string, string]> = { // [your turn, someone else's turn]
    draft: ['Fill in the details, then submit it for approval.', 'Draft: the author has not submitted it yet.'],
    submitted: ['Review this expense: approve it, reject it or ask for info.', 'Submitted. Waiting for an approver.'],
    under_review: ['Approve it, reject it or ask for more info.', 'Under review by an approver.'],
    needs_info: ['The approver needs more info. Reply below or edit, then submit again.', 'Waiting for the author to add the info asked for.'],
    approved: ['Approved. Record the payment when it is paid.', 'Approved. Waiting for payment.'],
    unpaid: ['Approved but unpaid. Record the payment when it is paid.', 'Approved. Waiting for payment.'],
    paid: ['Paid in full. Close it when nothing else is needed.', 'Paid in full.'],
    rejected: ['Rejected. You can reopen it with a reason.', 'Rejected.'],
    closed: ['Closed. Reopen it if something changed.', 'Closed.'],
  };
  const isAdvance = thread.kind === 'advance';
  const canAccount = isAdvance && (isApprover(role) || (thread.assigned_to ?? thread.created_by) === uid);
  const owing = (thread.balance?.outstanding ?? 0) > 0.005;
  const nextStep = !isAdvance || !['approved', 'unpaid', 'paid'].includes(thread.status) ? NEXT[thread.status][myTurn ? 0 : 1]
    : thread.status === 'approved' ? (canPay ? 'Approved. Hand over the money, then record it.' : 'Approved. Waiting for the handover.')
    : (thread.balance?.pending ?? 0) > 0 && isApprover(role) ? 'Review the evidence below: accept or reject each item.'
    : (thread.balance?.outstanding ?? 0) < -0.005 ? (isApprover(role) ? 'The holder spent more than was given. Record the amount paid back to them.' : 'You spent more than you were given. Waiting for the amount to be paid back.')
    : owing ? (canAccount ? 'Add evidence for what was spent, or record cash returned.' : 'Waiting for the holder to provide evidence.')
    : isApprover(role) ? 'Everything is accounted for. Review the evidence, then close.' : 'Everything is accounted for. Waiting for an approver to close.';
  const statusText = (s: string | null) => (s ?? '').replace(/\b(draft|submitted|under_review|approved|rejected|needs_info|unpaid|paid|closed)\b/g,
    k => tr(LABEL[k as Status]));
  const details = ([
    ['person-outline', 'Given to', isAdvance ? thread.holder?.full_name ?? thread.author?.full_name : null],
    ['alarm-outline', 'Evidence due', isAdvance ? thread.due_date : null],
    ['storefront-outline', 'Vendor', thread.vendor],
    ['pricetag-outline', 'Category', thread.category?.name],
    ['calendar-outline', 'Date', thread.expense_date],
    ['card-outline', 'Payment', thread.payment_method?.replace('_', ' ')],
    ['folder-outline', 'Tag', thread.tag],
    ['alarm-outline', 'Due', isAdvance ? null : thread.due_date],
    ['swap-horizontal', 'Rate', thread.fx_rate && thread.currency !== thread.base_currency ? `1 ${thread.currency} = ${thread.fx_rate} ${thread.base_currency}` : null],
  ] as [IconName, string, string | null | undefined][]).filter((d): d is [IconName, string, string] => !!d[2]);
  const Summary = (
    <View style={{ gap: 14, paddingBottom: 4 }}>
      <View style={{ borderRadius: 24, ...shadow(t) }}>
        <View style={{ padding: 16, gap: 12, borderBottomWidth: 1, borderColor: t.border }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <Avatar name={thread.author?.full_name ?? '?'} size={36} />
            <View style={{ flex: 1 }}>
              <Text style={{ color: t.text, fontWeight: '700' }} numberOfLines={1}>{thread.author?.full_name}</Text>
              <Text style={{ color: t.muted, fontSize: 12 }} numberOfLines={1}>{isAdvance ? 'Advance · ' : ''}{ago(thread.created_at)}{channel ? ` · #${channel.name}` : ''}</Text>
            </View>
            <StatusPill status={thread.status} advance={thread.kind === 'advance'} />
          </View>
          <View style={{ gap: 2 }}>
            <Text accessibilityRole="header" style={{ color: t.text, fontSize: 18, fontWeight: '600' }}>{title}</Text>
            {thread.amount != null
              ? <Text style={{ color: t.text, fontSize: 32, fontWeight: '800', letterSpacing: -0.5, fontVariant: ['tabular-nums'] }} numberOfLines={1} adjustsFontSizeToFit>{money(thread.amount, thread.currency)}</Text>
              : <Text style={{ color: t.warn, fontSize: 14, fontWeight: '600' }}>No amount yet</Text>}
          </View>
        </View>
        <View style={{ padding: 16, gap: 14 }}>
        {originMsgs.length > 0 && (
          <View style={{ gap: 10 }}>
            {originMsgs.map(m => {
              const url = m.attachment?.url;
              if (m.type === 'system') return (
                <View key={m.id} style={{ backgroundColor: t.surface, borderRadius: radius.md, padding: 12, gap: 4 }}>
                  <Text style={{ color: t.muted, fontSize: 12, fontWeight: '700' }}>{(m.body ?? '').split(':')[0].replace(/^\S+ (?=Transcri)/, '')}</Text>
                  <Text style={{ color: t.text, fontSize: 15, lineHeight: 22 }}>{(m.body ?? '').split(':').slice(1).join(':').trim()}</Text>
                </View>
              );
              if (m.type === 'image' && url) return (
                <Press key={m.id} accessibilityRole="imagebutton" accessibilityLabel={`Open receipt ${m.body ?? ''}`} onPress={() => setViewing(url)}>
                  <Image source={{ uri: url }} style={{ width: '100%', aspectRatio: 4 / 3, borderRadius: radius.md, backgroundColor: t.surface }} resizeMode="cover" />
                </Press>
              );
              if (m.type === 'voice' && url) return (
                <View key={m.id} style={{ backgroundColor: t.surface, borderRadius: radius.md, padding: 10 }}><VoicePlayer url={url} mine={false} /></View>
              );
              return url ? (
                <Press key={m.id} accessibilityRole="link" onPress={() => openFile(url, m.attachment?.mime ?? 'application/pdf', m.body ?? 'attachment.pdf')}
                  style={{ flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: t.surface, padding: 12, borderRadius: radius.md, minHeight: 48 }}>
                  <Ionicons name="document-text" size={24} color={t.danger} />
                  <Text style={{ color: t.text, fontWeight: '600', flex: 1 }} numberOfLines={1}>{m.body}</Text>
                  <Ionicons name="open-outline" size={18} color={t.muted} />
                </Press>
              ) : null;
            })}
          </View>
        )}
        <>
          {details.length > 0 && (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', rowGap: 14 }}>
              {details.map(([icon, label, value]) => (
                <View key={label} style={{ width: '50%', flexDirection: 'row', gap: 8, paddingRight: 8 }}>
                  <Ionicons name={icon} size={16} color={t.primary} style={{ marginTop: 1 }} />
                  <View style={{ flex: 1 }}>
                    <Text style={{ color: t.muted, fontSize: 12 }}>{label}</Text>
                    <Text style={{ color: t.text, fontSize: 14, fontWeight: '600' }}>{value}</Text>
                  </View>
                </View>
              ))}
            </View>
          )}
          {!!thread.line_items?.length && (
            <LineItems initialItem={initialItem} thread={thread} msgs={msgs} onChanged={refresh} uid={uid} isOwner={role === 'owner'} names={Object.fromEntries(members.map(m => [m.id, m.name || m.email]))} canSplit={editable && !['approved', 'unpaid', 'paid'].includes(thread.status)} canChat={canComment(role) && thread.status !== 'closed'}
              canDecide={isApprover(role) && !isAuthor && ['submitted', 'under_review'].includes(thread.status)} />
          )}
          {thread.notes ? <Text style={{ color: t.text, fontSize: 15, lineHeight: 22 }}>{thread.notes}</Text> : null}
          {isAdvance && thread.balance && (
            <AdvancePanel thread={thread} canAct={canAccount} canReview={isApprover(role)} uid={uid} isOwner={role === 'owner'} onChanged={refresh}
              onOpen={s => { if (s.attachment) { if (s.attachment.mime.startsWith('image/')) setViewing(s.attachment.url); else openFile(s.attachment.url, s.attachment.mime, s.description + '.pdf'); } }} />
          )}
          {!!thread.paid_total && thread.kind !== 'advance' && (
            <View style={{ gap: 6 }}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                <Text style={{ color: t.muted, fontSize: 12, fontWeight: '600' }}>{tr('Paid so far')}</Text>
                <Text style={{ color: t.text, fontSize: 12, fontWeight: '700' }}>{money(thread.paid_total, thread.currency)} / {money(thread.amount, thread.currency)}</Text>
              </View>
              <View style={{ height: 8, borderRadius: 4, backgroundColor: t.surface }}>
                <View style={{ height: 8, borderRadius: 4, width: `${paidPct * 100}%`, backgroundColor: STATUS_COLOR.paid }} />
              </View>
            </View>
          )}
          {!!thread.approvals?.length && (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <Ionicons name="shield-checkmark" size={14} color={STATUS_COLOR.approved} />
              <Text style={{ color: t.muted, fontSize: 12 }}>Approved by {thread.approvals.map(a => `${a.full_name} (${a.role})`).join(' → ')}</Text>
            </View>
          )}
          {needsForm ? (
            <View style={{ gap: 10, padding: 14, borderRadius: radius.md, backgroundColor: t.primarySoft }}>
              <Text style={{ color: t.primaryDark, fontWeight: '700', fontSize: 15 }}>Next: add the amount and details</Text>
              <Text style={{ color: t.primaryDark, fontSize: 13 }}>
                {channel?.ai.extract ? 'Let AI read the receipt or voice note, then check what it filled in.' : `Look at the ${thread.source_type === 'voice' ? 'voice note' : 'receipt'} above and type what it shows. When it's saved, submit it for approval.`}
              </Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                {channel?.ai.extract && <Button small icon="sparkles" title="Read it with AI" busy={busy} onPress={convertToForm} />}
                <Button small kind={channel?.ai.extract ? 'ghost' : 'primary'} icon="create-outline" title="Fill in the details" onPress={() => setEditing({ initial: thread })} />
              </View>
            </View>
          ) : (
          <View accessibilityLiveRegion="polite" style={{ flexDirection: 'row', gap: 10, alignItems: 'center', padding: 12, borderRadius: radius.md,
            backgroundColor: myTurn ? t.primarySoft : t.surface }}>
            <Ionicons name={myTurn ? 'arrow-forward-circle' : 'time-outline'} size={20} color={myTurn ? t.primaryDark : t.muted} />
            <Text style={{ color: myTurn ? t.primaryDark : t.text, fontSize: 14, flex: 1, fontWeight: myTurn ? '700' : '500' }}>{nextStep}</Text>
          </View>
          )}
          {!needsForm && (actions.length > 0 || canPay || editable) && (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, borderTopWidth: 1, borderColor: t.border, paddingTop: 12 }}>
              {actions.map(a => {
                const act = thread.status === 'closed' ? { label: 'Reopen', icon: 'refresh' as IconName } : ACTION[a.to] ?? { label: LABEL[a.to], icon: 'arrow-forward' as IconName };
                return <Button key={a.to} small busy={busy} icon={act.icon} kind={a.to === 'rejected' ? 'danger' : a.to === 'approved' || a.to === 'submitted' ? 'primary' : 'ghost'}
                  title={tr(act.label)} style={{ flexGrow: 1 }} onPress={() => transition(a.to, a.reasonRequired)} />;
              })}
              {canPay && <Button small kind={paying ? 'primary' : 'ghost'} icon="cash" title={isAdvance ? 'Record handover' : tr('Record payment')} style={{ flexGrow: 1 }} onPress={() => setPaying(!paying)} />}
              {editable && <Button small kind="ghost" icon="create-outline" title={tr('Edit')} style={{ flexGrow: 1 }} onPress={() => setEditing({ initial: thread })} />}
            </View>
          )}
          {paying && canPay && <PaymentForm thread={thread} onDone={() => { setPaying(false); refresh(); }} />}
        </>
        </View>
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 4 }}>
        <Ionicons name="chatbubbles-outline" size={16} color={t.muted} />
        <Text style={{ color: t.muted, fontSize: 13, fontWeight: '700', }}>
          {replies === 1 ? '1 reply' : `${replies} replies`}
        </Text>
        <View style={{ flex: 1, height: 1, backgroundColor: t.border }} />
      </View>
    </View>
  );

  return (
    <Screen><KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'web' ? undefined : 'padding'} keyboardVerticalOffset={insets.top + 56}>
      <ImageViewer url={viewing} onClose={() => setViewing(null)} />
      {(() => { const m = msgs.find(x => x.id === picked); return (
        <BottomSheet visible={!!m} onClose={() => setPicked(null)}>
          {m && <View style={{ backgroundColor: t.primary, borderRadius: radius.md, padding: 12 }}><Text style={{ color: t.primaryText }} numberOfLines={3}>{m.body}</Text></View>}
          <Text style={{ color: t.text, fontWeight: '700' }}>React</Text>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
            {REACTIONS.map(e => <Press key={e} onPress={() => m && react(m, e)} accessibilityLabel={`React ${e}`} style={{ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' }}><Text style={{ fontSize: 26 }}>{e}</Text></Press>)}
          </View>
          <Press accessibilityRole="button" onPress={() => { if (m) setReplyTo(m); setPicked(null); }} style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', minHeight: 48 }}>
            <Text style={{ color: t.text, fontSize: 15 }}>{tr('Reply')}</Text><Ionicons name="arrow-undo-outline" size={20} color={t.text} />
          </Press>
        </BottomSheet>); })()}
      <Stack.Screen options={{ headerTitle: () => (
        <View>
          <Text style={{ color: t.text, fontWeight: '800', fontSize: 16 }} numberOfLines={1}>{title}</Text>
          <Text style={{ color: t.muted, fontSize: 12 }}>{channel ? `#${channel.name} · ` : ''}{replies} {replies === 1 ? 'reply' : 'replies'}</Text>
        </View>),
        // channel owners and workspace admins
        headerRight: () => (
          <View style={{ flexDirection: 'row' }}>
            <IconButton name="download-outline" label={tr('Export PDF or Excel')} onPress={() => setExporting(true)} />
            {channel?.can_delete && <IconButton name="trash-outline" label="Delete this expense" color={t.danger} onPress={remove} />}
          </View>) }} />
      <BottomSheet visible={exporting} onClose={() => setExporting(false)}>
        <ReportsCard title={tr('Export this expense')} filters={{ thread: id }} hint={thread.title ?? thread.vendor ?? ''} />
      </BottomSheet>
      <BottomSheet visible={!!asking} onClose={() => setAsking(null)}>
        {asking && <>
          <Text accessibilityRole="header" style={{ color: t.text, fontSize: 18, fontWeight: '800' }}>
            {{ under_review: 'Reopen this expense', rejected: 'Reject this expense', needs_info: 'Ask for more information' }[asking.to as string] ?? tr(LABEL[asking.to])}
          </Text>
          <Text style={{ color: t.muted, fontSize: 14 }}>
            {asking.to === 'needs_info' ? 'Say what is missing. The author gets it as a notification and can fix it.' : asking.to === 'rejected' ? 'The author sees this reason. It is saved with the decision.' : 'Say what changed. The reason is saved in the history.'}
          </Text>
          <Field autoFocus multiline label={asking.required ? 'Reason (required)' : 'Reason'} value={reason} onChangeText={setReason}
            placeholder={asking.to === 'needs_info' ? 'Please attach the fuel receipt' : asking.to === 'rejected' ? 'Not a business expense' : 'Wrong amount was entered'} />
          <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 8 }}>
            <Button small kind="text" title={tr('Cancel')} onPress={() => setAsking(null)} />
            <Button small kind={asking.to === 'rejected' ? 'danger' : 'primary'} busy={busy} disabled={asking.required && !reason.trim()}
              title={{ under_review: 'Reopen', rejected: 'Reject', needs_info: 'Send request' }[asking.to as string] ?? 'OK'}
              onPress={() => transition(asking.to, asking.required, reason)} />
          </View>
        </>}
      </BottomSheet>
      <OutboxBanner />
      <View style={{ flex: 1, width: '100%', maxWidth: 860, alignSelf: 'center' }}>
        <FlatList
          ref={list}
          data={feed}
          keyExtractor={m => m.id}
          ListHeaderComponent={Summary}
          ListFooterComponent={replies === 0 ? (
            <View style={{ alignItems: 'center', padding: 24, gap: 6 }}>
              <Ionicons name="chatbubble-ellipses-outline" size={28} color={t.faint} />
              <Text style={{ color: t.muted, fontWeight: '600' }}>No replies yet</Text>
              <Text style={{ color: t.faint, fontSize: 13 }}>Ask a question or add a note below.</Text>
            </View>) : undefined}
          contentContainerStyle={{ gap: 10, padding: 12, paddingBottom: 24 }}
          renderItem={({ item: m }) => {
            if (m.type === 'system') return (
              <View style={{ alignSelf: 'center', maxWidth: '92%', backgroundColor: t.surface, borderRadius: radius.md, paddingHorizontal: 12, paddingVertical: 6 }}>
                <Text style={{ color: t.muted, fontSize: 12, textAlign: 'center' }}>{statusText(m.body)} · {ago(m.created_at)}</Text>
                {/^Transcription failed/.test(m.body ?? '') && m.id === [...msgs].reverse().find(x => /^Transcription failed/.test(x.body ?? ''))?.id && (
                  <Button small kind="text" icon="refresh" title="Try again" onPress={() => api('POST', `/threads/${id}/transcribe-again`).then(loadMsgs).catch(e => Alert.alert(tr('Error'), errMsg(e)))} />
                )}
              </View>
            );
            const mine = m.author_id === uid;
            const url = m.attachment?.url;
            return (
              <View style={{ flexDirection: 'row', gap: 10, marginLeft: m.nested ? 44 : 0, marginTop: m.nested ? -6 : 0 }}>
                <Avatar name={m.author?.full_name ?? '?'} size={m.nested ? 26 : 34} />
                <View style={{ flex: 1, gap: 2 }}>
                <View style={{ backgroundColor: mine ? t.primarySoft : t.card, borderRadius: radius.lg, borderTopLeftRadius: 6, padding: 12, gap: 6, ...(mine ? {} : shadow(t)), shadowOpacity: mine ? 0 : 0.05 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 8 }}>
                    <Text style={{ color: t.text, fontWeight: '700', flex: 1 }} numberOfLines={1}>{mine ? 'You' : m.author?.full_name}</Text>
                    <Text style={{ color: t.muted, fontSize: 12 }}>{ago(m.created_at)}</Text>
                  </View>
                  {m.item_id && (
                    <Text style={{ color: t.primary, fontSize: 11, fontWeight: '700' }}>On item · {thread.line_items?.find(i => i.id === m.item_id)?.description ?? 'removed item'}</Text>
                  )}
                  {m.reply && !m.nested && (
                    <View style={{ paddingHorizontal: 10, paddingVertical: 6, backgroundColor: t.primarySoft, borderRadius: 8, gap: 2 }}>
                      <Text style={{ color: t.primaryDark, fontSize: 11, fontWeight: '700' }}><Ionicons name="return-down-forward" size={11} /> {tr('Reply')} · {m.reply.author ?? ''}</Text>
                      <Text style={{ color: t.text, fontSize: 12 }} numberOfLines={2}>{m.reply.body}</Text>
                    </View>
                  )}
                  {m.type === 'image' && url ? (
                    <Press accessibilityRole="imagebutton" accessibilityLabel={`Open image ${m.body}`} onPress={() => setViewing(url)}>
                      <Image source={{ uri: url }} style={{ width: 240, height: 240, borderRadius: 14 }} resizeMode="cover" />
                    </Press>
                  ) : m.type === 'voice' && url ? <VoicePlayer url={url} mine={mine} />
                    : m.type === 'file' && url ? (
                    <Press accessibilityRole="link" onPress={() => openFile(url, m.attachment?.mime ?? 'application/pdf', m.body ?? 'attachment.pdf')}
                      style={{ flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: t.surface, padding: 10, borderRadius: 12 }}>
                      <Ionicons name="document" size={26} color={t.danger} />
                      <Text style={{ color: t.text, fontWeight: '600', flexShrink: 1 }} numberOfLines={1}>{m.body}</Text>
                    </Press>
                  ) : <MentionText body={m.body ?? ''} style={{ color: t.text, fontSize: 15, lineHeight: 22 }} />}
                </View>
                  <View style={{ flexDirection: 'row', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                    {Object.entries(m.reactions ?? {}).map(([e, users]) => (
                      <Press key={e} onPress={() => canComment(role) && react(m, e)} accessibilityLabel={`${e} ${users.length}`}
                        style={{ backgroundColor: users.includes(uid) ? t.primarySoft : t.card, borderRadius: radius.pill, paddingHorizontal: 7, paddingVertical: 2,
                          borderWidth: 1, borderColor: t.border }}>
                        <Text style={{ fontSize: 12, color: t.text }}>{e} {users.length}</Text>
                      </Press>
                    ))}
                    {canComment(role) && <>
                      <Press accessibilityRole="button" accessibilityLabel="Add reaction" onPress={() => setPicked(picked === m.id ? null : m.id)}
                        hitSlop={8} style={{ minWidth: 40, minHeight: 40, alignItems: 'center', justifyContent: 'center' }}><Ionicons name="happy-outline" size={20} color={t.muted} /></Press>
                      <Press accessibilityRole="button" onPress={() => setReplyTo(m)} hitSlop={8} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 40, paddingHorizontal: 8 }}>
                        <Ionicons name="arrow-undo-outline" size={16} color={t.primary} />
                        <Text style={{ color: t.primary, fontWeight: '700', fontSize: 13 }}>{tr('Reply')}</Text>
                      </Press>
                    </>}
                  </View>
                </View>
              </View>
            );
          }}
        />
        {canComment(role) && !paying && !picked && (
          <Composer value={text} onChange={setText} onSend={sendComment} members={members}
            onAttach={thread.status !== 'closed' ? attach : undefined}
            placeholder={tr('Write a reply')}
            replyTo={replyTo ? { author: replyTo.author?.full_name ?? '', body: replyTo.body ?? '' } : null} onCancelReply={() => setReplyTo(null)} />
        )}
      </View>
    </KeyboardAvoidingView></Screen>
  );
}
