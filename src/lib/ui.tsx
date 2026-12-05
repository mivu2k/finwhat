import { AccessibilityInfo, ActivityIndicator, Animated, Easing, LayoutAnimation, Modal, Platform, Pressable, ScrollView, Text, TextInput, View, useColorScheme,
  type PressableProps, type PressableStateCallbackType, type StyleProp, type TextInputProps, type ViewStyle } from 'react-native';
import { createElement, useEffect, useRef, useState, useSyncExternalStore, type ComponentProps, type ReactNode } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import DateTimePicker, { DateTimePickerAndroid } from '@react-native-community/datetimepicker';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import { BlurView } from 'expo-blur';
import * as Haptics from 'expo-haptics';
import { api, flushOutbox, onOutboxChange } from './api';
import { useT } from './i18n';
import type { Status } from './workflow';
import { LABEL } from './workflow';

// ───── motion: every press springs, cards arrive, the glass backdrop drifts. Each style has its own feel. ─────
// Off when the phone asks for less motion (Settings → Accessibility → Remove animations).
let reduceMotion = false;
AccessibilityInfo.isReduceMotionEnabled?.().then(v => { reduceMotion = v; }).catch(() => {});
AccessibilityInfo.addEventListener?.('reduceMotionChanged', v => { reduceMotion = v; });
const useNative = Platform.OS !== 'web';
/** how a press feels per style: how far it sinks and how much it bounces back */
const FEEL: Record<string, { scale: number; bounce: number; ripple?: boolean }> = {
  glass: { scale: 0.97, bounce: 3 }, neumorph: { scale: 0.98, bounce: 0 }, skeuo: { scale: 0.98, bounce: 1 },
  minimal: { scale: 0.98, bounce: 1 }, flat: { scale: 0.98, bounce: 2 }, material: { scale: 0.99, bounce: 0, ripple: true }, bento: { scale: 0.97, bounce: 3 },
};
const AnimatedPressable = Animated.createAnimatedComponent(Pressable);
/** Pressable that springs when pressed (drop-in: same props, style may be a function of { pressed }). */
export function Press({ style, onPressIn, onPressOut, android_ripple, enter, ...p }: PressableProps & {
  style?: StyleProp<ViewStyle> | ((s: PressableStateCallbackType) => StyleProp<ViewStyle>); /** fade and lift in when it first appears (list rows) */ enter?: boolean }) {
  const t = useTheme();
  const appear = useAppear() as unknown as { opacity: Animated.Value; transform: object[] };
  const feel = FEEL[t.style ?? 'glass'] ?? FEEL.glass;
  const [scale] = useState(() => new Animated.Value(1));
  const [pressed, setPressed] = useState(false);
  const spring = (to: number) => { if (!reduceMotion) Animated.spring(scale, { toValue: to, useNativeDriver: useNative, speed: 28, bounciness: feel.bounce }).start(); };
  const resolved = typeof style === 'function' ? style({ pressed, hovered: false } as PressableStateCallbackType) : style;
  return (
    <AnimatedPressable {...p} android_ripple={android_ripple ?? (feel.ripple ? { color: t.primarySoft, foreground: true } : undefined)}
      onPressIn={e => { setPressed(true); spring(feel.scale); onPressIn?.(e); }}
      onPressOut={e => { setPressed(false); spring(1); onPressOut?.(e); }}
      style={[resolved, enter ? { opacity: appear.opacity, transform: [...appear.transform, { scale }] } : { transform: [{ scale }] }] as never} />
  );
}
/** Style that fades and lifts a view in once, when it first appears. `delay` staggers a list. */
export function useAppear(delay = 0): ViewStyle {
  const [v] = useState(() => new Animated.Value(reduceMotion ? 1 : 0));
  useEffect(() => { if (!reduceMotion) Animated.timing(v, { toValue: 1, duration: 220, delay: Math.min(delay, 200), easing: Easing.out(Easing.cubic), useNativeDriver: useNative }).start(); }, [v, delay]);
  return { opacity: v, transform: [{ translateY: v.interpolate({ inputRange: [0, 1], outputRange: [6, 0] }) }] } as unknown as ViewStyle;
}
export function Appear({ children, delay = 0, style }: { children: ReactNode; delay?: number; style?: StyleProp<ViewStyle> }) {
  return <Animated.View style={[style, useAppear(delay)]}>{children}</Animated.View>;
}
/** Smoothly animates the next layout change (tab widths, rows appearing or leaving). */
export const animateLayout = () => { if (!reduceMotion) LayoutAnimation.configureNext(LayoutAnimation.create(260, 'easeInEaseOut', 'opacity')); };

// ───── design system ─────
// Colour: warm paper ground, ink text, one deep-teal accent; status colours carry meaning and nothing else does.
// Flat surfaces: tone steps between ground, card and surface instead of gradients and heavy shadows.
// Radius: 10/14/20/pill. Spacing: multiples of 4. Type: 28 title, 20 section, 16 list title, 15 body, 13 secondary, 12 caption.
const light = {
  bg: '#EEF2F6', card: 'rgba(255,255,255,0.62)', surface: 'rgba(255,255,255,0.4)', text: '#14171B', muted: '#4A525C', faint: '#5E6670', border: 'rgba(20,23,27,0.10)',
  glassEdge: 'rgba(255,255,255,0.75)', glassShadow: 'rgba(31,41,55,0.12)', blobA: '#7DD3C8', blobB: '#A5B4FC', blobC: '#FBCFE8',
  primary: '#0F766E', primaryDark: '#0B524D', primarySoft: '#DDF1EE', primaryText: '#FFFFFF',
  accent: '#3E6373', danger: '#C02B2B', dangerSoft: '#FBE6E4', warn: '#8A5A00', warnSoft: '#FCEFCF',
  bubbleMe: '#DDF1EE', bubble: '#FFFFFF', chatBg: '#EEF2F6', shadow: '#2A2416',
  container: '#FFFFFF', containerHigh: '#F3F5F8', primaryContainer: '#0F766E', onPrimaryContainer: '#FFFFFF',
  navy: '#17191C', onNavy: '#FFFFFF', hero: ['#0F766E', '#0F766E'] as [string, string], onHero: '#FFFFFF',
};
const dark: typeof light = {
  bg: '#0D1117', card: 'rgba(255,255,255,0.07)', surface: 'rgba(255,255,255,0.04)', text: '#EEF0F2', muted: '#AEB5BD', faint: '#868E97', border: 'rgba(255,255,255,0.10)',
  glassEdge: 'rgba(255,255,255,0.14)', glassShadow: 'rgba(0,0,0,0.45)', blobA: '#0F766E', blobB: '#3730A3', blobC: '#6B2160',
  primary: '#3CC4B4', primaryDark: '#A8EBE2', primarySoft: '#123A36', primaryText: '#062421',
  accent: '#A6CCDF', danger: '#FF8E86', dangerSoft: '#3D1D1B', warn: '#F2C14E', warnSoft: '#3A2F12',
  bubbleMe: '#123A36', bubble: '#1B2028', chatBg: '#0D1117', shadow: '#000000',
  container: '#161B22', containerHigh: '#1B2028', primaryContainer: '#3CC4B4', onPrimaryContainer: '#062421',
  navy: '#ECEDEE', onNavy: '#101214', hero: ['#14524C', '#14524C'], onHero: '#FFFFFF',
};
export type Theme = typeof light & { style?: string };

