/** Browser-native speech helpers. Speech support varies by browser and device. */
export const VOICE_LANGUAGES = [
  { label: "English", code: "en-IN", short: "EN" },
  { label: "Hindi", code: "hi-IN", short: "HI" },
  { label: "Gujarati", code: "gu-IN", short: "GU" }
];

export function getSpeechRecognitionConstructor() {
  if (typeof window === "undefined") return null;
  return window.SpeechRecognition || window.webkitSpeechRecognition || null;
}

export function detectVoiceCapabilities() {
  const Recognition = getSpeechRecognitionConstructor();
  const hasSpeechSynthesis =
    typeof window !== "undefined" && "speechSynthesis" in window;
  let availableVoices = [];
  if (hasSpeechSynthesis) {
    try {
      availableVoices = window.speechSynthesis.getVoices() || [];
    } catch {
      availableVoices = [];
    }
  }
  return {
    browserSttSupported: Boolean(Recognition),
    browserTtsSupported: hasSpeechSynthesis,
    localeSupport: VOICE_LANGUAGES.map((language) => ({
      ...language,
      ttsVoiceCount: availableVoices.filter((voice) =>
        voice.lang?.toLowerCase().startsWith(language.code.slice(0, 2))
      ).length
    }))
  };
}

export function createSpeechRecognition({ lang = "en-IN", onText, onError, onEnd } = {}) {
  const Recognition = getSpeechRecognitionConstructor();
  if (!Recognition) return null;

  const recognition = new Recognition();
  recognition.lang = lang;
  recognition.continuous = false;
  recognition.interimResults = true;
  recognition.maxAlternatives = 1;

  recognition.onresult = (event) => {
    let finalText = "";
    let interimText = "";
    for (let i = event.resultIndex; i < event.results.length; i += 1) {
      const transcript = event.results[i][0]?.transcript || "";
      if (event.results[i].isFinal) finalText += transcript;
      else interimText += transcript;
    }
    onText?.({ finalText: finalText.trim(), interimText: interimText.trim() });
  };
  recognition.onerror = (event) => onError?.(event.error || "speech-error");
  recognition.onend = () => onEnd?.();
  return recognition;
}

export function stopSpeaking() {
  if (typeof window !== "undefined" && window.speechSynthesis) {
    window.speechSynthesis.cancel();
  }
}

export function speakText(text, lang = "en-IN") {
  if (typeof window === "undefined" || !window.speechSynthesis || !text) {
    return Promise.resolve(false);
  }
  stopSpeaking();
  return new Promise((resolve) => {
    const utterance = new SpeechSynthesisUtterance(String(text));
    utterance.lang = lang;
    const voices = window.speechSynthesis.getVoices();
    const language = lang.slice(0, 2).toLowerCase();
    const languageVoices = voices.filter((voice) =>
      voice.lang?.toLowerCase().startsWith(language)
    );
    // Prefer voices whose names are commonly presented as feminine; browser voice
    // names do not reliably expose gender, so fall back to the first language match.
    const feminineHint = /female|woman|zira|samantha|aria|jenny|sara|priya|heera|lekha|google.*female/i;
    const matchingVoice =
      languageVoices.find((voice) => feminineHint.test(voice.name || "")) ||
      languageVoices[0];
    if (matchingVoice) utterance.voice = matchingVoice;
    utterance.onend = () => resolve(true);
    utterance.onerror = () => resolve(false);
    window.speechSynthesis.speak(utterance);
  });
}
