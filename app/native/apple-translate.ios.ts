declare const FaceclawTranslator: any;

let translator: any = null;

/** Whether Apple's Translation framework can be used here (iOS 26+). */
export function appleTranslationSupported(): boolean {
  try {
    return typeof FaceclawTranslator !== "undefined" && Boolean(FaceclawTranslator.isSupported());
  } catch {
    return false;
  }
}

/** Translate on the phone (FaceclawTranslator.swift). Rejects with a message to show. */
export function appleTranslate(text: string, from: string, to: string): Promise<string> {
  if (!appleTranslationSupported()) return Promise.reject(new Error("Live translation needs iOS 26 or later."));
  translator ??= FaceclawTranslator.new();
  return new Promise((resolve, reject) => {
    translator.translateFromToCompletion(text, from, to, (result: string | null, error: string | null) => {
      if (result !== null && result !== undefined) resolve(String(result));
      else reject(new Error(String(error ?? "Translation failed")));
    });
  });
}