// ───── appearance: each person picks light / dark / follow the device, and an accent colour (kept on this device) ─────
export type ThemeMode = 'system' | 'light' | 'dark';
type Acc = { primary: string; primaryDark: string; primarySoft: string; primaryText: string };
export const ACCENTS: Record<string, { name: string; light: Acc; dark: Acc }> = {
  teal: { name: 'Teal', light: { primary: '#0F766E', primaryDark: '#0B524D', primarySoft: '#DDF1EE', primaryText: '#FFFFFF' }, dark: { primary: '#3CC4B4', primaryDark: '#A8EBE2', primarySoft: '#123A36', primaryText: '#062421' } },
  blue: { name: 'Blue', light: { primary: '#2563EB', primaryDark: '#1E40AF', primarySoft: '#E0EAFF', primaryText: '#FFFFFF' }, dark: { primary: '#6EA8FE', primaryDark: '#C7DCFF', primarySoft: '#17305A', primaryText: '#071A3A' } },
  violet: { name: 'Violet', light: { primary: '#6D4AD6', primaryDark: '#4C2FA8', primarySoft: '#ECE6FF', primaryText: '#FFFFFF' }, dark: { primary: '#A992FF', primaryDark: '#DCD2FF', primarySoft: '#2C2350', primaryText: '#160D33' } },
  green: { name: 'Green', light: { primary: '#2E7D32', primaryDark: '#1B5E20', primarySoft: '#E3F2E4', primaryText: '#FFFFFF' }, dark: { primary: '#6FCF7A', primaryDark: '#CDEFD1', primarySoft: '#183A1C', primaryText: '#082A0D' } },
  amber: { name: 'Amber', light: { primary: '#B45309', primaryDark: '#7C3A06', primarySoft: '#FCEFD9', primaryText: '#FFFFFF' }, dark: { primary: '#F2B04A', primaryDark: '#FBE2B5', primarySoft: '#3D2C10', primaryText: '#2A1A02' } },
  rose: { name: 'Rose', light: { primary: '#BE185D', primaryDark: '#8A1043', primarySoft: '#FCE4EE', primaryText: '#FFFFFF' }, dark: { primary: '#F27BAA', primaryDark: '#FBD0E1', primarySoft: '#44172A', primaryText: '#2E0718' } },
};
/** Any hue picked on the colour bar is stored as "h<degrees>" and turned into a light and a dark accent set. */
export const hueAccent = (h: number) => ({ name: 'Custom',
  light: { primary: `hsl(${h}, 70%, 34%)`, primaryDark: `hsl(${h}, 72%, 24%)`, primarySoft: `hsl(${h}, 60%, 92%)`, primaryText: '#FFFFFF' },
  dark: { primary: `hsl(${h}, 65%, 62%)`, primaryDark: `hsl(${h}, 70%, 84%)`, primarySoft: `hsl(${h}, 40%, 18%)`, primaryText: `hsl(${h}, 60%, 9%)` } });
export const accentSet = (id: string) => ACCENTS[id] ?? (/^h\d{1,3}$/.test(id) ? hueAccent(Number(id.slice(1)) % 360) : ACCENTS.teal);
let prefs: { mode: ThemeMode; accent: string; style: string; bg: string | null; palette: string | null } = { mode: 'system', accent: 'teal', style: 'glass', bg: null, palette: null };
// ───── 3-colour palette (base 60% / support 30% / accent 10%): "#090709,#CAC8C7,#D12D23". Overrides mode, accent and background. ─────
export const PALETTE_RE = /^#[0-9a-f]{6},#[0-9a-f]{6},#[0-9a-f]{6}$/i;
const rgb = (h: string) => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
const hex = (c: number[]) => '#' + c.map(v => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');
export const mix = (a: string, b: string, k: number) => { const x = rgb(a), y = rgb(b); return hex(x.map((v, i) => v + (y[i] - v) * k)); };
export const lum = (h: string) => { const [r, g, b] = rgb(h).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
export const hslHex = (h: number, s: number, l: number) => { s /= 100; l /= 100; const f = (n: number) => { const k = (n + h / 30) % 12; return l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1)); }; return hex([f(0) * 255, f(8) * 255, f(4) * 255]); };
export const hexHsl = (hx: string) => { const [r, g, b] = rgb(hx).map(v => v / 255), mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn;
  if (!d) return [0, 0, Math.round(l * 100)];
  const s = d / (1 - Math.abs(2 * l - 1)), h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [Math.round((h * 60 + 360) % 360), Math.round(s * 100), Math.round(l * 100)]; };
function paletteTokens(p: string): Partial<Theme> {
  const [base, sup, acc] = p.split(','), dk = lum(base) < 0.2;
  const text = dk ? (lum(sup) > 0.3 ? sup : '#F2F2F2') : (lum(sup) < 0.1 ? sup : '#151515');
  const card = mix(base, sup, dk ? 0.1 : 0.06), onAcc = lum(acc) > 0.35 ? '#111111' : '#FFFFFF';
  return { bg: base, chatBg: base, text, muted: mix(text, base, 0.3), faint: mix(text, base, 0.5), border: mix(base, sup, 0.22),
    card, container: card, containerHigh: mix(base, sup, 0.16), surface: mix(base, sup, dk ? 0.05 : 0.1), bubble: card,
    primary: acc, primaryText: onAcc, primaryContainer: acc, onPrimaryContainer: onAcc, primarySoft: mix(base, acc, 0.18), bubbleMe: mix(base, acc, 0.18),
    primaryDark: dk ? mix(acc, '#FFFFFF', 0.45) : mix(acc, '#000000', 0.3), hero: [acc, acc], glassEdge: mix(base, sup, 0.3),
    // background washes are tinted from the base, so a dark palette never gets a bright wash behind its light text
    blobA: mix(base, acc, dk ? 0.5 : 0.6), blobB: mix(base, sup, dk ? 0.18 : 0.3), blobC: mix(base, acc, dk ? 0.3 : 0.4) };
}
const prefListeners = new Set<() => void>();
export const getAppearance = () => prefs;
export function setAppearance(p: Partial<typeof prefs>) {
  prefs = { ...prefs, ...p }; touched = true;
  applyRadius();
  AsyncStorage.setItem('expensechat.theme', JSON.stringify(prefs)).catch(() => {});
  prefListeners.forEach(f => f());
}
// the device copy only fills in until something newer (the profile, a tap) has been applied
let touched = false;
AsyncStorage.getItem('expensechat.theme').then(v => { if (v && !touched) { const p = JSON.parse(v); prefs = { mode: ['light', 'dark'].includes(p.mode) ? p.mode : 'system', accent: ACCENTS[p.accent] || /^h\d{1,3}$/.test(p.accent) ? p.accent : 'teal',
  style: STYLES[p.style] ? p.style : 'glass', bg: /^h\d{1,3}$/.test(p.bg ?? '') ? p.bg : null, palette: PALETTE_RE.test(p.palette ?? '') ? p.palette : null }; applyRadius(); prefListeners.forEach(f => f()); } }).catch(() => {});
export const useAppearance = () => useSyncExternalStore(cb => { prefListeners.add(cb); return () => prefListeners.delete(cb); }, getAppearance, getAppearance);
/** true when the app is drawn dark, by choice or by following the device. */
export function useIsDark() {
  const device = useColorScheme();
  const p = useAppearance();
  if (p.palette) return lum(p.palette.slice(0, 7)) < 0.2; // a palette decides light or dark by its base colour
  return p.mode === 'system' ? device === 'dark' : p.mode === 'dark';
}
const themes = new Map<string, Theme>(); // one object per (mode, accent), so memoised children don't re-render for nothing
export function useTheme(): Theme {
  const deviceDark = useIsDark(), { accent, style, bg, palette } = useAppearance();
  const st = STYLES[style] ?? STYLES.glass, isDark = palette ? lum(palette.slice(0, 7)) < 0.2 : st.forceDark || deviceDark;
  const k = `${isDark}-${accent}-${style}-${bg}-${palette}`;
  if (!themes.has(k)) {
    const a = accentSet(accent)[isDark ? 'dark' : 'light'], base = isDark ? dark : light;
    const t0 = { ...base, ...a, bubbleMe: a.primarySoft, primaryContainer: a.primary, onPrimaryContainer: a.primaryText,
      hero: [isDark ? a.primarySoft : a.primary, isDark ? a.primarySoft : a.primary] as [string, string], style };
    // a picked background wins over the style's own ground; set before the style too, so styles built on the ground (neumorphism) follow it
    const pickedBg = bg ? (isDark ? `hsl(${Number(bg.slice(1))}, 28%, 8%)` : `hsl(${Number(bg.slice(1))}, 45%, 93%)`) : null;
    if (pickedBg) t0.bg = t0.chatBg = pickedBg;
    if (palette) Object.assign(t0, paletteTokens(palette));
    const t1 = { ...t0, ...st.tokens?.(t0, isDark) };
    if (pickedBg) t1.bg = t1.chatBg = pickedBg;
    if (palette) {
      Object.assign(t1, paletteTokens(palette)); // the palette's colours win; the style keeps its shapes
      // ...and styles whose look is built from the ground keep it: glass its see-through panes,
      // neumorphism its cards in the ground colour with a dark shadow and a faint highlight (not the palette's grey edge)
      if (style === 'glass' || style === 'neumorph') {
        const g = st.tokens!(t1, isDark);
        Object.assign(t1, { card: g.card, surface: g.surface, container: g.container, glassEdge: g.glassEdge, glassShadow: g.glassShadow });
      }
    }
    themes.set(k, t1);
  }
  return themes.get(k)!;
}
// ───── UI styles: one choice in Profile changes how every panel, chip and field is drawn ─────
// Each style sets the panel recipe (raised = cards, buttons, chips; inset = fields, selected/pressed), corner radius,
// whether the soft colour backdrop shows, and may adjust colours. Accent and background colour still apply on top.
type Recipe = { name: string; radius: number; backdrop: boolean; forceDark?: boolean;
  raised: (t: Theme, d: number) => ViewStyle; inset: (t: Theme) => ViewStyle; tokens?: (t: Theme, dark: boolean) => Partial<Theme> };
