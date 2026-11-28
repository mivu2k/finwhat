// Spreadsheet entry: one row = one expense or advance. Save creates every filled row as its own thread.
import { useCallback, useState } from 'react';
import { Platform, Pressable, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect } from 'expo-router';
import { api, errMsg, send, uuid } from '../lib/api';
import type { Role } from '../lib/workflow';
import { Alert, BottomSheet, Button, DateField, Sheet, amountText, radius, useTheme, type IconName } from '../lib/ui';

type Row = { key: string; kind: 'expense' | 'advance'; date: string; title: string; vendor: string; category_id: string | null; amount: string; method: string | null };
const METHODS: [string, string][] = [['cash', 'Cash'], ['bank_transfer', 'Bank'], ['card', 'Card'], ['wallet', 'Wallet']];
const today = () => new Date().toISOString().slice(0, 10);
const blank = (prev?: Row): Row => ({ key: uuid(), kind: prev?.kind ?? 'expense', date: prev?.date ?? today(), title: '', vendor: '', category_id: prev?.category_id ?? null, amount: '', method: prev?.method ?? null });
const num = (x: string) => Number(x.replace(/,/g, ''));
const filled = (r: Row) => !!(r.title.trim() || r.vendor.trim() || r.amount);
const problemOf = (r: Row) => !(num(r.amount) > 0) ? 'amount' : !r.title.trim() ? 'description' : '';

