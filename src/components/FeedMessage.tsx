import { useState } from 'react';
import { Image, Pressable, Text, View } from 'react-native';
import { router } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import type { Thread } from '../lib/api';
import { Avatar, StatusPill, money, useTheme, type IconName } from '../lib/ui';
import { VoicePlayer } from './VoicePlayer';

const time = (s: string) => new Date(s.includes('T') ? s : s.replace(' ', 'T') + 'Z').toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const shortDay = (d: string) => new Date(`${d.slice(0, 10)}T12:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

/**
 * One expense in the channel stream: who posted it, then one compact card.
 * The card reads left to right: what kind (icon or receipt thumbnail), what it is, how much and where it stands.
 * The status colour is on the left edge so a scrolling eye can sort the stream by it.
 */
export function FeedMessage({ item, grouped }: { item: Thread; grouped?: boolean }) {
  const t = useTheme();
  const [broken, setBroken] = useState(false); // a receipt link that fails to load falls back to the icon
  const open = () => router.push(`/thread/${item.id}`);
  const replies = Number(item.reply_count ?? 0);
  const name = item.author?.full_name ?? '?';
  const advance = item.kind === 'advance';
  const voice = item.preview?.type === 'voice' ? item.preview : null;
  const photo = item.preview?.type === 'image' ? item.preview : null;
  const title = item.title || item.vendor || (voice ? 'Voice note' : photo ? 'Receipt photo' : item.preview?.type === 'file' ? 'PDF receipt' : 'Untitled expense');
  const meta = [item.vendor && item.vendor !== title ? item.vendor : null, item.category?.name,
    item.expense_date ? shortDay(String(item.expense_date)) : null, item.line_items?.length ? `${item.line_items.length} items` : null].filter(Boolean).join(' · ');
  const kindIcon: IconName = advance ? 'wallet-outline' : voice ? 'mic-outline' : item.preview?.type === 'file' ? 'document-text-outline' : 'receipt-outline';
  const filled = item.amount != null;
  const pct = advance && filled ? Math.min(Number(item.accounted ?? 0) / Number(item.amount || 1), 1) : 0;

  return (
    // a chat message, not a card: the whole row is the tap target and lights up on hover; spacing and the avatar separate posts
    <Pressable accessibilityRole="link" onPress={open}
      accessibilityLabel={`${name}: ${advance ? 'Advance' : 'Expense'} ${title}, ${filled ? money(item.amount, item.currency) : 'no amount'}, status ${item.status.replace('_', ' ')}${replies ? `, ${replies} replies` : ''}. Open thread`}
      style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => ({ flexDirection: 'row', gap: 12, paddingHorizontal: 16, paddingTop: grouped ? 4 : 12, paddingBottom: 6,
        backgroundColor: pressed || hovered ? t.surface : 'transparent' })}>
      <View style={{ width: 36 }}>{!grouped && <Avatar name={name} size={36} />}</View>
      <View style={{ flex: 1, minWidth: 0, gap: 4, maxWidth: 620 }}>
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
                {advance && <Text style={{ color: t.warn, fontWeight: '700' }}>Advance · </Text>}{title}
              </Text>
              {meta ? <Text style={{ color: t.muted, fontSize: 13 }} numberOfLines={1}>{meta}</Text>
                : !filled ? <Text style={{ color: t.warn, fontSize: 13, fontWeight: '600' }} numberOfLines={1}>Needs details · tap to fill in</Text> : null}
            </View>
            <View style={{ alignItems: 'flex-end', gap: 4 }}>
              <Text style={{ color: filled ? t.text : t.faint, fontSize: filled ? 16 : 13, fontWeight: filled ? '700' : '500', fontVariant: ['tabular-nums'] }}>
                {filled ? money(item.amount, item.currency) : '—'}
              </Text>
              <StatusPill status={item.status} small advance={advance} />
            </View>
          </View>
          {(item.transcript || (advance && filled)) && (
            <View style={{ paddingLeft: 52, paddingTop: 4, gap: 6 }}>
              {item.transcript ? <Text style={{ color: t.muted, fontSize: 13, lineHeight: 19, fontStyle: 'italic' }} numberOfLines={2}>“{item.transcript}”</Text> : null}
              {advance && filled && (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                  <View style={{ flex: 1, height: 6, borderRadius: 3, backgroundColor: t.surface, overflow: 'hidden' }}>
                    <View style={{ height: 6, width: `${pct * 100}%`, backgroundColor: t.primary }} />
                  </View>
                  <Text style={{ color: t.muted, fontSize: 12, fontVariant: ['tabular-nums'] }}>
                    {Math.round(pct * 100)}% accounted{item.holder?.full_name ? ` · ${item.holder.full_name}` : ''}
                  </Text>
                </View>
              )}
            </View>
          )}
          {replies > 0 && (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingLeft: 52, paddingTop: 4 }}>
              <Ionicons name="chatbubble-outline" size={13} color={t.primary} />
              <Text style={{ flex: 1, fontSize: 13, color: t.muted }} numberOfLines={1}>
                <Text style={{ color: t.primary, fontWeight: '700' }}>{replies} {replies === 1 ? 'reply' : 'replies'}</Text>
                {item.last_reply ? `  ${item.last_reply.author.split(' ')[0]}: ${item.last_reply.body}` : ''}
              </Text>
            </View>
          )}
        </View>
      </View>
    </Pressable>
  );
}
