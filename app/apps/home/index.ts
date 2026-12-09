import { type AppDefinition } from "../app-definition";
import { shell } from "../../ui/shell/shell";
import { createHomeWindow, HOME_SURFACE_ID, HOME_WINDOW_ID } from "./home-app";

/**
 * The home screen (left: time, date, batteries; right: Calendar, Health,
 * Stocks, Weather, Apps cards). Opened at startup and in front; waking the
 * screen and backing out of an app come back here (see Shell.wakeTo/goHome).
 */
const homeApp: AppDefinition = {
  appId: "home",
  title: "Home",
  icon: "layout-grid",
  showInLauncher: false,
  boot: (ctx) => {
    const create = (options: Parameters<typeof createHomeWindow>[0]) => createHomeWindow(options, (appId) => void ctx.launchApp(appId));
    if (!ctx.openInProcessAppInBackground) return;
    ctx.openInProcessAppInBackground(HOME_WINDOW_ID, HOME_SURFACE_ID, create);
    shell.focusWindow(HOME_WINDOW_ID);
    ctx.requestShellRender();
  },
  launch: (ctx) => ctx.launchInProcessApp(HOME_WINDOW_ID, HOME_SURFACE_ID,
    (options) => createHomeWindow(options, (appId) => void ctx.launchApp(appId))),
};

export default homeApp;
