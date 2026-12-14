import { ConfigSettingBoolean, ConfigSettingEnum, isVoiceProviderSetUp, voiceProviderSetting, type VoiceProvider } from "../../ui/dashboard-settings";

/** Languages offered for live captions and translation (ISO 639-1). */
export const CAPTION_LANGUAGES = ["en", "fa", "fr", "de", "es", "ar", "tr", "it"] as const;
export type CaptionLanguage = (typeof CAPTION_LANGUAGES)[number];

/** What can be spoken: a language, or "auto" for the recognizer to tell. */
export type SpokenLanguage = CaptionLanguage | "auto";
/** Offered as the spoken language. */
export const SPOKEN_LANGUAGES: readonly SpokenLanguage[] = ["auto", "fa", "en", "es", "fr", "de", "it", "ar", "tr"];

const LANGUAGE_NAMES: Record<SpokenLanguage, string> = {
  auto: "Auto", en: "English", fa: "Farsi", fr: "Français", de: "Deutsch", es: "Español", ar: "العربية", tr: "Türkçe", it: "Italiano",
};

/** A language's name in English, for telling a model what to translate into. */
const ENGLISH_NAMES: Record<CaptionLanguage, string> = {
  en: "English", fa: "Persian (Farsi)", fr: "French", de: "German", es: "Spanish", ar: "Arabic", tr: "Turkish", it: "Italian",
};

export function englishLanguageName(language: CaptionLanguage): string {
  return ENGLISH_NAMES[language];
}

export function captionLanguageName(language: SpokenLanguage): string {
  return LANGUAGE_NAMES[language];
}

/** The language being spoken, for Captions and Live Translate. */
export const captionsSpokenLanguageSetting = new ConfigSettingEnum<SpokenLanguage>({
  id: "captions-spoken-language",
  label: "Spoken language",
  storageKey: "captions.spokenLanguage",
  defaultValue: "en",
  values: SPOKEN_LANGUAGES,
  formatValue: captionLanguageName,
  description: "The language being spoken. Auto lets the recognizer tell (on the iPhone: its own language). The iPhone recognizes English, French, German, Spanish and Italian; for Farsi choose a cloud provider or your own Whisper server as the Transcription Provider (Settings > Voice), which Captions then uses.",
});

/**
 * What Captions transcribes with: the Transcription Provider when it is a cloud one or a
 * Whisper server that is set up (they know Farsi and can tell the language), else the
 * iPhone's own recognizer.
 */
export function captionsProvider(): VoiceProvider {
  const chosen = voiceProviderSetting.get();
  return chosen !== "onboard" && chosen !== "onboard-whisper" && isVoiceProviderSetUp(chosen) ? chosen : "onboard";
}

/** The language a recognizer is told to expect: "" lets it tell. */
export function spokenLanguageCode(language: SpokenLanguage): string {
  return language === "auto" ? "" : language;
}

/**
 * A caption's language for Apple Translation when the spoken one is Auto (it must be told):
 * Persian letters (پ چ ژ گ ک ی) mean Farsi, other Arabic script Arabic; anything else is
 * taken as English. The model and Google Translate tell the language themselves instead.
 */
export function guessCaptionLanguage(text: string): CaptionLanguage {
  if (/[پچژگکی]/.test(text)) return "fa";
  if (/[\u0600-\u06ff]/.test(text)) return "ar";
  return "en";
}

/** What Live Translate translates into. */
export const liveTranslateTargetSetting = new ConfigSettingEnum<CaptionLanguage>({
  id: "live-translate-target",
  label: "Translate into",
  storageKey: "captions.translateTarget",
  defaultValue: "en",
  values: CAPTION_LANGUAGES,
  formatValue: captionLanguageName,
  description: "Translated as it is said by the assistant's model (Settings > Assistant), else Google Translate when chosen, else Apple Translation on the phone (download its languages: iPhone Settings > Apps > Translate > Languages).",
});

/** How caption lines sit: centered, or at the side their script reads from (Farsi right, English left). */
export const captionsAlignmentSetting = new ConfigSettingEnum<"center" | "side">({
  id: "captions-alignment",
  label: "Text position",
  storageKey: "captions.alignment",
  defaultValue: "center",
  values: ["center", "side"],
  formatValue: (value) => (value === "center" ? "Centered" : "By language"),
});

/** Live Translate: the original speech above each translation, or only the translation. */
export const liveTranslateShowOriginalSetting = new ConfigSettingBoolean({
  id: "live-translate-show-original",
  label: "Show original",
  storageKey: "captions.showOriginal",
  defaultValue: true,
});
