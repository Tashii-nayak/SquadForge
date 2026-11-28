// Voice input with the device's speech recogniser. Done natively because speech recognition
// inside an Android WebView is unreliable; the text is sent to the web layer over the bridge.
//
// The speech library has native code that Expo Go does not contain. It is loaded only if that code
// is present, so the app also runs in Expo Go: there the mic reports that voice is unavailable.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ExpoSpeechRecognitionModule as SpeechModuleType } from 'expo-speech-recognition';

let speech: typeof SpeechModuleType | null = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  speech = require('expo-speech-recognition').ExpoSpeechRecognitionModule;
} catch {
  speech = null;
}

/** False in Expo Go, true in a development or release build. */
export const voiceAvailable = speech !== null;

/**
 * @param onText called with (text, final) for partial and final results
 * @returns { listening, start, stop, error }
 */
export function useVoiceInput(onText: (text: string, final: boolean) => void) {
  const [listening, setListening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef('');
  const sentFinal = useRef(false);

  const finish = useCallback(() => {
    setListening(false);
    // Always send one final message so the web layer stops showing "listening".
    if (!sentFinal.current) {
      sentFinal.current = true;
      onText(latest.current, true);
    }
  }, [onText]);

  // The latest handlers, read by listeners that are subscribed once.
  const handlers = useRef({ onText, finish });
  handlers.current = { onText, finish };

  useEffect(() => {
    if (!speech) return undefined;
    const subscriptions = [
      speech.addListener('result', (event) => {
        const text = event.results[0]?.transcript ?? '';
        if (!text) return;
        latest.current = text;
        if (event.isFinal) handlers.current.finish();
        else handlers.current.onText(text, false);
      }),
      speech.addListener('end', () => handlers.current.finish()),
      speech.addListener('error', (event) => {
        if (event.error !== 'aborted' && event.error !== 'no-speech') setError('Could not hear that. Try again.');
        handlers.current.finish();
      }),
    ];
    return () => subscriptions.forEach((s) => s.remove());
  }, []);

  const start = useCallback(async () => {
    setError(null);
    latest.current = '';
    sentFinal.current = false;
    if (!speech) {
      setError('Voice input needs the full app build; it is not available in Expo Go. Type your goal instead.');
      finish();
      return;
    }
    const permission = await speech.requestPermissionsAsync();
    if (!permission.granted) {
      setError('Microphone permission is needed for voice input.');
      finish();
      return;
    }
    if (!speech.isRecognitionAvailable()) {
      setError('Speech recognition is not available on this device.');
      finish();
      return;
    }
    setListening(true);
    speech.start({ lang: 'en-IN', interimResults: true, continuous: false });
  }, [finish]);

  const stop = useCallback(() => speech?.stop(), []);

  return { listening, start, stop, error };
}