const blur = { backdropFilter: 'blur(18px) saturate(160%)', WebkitBackdropFilter: 'blur(18px) saturate(160%)' } as unknown as ViewStyle;
const sh = (s: string) => ({ boxShadow: s } as ViewStyle);
const solid = (t: Theme, dark: boolean) => ({ card: dark ? '#161B22' : '#FFFFFF', surface: dark ? '#0F141A' : '#F1F3F6' });
export const STYLES: Record<string, Recipe> = {
  minimal: { name: 'Minimalism', radius: 8, backdrop: false, tokens: solid,
    raised: t => ({ backgroundColor: t.card, borderWidth: 1, borderColor: t.border }), inset: t => ({ backgroundColor: t.surface }) },
  glass: { name: 'Glassmorphism', radius: 20, backdrop: true,
    // frosted pane: translucent fill, a bright top edge where light catches it, a soft shadow under it
    tokens: (t, d) => ({ card: d ? 'rgba(255,255,255,0.08)' : 'rgba(255,255,255,0.52)', surface: d ? 'rgba(255,255,255,0.05)' : 'rgba(255,255,255,0.34)',
      container: d ? 'rgba(22,27,36,0.82)' : 'rgba(255,255,255,0.80)', glassEdge: d ? 'rgba(255,255,255,0.16)' : 'rgba(255,255,255,0.85)',
      glassShadow: d ? 'rgba(0,0,0,0.45)' : 'rgba(31,41,80,0.14)', border: d ? 'rgba(255,255,255,0.12)' : 'rgba(20,23,27,0.08)' }),
    raised: (t, d) => ({ backgroundColor: t.card, borderWidth: 1, borderColor: t.glassEdge, ...blur,
      ...sh(`inset 0 1px 0 ${t.glassEdge}, 0 ${d}px ${d * 4}px ${t.glassShadow}`) }),
    inset: t => ({ backgroundColor: t.surface, borderWidth: 1, borderColor: t.glassEdge, ...blur }) },
  neumorph: { name: 'Neumorphism', radius: 18, backdrop: false,
    tokens: (t, d) => ({ card: t.bg, surface: t.bg, container: t.bg, glassShadow: d ? 'rgba(0,0,0,0.6)' : 'rgba(0,0,0,0.16)', glassEdge: d ? 'rgba(255,255,255,0.05)' : 'rgba(255,255,255,0.9)' }),
    raised: (t, d) => ({ backgroundColor: t.bg, ...sh(`${d}px ${d}px ${d * 2}px ${t.glassShadow}, -${d}px -${d}px ${d * 2}px ${t.glassEdge}`) }),
    inset: t => ({ backgroundColor: t.bg, ...sh(`inset 3px 3px 6px ${t.glassShadow}, inset -3px -3px 6px ${t.glassEdge}`) }) },
  skeuo: { name: 'Skeuomorphism', radius: 12, backdrop: false, tokens: (t, d) => ({ card: d ? '#2B2620' : '#FBF6EC', surface: d ? '#1F1B16' : '#EFE6D4', bg: d ? '#17140F' : '#E8DFCC', border: d ? '#4A4033' : '#C9B994' }),
    raised: (t, d) => ({ backgroundColor: t.card, borderWidth: 1, borderColor: t.border, ...sh(`0 ${d / 2}px ${d}px rgba(0,0,0,0.25), inset 0 1px 0 rgba(255,255,255,0.7), inset 0 -2px 0 rgba(0,0,0,0.08)`) }),
    inset: t => ({ backgroundColor: t.surface, borderWidth: 1, borderColor: t.border, ...sh('inset 0 2px 4px rgba(0,0,0,0.25)') }) },
  flat: { name: 'Flat Design', radius: 6, backdrop: false, tokens: (t, d) => ({ card: d ? '#1F2630' : '#FFFFFF', surface: d ? '#2A323D' : '#E6EAF0', bg: d ? '#141A21' : '#ECF0F4' }),
    raised: t => ({ backgroundColor: t.card }), inset: t => ({ backgroundColor: t.surface }) },
  material: { name: 'Material Design', radius: 12, backdrop: false, tokens: solid,
    raised: (t, d) => ({ backgroundColor: t.card, ...sh(`0 1px ${d / 2 + 1}px rgba(0,0,0,0.20), 0 ${d / 3}px ${d}px rgba(0,0,0,0.12)`) }), inset: t => ({ backgroundColor: t.surface }) },
  bento: { name: 'Bento UI', radius: 24, backdrop: false, tokens: (t, d) => ({ card: d ? '#1A1F27' : '#FFFFFF', surface: d ? '#232A34' : '#F0F2F5', bg: d ? '#0B0E12' : '#E9ECF0' }),
    raised: t => ({ backgroundColor: t.card, borderWidth: 1, borderColor: t.border }), inset: t => ({ backgroundColor: t.surface }) },
};
// ponytail: radius is a shared mutable object so the 40+ existing `radius.md` call sites follow the style without a rewrite
export const radius = { sm: 10, md: 14, lg: 20, pill: 999 };
function applyRadius() {
  const r = (STYLES[prefs.style] ?? STYLES.glass).radius;
  Object.assign(radius, { sm: Math.round(r * 0.5), md: Math.round(r * 0.7), lg: r, pill: r === 0 ? 0 : 999 });
}
const recipe = (t: Theme) => STYLES[t.style ?? 'glass'] ?? STYLES.glass;
/** Panel (cards, buttons, chips) in the chosen style. `d` = how high it floats. */
export const raised = (t: Theme, d = 6): ViewStyle => recipe(t).raised(t, d);
/** Recessed (text fields, the selected option, a pressed button). */
export const inset = (t: Theme, _d = 4): ViewStyle => recipe(t).inset(t);
/** A rainbow bar: tap or drag along it to pick a hue. */
/** `colors`/`thumb` turn it into any other 0-359 slider (lightness, saturation). */
export function HueBar({ value, onChange, colors, thumb, label = 'Any colour' }: { value: number | null; onChange: (hue: number) => void;
  colors?: string[]; thumb?: (v: number) => string; label?: string }) {
  const t = useTheme();
  const [w, setW] = useState(1);
  const pick = (x: number) => onChange(Math.round(Math.max(0, Math.min(1, x / w)) * 359));
  return (
    <View accessibilityRole="adjustable" accessibilityLabel={label} accessibilityValue={{ text: value == null ? 'not set' : `${Math.round(value / 3.59)}%` }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={e => onChange(((value ?? 0) + (e.nativeEvent.actionName === 'increment' ? 15 : 345)) % 360)}
      onLayout={e => setW(e.nativeEvent.layout.width || 1)}
      onStartShouldSetResponder={() => true} onMoveShouldSetResponder={() => true}
      onResponderGrant={e => pick(e.nativeEvent.locationX)} onResponderMove={e => pick(e.nativeEvent.locationX)}
      style={{ height: 36, justifyContent: 'center' }}>
      <LinearGradient colors={(colors ?? ['hsl(0,70%,45%)', 'hsl(60,70%,45%)', 'hsl(120,70%,40%)', 'hsl(180,70%,40%)', 'hsl(240,70%,55%)', 'hsl(300,70%,50%)', 'hsl(359,70%,45%)']) as [string, string, ...string[]]}
        start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} pointerEvents="none" style={{ height: 14, borderRadius: 7 }} />
      {value != null && (
        <View pointerEvents="none" style={{ position: 'absolute', left: (value / 359) * w - 14, width: 28, height: 28, borderRadius: 14, borderWidth: 3, borderColor: t.text,
          backgroundColor: thumb ? thumb(value) : `hsl(${value}, 70%, 40%)` }} />
      )}
    </View>
  );
}

