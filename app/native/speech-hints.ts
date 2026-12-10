import { setStringSetting } from "./settings-store";

/**
 * Names the phone's speech recognizers should expect (Telegram chat names), so "Zohreh"
 * isn't heard as "Zoha". Kept as JSON in the settings store under SPEECH_HINTS_KEY, which
 * the native recognizers read when a capture starts.
 * Keep in sync: App_Resources/iOS/src/FaceclawSpeech.m, FaceclawLiveSpeech.swift,
 * FaceclawSpeechAnalyzer.swift (the key and the cap).
 */
export const SPEECH_HINTS_KEY = "speech.hints";
/** Apple suggests at most about 100 contextual strings. */
export const MAX_SPEECH_HINTS = 100;

export function setSpeechHints(names: readonly string[]): void {
  const unique: string[] = [];
  for (const name of names) {
    const trimmed = name.trim();
    if (trimmed && !unique.includes(trimmed)) unique.push(trimmed);
    if (unique.length >= MAX_SPEECH_HINTS) break;
  }
  setStringSetting(SPEECH_HINTS_KEY, JSON.stringify(unique));
}
