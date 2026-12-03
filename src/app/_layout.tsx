import { useEffect } from 'react';
import { DarkTheme, DefaultTheme, Stack, ThemeProvider, router } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { ActivityIndicator, AppState, Platform, View } from 'react-native';
import Constants from 'expo-constants';
import { AuthProvider, useAuth } from '../lib/auth';
import { MODE, api, flushOutbox } from '../lib/api';
import { setLang, useT } from '../lib/i18n';
import { FeedbackHost, IconButton, setAppearance, useIsDark, useTheme } from '../lib/ui';

function Root() {
  const { user, loading } = useAuth();
  const t = useTheme();
  // web: the browser's own surfaces (selection, caret, scrollbars) take the theme instead of its defaults
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const el = document.getElementById('theme-surfaces') ?? Object.assign(document.head.appendChild(document.createElement('style')), { id: 'theme-surfaces' });
    el.textContent = `::selection{background:${t.primary};color:${t.primaryText}} input,textarea{caret-color:${t.primary}}
      *{scrollbar-color:${t.faint} transparent;scrollbar-width:thin} :focus-visible{outline:2px solid ${t.primary};outline-offset:2px}`;
  }, [t]);
  const tr = useT();
  const isDark = useIsDark();
  const base = isDark ? DarkTheme : DefaultTheme;
  // every screen paints its own solid background so screens never show through each other during transitions
  const navTheme = { ...base, colors: { ...base.colors, background: t.bg, card: t.bg, primary: t.primary, text: t.text, border: t.border } };

  useEffect(() => { if (user?.language) setLang(user.language); }, [user?.language]);
  // the saved choice from the profile wins over this device's last one
  useEffect(() => { if (user?.theme_mode || user?.accent) setAppearance({ ...(user.theme_mode && { mode: user.theme_mode }), ...(user.accent && { accent: user.accent }),
    ...(user.ui_style && { style: user.ui_style }), bg: user.bg_hue ?? null, palette: user.palette ?? null }); }, [user?.theme_mode, user?.accent, user?.ui_style, user?.bg_hue, user?.palette]);
  // replay offline actions: on start, when the app returns to the foreground, and every 15s
  useEffect(() => {
    if (!user) return;
    flushOutbox();
    const timer = setInterval(flushOutbox, 15000);
    const sub = AppState.addEventListener('change', s => { if (s === 'active') flushOutbox(); });
    return () => { clearInterval(timer); sub.remove(); };
  }, [user]);

  if (loading) return <View style={{ flex: 1, justifyContent: 'center', backgroundColor: t.bg }}><ActivityIndicator /></View>;
  return (
    <ThemeProvider value={navTheme}>
      <StatusBar style={isDark ? 'light' : 'dark'} />
      <Stack screenOptions={{ animation: 'ios_from_right', headerStyle: { backgroundColor: t.bg }, headerTintColor: t.text, headerShadowVisible: false,
        headerTitleStyle: { fontWeight: '700', fontSize: 18 }, contentStyle: { backgroundColor: t.bg },
        // Always offer a way out, even on a page opened from a link (no history to go back to).
        headerLeft: () => <IconButton name="arrow-back" label={tr('Back')} onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))} /> }}>
        <Stack.Protected guard={!user}>
          <Stack.Screen name="login" options={{ headerShown: false }} />
        </Stack.Protected>
        <Stack.Protected guard={!!user}>
          <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
          <Stack.Screen name="channel/[id]/index" options={{ title: tr('Channels') }} />
          <Stack.Screen name="channel/[id]/new" options={{ title: tr('New expense'), animation: 'slide_from_bottom' }} />
          <Stack.Screen name="channel/[id]/voice" options={{ title: tr('Voice note'), animation: 'slide_from_bottom' }} />
          <Stack.Screen name="channel/[id]/members" options={{ title: tr('Members') }} />
          <Stack.Screen name="channel/[id]/settings" options={{ title: tr('Settings') }} />
          <Stack.Screen name="channel/[id]/audit" options={{ title: tr('Audit log') }} />
          <Stack.Screen name="workspace/[id]/categories" options={{ title: 'Categories' }} />
          <Stack.Screen name="workspace/[id]/budgets" options={{ title: 'Budgets' }} />
          <Stack.Screen name="workspace/[id]/ai" options={{ title: 'AI settings' }} />
          <Stack.Screen name="channel/[id]/reports" options={{ title: 'Channel reports' }} />
          <Stack.Screen name="channel/[id]/recurring" options={{ title: 'Recurring expenses' }} />
          <Stack.Screen name="invite/[token]" options={{ title: 'Join channel' }} />
          <Stack.Screen name="thread/[id]" options={{ title: '' }} />
        </Stack.Protected>
      </Stack>
      <FeedbackHost />
    </ThemeProvider>
  );
}

// crash reports: uncaught errors go to the API's log (POST /client-errors); no third-party service
let reporting = false;
function report(e: unknown) {
  if (reporting || MODE !== 'server') return;
  reporting = true;
  const err = e instanceof Error ? e : new Error(String(e));
  api('POST', '/client-errors', { message: err.message, stack: err.stack, platform: Platform.OS, version: Constants.expoConfig?.version }).catch(() => {}).finally(() => { reporting = false; });
}
const g = globalThis as unknown as { ErrorUtils?: { getGlobalHandler(): (e: unknown, fatal?: boolean) => void; setGlobalHandler(h: (e: unknown, fatal?: boolean) => void): void } };
if (g.ErrorUtils) { const prev = g.ErrorUtils.getGlobalHandler(); g.ErrorUtils.setGlobalHandler((e, fatal) => { report(e); prev(e, fatal); }); }
else if (typeof window !== 'undefined') window.addEventListener?.('error', ev => report(ev.error ?? ev.message));

export default function Layout() {
  return <AuthProvider><Root /></AuthProvider>;
}
