import { useState } from 'react';
import { Image, Text, View } from 'react-native';
import { router } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import type { Thread } from '../lib/api';
import { Press, Avatar, StatusPill, money, useTheme, type IconName } from '../lib/ui';
import { VoicePlayer } from './VoicePlayer';
import { useT } from '../lib/i18n';

// "3:44 PM", not "03:44 PM"
const time = (s: string) => new Date(s.includes('T') ? s : s.replace(' ', 'T') + 'Z').toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
/** A voice note's first words make a better title than "Voice note". */
const fromWords = (s: string) => { const w = s.trim().split(/\s+/), head = w.slice(0, 6).join(' '); return (head[0]?.toUpperCase() ?? '') + head.slice(1) + (w.length > 6 ? '…' : ''); };
const shortDay = (d: string) => new Date(`${d.slice(0, 10)}T12:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

/**
 * One expense in the channel stream: who posted it, then one compact card.
 * The card reads left to right: what kind (icon or receipt thumbnail), what it is, how much and where it stands.
 * The status colour is on the left edge so a scrolling eye can sort the stream by it.
 */
/** onDecide: set when the viewer can decide this expense; a long press then offers Approve / Ask / Reject in place. */
export function FeedMessage({ item, grouped, onDecide, onApprove }: { item: Thread; grouped?: boolean; onDecide?: (t: Thread) => void; onApprove?: (t: Thread) => void }) {
  const t = useTheme(), tr = useT();
  const [broken, setBroken] = useState(false); // a receipt link that fails to load falls back to the icon
  const open = () => router.push(`/thread/${item.id}`);
  const replies = Number(item.reply_count ?? 0);
  const name = item.author?.full_name ?? '?';
  const advance = item.kind === 'advance';
  const voice = item.preview?.type === 'voice' ? item.preview : null;
  const photo = item.preview?.type === 'image' ? item.preview : null;
  const title = item.title || item.vendor || (item.transcript ? fromWords(item.transcript) : `${tr(voice ? 'Voice note' : photo ? 'Receipt' : item.preview?.type === 'file' ? 'PDF receipt' : 'Expense')} · ${time(item.created_at)}`);
  const meta = [item.vendor && item.vendor !== title ? item.vendor : null, item.category?.name,
    item.expense_date ? shortDay(String(item.expense_date)) : null, item.line_items?.length ? `${item.line_items.length} items` : null].filter(Boolean).join(' · ');
  const kindIcon: IconName = advance ? 'wallet-outline' : voice ? 'mic-outline' : item.preview?.type === 'file' ? 'document-text-outline' : 'receipt-outline';
  const filled = item.amount != null;
  const pct = advance && filled ? Math.min(Number(item.accounted ?? 0) / Number(item.amount || 1), 1) : 0;

  return (
    // a chat message, not a card: the whole row is the tap target and lights up on hover; spacing and the avatar separate posts
    <Press accessibilityRole="link" onPress={open} onLongPress={onDecide ? () => onDecide(item) : undefined}
      accessibilityHint={onDecide ? 'Long press to approve, ask or reject here' : undefined}
      accessibilityLabel={`${name}: ${advance ? 'Advance' : 'Expense'} ${title}, ${filled ? money(item.amount, item.currency) : 'no amount'}, status ${item.status.replace('_', ' ')}${replies ? `, ${replies} replies` : ''}. Open thread`}
      style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => ({ flexDirection: 'row', gap: 12, paddingHorizontal: 16, paddingTop: grouped ? 4 : 12, paddingBottom: 6,
        backgroundColor: pressed || hovered ? t.surface : 'transparent' })}>
      <View style={{ width: 36 }}>{!grouped && <Avatar name={name} size={36} />}</View>
      <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
        {!grouped && (
          <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 8 }}>
            <Text style={{ color: t.text, fontWeight: '700', fontSize: 14 }} numberOfLines={1}>{name}</Text>
            <Text style={{ color: t.faint, fontSize: 12 }}>{time(item.created_at)}</Text>
          </View>
        )}
        <View>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 2 }}>
            {voice ? <VoicePlayer url={voice.url} compact />
              : photo && !broken
              ? <Image source={{ uri: photo.url }} onError={() => setBroken(true)} accessibilityIgnoresInvertColors style={{ width: 40, height: 40, borderRadius: 8, backgroundColor: t.surface }} resizeMode="cover" />
              : <View style={{ width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: advance ? t.warnSoft : t.primarySoft }}>
                  <Ionicons name={kindIcon} size={18} color={advance ? t.warn : t.primaryDark} />
                </View>}
            <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
              <Text style={{ color: t.text, fontWeight: '600', fontSize: 15 }} numberOfLines={1}>
                {advance && <Text style={{ color: t.warn, fontWeight: '700' }}>{tr('Advance')} · </Text>}{title}
              </Text>
              {meta ? <Text style={{ color: t.muted, fontSize: 13 }} numberOfLines={1}>{meta}</Text>
                // an unfinished draft is quiet: the Draft label carries the state, this line says what to do
                : item.transcribe_failed ? <Text style={{ color: t.muted, fontSize: 13 }} numberOfLines={1}>{tr("Couldn't turn the voice note into text · open to try again")}</Text>
                : !filled ? <Text style={{ color: t.muted, fontSize: 13 }} numberOfLines={1}>{tr('Needs details · tap to fill in')}</Text> : null}
            </View>
            <View style={{ alignItems: 'flex-end', gap: 4 }}>
              {filled ? <Text style={{ color: t.text, fontSize: 18, fontWeight: '800', letterSpacing: -0.3, fontVariant: ['tabular-nums'] }}>{money(item.amount, item.currency)}</Text>
                : <Text style={{ color: t.primary, fontSize: 13, fontWeight: '600' }}>{tr('Add amount')}</Text>}
              {(filled || item.status !== 'draft') && <StatusPill status={item.status} small advance={advance} />}
              {item.possible_duplicate && (
                <View accessibilityLabel="Possible duplicate: another expense here has the same amount, vendor and date"
                  style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999, backgroundColor: t.warnSoft }}>
                  <Ionicons name="copy-outline" size={12} color={t.warn} />
                  <Text style={{ color: t.warn, fontSize: 12, fontWeight: '700' }}>{tr('Possible duplicate')}</Text>
                </View>
              )}
            </View>
          </View>
          {(item.transcript || (advance && filled)) && (
            <View style={{ paddingLeft: 52, paddingTop: 4, gap: 6 }}>
              {item.transcript && (item.title || item.vendor) ? <Text style={{ color: t.muted, fontSize: 13, lineHeight: 19, fontStyle: 'italic' }} numberOfLines={2}>“{item.transcript}”</Text> : null}
              {advance && filled && (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                  <View style={{ flex: 1, height: 6, borderRadius: 3, backgroundColor: t.surface, overflow: 'hidden' }}>
                    <View style={{ height: 6, width: `${pct * 100}%`, backgroundColor: t.primary }} />
                  </View>
                  <Text style={{ color: t.muted, fontSize: 12, fontVariant: ['tabular-nums'] }}>
                    {Math.round(pct * 100)}% {tr('accounted for')}{item.holder?.full_name ? ` · ${item.holder.full_name}` : ''}
                  </Text>
                </View>
              )}
            </View>
          )}
          {onApprove && (
            // the decision on its own line: away from the row's tap target, 44px tall; ⋯ opens Ask and Reject
            <View style={{ flexDirection: 'row', gap: 8, paddingLeft: 52, paddingTop: 8 }}>
              <Press accessibilityRole="button" accessibilityLabel={`Approve ${title}`} onPress={() => onApprove(item)}
                style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, paddingHorizontal: 16, borderRadius: 999,
                  backgroundColor: pressed ? t.primaryDark : t.primary })}>
                <Ionicons name="checkmark" size={16} color={t.primaryText} />
                <Text style={{ color: t.primaryText, fontSize: 14, fontWeight: '700' }}>{tr('Approve')}</Text>
              </Press>
              {onDecide && (
                <Press accessibilityRole="button" accessibilityLabel={`More choices for ${title}: ask or reject`} onPress={() => onDecide(item)}
                  style={({ pressed }) => ({ minHeight: 44, minWidth: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 999, backgroundColor: pressed ? t.surface : 'transparent' })}>
                  <Ionicons name="ellipsis-horizontal" size={18} color={t.muted} />
                </Press>
              )}
            </View>
          )}
          {replies > 0 && (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingLeft: 52, paddingTop: 4 }}>
              <Ionicons name="chatbubble-outline" size={13} color={t.primary} />
              <Text style={{ flex: 1, fontSize: 13, color: t.muted }} numberOfLines={1}>
                <Text style={{ color: t.primary, fontWeight: '700' }}>{replies} {tr(replies === 1 ? 'reply' : 'replies')}</Text>
                {item.last_reply ? `  ${item.last_reply.author.split(' ')[0]}: ${item.last_reply.body}` : ''}
              </Text>
            </View>
          )}
        </View>
      </View>
    </Press>
  );
}
