import { NativeScriptConfig } from '@nativescript/core';

export default {
  id: 'com.faceclaw.app',
  appPath: 'app',
  appResourcesPath: 'App_Resources',
  ios: {
    // Sideloading under another signing team needs a bundle ID that team owns.
    id: process.env.IOS_BUNDLE_ID || 'com.faceclaw.app',
    // Log a script error (and show it on the glasses, bootstrap.ios.ts) instead of closing the app.
    discardUncaughtJsExceptions: true,
  },
  android: {
    v8Flags: '--expose_gc',
    markingMode: 'none'
  }
} as NativeScriptConfig;