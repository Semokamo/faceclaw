import { Application, Frame } from '@nativescript/core'
declare const FaceclawConfigPort: any

// Apply transferred preferences before settings getters or app workers load.
FaceclawConfigPort.processPendingRequest()
// This release's look (no bottom bar, lower band), once.
require('./ui/chrome-migration').applyChromeMigration()
require('./phone-ui/onboarding-register.ios')
// Opt-in analytics (app/analytics/), started once the app is up.
Application.on(Application.launchEvent, () => {
  setTimeout(() => require('./analytics/analytics-sources').startAppAnalytics(), 0)
})
// With ios.discardUncaughtJsExceptions (nativescript.config.ts) a script error
// no longer closes the app: it is logged and shown on the glasses instead.
Application.on(Application.discardedErrorEvent, (args: any) => {
  const error = args?.error
  const message = String(error?.message ?? error ?? 'unknown error').split('\n')[0]
  console.error(`[faceclaw] script error: ${message}\n${error?.stack ?? ''}`)
  try {
    const { shell } = require('./ui/shell/shell') as typeof import('./ui/shell/shell')
    if (shell.isScreenOn()) shell.showAlert(`Something went wrong: ${message}`)
  } catch { /* the shell isn't up yet */ }
})
const { hasCompletedOnboarding } = require('./phone-ui/onboarding-state') as typeof import('./phone-ui/onboarding-state')
Application.run({ create: () => {
  const frame = new Frame()
  frame.navigate({ moduleName: hasCompletedOnboarding() ? 'phone-ui/main-page' : 'phone-ui/onboarding-page' })
  return frame
} })
