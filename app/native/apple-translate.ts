/** On-device translation with Apple's Translation framework; iOS only (see apple-translate.ios.ts). */
export function appleTranslationSupported(): boolean {
  return false;
}

export function appleTranslate(_text: string, _from: string, _to: string): Promise<string> {
  return Promise.reject(new Error("Live translation is only on iPhone."));
}
