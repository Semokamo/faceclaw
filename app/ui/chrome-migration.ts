import { getStringSetting, setStringSetting } from "../native/settings-store";
import { appSwitcherPositionSetting, displayLayoutSetting, statusBarVisibilitySetting } from "./dashboard-settings";

/** Bumped when a release changes the shell's look for everyone (settings stay changeable after). */
const CHROME_VERSION_KEY = "display.chromeVersion";
const CHROME_VERSION = "1";

/**
 * Once per chrome version, on startup: version 1 drops the bottom bar (the clock and
 * notification row; the switcher pops up and shows them only while open) and lowers the
 * window band to the bottom of the display, into the room the bar took.
 */
export function applyChromeMigration(): void {
  if (getStringSetting(CHROME_VERSION_KEY, "") === CHROME_VERSION) return;
  appSwitcherPositionSetting.set("popup");
  statusBarVisibilitySetting.set("switcher");
  displayLayoutSetting.set("band-bottom");
  setStringSetting(CHROME_VERSION_KEY, CHROME_VERSION);
}