/** Card surface: raised. */
export const shadow = (t: Theme): ViewStyle => raised(t);
export const glass = shadow;
const float = (t: Theme): ViewStyle => ({ shadowColor: t.shadow, shadowOpacity: 0.22, shadowRadius: 16, shadowOffset: { width: 0, height: 6 }, elevation: 6 });

/** The rounded blue panel used at the top of key screens. */
export function HeroPanel({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const t = useTheme();
  return <View style={[{ borderRadius: 24, padding: 18, gap: 14, ...raised(t) }, style]}>{children}</View>;
}

/** Section title with a count badge, as in lists. */
export function SectionTitle({ title, count, right }: { title: string; count?: number; right?: ReactNode }) {
  const t = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 32 }}>
      <Text accessibilityRole="header" style={{ color: t.text, fontSize: 17, fontWeight: '700', flexShrink: 1 }} numberOfLines={1}>{title}</Text>
      {count != null && <View style={{ minWidth: 22, height: 20, borderRadius: 10, paddingHorizontal: 6, backgroundColor: t.navy, alignItems: 'center', justifyContent: 'center' }}>
        <Text style={{ color: t.onNavy, fontSize: 11, fontWeight: '700' }}>{count}</Text>
      </View>}
      <View style={{ flex: 1 }} />
      {right}
    </View>
  );
}

/** Placeholder rows while data loads, so screens don't jump or sit blank. */
export function Skeleton({ rows = 4, height = 72 }: { rows?: number; height?: number }) {
  const t = useTheme();
  const [pulse] = useState(() => new Animated.Value(0.5));
  useEffect(() => {
    const a = Animated.loop(Animated.sequence([
      Animated.timing(pulse, { toValue: 1, duration: 700, useNativeDriver: Platform.OS !== 'web' }),
      Animated.timing(pulse, { toValue: 0.5, duration: 700, useNativeDriver: Platform.OS !== 'web' }),
    ]));
    a.start();
    return () => a.stop();
  }, [pulse]);
  return (
    <View accessibilityLabel="Loading" style={{ gap: 10, padding: 16 }}>
      {Array.from({ length: rows }, (_, i) => <Animated.View key={i} style={{ height, borderRadius: radius.lg, backgroundColor: t.surface, opacity: pulse }} />)}
    </View>
  );
}

export type IconName = ComponentProps<typeof Ionicons>['name'];
export const Icon = ({ name, size = 20, color }: { name: IconName; size?: number; color?: string }) => {
  const t = useTheme();
  return <Ionicons name={name} size={size} color={color ?? t.text} />;
};

// mid-tone so the same hue reads on the light and the dark ground; tints use it at 10-15% alpha
export const STATUS_COLOR: Record<Status, string> = {
  draft: '#7B8490', submitted: '#3B7DD8', under_review: '#8B6CD8', approved: '#2E9E62', rejected: '#D9534F',
  needs_info: '#E08A2E', unpaid: '#C9962B', paid: '#169C8C', closed: '#6B7280',
};

export function StatusPill({ status, small, advance }: { status: Status; small?: boolean; advance?: boolean }) {
  // for an advance, "paid" means the money was handed over, not that the matter is settled
  const tr = useT(), dk = useIsDark();
  // the label's colour is lifted in dark mode and deepened in light mode so it reads on glass either way
  const base = STATUS_COLOR[status], c = dk ? mix(base, '#FFFFFF', 0.4) : mix(base, '#000000', 0.38); // every status ≥4.5:1 on its pill in light mode
  const text = advance && status === 'paid' ? 'Handed over' : tr(LABEL[status]);
  return (
    <View accessibilityLabel={`Status ${text}`}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: base + (dk ? '33' : '1F'), borderRadius: radius.pill,
        paddingHorizontal: small ? 8 : 10, paddingVertical: small ? 3 : 4, minHeight: 20, alignSelf: 'flex-start' }}>
      <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: c }} />
      <Text style={{ color: c, fontSize: 12, fontWeight: '700' }}>{text}</Text>
    </View>
  );
}

// deterministic soft color per name
const AVATAR = ['#0E9F6E', '#6366F1', '#EC4899', '#F59E0B', '#06B6D4', '#8B5CF6', '#EF4444', '#14B8A6'];
export function Avatar({ name, size = 44, icon }: { name: string; size?: number; icon?: IconName }) {
  const n = name || '?';
  const c = AVATAR[[...n].reduce((s, ch) => s + ch.charCodeAt(0), 0) % AVATAR.length];
  const initials = n.replace(/\(.*?\)|^#/g, '').split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase();
  return (
    <View accessibilityElementsHidden style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: c + '22',
      alignItems: 'center', justifyContent: 'center' }}>
      {icon ? <Ionicons name={icon} size={size * 0.45} color={c} />
        : <Text style={{ color: c, fontWeight: '800', fontSize: size * 0.36 }}>{initials}</Text>}
    </View>
  );
}

type BtnKind = 'primary' | 'ghost' | 'danger' | 'text';
export function Button({ title, onPress, kind = 'primary', disabled, busy, icon, small, style }: {
  title: string; onPress: () => void; kind?: BtnKind; disabled?: boolean; busy?: boolean; icon?: IconName; small?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const t = useTheme();
  const fg = { primary: t.primaryText, ghost: t.primary, danger: t.danger, text: t.primary }[kind];
  return (
    <Press accessibilityRole="button" accessibilityLabel={title} disabled={disabled || busy}
      onPress={() => { if (kind === 'primary' && Platform.OS !== 'web') Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {}); onPress(); }}
      style={({ pressed }) => [{ minHeight: small ? 40 : 52, paddingHorizontal: small ? 14 : 20, borderRadius: radius.md,
        flexDirection: 'row', gap: 8, justifyContent: 'center', alignItems: 'center', opacity: disabled ? 0.45 : 1,
        // raised at rest, pressed in while held; the primary button keeps the accent fill so the main action stands out
        ...(kind === 'text' ? {} : pressed ? inset(t, small ? 3 : 4) : raised(t, small ? 3 : 5)),
        ...(kind === 'primary' && { backgroundColor: t.primary }) }, style]}>
      {busy ? <ActivityIndicator color={fg} /> : <>
        {icon && <Ionicons name={icon} size={small ? 16 : 18} color={fg} />}
        <Text style={{ color: fg, fontWeight: '700', fontSize: small ? 13 : 15, flexShrink: 1 }}>{title}</Text>
      </>}
    </Press>
  );
}

export function IconButton({ name, onPress, label, color, size = 22, bg }: { name: IconName; onPress: () => void; label: string; color?: string; size?: number; bg?: string }) {
  const t = useTheme();
  return (
    <Press accessibilityRole="button" accessibilityLabel={label} onPress={onPress} hitSlop={6}
      style={({ pressed }) => ({ width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center',
        ...(bg ? { ...(pressed ? inset(t, 3) : raised(t, 3)), backgroundColor: bg } : { backgroundColor: pressed ? t.surface : 'transparent' }) })}>
      <Ionicons name={name} size={size} color={color ?? t.text} />
    </Press>
  );
}

export function Field({ label, icon, right, ...props }: TextInputProps & { label?: string; icon?: IconName; right?: ReactNode }) {
  const t = useTheme();
  const [focus, setFocus] = useState(false);
  return (
    <View style={{ gap: 6 }}>
      {label ? <Text style={{ color: t.muted, fontSize: 12, fontWeight: '600', letterSpacing: 0.3 }}>{label}</Text> : null}
      <View style={[{ flexDirection: 'row', alignItems: props.multiline ? 'flex-start' : 'center', gap: 10, minHeight: 56,
        ...inset(t), borderRadius: radius.md, paddingHorizontal: 14,
        borderWidth: 1.5, borderColor: focus ? t.primary : t.glassEdge }, props.style as ViewStyle]}>
        {icon && <Ionicons name={icon} size={18} color={t.faint} style={props.multiline ? { marginTop: 14 } : undefined} />}
        <TextInput accessibilityLabel={label ?? props.placeholder} placeholderTextColor={t.faint} {...props}
          onFocus={e => { setFocus(true); props.onFocus?.(e); }} onBlur={e => { setFocus(false); props.onBlur?.(e); }}
          style={[{ flex: 1, color: t.text, fontSize: 15, paddingVertical: 12 },
            Platform.OS === 'web' ? ({ outlineStyle: 'none' } as object) : null, props.multiline ? { minHeight: 80, textAlignVertical: 'top' } : null]} />
        {right}
      </View>
    </View>
  );
}

