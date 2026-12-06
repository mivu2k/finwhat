import { useState } from 'react';
import { Linking, Text, View } from 'react-native';
import * as Print from 'expo-print';
import * as Sharing from 'expo-sharing';
import { File, Paths } from 'expo-file-system';
import { MODE, api, errMsg } from '../lib/api';
import { reportHtml } from '../lib/reportHtml';
import { localReportRows } from '../lib/localBridge';
import { Alert, Button, Card, Chips, H, useTheme } from '../lib/ui';

const CHOICES = [{ id: 'all', name: 'All' }, { id: 'pending', name: 'Pending' }, { id: 'approved', name: 'Approved' }, { id: 'unpaid', name: 'Unpaid' },
  { id: 'paid', name: 'Paid' }, { id: 'rejected', name: 'Rejected' }, { id: 'advances', name: 'Open advances' }];
const cell = (v: unknown) => { const s = String(v ?? ''); const safe = /^[=+\-@]/.test(s) ? `'${s}` : s; return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe; };

/** Choose what to include, then download. Server mode gets the server's reports; offline mode builds PDF/CSV on the phone. */
export function ReportsCard({ filters, hint, title = 'Reports' }: { filters: Record<string, string>; hint: string; title?: string }) {
  const t = useTheme();
  const [report, setReport] = useState('all');
  const offline = MODE === 'local';
  async function server(kind: string) {
    try { Linking.openURL((await api<{ url: string }>('POST', '/export-link', { kind, report, accent: t.primary, ...filters })).url); }
    catch (e) { Alert.alert('Error', errMsg(e)); }
  }
  async function phone(kind: 'pdf' | 'csv') {
    try {
      const { title, rows } = await localReportRows(report, filters.channel, filters.from, filters.to, filters.thread);
      let uri: string;
      if (kind === 'pdf') {
        const html = reportHtml({ title, rows, from: filters.from, to: filters.to, accent: t.primary });
        uri = (await Print.printToFileAsync({ html })).uri;
      } else {
        const f = new File(Paths.cache, `${report}-report.csv`);
        f.create({ overwrite: true });
        // same columns as the server's CSV, minus the multi-currency ones (offline mode has one currency)
        f.write('﻿' + [['Reference', 'Date', 'Type', 'Channel', 'Category', 'Vendor', 'Description', 'Submitted by', 'Status', 'Paid with', 'Currency', 'Amount', 'Paid', 'Receipts'].join(','),
          ...rows.map(r => [`EX-${String(r.id).slice(0, 6).toUpperCase()}`, r.date, r.kind === 'advance' ? 'Advance' : 'Expense', r.parent_channel ? `${r.parent_channel} › ${r.channel}` : r.channel,
            r.category, r.vendor, r.title, r.payer, r.status, r.payment_method, r.currency, r.amount, r.paid, r.receipts].map(cell).join(','))].join('\n'));
        uri = f.uri;
      }
      await Sharing.shareAsync(uri);
    } catch (e) { Alert.alert('Error', errMsg(e)); }
  }
  return (
    <Card>
      <H>{title}</H>
      {!filters.thread && <Chips label="What to include" value={report} onChange={r => r && setReport(r)} options={CHOICES} />}
      <Text style={{ color: t.muted, fontSize: 13 }}>{hint}</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {offline ? <>
          <Button small kind="ghost" icon="document-outline" title="PDF" onPress={() => phone('pdf')} />
          <Button small kind="ghost" icon="grid-outline" title="Excel (CSV)" onPress={() => phone('csv')} />
        </> : <>
          <Button small kind="ghost" icon="document-outline" title="PDF" onPress={() => server('pdf')} />
          <Button small kind="ghost" icon="grid-outline" title="Excel" onPress={() => server('xlsx')} />
          <Button small kind="ghost" icon="document-text-outline" title="CSV" onPress={() => server('csv')} />
          <Button small kind="ghost" icon="archive-outline" title="Receipts" onPress={() => server('receipts')} />
        </>}
      </View>
    </Card>
  );
}
