// Spreadsheet entry: one row = one expense or advance. Save creates every filled row as its own thread.
import { useCallback, useState } from 'react';
import { Platform, Pressable, ScrollView, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { api, errMsg, send, uuid } from '../lib/api';
import type { Role } from '../lib/workflow';
import { parseQuickList } from '../lib/quickList';
import { Alert, Button, Field, IconButton, Sheet, amountText, useTheme, type IconName } from '../lib/ui';

type Row = { key: string; kind: 'expense' | 'advance'; date: string; title: string; vendor: string; category_id: string | null; amount: string; method: string | null };
const METHODS: [string, string][] = [['cash', 'Cash'], ['bank_transfer', 'Bank'], ['card', 'Card'], ['wallet', 'Wallet']];
const today = () => new Date().toISOString().slice(0, 10);
const blank = (prev?: Row): Row => ({ key: uuid(), kind: prev?.kind ?? 'expense', date: prev?.date ?? today(), title: '', vendor: '', category_id: prev?.category_id ?? null, amount: '', method: prev?.method ?? null });
const num = (x: string) => Number(x.replace(/,/g, ''));
const filled = (r: Row) => !!(r.title.trim() || r.vendor.trim() || r.amount);
const problemOf = (r: Row) => !(num(r.amount) > 0) ? 'amount' : !/^\d{4}-\d{2}-\d{2}$/.test(r.date) ? 'date (YYYY-MM-DD)' : !r.title.trim() && !r.vendor.trim() ? 'description' : '';

export function ExpenseSheet({ channelId, workspaceId, currency, onDone, role, uid, startTyping }: { channelId: string; workspaceId: string; currency: string; onDone: () => void; role: Role; uid: string; startTyping?: boolean }) {
  const t = useTheme();
  const [rows, setRows] = useState<Row[]>([blank(), blank(), blank()]);
  const [typed, setTyped] = useState<string | null>(startTyping ? '' : null); // "lunch 400 / taxi 600": one expense per line
  const parsed = typed ? parseQuickList(typed) : { items: [], bad: [] };
  const addTyped = () => {
    setRows(rs => { const kept = rs.filter(filled), last = kept.at(-1);
      const add = parsed.items.map(i => ({ ...blank(last), title: i.description, amount: i.amount.toFixed(2) }));
      return [...kept, ...add, blank(add.at(-1) ?? last)]; });
    setTyped(null);
  };
  const [cats, setCats] = useState<{ id: string; name: string }[]>([]);
  const [pick, setPick] = useState<null | { key: string; col: 'kind' | 'category_id' | 'method' }>(null);
  const [busy, setBusy] = useState(false);
  const narrow = useWindowDimensions().width < 700;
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
  const cell = { color: t.text, fontSize: 14, paddingHorizontal: 10, minHeight: 44, borderLeftWidth: 1, borderColor: t.border } as const;
  const COLS: [string, number][] = [['#', 36], ['Type', 96], ['Date', 116], ['Description', 200], ['Vendor', 150], ['Category', 130], [`Amount (${currency})`, 120], ['Paid by', 90], ['', 44]];
  const w = (n: number) => ({ width: COLS[n][1] });
  const choice = (key: string, col: 'kind' | 'category_id' | 'method', n: number, label: string | undefined, placeholder: string) => (
    <Pressable onPress={() => setPick({ key, col })} accessibilityRole="button" accessibilityLabel={`${COLS[n][0]}: ${label ?? placeholder}`}
      style={[cell, w(n), { justifyContent: 'center' }]}>
      <Text style={{ color: label ? t.text : t.faint, fontSize: 14 }} numberOfLines={1}>{label ?? placeholder} ▾</Text>
    </Pressable>
  );
  const pickRow = rows.find(r => r.key === pick?.key);
  const options: { label: string; value: string | null }[] = pick?.col === 'kind' ? [{ label: 'Expense', value: 'expense' }, { label: 'Advance', value: 'advance' }]
    : pick?.col === 'method' ? [{ label: 'Not set', value: null }, ...METHODS.map(([value, label]) => ({ label, value }))]
    : [{ label: 'No category', value: null }, ...cats.map(c => ({ label: c.name, value: c.id }))];

  return (
    <View style={{ gap: 14 }}>
      {typed == null ? (
        <Button small kind="text" icon="create-outline" title="Type a list instead, like “lunch 400”" onPress={() => setTyped('')} style={{ alignSelf: 'flex-start' }} />
      ) : (
        <View style={{ gap: 10, backgroundColor: t.card, borderRadius: 14, padding: 14, borderWidth: 1, borderColor: t.border }}>
          <Field autoFocus multiline label="One expense per line: what, then how much" value={typed} onChangeText={setTyped} placeholder={'lunch 400\ntaxi 600'} />
          {parsed.items.length > 0 && <Text style={{ color: t.text, fontSize: 13 }}>{parsed.items.length} expenses · {currency} {amountText(parsed.items.reduce((a, i) => a + i.amount, 0))}</Text>}
          {parsed.bad.length > 0 && <Text style={{ color: t.warn, fontSize: 13 }}>No amount found in: {parsed.bad.join(', ')}</Text>}
          <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 8 }}>
            <Button small kind="text" title="Cancel" onPress={() => setTyped(null)} />
            <Button small icon="add" title={`Add ${parsed.items.length || ''} rows`} disabled={!parsed.items.length} onPress={addTyped} />
          </View>
        </View>
      )}
      {narrow ? (
      <View style={{ borderWidth: 1, borderColor: t.border, borderRadius: 12, overflow: 'hidden', backgroundColor: t.card }}>
        {rows.map((r, n) => {
          const p = filled(r) && problemOf(r);
          const box = { color: t.text, fontSize: 15, minHeight: 44, paddingHorizontal: 10, backgroundColor: t.surface, borderRadius: 8 } as const;
          const pill = (col: 'kind' | 'category_id' | 'method', label: string | undefined, placeholder: string, title: string) => (
            <Pressable onPress={() => setPick({ key: r.key, col })} accessibilityRole="button" accessibilityLabel={`Row ${n + 1} ${title}: ${label ?? placeholder}`}
              style={{ flex: 1, minHeight: 40, justifyContent: 'center', paddingHorizontal: 10, borderRadius: 8, backgroundColor: t.surface }}>
              <Text style={{ color: label ? t.text : t.faint, fontSize: 13 }} numberOfLines={1}>{label ?? placeholder} ▾</Text>
            </Pressable>
          );
          return (
            <View key={r.key} style={{ padding: 10, gap: 8, borderTopWidth: n ? 1 : 0, borderColor: t.border, backgroundColor: r.kind === 'advance' ? t.primarySoft + '55' : undefined }}>
              <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
                <Text style={{ width: 22, color: p ? t.danger : t.faint, fontSize: 13, fontWeight: '700' }}>{n + 1}</Text>
                <TextInput value={r.title} onChangeText={x => set(r.key, { title: x })} placeholder={r.kind === 'advance' ? 'Advance for…' : 'What was it?'} placeholderTextColor={t.faint}
                  accessibilityLabel={`Row ${n + 1} description`} style={[box, { flex: 1 }, web]} />
                <TextInput value={r.amount} onChangeText={x => set(r.key, { amount: x.replace(/[^\d.,]/g, '') })} inputMode="decimal" keyboardType="decimal-pad" placeholder="0.00" placeholderTextColor={t.faint}
                  accessibilityLabel={`Row ${n + 1} amount`} style={[box, { width: 104, textAlign: 'right', fontWeight: '700', fontVariant: ['tabular-nums'] }, web]} />
              </View>
              {filled(r) && <>
                <View style={{ flexDirection: 'row', gap: 6, paddingLeft: 30 }}>
                  <TextInput value={r.vendor} onChangeText={x => set(r.key, { vendor: x })} placeholder="Vendor" placeholderTextColor={t.faint}
                    accessibilityLabel={`Row ${n + 1} vendor`} style={[box, { flex: 1, minHeight: 40, fontSize: 13 }, web]} />
                  <TextInput value={r.date} onChangeText={x => set(r.key, { date: x })} placeholder="YYYY-MM-DD" placeholderTextColor={t.faint}
                    accessibilityLabel={`Row ${n + 1} date`} style={[box, { width: 112, minHeight: 40, fontSize: 13 }, web]} />
                </View>
                <View style={{ flexDirection: 'row', gap: 6, paddingLeft: 30, alignItems: 'center' }}>
                  {pill('kind', r.kind === 'advance' ? 'Advance' : 'Expense', '', 'type')}
                  {pill('category_id', cats.find(c => c.id === r.category_id)?.name, 'Category', 'category')}
                  {pill('method', METHODS.find(m => m[0] === r.method)?.[1], 'Paid by', 'paid by')}
                  <IconButton name="trash-outline" label={`Remove row ${n + 1}`} color={t.danger} size={18} onPress={() => setRows(rs => rs.filter(x => x.key !== r.key))} />
                </View>
              </>}
            </View>
          );
        })}
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', borderTopWidth: 1, borderColor: t.border, backgroundColor: t.surface, padding: 10 }}>
          <Text style={{ color: t.text, fontWeight: '700' }}>{used.length} {used.length === 1 ? 'row' : 'rows'} · {used.filter(r => r.kind === 'advance').length} advances</Text>
          <Text style={{ color: t.text, fontWeight: '800', fontVariant: ['tabular-nums'] }}>{currency} {amountText(total)}</Text>
        </View>
      </View>
      ) : (
      <ScrollView horizontal keyboardShouldPersistTaps="handled">
        <View accessibilityRole="grid" style={{ borderWidth: 1, borderColor: t.border, borderRadius: 12, overflow: 'hidden', backgroundColor: t.card }}>
          <View style={{ flexDirection: 'row', backgroundColor: t.surface }}>
            {COLS.map(([label, width], n) => (
              <Text key={n} style={{ width, color: t.muted, fontSize: 12, fontWeight: '700', paddingHorizontal: 10, paddingVertical: 8, borderLeftWidth: n ? 1 : 0, borderColor: t.border, textAlign: n === 6 ? 'right' : 'left' }}>{label}</Text>
            ))}
          </View>
          {rows.map((r, n) => {
            const p = filled(r) && problemOf(r);
            return (
              <View key={r.key} style={{ flexDirection: 'row', alignItems: 'stretch', borderTopWidth: 1, borderColor: t.border, backgroundColor: r.kind === 'advance' ? t.primarySoft + '55' : undefined }}>
                <Text style={{ ...w(0), color: p ? t.danger : t.faint, fontSize: 13, paddingHorizontal: 10, paddingVertical: 12 }}>{n + 1}</Text>
                {choice(r.key, 'kind', 1, r.kind === 'advance' ? 'Advance' : 'Expense', '')}
                <TextInput value={r.date} onChangeText={x => set(r.key, { date: x })} placeholder="YYYY-MM-DD" placeholderTextColor={t.faint} accessibilityLabel={`Row ${n + 1} date`} style={[cell, w(2), web]} />
                <TextInput value={r.title} onChangeText={x => set(r.key, { title: x })} placeholder={r.kind === 'advance' ? 'Site visit to Lahore' : 'Fuel for site visit'} placeholderTextColor={t.faint} accessibilityLabel={`Row ${n + 1} description`} style={[cell, w(3), web]} />
                <TextInput value={r.vendor} onChangeText={x => set(r.key, { vendor: x })} placeholder={r.kind === 'advance' ? '' : 'Shop or company'} placeholderTextColor={t.faint} accessibilityLabel={`Row ${n + 1} vendor`} style={[cell, w(4), web]} />
                {choice(r.key, 'category_id', 5, cats.find(c => c.id === r.category_id)?.name, 'None')}
                <TextInput value={r.amount} onChangeText={x => set(r.key, { amount: x.replace(/[^\d.,]/g, '') })} inputMode="decimal" keyboardType="decimal-pad" placeholder="0.00" placeholderTextColor={t.faint}
                  accessibilityLabel={`Row ${n + 1} amount`} style={[cell, w(6), { textAlign: 'right', fontVariant: ['tabular-nums'] }, web]} />
                {choice(r.key, 'method', 7, METHODS.find(m => m[0] === r.method)?.[1], 'Not set')}
                <View style={[cell, w(8), { paddingHorizontal: 0, alignItems: 'center', justifyContent: 'center' }]}>
                  {filled(r) && <IconButton name="trash-outline" label={`Remove row ${n + 1}`} color={t.danger} size={18} onPress={() => setRows(rs => rs.filter(x => x.key !== r.key))} />}
                </View>
              </View>
            );
          })}
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', borderTopWidth: 1, borderColor: t.border, backgroundColor: t.surface, padding: 10 }}>
            <Text style={{ color: t.text, fontWeight: '700' }}>{used.length} {used.length === 1 ? 'row' : 'rows'} · {used.filter(r => r.kind === 'advance').length} advances</Text>
            <Text style={{ color: t.text, fontWeight: '800', fontVariant: ['tabular-nums'] }}>{currency} {amountText(total)}</Text>
          </View>
        </View>
      </ScrollView>
      )}
      <Button small kind="text" icon="add-circle-outline" title="Add row" onPress={() => setRows(rs => [...rs, blank(rs.at(-1))])} style={{ alignSelf: 'flex-start' }} />
      {bad.length > 0 && <Text accessibilityLiveRegion="polite" style={{ color: t.muted, fontSize: 13 }}>Row {bad[0].n} needs a {bad[0].p}.{bad.length > 1 ? ` ${bad.length - 1} more rows need fixing.` : ''}</Text>}
      <Text style={{ color: t.muted, fontSize: 12 }}>Each row becomes its own expense or advance. Advances are given to you; use the form to give one to someone else or to add line items and receipts.</Text>
      <View style={{ flexDirection: 'row', gap: 10 }}>
        <Button kind="ghost" title={`Save ${used.length || ''} as drafts`} disabled={!used.length || busy} busy={busy} onPress={() => save(false)} style={{ flex: 1 }} />
        <Button icon="checkmark-circle" title={`Submit ${used.length || ''}`} disabled={!used.length || busy} busy={busy} onPress={() => save(true)} style={{ flex: 1.4 }} />
      </View>
      <Sheet visible={!!pick} onClose={() => setPick(null)} title={pick?.col === 'kind' ? 'Type' : pick?.col === 'method' ? 'Paid by' : 'Category'}
        options={options.map(o => ({ icon: (pickRow?.[pick!.col] === o.value ? 'checkmark-circle' : 'ellipse-outline') as IconName, label: o.label,
          onPress: () => pick && set(pick.key, { [pick.col]: o.value } as Partial<Row>) }))} />
    </View>
  );
}
