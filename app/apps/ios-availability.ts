/** Native services still outside the current iOS app-screen milestone. */
const unavailable: Record<string, string> = {
}
export function iosAppUnavailableReason(appId: string): string | null {
  return unavailable[appId] ?? null
}