const isoDay = (offset: number) => { const d = new Date(); d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const toDate = (v: string) => (/^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(`${v}T12:00:00`) : new Date());
const fromDate = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const pretty = (v: string) => (v ? toDate(v).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) : '');
/** Date picker: native calendar on phones, the browser's date input on web, plus one-tap Today / Yesterday. */
export function DateField({ label, value, onChangeText, optional, style }: {
  label: string; value: string; onChangeText: (v: string) => void; optional?: boolean; style?: StyleProp<ViewStyle>;
}) {
  const t = useTheme();
  const quick: [string, string][] = [['Today', isoDay(0)], ['Yesterday', isoDay(-1)], ...(optional ? [['In 7 days', isoDay(7)] as [string, string]] : [])];
  const box: ViewStyle = { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 56, ...inset(t), borderRadius: radius.md, paddingHorizontal: 14 };
  const onPick = (_: unknown, d?: Date) => d && onChangeText(fromDate(d));
  let input: ReactNode;
  if (Platform.OS === 'web') {
    input = (
      <View style={[box, style]}>
        <Ionicons name="calendar-outline" size={18} color={t.faint} />
        {createElement('input', { type: 'date', value, 'aria-label': label, onChange: (e: { target: { value: string } }) => onChangeText(e.target.value),
          style: { flex: 1, minWidth: 0, width: '100%', border: 'none', outline: 'none', background: 'transparent', color: t.text, fontSize: 15, fontFamily: 'inherit', padding: '12px 0', colorScheme: 'light dark' } })}
      </View>
    );
  } else if (Platform.OS === 'ios') {
    input = (
      <View style={[box, style]}>
        <Ionicons name="calendar-outline" size={18} color={t.faint} />
        <Text style={{ color: t.muted, flex: 1 }}>{value ? '' : 'Pick a date'}</Text>
        <DateTimePicker value={toDate(value)} mode="date" display="compact" onValueChange={onPick} accessibilityLabel={label} />
      </View>
    );
  } else {
    input = (
      <Press accessibilityRole="button" accessibilityLabel={`${label}: ${pretty(value) || 'not set'}`}
        onPress={() => DateTimePickerAndroid.open({ value: toDate(value), mode: 'date', onValueChange: onPick })} style={[box, style]}>
        <Ionicons name="calendar-outline" size={18} color={t.faint} />
        <Text style={{ color: value ? t.text : t.faint, fontSize: 15, flex: 1 }}>{pretty(value) || 'Pick a date'}</Text>
        <Ionicons name="chevron-down" size={16} color={t.faint} />
      </Press>
    );
  }
  return (
    <View style={{ gap: 8 }}>
      <Text style={{ color: t.muted, fontSize: 13, fontWeight: '600' }}>{label}</Text>
      {input}
      <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
        {quick.map(([name, d]) => {
          const on = value === d;
          return (
            <Press key={name} accessibilityRole="button" accessibilityState={{ selected: on }} onPress={() => onChangeText(d)}
              style={{ minHeight: 40, paddingHorizontal: 14, borderRadius: radius.pill, justifyContent: 'center', ...(on ? { ...inset(t, 3), backgroundColor: t.primarySoft, borderWidth: 1.5, borderColor: t.primary } : raised(t, 3)) }}>
              <Text style={{ color: on ? t.primaryDark : t.text, fontSize: 13, fontWeight: on ? '700' : '500' }}>{name}</Text>
            </Press>
          );
        })}
        {optional && value ? (
          <Press accessibilityRole="button" onPress={() => onChangeText('')} style={{ minHeight: 36, paddingHorizontal: 10, justifyContent: 'center' }}>
            <Text style={{ color: t.muted, fontSize: 13, fontWeight: '600' }}>Clear</Text>
          </Press>
        ) : null}
      </View>
    </View>
  );
}

const PRESETS: [string, string][] = [['Obsidian', '#090709,#CAC8C7,#D12D23'], ['Steel', '#1B2026,#C3CAD3,#5B8DB8'], ['Midnight', '#0B1020,#C9D3E6,#5B8CFF'], ['Forest', '#0F1A14,#D8E3D0,#E3B341'],
  ['Paper', '#F4F1EA,#1C1C1C,#1F5EFF'], ['Sand', '#EFE6D8,#2B2A28,#C2410C'], ['Mint', '#F2FBF7,#12332A,#0E9F6E']];
