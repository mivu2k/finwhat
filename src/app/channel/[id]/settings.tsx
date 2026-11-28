import { useEffect, useState } from 'react';
import { ScrollView, Switch, Text, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { api, errMsg, type Member } from '../../../lib/api';
import { useChannel } from '../../../lib/useChannel';
import { useT } from '../../../lib/i18n';
import { Alert, Button, Chips, Field, IconButton, Screen, useTheme } from '../../../lib/ui';

export default function ChannelSettings() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const t = useTheme();
  const tr = useT();
  const { channel } = useChannel(id);
  const [name, setName] = useState('');
  const [required, setRequired] = useState(true);
  const [limit, setLimit] = useState('');
  const [receipt, setReceipt] = useState('');
  const [blockAdv, setBlockAdv] = useState(false);
  // line-item routing: first matching rule decides who approves an item
  type Rule = { min_amount: string; category_id: string | null; approver_id: string | null };
  const [rules, setRules] = useState<Rule[]>([]);
  const [approvers, setApprovers] = useState<{ id: string; name: string }[]>([]);
  const [cats, setCats] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => {
    if (!channel) return;
    api<Member[]>('GET', `/channels/${id}/members`).then(m => setApprovers(m.filter(x => x.role === 'owner' || x.role === 'approver')
      .map(x => ({ id: x.user_id, name: x.profile?.full_name ?? x.profile?.email ?? '' })))).catch(() => {});
    api<{ id: string; name: string }[]>('GET', `/workspaces/${channel.workspace_id}/categories`).then(setCats).catch(() => {});
  }, [channel, id]);
  useEffect(() => {
    if (!channel) return;
    setName(channel.name); setRequired(channel.approval_required);
    setLimit(channel.owner_approval_limit != null ? String(channel.owner_approval_limit) : '');
    setReceipt(channel.receipt_required_above != null ? String(channel.receipt_required_above) : '');
    setBlockAdv(channel.block_new_advance);
    setRules((channel.item_routing ?? []).map(r => ({ min_amount: r.min_amount != null ? String(r.min_amount) : '', category_id: r.category_id ?? null, approver_id: r.approver_id })));
  }, [channel]);

  async function save() {
    try {
      await api('PATCH', `/channels/${id}`, { name: name.trim(), approval_required: required, owner_approval_limit: limit.trim() || null, receipt_required_above: receipt.trim() || null, block_new_advance: blockAdv });
      await api('PATCH', `/channels/${id}/routing`, { rules: rules.filter(r => r.approver_id).map(r => ({ ...r, min_amount: r.min_amount.trim() || null })) });
      router.back();
    } catch (e) { Alert.alert(tr('Error'), errMsg(e)); }
  }

  return (
    <Screen>
      <ScrollView contentContainerStyle={{ padding: 16, gap: 16 }}>
        <Field label={tr('Channel name')} value={name} onChangeText={setName} />
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 44, gap: 12 }}>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={{ color: t.text, fontSize: 15, fontWeight: '600' }}>{tr('Approval required')}</Text>
            <Text style={{ color: t.muted, fontSize: 13 }}>{required ? 'An approver must OK each expense before it can be paid.' : 'Expenses are approved automatically when submitted.'}</Text>
          </View>
          <Switch accessibilityLabel={tr('Approval required')} value={required} onValueChange={setRequired} />
        </View>
        {required && (
          <View style={{ gap: 6 }}>
            <Field label={`Also need the owner's OK above (${channel?.base_currency ?? ''})`} placeholder="No limit"
              value={limit} onChangeText={setLimit} keyboardType="decimal-pad" aria-describedby="limit-help" />
            <Text nativeID="limit-help" style={{ color: t.muted, fontSize: 13 }}>
              {limit ? `Above ${limit}, an approver's OK is not enough: an owner must approve too.` : 'Leave empty if one approver is always enough.'}
            </Text>
          </View>
        )}
        <Text style={{ color: t.muted, fontSize: 13 }}>
          An admin can change this under the workspace menu → AI settings. Voice transcription is {channel?.ai.transcribe ? 'on' : 'off'}; reading receipts with AI is {channel?.ai.extract ? 'on' : 'off'}.
        </Text>
        <Field label={`Require a receipt above (${channel?.base_currency ?? ''})`} placeholder="No requirement" value={receipt} onChangeText={setReceipt} keyboardType="decimal-pad" />
        <View style={{ flexDirection: 'row', alignItems: 'center', minHeight: 44, gap: 12 }}>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={{ color: t.text, fontSize: 15, fontWeight: '600' }}>One open advance per person</Text>
            <Text style={{ color: t.muted, fontSize: 13 }}>Block a new advance until the last one is accounted for.</Text>
          </View>
          <Switch accessibilityLabel="One open advance per person" value={blockAdv} onValueChange={setBlockAdv} />
        </View>
        <Text style={{ color: t.muted, fontSize: 13 }}>Monthly spending limits per person are set on the Members screen.</Text>
        {required && (
          <View style={{ gap: 12, backgroundColor: t.card, borderRadius: 14, padding: 14, borderWidth: 1, borderColor: t.border }}>
            <Text accessibilityRole="header" style={{ color: t.text, fontSize: 15, fontWeight: '700' }}>Who approves each line item</Text>
            <Text style={{ color: t.muted, fontSize: 13 }}>When an expense is submitted, each line item goes to the approver of the first rule it matches. Items that match no rule can be approved by any approver.</Text>
            {rules.map((r, n) => (
              <View key={n} style={{ gap: 8, paddingTop: n ? 12 : 0, borderTopWidth: n ? 1 : 0, borderColor: t.border }}>
                <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 8 }}>
                  <View style={{ flex: 1 }}><Field label={`Rule ${n + 1}: items of at least (${channel?.base_currency ?? ''})`} placeholder="Any amount" keyboardType="decimal-pad" value={r.min_amount}
                    onChangeText={x => setRules(rs => rs.map((q, k) => (k === n ? { ...q, min_amount: x } : q)))} /></View>
                  <IconButton name="trash-outline" label={`Remove rule ${n + 1}`} color={t.danger} onPress={() => setRules(rs => rs.filter((_, k) => k !== n))} />
                </View>
                <Chips scroll label="In category (optional)" options={cats} value={r.category_id} onChange={v => setRules(rs => rs.map((q, k) => (k === n ? { ...q, category_id: v } : q)))} />
                <Chips scroll label="Go to" options={approvers} value={r.approver_id} onChange={v => setRules(rs => rs.map((q, k) => (k === n ? { ...q, approver_id: v } : q)))} />
              </View>
            ))}
            <Button small kind="text" icon="add-circle-outline" title="Add a rule" onPress={() => setRules(rs => [...rs, { min_amount: '', category_id: null, approver_id: null }])} style={{ alignSelf: 'flex-start' }} />
          </View>
        )}
        <Button title={tr('Save')} onPress={save} disabled={!name.trim()} />
      </ScrollView>
    </Screen>
  );
}