export function ExpenseSheet({ channelId, workspaceId, currency, onDone, role, uid }: { channelId: string; workspaceId: string; currency: string; onDone: () => void; role: Role; uid: string }) {
  const t = useTheme();
  const [rows, setRows] = useState<Row[]>([blank()]); // a new empty line appears as soon as the last one is used
  const [cats, setCats] = useState<{ id: string; name: string }[]>([]);
  const [pick, setPick] = useState<null | { key: string; col: 'category_id' | 'method' }>(null);
  const [busy, setBusy] = useState(false);
  const [dateFor, setDateFor] = useState<string | null>(null);
  useFocusEffect(useCallback(() => { api('GET', `/workspaces/${workspaceId}/categories`).then(setCats).catch(() => {}); }, [workspaceId]));

  const set = (key: string, patch: Partial<Row>) => setRows(rs => {
    const next = rs.map(r => (r.key === key ? { ...r, ...patch } : r));
    return filled(next.at(-1)!) ? [...next, blank(next.at(-1))] : next; // always one empty row at the bottom
  });
  const used = rows.filter(filled);
  const total = used.reduce((s, r) => s + (num(r.amount) || 0), 0);
  const bad = used.map((r, n) => ({ n: rows.indexOf(r) + 1, p: problemOf(r) })).filter(x => x.p);

  async function save(submit: boolean) {
    if (!used.length) return;
    if (role === 'viewer') return Alert.alert('Viewers cannot add expenses');
    if (bad.length) return Alert.alert('Fix these rows first', bad.map(b => `Row ${b.n}: ${b.p}`).join('\n'));
    setBusy(true);
    const failed: string[] = [];
    for (const r of used) {
      const id = uuid();
      try {
        await send('POST', `/channels/${channelId}/threads`, { id, source_type: 'form', kind: r.kind, ...(r.kind === 'advance' ? { assigned_to: uid } : {}), title: r.title.trim() || null, vendor: r.vendor.trim() || null,
          amount: num(r.amount), currency, expense_date: r.date, category_id: r.category_id, payment_method: r.method });
        if (submit) await send('POST', `/threads/${id}/transition`, { to: 'submitted' });
      } catch (e) { failed.push(`Row ${rows.indexOf(r) + 1}: ${errMsg(e)}`); }
    }
    setBusy(false);
    if (failed.length) Alert.alert(`${used.length - failed.length} of ${used.length} saved`, failed.join('\n'));
    else { Alert.alert(`${used.length} ${submit ? 'submitted' : 'saved as drafts'}`); onDone(); }
  }

  const web = Platform.OS === 'web' ? ({ outlineStyle: 'none' } as object) : null;
  const dayName = (d: string) => (d === today() ? 'Today' : new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }));
  const chip = (label: string, icon: IconName, onPress: () => void, a11y: string, on = false) => (
    <Pressable accessibilityRole="button" accessibilityLabel={a11y} onPress={onPress}
      style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: 34, paddingHorizontal: 10, borderRadius: radius.pill,
        borderWidth: 1.5, borderColor: on ? t.warn : t.border, backgroundColor: on ? t.warnSoft : pressed ? t.surface : 'transparent' })}>
      <Ionicons name={icon} size={13} color={on ? t.warn : t.muted} />
      <Text style={{ color: on ? t.warn : t.text, fontSize: 12, fontWeight: '600' }}>{label}</Text>
    </Pressable>
  );
  const pickRow = rows.find(r => r.key === pick?.key);
  const options: { label: string; value: string | null }[] = pick?.col === 'method' ? [{ label: 'Not set', value: null }, ...METHODS.map(([value, label]) => ({ label, value }))]
    : [{ label: 'No category', value: null }, ...cats.map(c => ({ label: c.name, value: c.id }))];

  // a stack of mini receipts: what and how much on one line, the details as chips under it
  return (
    <View style={{ gap: 14 }}>
      <View style={{ backgroundColor: t.card, borderRadius: 18, borderWidth: 1, borderColor: t.border, overflow: 'hidden' }}>
        {rows.map((r, n) => {
          const p = filled(r) && problemOf(r);
          return (
            <View key={r.key} style={{ paddingHorizontal: 16, paddingVertical: 6, gap: 6, borderTopWidth: n ? 1 : 0, borderColor: t.border }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 48 }}>
                <TextInput value={r.title} onChangeText={x => set(r.key, { title: x })} placeholder={n === 0 ? 'Lunch with client' : r.kind === 'advance' ? 'Advance for…' : 'Next expense'}
                  placeholderTextColor={t.faint} accessibilityLabel={`Expense ${n + 1}: what it was`} style={[{ flex: 1, minWidth: 0, color: t.text, fontSize: 16, paddingVertical: 10 }, web]} />
                <TextInput value={r.amount} onChangeText={x => set(r.key, { amount: x.replace(/[^\d.,]/g, '') })} inputMode="decimal" keyboardType="decimal-pad" placeholder="0"
                  placeholderTextColor={t.faint} accessibilityLabel={`Expense ${n + 1}: amount`}
                  style={[{ width: 110, textAlign: 'right', color: p === 'amount' ? t.danger : t.text, fontSize: 16, fontWeight: '600', paddingVertical: 10, fontVariant: ['tabular-nums'] }, web]} />
                {filled(r) && (
                  <Pressable accessibilityRole="button" accessibilityLabel={`Remove expense ${n + 1}`} hitSlop={8} onPress={() => setRows(rs => rs.filter(x => x.key !== r.key))}
                    style={{ width: 28, height: 28, alignItems: 'center', justifyContent: 'center' }}>
                    <Ionicons name="close" size={18} color={t.faint} />
                  </Pressable>
                )}
              </View>
              {filled(r) && (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, paddingBottom: 6 }}>
                  {chip(dayName(r.date), 'calendar-outline', () => setDateFor(r.key), `Expense ${n + 1} date: ${dayName(r.date)}`)}
                  {chip(cats.find(c => c.id === r.category_id)?.name ?? 'Category', 'pricetag-outline', () => setPick({ key: r.key, col: 'category_id' }), `Expense ${n + 1} category`)}
                  {chip(METHODS.find(m => m[0] === r.method)?.[1] ?? 'Paid by', 'card-outline', () => setPick({ key: r.key, col: 'method' }), `Expense ${n + 1} paid by`)}
                  {chip(r.kind === 'advance' ? 'Advance' : 'Expense', r.kind === 'advance' ? 'wallet-outline' : 'receipt-outline',
                    () => set(r.key, { kind: r.kind === 'advance' ? 'expense' : 'advance' }), `Expense ${n + 1} is ${r.kind === 'advance' ? 'an advance' : 'an expense'}; tap to switch`, r.kind === 'advance')}
                </View>
              )}
            </View>
          );
        })}
        <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 14, backgroundColor: t.surface }}>
          <Text style={{ flex: 1, color: t.text, fontWeight: '700' }}>{used.length} {used.length === 1 ? 'expense' : 'expenses'}{used.some(r => r.kind === 'advance') ? ` · ${used.filter(r => r.kind === 'advance').length} advances` : ''}</Text>
          <Text style={{ color: t.text, fontWeight: '800', fontSize: 20, fontVariant: ['tabular-nums'] }}>{currency} {amountText(total)}</Text>
        </View>
      </View>
      {bad.length > 0 && <Text accessibilityLiveRegion="polite" style={{ color: t.muted, fontSize: 13 }}>Expense {bad[0].n} needs {bad[0].p === 'amount' ? 'an amount' : `a ${bad[0].p}`}.{bad.length > 1 ? ` ${bad.length - 1} more need fixing.` : ''}</Text>}
      <View style={{ flexDirection: 'row', gap: 10 }}>
        <Button kind="ghost" title="Save drafts" disabled={!used.length || busy} busy={busy} onPress={() => save(false)} style={{ flex: 1 }} />
        <Button icon="checkmark-circle" title={used.length ? `Submit ${used.length}` : 'Submit'} disabled={!used.length || busy} busy={busy} onPress={() => save(true)} style={{ flex: 1.4 }} />
      </View>
      <Text style={{ color: t.faint, fontSize: 12, textAlign: 'center' }}>Each line is its own expense. For line items or a receipt photo, use Form › Expense.</Text>
      <BottomSheet visible={!!dateFor} onClose={() => setDateFor(null)}>
        <Text style={{ color: t.text, fontSize: 18, fontWeight: '800' }}>Date</Text>
        <DateField label="Date" value={rows.find(r => r.key === dateFor)?.date ?? today()} onChangeText={x => dateFor && set(dateFor, { date: x })} />
        <Button title="Done" onPress={() => setDateFor(null)} />
      </BottomSheet>
      <Sheet visible={!!pick} onClose={() => setPick(null)} title={pick?.col === 'method' ? 'Paid by' : 'Category'}
        options={options.map(o => ({ icon: (pickRow?.[pick!.col] === o.value ? 'checkmark-circle' : 'ellipse-outline') as IconName, label: o.label,
          onPress: () => pick && set(pick.key, { [pick.col]: o.value } as Partial<Row>) }))} />
    </View>
  );
}
