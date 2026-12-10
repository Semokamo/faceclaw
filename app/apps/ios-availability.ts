/** Native services still outside the current iOS app-screen milestone. */
const unavailable: Record<string, string> = {
  microphones: 'The multi-microphone tools need Android. For live captions from the glasses microphone, open Captions (or Live Translate).',
}
export function iosAppUnavailableReason(appId: string): string | null {
  return unavailable[appId] ?? null
}