const SLOTS = ['Base', 'Support', 'Accent'];
const SLOT_HINT = ['Background, 60%', 'Text and cards, 30%', 'Buttons and links, 10%'];
/** Profile → Appearance: theme, style (drawn previews) and colours (default or a 3-colour palette). Every change saves to the profile. */
export function AppearanceCard() {
  const t = useTheme(), look = useAppearance(), dk = useIsDark();
  const [slot, setSlot] = useState(0);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const save = (local: Partial<typeof prefs>, body: object, wait = 0) => {
    setAppearance(local); clearTimeout(timer.current);
    timer.current = setTimeout(() => api('PATCH', '/me/appearance', body).catch(() => {}), wait);
  };
  const label = (x: string) => <Text style={{ color: t.muted, fontSize: 13, fontWeight: '700' }}>{x}</Text>;
  const pal = look.palette, cols = (pal ?? PRESETS[0][1]).split(',');
  const [h, sat, l] = hexHsl(cols[slot]);
  const setCol = (hh: number, ss: number, ll: number) => { const c = [...cols]; c[slot] = hslHex(hh, ss, ll); const p = c.join(','); save({ palette: p }, { palette: p }, 600); };
  const modes: [ThemeMode, string, IconName][] = [['system', 'Auto', 'phone-portrait-outline'], ['light', 'Light', 'sunny-outline'], ['dark', 'Dark', 'moon-outline']];
  return (
    <View style={{ gap: 22 }}>
      <View style={{ gap: 8 }}>
        {label('Theme')}
        <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', padding: 4, borderRadius: radius.md, ...inset(t), opacity: pal ? 0.5 : 1 }}>
          {modes.map(([id, name, icon]) => {
            const on = look.mode === id;
            return (
              <Press key={id} accessibilityRole="radio" accessibilityState={{ checked: on, disabled: !!pal }} disabled={!!pal}
                onPress={() => save({ mode: id }, { theme_mode: id })}
                style={{ flex: 1, minHeight: 40, flexDirection: 'row', gap: 6, alignItems: 'center', justifyContent: 'center', borderRadius: radius.sm, ...(on ? raised(t, 2) : {}) }}>
                <Ionicons name={icon} size={15} color={on ? t.primary : t.muted} />
                <Text style={{ color: on ? t.text : t.muted, fontWeight: on ? '700' : '500', fontSize: 14 }}>{name}</Text>
              </Press>
            );
          })}
        </View>
        {pal && <Text style={{ color: t.faint, fontSize: 12 }}>The palette decides light or dark. Pick Default colours to choose here.</Text>}
      </View>

      <View style={{ gap: 8 }}>
        {label('Style')}
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
          {Object.entries(STYLES).map(([id, st]) => {
            const on = look.style === id, pt = { ...t, ...st.tokens?.(t, dk), style: id } as Theme; // preview drawn in that style
            return (
              <Press key={id} accessibilityRole="radio" accessibilityState={{ checked: on }} accessibilityLabel={st.name}
                onPress={() => save({ style: id }, { ui_style: id })} style={{ width: 96, gap: 6, alignItems: 'center' }}>
                <View style={{ width: 96, height: 72, borderRadius: 12, padding: 10, justifyContent: 'center', gap: 6, backgroundColor: pt.bg,
                  borderWidth: 2, borderColor: on ? t.primary : 'transparent' }}>
                  <View style={{ height: 22, borderRadius: Math.min(st.radius, 11), ...st.raised(pt, 3) }} />
                  <View style={{ flexDirection: 'row', gap: 6 }}>
                    <View style={{ flex: 1, height: 14, borderRadius: Math.min(st.radius, 7), ...st.inset(pt) }} />
                    <View style={{ width: 22, height: 14, borderRadius: Math.min(st.radius, 7), backgroundColor: t.primary }} />
                  </View>
                </View>
                <Text numberOfLines={1} style={{ color: on ? t.text : t.muted, fontSize: 12, fontWeight: on ? '700' : '500' }}>{st.name.replace(' Design', '').replace('morphism', 'morph')}</Text>
              </Press>
            );
          })}
        </View>
      </View>

      <View style={{ gap: 10 }}>
        {label('Colours')}
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {[['Default', null] as [string, string | null], ...PRESETS].map(([name, p]) => {
            const on = pal === p;
            return (
              <Press key={name} accessibilityRole="radio" accessibilityState={{ checked: on }} accessibilityLabel={`${name} colours`}
                onPress={() => save({ palette: p, ...(p ? {} : { bg: null }) }, { palette: p, ...(p ? {} : { bg_hue: null }) })}
                style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 40, paddingHorizontal: 10, borderRadius: radius.pill,
                  borderWidth: 2, borderColor: on ? t.primary : 'transparent', ...(on ? inset(t) : raised(t, 2)) }}>
                <View style={{ flexDirection: 'row' }}>
                  {(p ? p.split(',') : [light.bg, dark.bg, t.primary]).map((c, i) => (
                    <View key={i} style={{ width: 16, height: 16, borderRadius: 8, marginLeft: i ? -5 : 0, backgroundColor: c, borderWidth: 1.5, borderColor: t.border }} />
                  ))}
                </View>
                <Text style={{ color: t.text, fontSize: 13, fontWeight: on ? '700' : '500' }}>{name}</Text>
              </Press>
            );
          })}
        </View>
        {pal && <>
          <View style={{ flexDirection: 'row', gap: 8, marginTop: 4 }}>
            {cols.map((c, i) => {
              const fg = lum(c) > 0.35 ? '#111111' : '#FFFFFF';
              return (
                <Press key={i} accessibilityRole="tab" accessibilityState={{ selected: slot === i }} accessibilityLabel={`Edit ${SLOTS[i]}, ${SLOT_HINT[i]}: ${c}`} onPress={() => setSlot(i)}
                  style={{ flex: [3, 2, 1.4][i], minHeight: 76, padding: 10, justifyContent: 'space-between', borderRadius: radius.md, backgroundColor: c,
                    borderWidth: slot === i ? 3 : 1, borderColor: slot === i ? t.text : t.border }}>
                  <Text numberOfLines={1} style={{ color: fg, fontSize: 13, fontWeight: '800' }}>{SLOTS[i]}</Text>
                  <Text numberOfLines={1} style={{ color: fg, fontSize: 11, opacity: 0.85 }}>{c.toUpperCase()}</Text>
                </Press>
              );
            })}
          </View>
          <Text style={{ color: t.faint, fontSize: 12 }}>{SLOTS[slot]}: {SLOT_HINT[slot].toLowerCase()}</Text>
          {([['Colour', h, (v: number) => setCol(v, Math.max(sat, 20), l), undefined, (v: number) => hslHex(v, sat, l)],
            ['Strength', Math.round(sat * 3.59), (v: number) => setCol(h, Math.round(v / 3.59), l), [hslHex(h, 0, l), hslHex(h, 100, l)], (v: number) => hslHex(h, v / 3.59, l)],
            ['Lightness', Math.round(l * 3.59), (v: number) => setCol(h, sat, Math.round(v / 3.59)), ['#000000', hslHex(h, sat, 50), '#FFFFFF'], (v: number) => hslHex(h, sat, v / 3.59)],
          ] as const).map(([name, v, on, colors, thumb]) => (
            <View key={name} style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
              <Text style={{ width: 72, color: t.muted, fontSize: 13 }}>{name}</Text>
              <View style={{ flex: 1 }}><HueBar label={`${SLOTS[slot]} ${name.toLowerCase()}`} value={v} onChange={on} colors={colors as string[] | undefined} thumb={thumb} /></View>
            </View>
          ))}
        </>}
      </View>
    </View>
  );
}

/** Soft colour fields behind the glass; without them frosted panels have nothing to frost.
 * Web: CSS blur on each field. Phones: the fields sit in a BlurTargetView and one BlurView over them melts them into a smooth wash. */
function Backdrop() {
  const t = useTheme(), dk = useIsDark();
  const web = Platform.OS === 'web';
  // web: a solid disc softened by CSS blur. Phones: a native radial gradient, soft by itself (no blur layer needed,
  // which some Android phones can't run and then showed hard solid circles)
  const blob = (c: string, pos: ViewStyle, size: number): ViewStyle => ({ position: 'absolute', width: size, height: size, borderRadius: size / 2, ...pos,
    ...(web ? { backgroundColor: c, opacity: dk ? 0.35 : 0.4, filter: 'blur(70px)' } as object
      : { experimental_backgroundImage: `radial-gradient(circle, ${c} 0%, ${c}AA 30%, ${c}00 70%)`, opacity: dk ? 0.6 : 0.5 } as object) });
  const fill = { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 } as const;
  // liquid: each field drifts and breathes on its own slow loop, so the glass over it is never quite still
  const [drift] = useState(() => [0, 1, 2].map(() => new Animated.Value(0)));
  useEffect(() => {
    if (reduceMotion) return;
    const loops = drift.map((v, i) => Animated.loop(Animated.sequence([
      Animated.timing(v, { toValue: 1, duration: 9000 + i * 2500, easing: Easing.inOut(Easing.sin), useNativeDriver: useNative }),
      Animated.timing(v, { toValue: 0, duration: 9000 + i * 2500, easing: Easing.inOut(Easing.sin), useNativeDriver: useNative }),
    ])));
    loops.forEach(l => l.start());
    return () => loops.forEach(l => l.stop());
  }, [drift]);
  const move = (i: number, dx: number, dy: number) => ({ transform: [
    { translateX: drift[i].interpolate({ inputRange: [0, 1], outputRange: [0, dx] }) },
    { translateY: drift[i].interpolate({ inputRange: [0, 1], outputRange: [0, dy] }) },
    { scale: drift[i].interpolate({ inputRange: [0, 1], outputRange: [1, 1.18] }) }] });
  const blobs = <>
    <Animated.View style={[blob(t.blobA, { top: -140, left: -120 }, 460), move(0, 90, 70)]} />
    <Animated.View style={[blob(t.blobB, { top: '30%', right: -160 }, 500), move(1, -110, 60)]} />
    <Animated.View style={[blob(t.blobC, { bottom: -180, left: '10%' }, 460), move(2, 70, -90)]} />
  </>;
  return (
    <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={fill}>
      {blobs}
      {/* fades the colour out under the header, so the plain header and the backdrop meet without an edge */}
      <LinearGradient colors={[t.bg, `${t.bg}00`]} style={{ position: 'absolute', top: 0, left: 0, right: 0, height: 120 }} />
      {/* and under the tab bar at the bottom */}
      <LinearGradient colors={[`${t.bg}00`, t.bg]} style={{ position: 'absolute', bottom: 0, left: 0, right: 0, height: 80 }} />
    </View>
  );
}
export function Screen({ children, bg }: { children: ReactNode; bg?: string }) {
  const t = useTheme();
  return (
    <View style={{ flex: 1, backgroundColor: bg ?? t.bg, overflow: 'hidden' }}>
      {!bg && recipe(t).backdrop && <Backdrop />}
      <View style={{ flex: 1, width: '100%', maxWidth: 960, alignSelf: 'center' }}>{children}</View>
    </View>
  );
}

export const money = (amount: number | null, currency: string) =>
  amount == null ? '—' : `${currency} ${amountText(Number(amount))}`;
