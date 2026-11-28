import { useCallback, useState } from 'react';
import { router, useFocusEffect } from 'expo-router';
import { Platform, Pressable, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { api, type Field as AiField, type Thread } from '../lib/api';
import { useT } from '../lib/i18n';
import { amountText, BottomSheet, Button, DateField, Field, Sheet, radius, useTheme, type IconName } from '../lib/ui';

export type FormValues = Pick<Thread, 'title' | 'amount' | 'currency' | 'expense_date' | 'category_id' | 'vendor'
  | 'payment_method' | 'tag' | 'notes' | 'due_date' | 'fx_rate' | 'line_items'>;

const METHODS: [string, string, IconName][] = [['cash', 'Cash', 'cash-outline'], ['bank_transfer', 'Bank', 'business-outline'],
  ['card', 'Card', 'card-outline'], ['wallet', 'Wallet', 'wallet-outline']];
const CURRENCIES = ['PKR', 'USD', 'EUR', 'GBP', 'AED', 'SAR'];
const LOW = 0.7; // AI confidence below this is highlighted for review
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const dayName = (v: string) => {
  const y = new Date(); y.setDate(y.getDate() - 1);
  return v === iso(new Date()) ? 'Today' : v === iso(y) ? 'Yesterday' : new Date(`${v}T12:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
};

/**
 * One expense, laid out like a receipt: the lines come first (one line = a simple expense, more lines = line items,
 * each approved on its own), the total adds up as you type, and the rest are small chips underneath.
 */
export function ExpenseForm({ workspaceId, baseCurrency, initial, confidence, submitLabel, onSubmit, secondary, advance, extras }: {
  workspaceId: string; baseCurrency: string; initial: Partial<FormValues>; confidence?: Record<string, AiField>;
  submitLabel: string; onSubmit: (v: FormValues) => Promise<void>;
  secondary?: { label: string; onPress: (v: FormValues) => Promise<void> }; advance?: boolean; extras?: { label: string; icon: IconName; onPress: (v: FormValues) => Promise<void> }[];
}) {
  const t = useTheme();
  const tr = useT();
  const [cats, setCats] = useState<{ id: string; name: string }[]>([]);
  useFocusEffect(useCallback(() => { api('GET', `/workspaces/${workspaceId}/categories`).then(setCats).catch(() => {}); }, [workspaceId]));
  const [busy, setBusy] = useState(false);
  const [sheet, setSheet] = useState<null | 'date' | 'category' | 'method' | 'currency' | 'due'>(null);
  const [catLine, setCatLine] = useState<string | null>(null); // category sheet for one line, when there are several
  const [more, setMore] = useState(!!(initial.tag || initial.notes || (!advance && initial.due_date)));

  // the receipt lines, as strings while editing. A single line is a plain expense; its text becomes the title.
  type Line = { key: string; id?: string; description: string; amount: string; qty: number; category_id: string | null };
  const blank = (): Line => ({ key: `l${Date.now()}${Math.random()}`, description: '', amount: '', qty: 1, category_id: null });
  const [lines, setLines] = useState<Line[]>(() => initial.line_items?.length
    ? initial.line_items.map((i, n) => ({ key: `l${n}`, id: i.id, description: i.description, amount: i.amount == null ? '' : String(i.amount), qty: Number(i.qty ?? 1), category_id: i.category_id ?? null }))
    : [{ ...blank(), description: initial.title ?? '', amount: initial.amount != null ? String(initial.amount) : '' }]);
  const [title, setTitle] = useState(initial.line_items?.length ? initial.title ?? '' : '');
  const [v, setV] = useState({
    currency: initial.currency ?? baseCurrency, expense_date: initial.expense_date ?? iso(new Date()), category_id: initial.category_id ?? null,
    vendor: initial.vendor ?? '', payment_method: initial.payment_method ?? null, tag: initial.tag ?? '', notes: initial.notes ?? '',
    due_date: initial.due_date ?? '', fx_rate: initial.fx_rate != null ? String(initial.fx_rate) : '',
  });
  const set = <K extends keyof typeof v>(k: K) => (x: (typeof v)[K]) => setV(s => ({ ...s, [k]: x }));
  const num = (x: string) => Number(x.replace(/,/g, ''));
  const total = Math.round(lines.reduce((s, l) => s + (num(l.amount) || 0) * l.qty, 0) * 100) / 100;
  const filled = lines.filter(l => l.description.trim() || l.amount);
  const setLine = (key: string, patch: Partial<Line>) => setLines(ls => ls.map(l => (l.key === key ? { ...l, ...patch } : l)));
  const foreign = v.currency !== baseCurrency;
  const low = (k: string) => (confidence?.[k]?.confidence ?? 1) < LOW;

  const problem = !filled.length ? (advance ? 'Say what the advance is for and how much.' : 'Write what it was and how much.')
    : filled.some(l => !l.description.trim()) ? 'Every line needs a few words about what it was.'
    : filled.some(l => !(num(l.amount) > 0)) ? 'Every line needs an amount above 0.'
    : foreign && !(num(v.fx_rate) > 0) ? `Enter the exchange rate: 1 ${v.currency} = ? ${baseCurrency}` : '';

  const values = (): FormValues => {
    const many = filled.length > 1;
    return {
      title: (many ? title.trim() || filled.map(l => l.description.trim()).join(', ').slice(0, 120) : filled[0]?.description.trim()) || null,
      amount: total, currency: v.currency, expense_date: v.expense_date,
      // several lines: each carries its own category; the claim takes the first line's so reports still group it
      category_id: lines.length > 1 ? filled.find(l => l.category_id)?.category_id ?? v.category_id : v.category_id, vendor: v.vendor.trim() || null,
      payment_method: v.payment_method, tag: v.tag.trim() || null, notes: v.notes.trim() || null, due_date: v.due_date || null,
      fx_rate: foreign && v.fx_rate ? num(v.fx_rate) : null,
      // lines without their own category take the claim's, so category routing rules see them
      line_items: many || initial.line_items?.length ? filled.map(l => ({ id: l.id, description: l.description.trim(), qty: l.qty, amount: num(l.amount), category_id: l.category_id ?? v.category_id })) : null,
    };
  };
  const run = (fn: (x: FormValues) => Promise<void>) => async () => { setBusy(true); try { await fn(values()); } finally { setBusy(false); } };
  const web = Platform.OS === 'web' ? ({ outlineStyle: 'none' } as object) : null;

  const chip = (icon: IconName, label: string, onPress: () => void, warn = false) => (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress}
      style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 40, paddingHorizontal: 12, borderRadius: radius.pill,
        borderWidth: 1.5, borderColor: warn ? t.warn : t.border, backgroundColor: pressed ? t.surface : 'transparent' })}>
      <Ionicons name={icon} size={15} color={t.muted} />
      <Text style={{ color: t.text, fontSize: 13, fontWeight: '600' }}>{label}</Text>
      <Ionicons name="chevron-down" size={13} color={t.faint} />
    </Pressable>
  );
  const catName = cats.find(c => c.id === v.category_id)?.name;
  const method = METHODS.find(m => m[0] === v.payment_method);

  return (
    <View style={{ gap: 20 }}>
      {confidence && Object.values(confidence).some(f => f.confidence < LOW) && (
        <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center', backgroundColor: t.warnSoft, padding: 12, borderRadius: 14 }} accessibilityLiveRegion="polite">
          <Ionicons name="alert-circle" size={18} color={t.warn} />
          <Text style={{ color: t.warn, fontWeight: '600', flex: 1 }}>{tr('Low confidence: please check')} (marked in amber)</Text>
        </View>
      )}

      {/* the receipt */}
      <View style={{ backgroundColor: t.card, borderRadius: 18, borderWidth: 1, borderColor: low('amount') ? t.warn : t.border, overflow: 'hidden' }}>
        <View style={{ flexDirection: 'row', paddingHorizontal: 16, paddingTop: 14, paddingBottom: 2 }}>
          <Text style={{ flex: 1, color: t.muted, fontSize: 12, fontWeight: '600' }}>{advance ? 'Advance for' : 'What'}</Text>
          <Text style={{ color: t.muted, fontSize: 12, fontWeight: '600' }}>Amount</Text>
        </View>
        {lines.map((l, n) => (
          <View key={l.key} style={{ paddingHorizontal: 16 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 52 }}>
            <TextInput value={l.description} onChangeText={x => setLine(l.key, { description: x })} autoFocus={n === 0 && !initial.amount && !initial.title}
              placeholder={n === 0 ? (advance ? 'Site visit to Lahore' : 'Lunch with client') : 'Another line'} placeholderTextColor={t.faint}
              accessibilityLabel={`Line ${n + 1}: what it was`} style={[{ flex: 1, minWidth: 0, color: t.text, fontSize: 16, paddingVertical: 12 }, web]} />
            {l.qty !== 1 && <Text style={{ color: t.muted, fontSize: 13 }}>{l.qty} ×</Text>}
            <TextInput value={l.amount} onChangeText={x => setLine(l.key, { amount: x.replace(/[^\d.,]/g, '') })} inputMode="decimal" keyboardType="decimal-pad"
              placeholder="0" placeholderTextColor={t.faint} accessibilityLabel={`Line ${n + 1}: amount`}
              onSubmitEditing={() => { if (!advance && n === lines.length - 1 && l.amount) setLines(ls => [...ls, blank()]); }}
              style={[{ width: 110, textAlign: 'right', color: t.text, fontSize: 16, fontWeight: '600', paddingVertical: 12, fontVariant: ['tabular-nums'] }, web]} />
            {lines.length > 1 && (
              <Pressable accessibilityRole="button" accessibilityLabel={`Remove line ${n + 1}`} hitSlop={8} onPress={() => setLines(ls => ls.filter(x => x.key !== l.key))}
                style={{ width: 28, height: 28, alignItems: 'center', justifyContent: 'center' }}>
                <Ionicons name="close" size={18} color={t.faint} />
              </Pressable>
            )}
          </View>
          {lines.length > 1 && !advance && (
            // each line is approved (and routed) on its own, so each can have its own category
            <Pressable accessibilityRole="button" accessibilityLabel={`Line ${n + 1} category: ${cats.find(c => c.id === l.category_id)?.name ?? 'same as the claim'}`}
              onPress={() => setCatLine(l.key)} hitSlop={6}
              style={{ flexDirection: 'row', alignItems: 'center', gap: 4, alignSelf: 'flex-start', marginTop: -8, marginBottom: 8, minHeight: 24 }}>
              <Ionicons name="pricetag-outline" size={12} color={l.category_id ? t.primary : t.faint} />
              <Text style={{ color: l.category_id ? t.primary : t.faint, fontSize: 12, fontWeight: '600' }}>
                {cats.find(c => c.id === l.category_id)?.name ?? 'Category'}
              </Text>
              <Ionicons name="chevron-down" size={11} color={l.category_id ? t.primary : t.faint} />
            </Pressable>
          )}
          </View>
        ))}
        {!advance && (
          <Pressable accessibilityRole="button" onPress={() => setLines(ls => [...ls, blank()])}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 16, minHeight: 44, alignSelf: 'flex-start' }}>
            <Ionicons name="add" size={18} color={t.primary} />
            <Text style={{ color: t.primary, fontWeight: '600' }}>Add line</Text>
          </Pressable>
        )}
        <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 14, backgroundColor: t.surface, gap: 6 }}>
          <Text style={{ flex: 1, color: t.text, fontWeight: '700', fontSize: 15 }}>{filled.length > 1 ? `Total · ${filled.length} lines` : 'Total'}</Text>
          <Pressable accessibilityRole="button" accessibilityLabel={`Currency ${v.currency}, change`} onPress={() => setSheet('currency')} hitSlop={8}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 2 }}>
            <Text style={{ color: t.primary, fontWeight: '700', fontSize: 15 }}>{v.currency}</Text>
            <Ionicons name="chevron-down" size={13} color={t.primary} />
          </Pressable>
          <Text style={{ color: t.text, fontWeight: '800', fontSize: 22, fontVariant: ['tabular-nums'] }}>{amountText(total)}</Text>
        </View>
      </View>
      {filled.length > 1 && !advance && (
        <Field label="Name for this claim (optional)" placeholder={filled.map(l => l.description.trim()).filter(Boolean).join(', ').slice(0, 60)} value={title} onChangeText={setTitle} />
      )}
      {foreign && <Field icon="swap-horizontal" label={`1 ${v.currency} = how many ${baseCurrency}?`} value={v.fx_rate} onChangeText={set('fx_rate')} keyboardType="decimal-pad" />}

      {/* everything else, small */}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {chip('calendar-outline', dayName(v.expense_date), () => setSheet('date'), low('expense_date'))}
        {lines.length === 1 && chip('pricetag-outline', catName ?? 'Category', () => setSheet('category'), low('category'))}
        {!advance && chip(method?.[2] ?? 'card-outline', method?.[1] ?? 'Paid by', () => setSheet('method'), low('payment_method'))}
        {advance && chip('alarm-outline', v.due_date ? `Evidence by ${dayName(v.due_date)}` : 'Evidence due', () => setSheet('due'))}
      </View>
      {!advance && <Field icon="storefront-outline" label="Vendor (optional)" placeholder="Shop, person or company" value={v.vendor} onChangeText={set('vendor')} style={low('vendor') ? { borderColor: t.warn } : undefined} />}
      {more ? <>
        <Field icon="chatbox-ellipses-outline" label={tr('Notes')} placeholder="Who it was for, why it was needed" value={v.notes} onChangeText={set('notes')} multiline />
        {!advance && <Field icon="folder-outline" label={tr('Project / cost-center tag')} placeholder="Optional" value={v.tag} onChangeText={set('tag')} />}
        {!advance && <DateField optional label={tr('Due date (optional)')} value={v.due_date} onChangeText={set('due_date')} />}
      </> : (
        <Pressable accessibilityRole="button" onPress={() => setMore(true)} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 40, alignSelf: 'flex-start' }}>
          <Ionicons name="add-circle-outline" size={18} color={t.primary} />
          <Text style={{ color: t.primary, fontWeight: '600' }}>Add a note{advance ? '' : ', project tag or due date'}</Text>
        </Pressable>
      )}

      <View style={{ gap: 10 }}>
        {problem ? <Text accessibilityLiveRegion="polite" style={{ color: t.muted, fontSize: 13, textAlign: 'center' }}>{problem}</Text> : null}
        <View style={{ flexDirection: 'row', gap: 10 }}>
          {secondary && <Button kind="ghost" title={secondary.label} disabled={!!problem} busy={busy} onPress={run(secondary.onPress)} style={{ flex: 1 }} />}
          <Button icon="checkmark-circle" title={submitLabel} disabled={!!problem} busy={busy} onPress={run(onSubmit)} style={{ flex: secondary ? 1.4 : 1 }} />
        </View>
        {extras?.length ? (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 8 }}>
            {extras.map(x => <Button key={x.label} small kind="text" icon={x.icon} title={x.label} disabled={!!problem} onPress={run(x.onPress)} />)}
          </View>
        ) : null}
      </View>

      <Sheet visible={sheet === 'category'} onClose={() => setSheet(null)} title="Category"
        options={[...cats.map(c => ({ icon: (c.id === v.category_id ? 'checkmark-circle' : 'pricetag-outline') as IconName, label: c.name, onPress: () => set('category_id')(c.id) })),
          { icon: 'close-circle-outline' as IconName, label: 'No category', onPress: () => set('category_id')(null) },
          { icon: 'settings-outline' as IconName, label: 'Add or edit categories', onPress: () => router.push(`/workspace/${workspaceId}/categories`) }]} />
      <Sheet visible={!!catLine} onClose={() => setCatLine(null)} title="Category for this line"
        options={[...cats.map(c => ({ icon: (c.id === lines.find(l => l.key === catLine)?.category_id ? 'checkmark-circle' : 'pricetag-outline') as IconName, label: c.name,
          onPress: () => catLine && setLine(catLine, { category_id: c.id }) })),
          { icon: 'close-circle-outline' as IconName, label: 'No category', onPress: () => catLine && setLine(catLine, { category_id: null }) }]} />
      <Sheet visible={sheet === 'method'} onClose={() => setSheet(null)} title="Paid by"
        options={METHODS.map(([id, name, icon]) => ({ icon: (id === v.payment_method ? 'checkmark-circle' : icon) as IconName, label: name, onPress: () => set('payment_method')(id) }))} />
      <Sheet visible={sheet === 'currency'} onClose={() => setSheet(null)} title="Currency"
        options={[...new Set([baseCurrency, ...CURRENCIES])].map(c => ({ icon: (c === v.currency ? 'checkmark-circle' : 'cash-outline') as IconName, label: c,
          hint: c === baseCurrency ? 'Your workspace currency' : 'Needs an exchange rate', onPress: () => set('currency')(c) }))} />
      <BottomSheet visible={sheet === 'date' || sheet === 'due'} onClose={() => setSheet(null)}>
        <Text style={{ color: t.text, fontSize: 18, fontWeight: '800' }}>{sheet === 'due' ? 'Evidence due by' : advance ? 'Date given' : 'Date of the expense'}</Text>
        {sheet === 'due'
          ? <DateField optional label="Due date" value={v.due_date} onChangeText={x => set('due_date')(x)} />
          : <DateField label={tr('Date')} value={v.expense_date} onChangeText={x => set('expense_date')(x)} />}
        <Button title="Done" onPress={() => setSheet(null)} />
      </BottomSheet>
    </View>
  );
}
