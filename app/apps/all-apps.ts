import { type AppDefinition } from "./app-definition";
import aiChatApp from "./ai-chat";
import launcherApp from "./launcher";
import homeApp from "./home";
import timerApp from "./timer";
import calculatorApp from "./calculator";
import terminalApp from "./terminal";
import t3codeApp from "./t3code";
import filesApp from "./files";
import musicApp from "./music";
import nightscoutApp from "./nightscout";
import healthApp from "./health";
import transcribeApp from "./transcribe";
import translateApp from "./translate";
import conversateApp from "./conversate";
import { captionsApp, liveTranslateApp } from "./captions";
import teleprompterApp from "./teleprompter";
import microphonesApp from "./microphones";
import notificationsApp from "./notifications";
import calendarApp from "./calendar";
import stocksApp from "./stocks";
import telegramApp from "./telegram";
import notesApp from "./notes";
import canvasApp from "./canvas";
import weatherApp from "./weather";
import navigateApp from "./navigate";
import compassApp from "./compass";
import roamApp from "./roam";
import blocksApp from "./blocks";
import minesweeperApp from "./minesweeper";
import fuseApp from "./fuse";
import freecellApp from "./freecell";
import pinballApp from "./pinball";
import flappyApp from "./flappy";
import developerApp from "./developer";
import evenhubApp from "./evenhub";
import settingsApp from "./settings";
import onboardingApp from "./onboarding";

/**
 * Every app, in launcher-grid order (the launcher itself is first but hidden
 * from the grid). The sole registry: the controller, launcher, and assistant
 * tools all discover apps here.
 */
/**
 * Built-in apps kept out of the launcher (and what mirrors it) to keep the
 * glasses simple. They still exist and can be launched by id; delete an id
 * here to bring its app back to the grid.
 */
export const HIDDEN_APP_IDS: ReadonlySet<string> = new Set([
  "terminal",
  "t3code",
  "files",
  "nightscout",
  "teleprompter",
  "compass",
  "roam",
  "developer",
  "calculator",
]);

function hideUnused(app: AppDefinition): AppDefinition {
  return HIDDEN_APP_IDS.has(app.appId) ? { ...app, showInLauncher: false } : app;
}

const APPS_IN_ORDER: readonly AppDefinition[] = [
  launcherApp,
  homeApp,
  aiChatApp,
  telegramApp,
  notesApp,
  canvasApp,
  timerApp,
  calculatorApp,
  terminalApp,
  t3codeApp,
  filesApp,
  musicApp,
  nightscoutApp,
  healthApp,
  transcribeApp,
  translateApp,
  conversateApp,
  captionsApp,
  liveTranslateApp,
  teleprompterApp,
  microphonesApp,
  notificationsApp,
  calendarApp,
  stocksApp,
  weatherApp,
  navigateApp,
  compassApp,
  roamApp,
  blocksApp,
  minesweeperApp,
  fuseApp,
  freecellApp,
  pinballApp,
  flappyApp,
  developerApp,
  evenhubApp,
  settingsApp,
  onboardingApp,
];

export const ALL_APPS: readonly AppDefinition[] = APPS_IN_ORDER.map(hideUnused);