/** Standard money format everywhere: 1,250.00 */
export const amountText = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function Card({ children, style, onPress }: { children: ReactNode; style?: StyleProp<ViewStyle>; onPress?: () => void }) {
  const t = useTheme();
  const base: ViewStyle = { backgroundColor: t.card, borderRadius: radius.lg, padding: 16, gap: 10, ...shadow(t) };
  if (!onPress) return <View style={[base, style]}>{children}</View>;
  return (
    <Press accessibilityRole="button" onPress={onPress} style={({ pressed }) => [base, { opacity: pressed ? 0.9 : 1 }, style]}>{children}</Press>
  );
}

export function H({ children, right }: { children: ReactNode; right?: ReactNode }) {
  const t = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
      <Text accessibilityRole="header" style={{ color: t.text, fontSize: 17, fontWeight: '800' }}>{children}</Text>
      {right}
    </View>
  );
}

export function SectionLabel({ children }: { children: ReactNode }) {
  const t = useTheme();
  return <Text style={{ color: t.muted, fontSize: 12, fontWeight: '700', letterSpacing: 0, marginTop: 8 }}>{children}</Text>;
}

export function Empty({ icon, title, hint, action }: { icon: IconName; title: string; hint?: string; action?: { label: string; icon?: IconName; onPress: () => void } }) {
  const t = useTheme();
  return (
    <View style={{ alignItems: 'center', padding: 40, gap: 10 }}>
      <Ionicons name={icon} size={36} color={t.faint} />
      <Text style={{ color: t.text, fontWeight: '700', fontSize: 16, textAlign: 'center' }}>{title}</Text>
      {hint ? <Text style={{ color: t.muted, textAlign: 'center', maxWidth: 300 }}>{hint}</Text> : null}
      {action && <Button small kind="ghost" icon={action.icon} title={action.label} onPress={action.onPress} style={{ marginTop: 6 }} />}
    </View>
  );
}
/** The one "couldn't load" state: says so (never a misleading "nothing here") and offers to try again. */
export const LoadFailed = ({ error, onRetry }: { error: string; onRetry: () => void }) => (
  <Empty icon="cloud-offline-outline" title="Couldn't load this" hint={error} action={{ label: 'Try again', icon: 'refresh', onPress: onRetry }} />
);

/** Floating action button. */
export function Fab({ icon = 'add', onPress, label }: { icon?: IconName; onPress: () => void; label: string }) {
  const t = useTheme();
  return (
    <Press accessibilityRole="button" accessibilityLabel={label} onPress={onPress}
      style={({ pressed }) => ({ position: 'absolute', right: 16, bottom: 16, height: 56, paddingHorizontal: 20, borderRadius: 16,
        backgroundColor: t.primary, flexDirection: 'row', alignItems: 'center', gap: 12, ...float(t),
        transform: [{ scale: pressed ? 0.96 : 1 }] })}>
      <Ionicons name={icon} size={24} color={t.primaryText} />
      <Text style={{ color: t.primaryText, fontWeight: '600', fontSize: 14 }}>{label}</Text>
    </Press>
  );
}

const native = Platform.OS !== 'web';
/** Bottom sheet: the dim background fades while the panel slides, in and out. */
export function BottomSheet({ visible, onClose, children }: { visible: boolean; onClose: () => void; children: ReactNode }) {
  const t = useTheme(), dk = useIsDark();
  const insets = useSafeAreaInsets();
  const [mounted, setMounted] = useState(visible);
  const [anim] = useState(() => new Animated.Value(0));
  useEffect(() => {
    if (visible) {
      setMounted(true);
      Animated.timing(anim, { toValue: 1, duration: 240, easing: Easing.out(Easing.cubic), useNativeDriver: native }).start();
    } else {
      Animated.timing(anim, { toValue: 0, duration: 180, easing: Easing.in(Easing.quad), useNativeDriver: native }).start(({ finished }) => { if (finished) setMounted(false); });
    }
  }, [visible, anim]);
  return (
    <Modal visible={mounted} transparent animationType="none" onRequestClose={onClose} statusBarTranslucent>
      <View style={{ flex: 1, justifyContent: 'flex-end' }}>
        <Animated.View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: '#0B152480', opacity: anim }}>
          <Press accessibilityLabel="Close" onPress={onClose} style={{ flex: 1 }} />
        </Animated.View>
        <Animated.View style={{ backgroundColor: t.container, borderTopLeftRadius: 28, borderTopRightRadius: 28, padding: 20, paddingBottom: 24 + insets.bottom, gap: 12, width: '100%', maxWidth: 560, alignSelf: 'center',
          overflow: 'hidden', ...(t.style === 'glass' && { borderWidth: 1, borderBottomWidth: 0, borderColor: t.glassEdge }),
          transform: [{ translateY: anim.interpolate({ inputRange: [0, 1], outputRange: [420, 0] }) }] }}>
          {t.style === 'glass' && <BlurView intensity={60} tint={dk ? 'dark' : 'light'} style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }} />}
          <View style={{ width: 40, height: 5, borderRadius: 3, backgroundColor: t.border, alignSelf: 'center' }} />
          {children}
        </Animated.View>
      </View>
    </Modal>
  );
}

/** Bottom sheet with large tappable options. */
export function Sheet({ visible, onClose, title, options }: {
  visible: boolean; onClose: () => void; title: string;
  options: { icon: IconName; label: string; hint?: string; color?: string; onPress: () => void }[];
}) {
  const t = useTheme();
  return (
    <BottomSheet visible={visible} onClose={onClose}>
          <Text style={{ color: t.text, fontSize: 18, fontWeight: '800', marginBottom: 8 }}>{title}</Text>
          {options.map(o => (
            <Press key={o.label} accessibilityRole="button" onPress={() => { onClose(); o.onPress(); }}
              style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 14, padding: 12, borderRadius: radius.md,
                backgroundColor: pressed ? t.surface : 'transparent' })}>
              <Ionicons name={o.icon} size={24} color={o.color ?? t.primary} />
              <View style={{ flex: 1 }}>
                <Text style={{ color: t.text, fontWeight: '700', fontSize: 15 }}>{o.label}</Text>
                {o.hint ? <Text style={{ color: t.muted, fontSize: 13 }}>{o.hint}</Text> : null}
              </View>
              <Ionicons name="chevron-forward" size={18} color={t.faint} />
            </Press>
          ))}
    </BottomSheet>
  );
}

/** Horizontal bar list: label, proportional bar, value. Values share one scale per list. */
export function Bars({ rows, format }: { rows: { label: string; total: number }[]; format: (n: number) => string }) {
  const t = useTheme();
  const max = Math.max(...rows.map(r => Number(r.total)), 1);
  const sum = rows.reduce((a, r) => a + Number(r.total), 0) || 1;
  return (
    <View style={{ gap: 12 }}>
      {rows.map(r => (
        <View key={r.label} accessible accessibilityLabel={`${r.label}: ${format(Number(r.total))}`} style={{ gap: 6 }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8 }}>
            <Text style={{ color: t.text, fontSize: 14, fontWeight: '500', flex: 1 }} numberOfLines={1}>{r.label}</Text>
            <Text style={{ color: t.text, fontSize: 14, fontWeight: '700', fontVariant: ['tabular-nums'] }}>{format(Number(r.total))}<Text style={{ color: t.faint, fontWeight: '500' }}>  {Math.round((Number(r.total) / sum) * 100)}%</Text></Text>
          </View>
          <View style={{ height: 8, backgroundColor: t.surface, borderRadius: 4, overflow: 'hidden' }}>
            <View style={{ height: 8, width: `${Math.max((Number(r.total) / max) * 100, 2)}%`, backgroundColor: t.primary, borderRadius: 4 }} />
          </View>
        </View>
      ))}
    </View>
  );
}

/** Shows how many offline actions are waiting to sync. */
export function OutboxBanner() {
  const t = useTheme();
  const [n, setN] = useState(0);
  useEffect(() => onOutboxChange(setN), []);
  if (!n) return null;
  return (
    <Press accessibilityRole="button" accessibilityLiveRegion="polite" accessibilityLabel={`${n} waiting to sync. Tap to retry now`} onPress={() => { flushOutbox().catch(() => {}); }}
      style={{ backgroundColor: t.warnSoft, paddingVertical: 8, paddingHorizontal: 16, flexDirection: 'row', gap: 8, alignItems: 'center', justifyContent: 'center' }}>
      <Ionicons name="cloud-offline-outline" size={16} color={t.warn} />
      <Text style={{ color: t.warn, fontSize: 13, fontWeight: '600' }}>{n} waiting to sync · Retry now</Text>
    </Press>
  );
}

