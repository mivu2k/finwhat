import { useCallback, useState } from 'react';
import { FlatList, Linking, Text, View } from 'react-native';
import { Stack, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { api, errMsg } from '../../../lib/api';
import { Alert, Avatar, confirmAsync, BottomSheet, Button, Chips, Empty, Field, Screen, money, radius, shadow, useTheme } from '../../../lib/ui';

type Due = { user_id: string; full_name: string | null; email: string; currency: string; n: number; due: number };
const METHODS = [{ id: 'bank_transfer', name: 'Bank' }, { id: 'cash', name: 'Cash' }, { id: 'wallet', name: 'Wallet' }, { id: 'card', name: 'Card' }];

/** Pay one person everything approved for them here, under one reference, then share the payout slip. */
export default function Payouts() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const t = useTheme();
  const [rows, setRows] = useState<Due[] | null>(null);
  const [paying, setPaying] = useState<Due | null>(null);
  const [method, setMethod] = useState('bank_transfer');
  const [reference, setReference] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => { api<Due[]>('GET', `/channels/${id}/payouts`).then(setRows).catch(e => { setRows([]); Alert.alert('Error', errMsg(e)); }); }, [id]);
  useFocusEffect(load);

  async function pay() {
    if (!paying) return;
    setBusy(true);
    try {
      const r = await api<{ reference: string; count: number; total: number; currency: string }>('POST', `/channels/${id}/payouts`,
        { user_id: paying.user_id, method, reference: reference.trim() || undefined });
      setPaying(null); setReference(''); load();
      const slip = await api<{ url: string }>('POST', '/export-link', { kind: 'pdf', report: 'all', channel: id, payout: r.reference });
      if (await confirmAsync(`Paid ${money(r.total, r.currency)}`, `${r.count} expenses marked paid under ${r.reference}. Open the payout slip?`, 'Open slip', 'Done'))
        Linking.openURL(slip.url);
    } catch (e) { Alert.alert('Error', errMsg(e)); }
    setBusy(false);
  }

  return (
    <Screen>
      <Stack.Screen options={{ title: 'Pay out' }} />
      <FlatList data={rows ?? []} keyExtractor={r => r.user_id + r.currency} contentContainerStyle={{ padding: 16, gap: 10 }}
        ListHeaderComponent={<Text style={{ color: t.muted, fontSize: 13, marginBottom: 4 }}>Approved expenses not yet paid, per person. Paying records one payment per expense under one reference.</Text>}
        ListEmptyComponent={rows ? <Empty icon="checkmark-done-outline" title="Nobody is waiting to be paid" hint="Approved expenses show up here until they are paid." /> : undefined}
        renderItem={({ item: r }) => (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, borderRadius: radius.lg, ...shadow(t), backgroundColor: t.card }}>
            <Avatar name={r.full_name ?? r.email} size={44} />
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={{ color: t.text, fontSize: 20, fontWeight: '800' }}>{money(Number(r.due), r.currency)}</Text>
              <Text style={{ color: t.muted, fontSize: 13 }} numberOfLines={1}>{r.full_name ?? r.email} · {r.n} {Number(r.n) === 1 ? 'expense' : 'expenses'}</Text>
            </View>
            <Button small icon="cash-outline" title="Pay" onPress={() => setPaying(r)} />
          </View>
        )} />
      <BottomSheet visible={!!paying} onClose={() => setPaying(null)}>
        {paying && <>
          <Text style={{ color: t.text, fontSize: 20, fontWeight: '800' }}>Pay {money(Number(paying.due), paying.currency)}</Text>
          <Text style={{ color: t.muted }}>to {paying.full_name ?? paying.email}, for {paying.n} approved {Number(paying.n) === 1 ? 'expense' : 'expenses'}</Text>
          <Chips label="Paid with" options={METHODS} value={method} onChange={m => m && setMethod(m)} />
          <Field label="Reference (optional)" placeholder="Bank transaction ID, cheque no." value={reference} onChangeText={setReference} />
          <Button icon="checkmark-circle" title="Mark all paid" busy={busy} onPress={pay} />
        </>}
      </BottomSheet>
    </Screen>
  );
}
