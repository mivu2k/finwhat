import { useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';
import { RecordingPresets, requestRecordingPermissionsAsync, setAudioModeAsync, useAudioRecorder, useAudioRecorderState } from 'expo-audio';
import { ExpoSpeechRecognitionModule as Speech, useSpeechRecognitionEvent } from 'expo-speech-recognition';
import { MODE, errMsg, send, uploadFile, uuid } from './api';
import { joinHeard } from './quickList';
import { Alert } from './ui';

/** A voice note recorded from the chat box, like WhatsApp: the phone writes the words while you speak (phone-only mode),
 *  and send() posts a Draft expense with the audio and that text. */
export function useVoiceNote(channelId: string, tr: (k: string) => string) {
  const recorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);
  const state = useAudioRecorderState(recorder, 250);
  // the phone's own speech engine; fully offline where it supports that
  const onDevice = MODE === 'local' && Platform.OS !== 'web' && Speech.isRecognitionAvailable();
  const [listening, setListening] = useState(false);
  const [busy, setBusy] = useState(false);
  const [heard, setHeardState] = useState({ final: '', partial: '' });
  const heardRef = useRef(heard); // read after the recogniser finishes: the last words arrive only in its final result
  const setHeard = (f: typeof heard | ((h: typeof heard) => typeof heard)) => setHeardState(h => (heardRef.current = typeof f === 'function' ? f(h) : f));
  const stopping = useRef(false);
  const [started, setStarted] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const fileUri = useRef<string | null>(null);
  const finished = useRef<((uri: string | null) => void) | null>(null);
  useSpeechRecognitionEvent('result', e => {
    const text = e.results[0]?.transcript ?? '';
    setHeard(h => (e.isFinal ? { final: joinHeard(h.final, text), partial: '' } : { ...h, partial: text }));
  });
  useSpeechRecognitionEvent('audioend', e => { fileUri.current = e.uri; });
  useSpeechRecognitionEvent('end', () => { setListening(false); finished.current?.(fileUri.current); finished.current = null; });
  useSpeechRecognitionEvent('error', async e => {
    setListening(false);
    if (e.error === 'language-not-supported' || e.error === 'network') {
      if (Platform.OS === 'android') await Speech.androidTriggerOfflineModelDownload({ locale: 'en-US' }).catch(() => {});
      Alert.alert('Offline speech not ready', 'The phone is getting its English speech model. Try again in a minute.');
    } else if (e.error !== 'no-speech' && e.error !== 'aborted' && !(e.error === 'client' && stopping.current)) Alert.alert(tr('Error'), e.message);
  });
  useEffect(() => { if (!listening) return; const i = setInterval(() => setElapsed(Date.now() - started), 250); return () => clearInterval(i); }, [listening, started]);

  async function start() {
    if (!(await requestRecordingPermissionsAsync()).granted) return Alert.alert(tr('Error'), 'Microphone permission denied');
    await setAudioModeAsync({ playsInSilentMode: true, allowsRecording: true }).catch(() => {});
    if (onDevice) {
      if (!(await Speech.requestPermissionsAsync()).granted) return Alert.alert(tr('Error'), 'Microphone permission denied');
      setHeard({ final: '', partial: '' }); fileUri.current = null; setStarted(Date.now()); setElapsed(0); setListening(true);
      Speech.start({ lang: 'en-US', interimResults: true, continuous: true, requiresOnDeviceRecognition: Speech.supportsOnDeviceRecognition(),
        contextualStrings: ['lunch', 'dinner', 'fuel', 'petrol', 'taxi', 'rickshaw', 'hotel', 'tea', 'chai', 'cash', 'card', 'thousand', 'hundred', 'rupees'],
        addsPunctuation: false, recordingOptions: { persist: true },
        // Android ends a segment after ~1 s of quiet, cutting "four ... hundred" to "4"; wait 3 s
        androidIntentOptions: { EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS: 3000, EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS: 3000 } });
      return;
    }
    try { await recorder.prepareToRecordAsync(); recorder.record(); }
    catch (e) { Alert.alert(tr('Error'), errMsg(e)); }
  }

  /** Throws the recording away. */
  async function cancel() {
    stopping.current = true;
    if (onDevice) { finished.current = null; Speech.abort(); setListening(false); } else await recorder.stop().catch(() => {});
    stopping.current = false; setHeard({ final: '', partial: '' });
  }

  /** Stops and posts the note as a Draft expense; returns false if nothing was sent. */
  async function sendNote() {
    setBusy(true);
    try {
      let uri: string | null, mime = Platform.OS === 'web' ? 'audio/webm' : 'audio/mp4', ext = Platform.OS === 'web' ? 'webm' : 'm4a', text: string | null = null;
      if (onDevice) {
        stopping.current = true;
        uri = await new Promise<string | null>(res => { finished.current = res; Speech.stop(); });
        stopping.current = false;
        mime = 'audio/wav'; ext = 'wav'; text = `${heardRef.current.final} ${heardRef.current.partial}`.trim() || null;
      } else { await recorder.stop(); uri = recorder.uri; }
      if (!uri) throw new Error('No recording');
      const threadId = uuid();
      const created = await send('POST', `/channels/${channelId}/threads`, { id: threadId, source_type: 'voice' });
      const up = await uploadFile(threadId, uri, `voice-${Date.now()}.${ext}`, mime, text);
      if (created.queued || up.queued) Alert.alert(tr('Offline: will sync when back online'));
      setHeard({ final: '', partial: '' });
      return true;
    } catch (e) { Alert.alert(tr('Error'), errMsg(e)); return false; }
    finally { setBusy(false); }
  }

  const recording = onDevice ? listening : state.isRecording;
  const secs = Math.floor((onDevice ? (listening ? elapsed : 0) : state.durationMillis ?? 0) / 1000);
  return { recording, secs, heard, busy, onDevice, start, cancel, send: sendNote };
}