// one line that scrolls sideways (filters on small screens), or wrapped lines
const ChipsWrap = ({ children }: { children: ReactNode }) => <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>{children}</View>;
/** One line that scrolls sideways; the right edge fades into `fade` (the surface behind it) so cut-off chips read as "more". */
function ChipsScroll({ children, fade }: { children: ReactNode; fade?: string }) {
  const t = useTheme(), c = fade ?? t.bg;
  const solid = /^#[0-9a-f]{6}$/i.test(c); // a fade needs a solid colour; translucent glass surfaces skip it
  return (
    <View style={{ marginHorizontal: -8, marginVertical: -8 }}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 10, padding: 8, paddingRight: 32 }}>{children}</ScrollView>
      {solid && <LinearGradient pointerEvents="none" colors={[`${c}00`, c]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={{ position: 'absolute', right: 0, top: 0, bottom: 0, width: 28 }} />}
    </View>
  );
}
export function Chips<T extends string>({ options, value, onChange, label, scroll, fade, grid }: {
  /** tone 'warn': an unselected chip that wants attention (something is waiting) shows the warning tint */
  options: { id: T; name: string; icon?: IconName; tone?: 'warn' }[]; value: T | null; onChange: (v: T | null) => void; label?: string; scroll?: boolean; fade?: string; grid?: boolean;
}) {
  const t = useTheme();

  return (
    <View style={{ gap: 8 }}>
      {label ? <Text style={{ color: t.muted, fontSize: 12, fontWeight: '600', letterSpacing: 0.3 }}>{label}</Text> : null}
      {(() => { const items = options.map(o => {
          const on = o.id === value;
          return (
            // a toggle button, not a radio: tapping the chosen chip again clears it
            <Press key={o.id} accessibilityRole="button" accessibilityState={{ selected: on }} onPress={() => onChange(on ? null : o.id)}
              style={({ pressed }) => ({ minHeight: 40, flexDirection: 'row', gap: 6, alignItems: 'center', paddingHorizontal: 14, borderRadius: radius.pill,
                ...(grid && { flexBasis: '46%', flexGrow: 1, justifyContent: 'center' }),
                ...(on || pressed ? inset(t, 3) : raised(t, 3)), ...(on && { backgroundColor: t.primarySoft, borderWidth: 1.5, borderColor: t.primary }),
                ...(!on && o.tone === 'warn' && { backgroundColor: t.warnSoft }) })}>
              {on ? <Ionicons name="checkmark" size={16} color={t.primary} /> : o.icon && <Ionicons name={o.icon} size={16} color={o.tone === 'warn' ? t.warn : t.muted} />}
              <Text style={{ color: on ? t.primaryDark : o.tone === 'warn' ? t.warn : t.text, fontWeight: on || o.tone === 'warn' ? '700' : '500', fontSize: 13 }}>{o.name}</Text>
            </Press>
          );
        });
        return grid ? <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>{items}</View> : scroll ? <ChipsScroll fade={fade}>{items}</ChipsScroll> : <ChipsWrap>{items}</ChipsWrap>; })()}
    </View>
  );
}

// ───── feedback: toasts and confirm dialogs, one look on every platform (rendered by <FeedbackHost/>) ─────
type Toast = { title: string; message?: string; error: boolean };
type Ask = { title: string; message: string; ok: string; cancel: string; resolve: (v: boolean) => void };
let showToast: (t: Toast) => void = () => {};
let showAsk: (a: Ask) => void = a => a.resolve(false);
export const Alert = {
  alert(title: string, message?: string) { showToast({ title, message: message && message[0].toUpperCase() + message.slice(1), error: /error|خرابی|could not|denied/i.test(title) }); },
};
export const confirmAsync = (title: string, message: string, okLabel = 'OK', cancelLabel = 'Cancel') =>
  new Promise<boolean>(resolve => showAsk({ title, message, ok: okLabel, cancel: cancelLabel, resolve }));

function ToastView({ toast, onClose }: { toast: Toast; onClose: () => void }) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const [anim] = useState(() => new Animated.Value(0));
  useEffect(() => { Animated.timing(anim, { toValue: 1, duration: 200, easing: Easing.out(Easing.cubic), useNativeDriver: native }).start(); }, [anim]);
  return (
    <Animated.View style={{ position: 'absolute', top: insets.top + 10, left: 16, right: 16, zIndex: 1000, alignItems: 'center', opacity: anim,
      transform: [{ translateY: anim.interpolate({ inputRange: [0, 1], outputRange: [-16, 0] }) }] }}>
      <Press accessibilityRole="alert" accessibilityLiveRegion="assertive" onPress={onClose}
        style={{ width: '100%', maxWidth: 520, flexDirection: 'row', gap: 10, alignItems: 'center', padding: 14, borderRadius: radius.md, backgroundColor: toast.error ? t.danger : t.text, ...float(t) }}>
        <Ionicons name={toast.error ? 'alert-circle' : 'checkmark-circle'} size={20} color={t.bg} />
        <View style={{ flex: 1 }}>
          <Text style={{ color: t.bg, fontWeight: '700' }}>{toast.title}</Text>
          {toast.message ? <Text style={{ color: t.bg, fontSize: 13 }}>{toast.message}</Text> : null}
        </View>
      </Press>
    </Animated.View>
  );
}

export function FeedbackHost() {
  const t = useTheme();
  const [toast, setToast] = useState<Toast | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    showToast = x => { setToast(x); clearTimeout(timer); timer = setTimeout(() => setToast(null), x.error ? 7000 : 3500); };
    showAsk = setAsk;
    return () => clearTimeout(timer);
  }, []);
  const answer = (v: boolean) => { ask?.resolve(v); setAsk(null); };
  const danger = ask ? /delete|remove|reject|stop|restore|close/i.test(ask.ok) : false;
  return <>
    {toast && <ToastView key={toast.title + toast.message} toast={toast} onClose={() => setToast(null)} />}
    <Modal visible={!!ask} transparent animationType="fade" onRequestClose={() => answer(false)}>
      <View style={{ flex: 1, backgroundColor: '#0B152499', justifyContent: 'center', padding: 24 }}>
        <View accessibilityRole="alert" style={{ backgroundColor: t.card, borderRadius: radius.lg, padding: 20, gap: 12, width: '100%', maxWidth: 420, alignSelf: 'center' }}>
          <Text style={{ color: t.text, fontSize: 18, fontWeight: '700' }}>{ask?.title}</Text>
          <Text style={{ color: t.muted, fontSize: 15, lineHeight: 21 }}>{ask?.message}</Text>
          <View style={{ flexDirection: 'row', gap: 10, marginTop: 4 }}>
            <Button kind="ghost" title={ask?.cancel ?? 'Cancel'} onPress={() => answer(false)} style={{ flex: 1 }} />
            <Button kind={danger ? 'danger' : 'primary'} title={ask?.ok ?? 'OK'} onPress={() => answer(true)} style={{ flex: 1 }} />
          </View>
        </View>
      </View>
    </Modal>
  </>;
}

/** Warn about likely duplicates (same amount+vendor+date, or identical file) before submitting. False = user backed out. */
export async function okToSubmit(threadId: string, tr: (s: string) => string) {
  const dups = await api<{ title: string | null; vendor: string | null; amount: number; currency: string; expense_date: string | null }[]>(
    'GET', `/threads/${threadId}/duplicates`).catch(() => []);
  if (!dups.length) return true;
  return confirmAsync(tr('Possible duplicate'),
    dups.map(d => `• ${d.title ?? d.vendor ?? '—'} · ${d.currency} ${d.amount} · ${d.expense_date ?? ''}`).join('\n'),
    tr('Submit anyway'), tr('Cancel'));
}

/** Relative time: "now", "5m", "3h", "Mon", "12 Jan". */
export function ago(s: string) {
  const d = new Date(s.includes('T') ? s : s.replace(' ', 'T') + 'Z');
  const m = (Date.now() - d.getTime()) / 60000;
  if (m < 1) return 'now';
  if (m < 60) return `${Math.floor(m)}m`;
  if (m < 1440) return `${Math.floor(m / 60)}h`;
  if (m < 10080) return d.toLocaleDateString(undefined, { weekday: 'short' });
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}
