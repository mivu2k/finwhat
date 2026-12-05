// Line items as their own threads: a roll-up of decisions, a status per item, and a sheet per item
// with its chat and the approver's approve / reject / ask buttons.
import { useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { api, errMsg, uuid, type ItemStatus, type LineItem, type Message, type Thread } from '../lib/api';
import { Press, Alert, BottomSheet, Button, Field, amountText, ago, mix, money, radius, useIsDark, useTheme } from '../lib/ui';

export const ITEM_LABEL: Record<ItemStatus, string> = { pending: 'Waiting', approved: 'Approved', rejected: 'Rejected', needs_info: 'Needs info' };
const ITEM_COLOR: Record<ItemStatus, string> = { pending: '#64748B', approved: '#059669', rejected: '#E11D48', needs_info: '#EA580C' };
const statusOf = (i: LineItem): ItemStatus => i.status ?? 'pending';

function ItemPill({ status }: { status: ItemStatus }) {
  const base = ITEM_COLOR[status], c = useIsDark() ? mix(base, '#FFFFFF', 0.45) : mix(base, '#000000', 0.25); // lifted to read on dark glass
  return (
    <View accessibilityLabel={`Item ${ITEM_LABEL[status]}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: base + '2E', borderRadius: radius.pill, paddingHorizontal: 8, paddingVertical: 2 }}>
      <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: c }} />
      <Text style={{ color: c, fontSize: 11, fontWeight: '700' }}>{ITEM_LABEL[status]}</Text>
    </View>
  );
}

/** "2 of 3 approved" plus a bar split by decision; widths are item amounts. */
function Rollup({ items, currency }: { items: LineItem[]; currency: string }) {
  const t = useTheme();
  const total = items.reduce((s, i) => s + i.qty * i.amount, 0) || 1;
  const by = (st: ItemStatus) => items.filter(i => statusOf(i) === st);
  const approved = by('approved');
  const parts = (['approved', 'needs_info', 'pending', 'rejected'] as ItemStatus[]).map(st => ({ st, sum: by(st).reduce((s, i) => s + i.qty * i.amount, 0) })).filter(p => p.sum > 0);
  return (
    <View style={{ gap: 6 }}>
      <Text style={{ color: t.text, fontWeight: '700' }}>
        {approved.length} of {items.length} approved
        <Text style={{ color: t.muted, fontWeight: '400' }}>{parts.filter(p => p.st !== 'approved').map(p => ` · ${by(p.st).length} ${ITEM_LABEL[p.st].toLowerCase()}`).join('')}</Text>
      </Text>
      <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ flexDirection: 'row', height: 6, borderRadius: 3, overflow: 'hidden', backgroundColor: t.border, gap: 2 }}>
        {parts.map(p => <View key={p.st} style={{ flex: p.sum / total, backgroundColor: ITEM_COLOR[p.st] }} />)}
      </View>
      {approved.length > 0 && approved.length < items.length && (
        <Text style={{ color: t.muted, fontSize: 12 }}>{money(approved.reduce((s, i) => s + i.qty * i.amount, 0), currency)} approved so far</Text>
      )}
    </View>
  );
}

export function LineItems({ thread, msgs, canDecide: canDecideAny, canChat, canSplit, onChanged, names = {}, uid, isOwner, initialItem }: {
  thread: Thread; msgs: Message[]; canDecide: boolean; canChat: boolean; canSplit?: boolean; onChanged: () => void;
  names?: Record<string, string>; uid?: string; isOwner?: boolean; initialItem?: string;
}) {
  // an item routed to a named approver is theirs to decide (the owner can always step in)
  const routedName = (i: LineItem) => (i.approver_id ? (i.approver_id === uid ? 'you' : names[i.approver_id] ?? 'another approver') : null);
  const mayDecide = (i: LineItem) => canDecideAny && (!i.approver_id || i.approver_id === uid || !!isOwner);
  const t = useTheme();
  const items = thread.line_items ?? [];
  const [open, setOpen] = useState<string | null>(initialItem ?? null); // a report row opens its item directly
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [parts, setParts] = useState<{ description: string; amount: string }[] | null>(null); // split editor
  const item = items.find(i => i.id === open);
  const canDecide = !!item && mayDecide(item);
  const chat = msgs.filter(m => m.item_id && m.item_id === open);
  const hasIds = items.every(i => i.id);

  async function decide(status: ItemStatus) {
    const reason = text.trim();
    if ((status === 'rejected' || status === 'needs_info') && !reason) return Alert.alert('Write the reason in the box first');
    setBusy(true);
    try { await api('POST', `/threads/${thread.id}/items/${open}/decision`, { status, reason: reason || null }); setText(''); onChanged(); }
    catch (e) { Alert.alert('Error', errMsg(e)); }
    setBusy(false);
  }
  async function split() {
    setBusy(true);
    try {
      await api('POST', `/threads/${thread.id}/items/${open}/split`, { parts: parts!.map(p => ({ description: p.description.trim(), amount: Number(p.amount.replace(/,/g, '')) })) });
      setParts(null); setOpen(null); onChanged();
    } catch (e) { Alert.alert('Error', errMsg(e)); }
    setBusy(false);
  }
  async function say() {
    const body = text.trim();
    if (!body) return;
    setBusy(true);
    try { await api('POST', `/threads/${thread.id}/messages`, { id: uuid(), body, item_id: open }); setText(''); onChanged(); }
    catch (e) { Alert.alert('Error', errMsg(e)); }
    setBusy(false);
  }

  return (
    <View accessibilityLabel={`${items.length} line items`} style={{ borderRadius: radius.md, backgroundColor: t.surface, padding: 12, gap: 10 }}>
      <Rollup items={items} currency={thread.currency} />
      {items.map((i, n) => {
        const count = msgs.filter(m => m.item_id && m.item_id === i.id).length;
        return (
          <Press key={i.id ?? n} disabled={!hasIds} onPress={() => { setOpen(i.id!); setText(''); setParts(null); }} accessibilityRole="button"
            accessibilityLabel={`${i.description}, ${money(i.qty * i.amount, thread.currency)}, ${ITEM_LABEL[statusOf(i)]}`}
            style={({ pressed }) => ({ flexDirection: 'row', gap: 10, alignItems: 'center', backgroundColor: t.card, borderRadius: radius.sm, padding: 10, minHeight: 52, opacity: pressed ? 0.8 : 1 })}>
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={{ color: t.text, fontSize: 14, fontWeight: '600', textDecorationLine: statusOf(i) === 'rejected' ? 'line-through' : 'none' }}>
                {i.description}{i.qty !== 1 ? <Text style={{ color: t.muted, fontWeight: '400' }}>  {i.qty} × {amountText(Number(i.amount))}</Text> : null}
              </Text>
              <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <ItemPill status={statusOf(i)} />
                {i.category_name ? <Text style={{ color: t.muted, fontSize: 12 }}>{i.category_name}</Text> : null}
                {routedName(i) && <Text style={{ color: t.muted, fontSize: 12 }}><Ionicons name="person-outline" size={11} /> {routedName(i)}</Text>}
                {count > 0 && <Text style={{ color: t.muted, fontSize: 12 }}><Ionicons name="chatbubble-outline" size={11} /> {count}</Text>}
              </View>
              {i.reason ? <Text style={{ color: t.muted, fontSize: 12 }} numberOfLines={2}>{i.reason}</Text> : null}
            </View>
            <Text style={{ color: t.text, fontSize: 14, fontWeight: '700', fontVariant: ['tabular-nums'] }}>{money(i.qty * i.amount, thread.currency)}</Text>
            {hasIds && <Ionicons name="chevron-forward" size={16} color={t.faint} />}
          </Press>
        );
      })}
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', paddingTop: 8, borderTopWidth: 1, borderColor: t.border }}>
        <Text style={{ color: t.text, fontWeight: '700' }}>Total · {items.length} items</Text>
        <Text style={{ color: t.text, fontWeight: '800', fontVariant: ['tabular-nums'] }}>{money(thread.amount, thread.currency)}</Text>
      </View>

      <BottomSheet visible={!!item} onClose={() => setOpen(null)}>
        {item && <>
          <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10 }}>
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={{ color: t.text, fontSize: 18, fontWeight: '800' }}>{item.description}</Text>
              <ItemPill status={statusOf(item)} />
            </View>
            <Text style={{ color: t.text, fontSize: 18, fontWeight: '800', fontVariant: ['tabular-nums'] }}>{money(item.qty * item.amount, thread.currency)}</Text>
          </View>
          {item.reason ? <Text style={{ color: t.muted }}>Reason: {item.reason}</Text> : null}
          {routedName(item) && <Text style={{ color: t.muted }}>Routed to {routedName(item)} by the channel’s routing rules.</Text>}
          {parts && (() => {
            const whole = item.qty * item.amount, left = Math.round((whole - parts.reduce((a, p) => a + (Number(p.amount.replace(/,/g, '')) || 0), 0)) * 100) / 100;
            const ok = parts.every(p => p.description.trim() && Number(p.amount) > 0) && left === 0;
            return (
              <View style={{ gap: 8, backgroundColor: t.surface, borderRadius: radius.sm, padding: 10 }}>
                <Text style={{ color: t.text, fontWeight: '700' }}>Split into parts</Text>
                {parts.map((p, n) => (
                  <View key={n} style={{ flexDirection: 'row', gap: 8 }}>
                    <View style={{ flex: 2 }}><Field value={p.description} placeholder={n ? 'Warranty' : 'Hardware'} accessibilityLabel={`Part ${n + 1} description`}
                      onChangeText={x => setParts(ps => ps!.map((q, k) => (k === n ? { ...q, description: x } : q)))} /></View>
                    <View style={{ flex: 1 }}><Field value={p.amount} placeholder="0.00" keyboardType="decimal-pad" inputMode="decimal" accessibilityLabel={`Part ${n + 1} amount`}
                      onChangeText={x => setParts(ps => ps!.map((q, k) => (k === n ? { ...q, amount: x.replace(/[^\d.,]/g, '') } : q)))} /></View>
                  </View>
                ))}
                <Text style={{ color: left === 0 ? t.muted : t.warn, fontSize: 13 }}>{left === 0 ? 'Parts add up to the item.' : `${money(Math.abs(left), thread.currency)} ${left > 0 ? 'still to allocate' : 'too much'}`}</Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                  <Button small kind="text" icon="add" title="Add part" onPress={() => setParts(ps => [...ps!, { description: '', amount: left > 0 ? left.toFixed(2) : '' }])} />
                  <Button small kind="text" title="Cancel" onPress={() => setParts(null)} />
                  <Button small icon="git-branch-outline" title="Split" disabled={!ok} busy={busy} onPress={split} />
                </View>
              </View>
            );
          })()}
          <ScrollView style={{ maxHeight: 260 }} contentContainerStyle={{ gap: 8 }}>
            {chat.length === 0 && <Text style={{ color: t.faint }}>No messages on this item yet.</Text>}
            {chat.map(m => (
              <View key={m.id} style={{ backgroundColor: t.surface, borderRadius: radius.sm, padding: 10, gap: 2 }}>
                <Text style={{ color: t.muted, fontSize: 12 }}>{m.author?.full_name ?? 'System'} · {ago(m.created_at)}</Text>
                <Text style={{ color: t.text }}>{m.body}</Text>
              </View>
            ))}
          </ScrollView>
          {(canChat || canDecide) && (
            <Field value={text} onChangeText={setText} placeholder={canDecide ? 'Ask a question, or the reason to reject' : 'Reply about this item'} multiline accessibilityLabel="Message about this item" />
          )}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {canChat && <Button small kind="ghost" icon="chatbubble-outline" title="Send" onPress={say} busy={busy} disabled={!text.trim()} />}
            {canSplit && !parts && <Button small kind="ghost" icon="git-branch-outline" title="Split" onPress={() => setParts([{ description: item.description, amount: '' }, { description: '', amount: '' }])} />}
            {canDecide && statusOf(item) !== 'approved' && <Button small icon="checkmark-circle" title="Approve item" onPress={() => decide('approved')} busy={busy} />}
            {canDecide && statusOf(item) !== 'needs_info' && <Button small kind="ghost" icon="help-circle" title="Needs info" onPress={() => decide('needs_info')} busy={busy} />}
            {canDecide && statusOf(item) !== 'rejected' && <Button small kind="danger" icon="close-circle" title="Reject item" onPress={() => decide('rejected')} busy={busy} />}
            {canDecide && statusOf(item) !== 'pending' && <Button small kind="text" title="Undo decision" onPress={() => decide('pending')} busy={busy} />}
          </View>
        </>}
      </BottomSheet>
    </View>
  );
}
