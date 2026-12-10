import { ConfigSettingEnum } from "../../ui/dashboard-settings";

/** Languages offered for live captions and translation (ISO 639-1). */
export const CAPTION_LANGUAGES = ["en", "fa", "fr", "de", "es", "ar", "tr", "it"] as const;
export type CaptionLanguage = (typeof CAPTION_LANGUAGES)[number];

const LANGUAGE_NAMES: Record<CaptionLanguage, string> = {
  en: "English", fa: "فارسی", fr: "Français", de: "Deutsch", es: "Español", ar: "العربية", tr: "Türkçe", it: "Italiano",
};

export function captionLanguageName(language: CaptionLanguage): string {
  return LANGUAGE_NAMES[language];
}

/** The language being spoken, for Captions and Live Translate. */
export const captionsSpokenLanguageSetting = new ConfigSettingEnum<CaptionLanguage>({
  id: "captions-spoken-language",
  label: "Spoken language",
  storageKey: "captions.spokenLanguage",
  defaultValue: "en",
  values: CAPTION_LANGUAGES,
  formatValue: captionLanguageName,
  description: "The language being spoken. English, French, German, Spanish and Italian are recognized on the phone; Persian, Arabic and Turkish may use Apple's servers.",
});

/** What Live Translate translates into. */
export const liveTranslateTargetSetting = new ConfigSettingEnum<CaptionLanguage>({
  id: "live-translate-target",
  label: "Translate into",
  storageKey: "captions.translateTarget",
  defaultValue: "en",
  values: CAPTION_LANGUAGES,
  formatValue: captionLanguageName,
  description: "Apple Translation, on the phone. Download the languages first: iPhone Settings > Apps > Translate > Languages.",
});
