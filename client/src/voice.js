/**
 * Shared voice-input helper for Web + Android Capacitor APK.
 *
 * Inside the Android APK, `MainActivity.java` exposes `window.LakbAISpeech`
 * backed by Android's native `RecognizerIntent.ACTION_RECOGNIZE_SPEECH`,
 * because Android System WebView rarely implements Web Speech API reliably.
 * On desktop/mobile browsers it falls back to `SpeechRecognition`.
 */
export function startVoiceInput({
  lang = 'en-PH',
  unsupportedMsg = 'Voice search not supported here',
  onStart,
  onResult,
  onEnd,
  onError,
} = {}){
  // 1. Native Android APK bridge (Capacitor MainActivity.java)
  if (typeof window !== 'undefined' && window.LakbAISpeech && typeof window.LakbAISpeech.start === 'function'){
    let active = true;
    const cleanup = () => {
      active = false;
      if (window.__lakbaiVoiceResult === handleResult) delete window.__lakbaiVoiceResult;
      if (window.__lakbaiVoiceError === handleError) delete window.__lakbaiVoiceError;
    };
    const handleResult = text => {
      if (!active) return;
      cleanup();
      onEnd?.();
      const clean = String(text || '').trim();
      if (clean) onResult?.(clean);
    };
    const handleError = msg => {
      if (!active) return;
      cleanup();
      onEnd?.();
      if (msg !== 'cancelled') onError?.(msg || 'Microphone unavailable');
    };
    window.__lakbaiVoiceResult = handleResult;
    window.__lakbaiVoiceError = handleError;
    onStart?.();
    try {
      window.LakbAISpeech.start(lang);
      return {
        stop(){
          cleanup();
          onEnd?.();
        },
      };
    } catch {
      cleanup();
      onEnd?.();
      onError?.('Microphone unavailable');
      return null;
    }
  }

  // 2. Browser Web Speech API fallback
  const SpeechCtor = typeof window !== 'undefined'
    ? (window.SpeechRecognition || window.webkitSpeechRecognition)
    : null;
  if (!SpeechCtor){
    onError?.(unsupportedMsg);
    return null;
  }

  const r = new SpeechCtor();
  r.lang = lang;
  r.onresult = e => {
    onEnd?.();
    const transcript = String(e?.results?.[0]?.[0]?.transcript || '').trim();
    if (transcript) onResult?.(transcript);
  };
  r.onerror = () => {
    onEnd?.();
    onError?.('Microphone unavailable');
  };
  r.onend = () => onEnd?.();
  onStart?.();
  try {
    r.start();
    return r;
  } catch {
    onEnd?.();
    onError?.('Microphone unavailable');
    return null;
  }
}
