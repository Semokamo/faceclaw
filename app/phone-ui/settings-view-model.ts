import { Dialogs, Frame, Observable } from '@nativescript/core';
import {
  brightnessSetting,
  displayLayoutSetting,
  glassesModelName,
  onAnySettingChanged,
  phoneInputStyleSetting,
  type BrightnessSetting,
  type PhoneInputStyle,
  googleMapsApiKeySetting,
} from '../ui/dashboard-settings';
import { aiServerLine, editAiServer } from './ai-server-settings';
import { appleHealthProblem, appleHealthSyncAvailable, connectAppleHealth } from '../health/apple-health-sync';
import { telegramClient } from '../apps/telegram/telegram-app';
import { type TelegramChatKind } from '../apps/telegram/telegram-client';
import { hubCardLayout, moveHubCard, resetHubCards, toggleHubCard } from '../apps/home/home-card-layout';
import { ALL_APPS } from '../apps/all-apps';
import { launcherEntries } from '../apps/launcher';
import { FOLDER_NAME_MAX_LENGTH, getFolderAssignments, getFolders, renameFolder, resolveFolderName, setAppFolder } from '../apps/launcher/launcher-folders';
import { favoriteChatIds, MAX_FAVORITES, toggleFavoriteChat } from '../apps/telegram/telegram-favorites';
import { formatBatteryLine } from '../g2/glasses-display-state';
import { getGlassesPresence, onGlassesPresenceChanged } from '../g2/glasses-presence';
import { shell } from '../ui/shell/shell';
import { watchAppInstall } from '../native/watch-app-install';
import { openWatchAppInstall, watchAppPrompt, type WatchAppPrompt } from './watch-app-prompt';

/** Recent chats offered when choosing Telegram favourites. */
const FAVORITE_CHOICES = 30;
const FAVORITE_KINDS: ReadonlyArray<[TelegramChatKind, string]> = [["chat", "Chats"], ["group", "Groups"], ["channel", "Channels"]];
const LOAD_MORE_LABEL = "Load more…";
const RESET_HUB_LABEL = "Reset to default";
/** Longest wait for a page of chats before showing what is there. */
const CHAT_PAGE_WAIT_MS = 5000;
/** Pages loaded at most for one look, so a kind with few chats doesn't load the whole list. */
const CHAT_PAGES_PER_LOOK = 3;

/** Load up to a few pages of chats (each resolves on the client's next change or a timeout). */
async function loadChatPage(client: ReturnType<typeof telegramClient>): Promise<void> {
  for (let page = 0; page < CHAT_PAGES_PER_LOOK && !client.chatsComplete; page++) {
    await new Promise<void>((resolve) => {
      let off: () => void = () => {};
      const timer = setTimeout(() => { off(); resolve(); }, CHAT_PAGE_WAIT_MS);
      off = client.onChange(() => {
        if (client.chatsLoadingNow) return;
        clearTimeout(timer);
        off();
        resolve();
      });
      client.loadMoreChats();
    });
  }
}

/** What each input style's touchpad does, under the Phone input style row. */
const INPUT_STYLE_HINTS: Record<PhoneInputStyle, string> = {
  watch: "Swipes navigate, tap selects, double-tap or two fingers goes back, a hold opens the menu.",
  ring: "Like the R1's touch strip: vertical swipes scroll; tap, double-tap and hold are click, double-click and long-press.",
};

/**
 * The phone's settings page (settings-page.xml), opened by the gear button
 * under the mirror: display mode, brightness, the main page's input style, the
 * Apple Watch app and battery levels. Shared by Android and iOS: everything it
 * shows comes from the settings store, the shell's battery levels, the
 * glasses-presence module (which both platforms' controllers feed) and the
 * watch-app-install module, so it needs no host.
 */
/** The app folders editor's choices besides the existing folders. */
const NEW_FOLDER_LABEL = "New folder…";
const NO_FOLDER_LABEL = "No folder";
const RENAME_FOLDER_LABEL = "Rename a folder…";

export class SettingsViewModel extends Observable {
  private readonly unsubscribers: Array<() => void> = [];
  private _batteryLine = "";
  private lastManualBrightness = 50;
  private watchApp: WatchAppPrompt = watchAppPrompt();

  /**
   * Subscribe while the page is on screen (its `loaded`) and catch up on
   * whatever changed while it wasn't. Idempotent.
   */
  attach(): void {
    if (this.unsubscribers.length > 0) return;
    this.unsubscribers.push(
      // Every row can also change from the glasses' Settings app.
      onAnySettingChanged(() => this.refreshSettings()),
      shell.onBatteryLevelsChanged(() => this.refreshBatteryLine()),
      onGlassesPresenceChanged(() => this.refreshBatteryLine()),
      watchAppInstall.onStateChanged(() => this.refreshWatchApp()),
    );
    this.refreshSettings();
    this.refreshBatteryLine();
    // Coming back from installing the watch app re-runs this, like any return to the page.
    this.refreshWatchApp();
  }

  /** The page's `unloaded`. */
  detach(): void {
    for (const unsubscribe of this.unsubscribers.splice(0)) unsubscribe();
  }

  // ---- Telegram favourites ----

  get telegramFavoritesLine(): string {
    const client = telegramClient();
    const names = favoriteChatIds().map((id) => client.ensureChat(id)?.title ?? "…");
    return names.length ? names.join(", ") : "None. They show on the home screen's Telegram card.";
  }

  /**
   * Pick favourites from the recent chats: each pick adds or removes one
   * (★ marks the chosen), and the list comes back until Done.
   */
  async onTelegramFavoritesTap(): Promise<void> {
    const client = telegramClient();
    if (client.state !== "ready") {
      await Dialogs.alert({ title: "Telegram", message: "Sign in to Telegram on the glasses first.", okButtonText: "OK" });
      return;
    }
    // Kind first: channels and groups post often enough to bury private chats in one list.
    for (;;) {
      const kindLabels = FAVORITE_KINDS.map(([, label]) => label);
      const pickedKind = await Dialogs.action({ title: "Telegram favourites", message: this.telegramFavoritesLine, cancelButtonText: "Done", actions: kindLabels });
      const kindIndex = kindLabels.indexOf(pickedKind);
      if (kindIndex < 0) return;
      await this.pickFavorites(FAVORITE_KINDS[kindIndex]![0], kindLabels[kindIndex]!);
    }
  }

  /** One kind's chats, most recent first, its favourites starred; a pick adds or removes one. */
  private async pickFavorites(kind: TelegramChatKind, title: string): Promise<void> {
    const client = telegramClient();
    let shown = FAVORITE_CHOICES;
    for (;;) {
      if (client.chatList(kind).length < shown && !client.chatsComplete) await loadChatPage(client);
      const favorites = new Set(favoriteChatIds());
      const chats = client.chatList(kind).slice(0, shown);
      const labels = chats.map((chat) => `${favorites.has(chat.id) ? "★ " : ""}${chat.title || "(no title)"}`);
      const more = !client.chatsComplete || client.chatList(kind).length > shown;
      const actions = more ? [...labels, LOAD_MORE_LABEL] : labels;
      if (!labels.length && !more) {
        await Dialogs.alert({ title, message: "None found.", okButtonText: "OK" });
        return;
      }
      const picked = await Dialogs.action({ title, message: `Up to ${MAX_FAVORITES} in all. Pick one to add or remove it.`, cancelButtonText: "Back", actions });
      if (picked === LOAD_MORE_LABEL) {
        shown += FAVORITE_CHOICES;
        continue;
      }
      const index = labels.indexOf(picked);
      if (index < 0) return;
      if (!toggleFavoriteChat(chats[index]!.id)) {
        await Dialogs.alert({ title, message: `At most ${MAX_FAVORITES}: remove one first.`, okButtonText: "OK" });
      }
      this.notifyPropertyChange("telegramFavoritesLine", this.telegramFavoritesLine);
    }
  }

  // ---- hub cards ----

  get hubCardsLine(): string {
    return hubCardLayout().filter((card) => card.shown).map((card) => card.title).join(", ");
  }

  /** Pick a card, then show or hide it or move it up or down. */
  async onHubCardsTap(): Promise<void> {
    for (;;) {
      const cards = hubCardLayout();
      const labels = cards.map((card, index) => `${index + 1}. ${card.title}${card.shown ? "" : " (hidden)"}`);
      const picked = await Dialogs.action({ title: "Hub cards", message: "Top to bottom. Pick one to change it.", cancelButtonText: "Done", actions: [...labels, RESET_HUB_LABEL] });
      if (picked === RESET_HUB_LABEL) {
        resetHubCards();
      } else {
        const index = labels.indexOf(picked);
        if (index < 0) break;
        const card = cards[index]!;
        const toggle = card.shown ? "Hide" : "Show";
        const actions = [toggle, ...(index > 0 ? ["Move up"] : []), ...(index < cards.length - 1 ? ["Move down"] : [])];
        const action = await Dialogs.action({ title: card.title, cancelButtonText: "Back", actions });
        if (action === toggle && !toggleHubCard(card.id)) {
          await Dialogs.alert({ title: "Hub cards", message: "Keep at least one card on the hub.", okButtonText: "OK" });
        }
        if (action === "Move up") moveHubCard(card.id, -1);
        if (action === "Move down") moveHubCard(card.id, 1);
      }
      this.notifyPropertyChange("hubCardsLine", this.hubCardsLine);
    }
  }

  // ---- AI server ----

  get aiServerLine(): string {
    return aiServerLine();
  }

  get googleMapsKeyLine(): string {
    return googleMapsApiKeySetting.get().trim()
      ? "Set. Navigate uses Google for places, routes and public transport."
      : "Not set. Needs Routes API and Places API (New) turned on for the key.";
  }

  async onGoogleMapsKeyTap(): Promise<void> {
    const answer = await Dialogs.prompt({
      title: "Google Maps key",
      message: "Paste the API key. Leave empty to remove it.",
      okButtonText: "Save",
      cancelButtonText: "Cancel",
      defaultText: googleMapsApiKeySetting.get(),
    });
    if (!answer.result) return;
    googleMapsApiKeySetting.set(answer.text.trim());
    this.notifyPropertyChange("googleMapsKeyLine", this.googleMapsKeyLine);
  }

  get appleHealthVisible(): boolean {
    return appleHealthSyncAvailable();
  }

  get appleHealthLine(): string {
    return this.appleHealthStatus || appleHealthProblem() || "Steps, heart rate, oxygen, HRV, energy and sleep for the Health app. Connect asks iOS for access.";
  }

  private appleHealthStatus = "";

  async onAppleHealthTap(): Promise<void> {
    this.appleHealthStatus = "Connecting…";
    this.notifyPropertyChange("appleHealthLine", this.appleHealthLine);
    try {
      await connectAppleHealth();
      this.appleHealthStatus = appleHealthProblem() || "Connected. If nothing shows, allow Faceclaw in the Health app: Profile, Apps, Faceclaw.";
    } catch (error) {
      this.appleHealthStatus = `Couldn't connect: ${String((error as Error)?.message ?? error)}`;
    }
    this.notifyPropertyChange("appleHealthLine", this.appleHealthLine);
  }

  async onAiServerTap(): Promise<void> {
    try {
      await editAiServer();
    } catch (error) {
      // Say what went wrong rather than the menu just closing.
      console.error(`AI server settings: ${String(error)}`);
      void Dialogs.alert({ title: "AI server", message: String((error as Error)?.message ?? error), okButtonText: "OK" });
    }
    this.notifyPropertyChange("aiServerLine", this.aiServerLine);
  }

  // ---- app folders ----

  get appFoldersLine(): string {
    const folders = getFolders();
    if (folders.size === 0) return "No folders";
    return Array.from(folders, ([name, apps]) => `${name} (${apps.length})`).join(", ");
  }

  /** Pick an app, then the folder it goes in: an existing one, a new one, or none. */
  async onAppFoldersTap(): Promise<void> {
    for (;;) {
      const apps = launcherEntries(ALL_APPS);
      const assignments = getFolderAssignments();
      const labels = apps.map((app) => (assignments[app.appId] ? `${app.label} · ${assignments[app.appId]}` : app.label));
      const folderNames = Array.from(getFolders().keys());
      const extra = folderNames.length ? [RENAME_FOLDER_LABEL] : [];
      const picked = await Dialogs.action({ title: "App folders", message: "Pick an app to move it.", cancelButtonText: "Done", actions: [...extra, ...labels] });
      if (picked === RENAME_FOLDER_LABEL) {
        await this.renameAppFolder(folderNames);
        this.notifyPropertyChange("appFoldersLine", this.appFoldersLine);
        continue;
      }
      const index = labels.indexOf(picked);
      if (index < 0) break;
      const app = apps[index]!;
      const current = assignments[app.appId];
      const folders = Array.from(getFolders().keys()).filter((name) => name !== current);
      const actions = [...folders, NEW_FOLDER_LABEL, ...(current ? [NO_FOLDER_LABEL] : [])];
      const choice = await Dialogs.action({ title: app.label, message: current ? `In ${current}` : "Not in a folder", cancelButtonText: "Back", actions });
      if (choice === NEW_FOLDER_LABEL) {
        const answer = await Dialogs.prompt({ title: "New folder", message: `A folder for ${app.label}`, okButtonText: "Move", cancelButtonText: "Cancel", defaultText: "" });
        const name = answer.result ? resolveFolderName(answer.text.slice(0, FOLDER_NAME_MAX_LENGTH)) : "";
        if (name) setAppFolder(app.appId, name);
      } else if (choice === NO_FOLDER_LABEL) {
        setAppFolder(app.appId, null);
      } else if (folders.includes(choice)) {
        setAppFolder(app.appId, choice);
      }
      this.notifyPropertyChange("appFoldersLine", this.appFoldersLine);
    }
  }

  private async renameAppFolder(folderNames: string[]): Promise<void> {
    const folder = await Dialogs.action({ title: "Rename folder", cancelButtonText: "Back", actions: folderNames });
    if (!folderNames.includes(folder)) return;
    const answer = await Dialogs.prompt({ title: `Rename ${folder}`, okButtonText: "Rename", cancelButtonText: "Cancel", defaultText: folder });
    if (answer.result) renameFolder(folder, resolveFolderName(answer.text.slice(0, FOLDER_NAME_MAX_LENGTH)));
  }

  onBackTap(): void {
    Frame.topmost()?.goBack();
  }

  private refreshSettings(): void {
    this.notifyPropertyChange("displayModeLabel", this.displayModeLabel);
    this.notifyPropertyChange("brightnessAuto", this.brightnessAuto);
    this.notifyPropertyChange("brightnessSliderEnabled", this.brightnessSliderEnabled);
    this.notifyPropertyChange("brightnessPercent", this.brightnessPercent);
    this.notifyPropertyChange("watchStyleClass", this.watchStyleClass);
    this.notifyPropertyChange("ringStyleClass", this.ringStyleClass);
    this.notifyPropertyChange("phoneInputStyleHint", this.phoneInputStyleHint);
  }

  // ---- display mode ----

  get displayModeLabel(): string {
    return displayLayoutSetting.displayValue() + " ▾";
  }

  async onDisplayModeTap(): Promise<void> {
    const current = displayLayoutSetting.get();
    // Full Screen is offered only with a bottom or popup app switcher.
    const values = displayLayoutSetting.values.filter((value) => !displayLayoutSetting.isDisabled(value));
    const options = values.map((value) => displayLayoutSetting.displayValue(value) + (value === current ? "  ✓" : ""));
    const picked = await Dialogs.action({ title: "Display mode", cancelButtonText: "Cancel", actions: options });
    const index = options.indexOf(picked);
    if (index < 0) return;
    const value = values[index]!;
    if (value !== current) displayLayoutSetting.set(value);
    this.notifyPropertyChange("displayModeLabel", this.displayModeLabel);
  }

  // ---- brightness ----

  get brightnessAuto(): boolean {
    return brightnessSetting.get() === "auto";
  }

  get brightnessSliderEnabled(): boolean {
    return !this.brightnessAuto;
  }

  /** The slider's position; while Auto, the last manual level (or 50). */
  get brightnessPercent(): number {
    const value = brightnessSetting.get();
    if (value === "auto") return this.lastManualBrightness;
    const numeric = parseInt(value, 10);
    return Number.isFinite(numeric) ? numeric : 50;
  }

  onBrightnessChange(args: { value?: number; object?: { value?: number } }): void {
    if (this.brightnessAuto) return;
    const raw = typeof args.value === "number" ? args.value : Number(args.object?.value ?? NaN);
    if (!Number.isFinite(raw)) return;
    // The setting only has every tenth level; snap to the nearest.
    const level = Math.min(100, Math.max(2, Math.round(raw / 10) * 10));
    this.lastManualBrightness = level;
    const value = String(level) as BrightnessSetting;
    if (brightnessSetting.get() !== value) brightnessSetting.set(value);
  }

  onBrightnessAutoChange(args: { value?: boolean; object?: { checked?: boolean } }): void {
    const on = typeof args.value === "boolean" ? args.value : Boolean(args.object?.checked);
    if (on) {
      if (brightnessSetting.get() !== "auto") {
        this.lastManualBrightness = this.brightnessPercent;
        brightnessSetting.set("auto");
      }
    } else if (brightnessSetting.get() === "auto") {
      brightnessSetting.set(String(this.lastManualBrightness) as BrightnessSetting);
    }
    this.notifyPropertyChange("brightnessAuto", this.brightnessAuto);
    this.notifyPropertyChange("brightnessSliderEnabled", this.brightnessSliderEnabled);
    this.notifyPropertyChange("brightnessPercent", this.brightnessPercent);
  }

  // ---- phone input style: which touchpad the main page shows ----

  get watchStyleClass(): string {
    return segmentClass(phoneInputStyleSetting.get() === "watch");
  }

  get ringStyleClass(): string {
    return segmentClass(phoneInputStyleSetting.get() === "ring");
  }

  get phoneInputStyleHint(): string {
    return INPUT_STYLE_HINTS[phoneInputStyleSetting.get()];
  }

  onWatchStyleTap(): void {
    this.setPhoneInputStyle("watch");
  }

  onRingStyleTap(): void {
    this.setPhoneInputStyle("ring");
  }

  private setPhoneInputStyle(style: PhoneInputStyle): void {
    if (phoneInputStyleSetting.get() === style) return;
    phoneInputStyleSetting.set(style);
    // The store's own change notification arrives a tick later; don't leave
    // the buttons showing the old choice until then.
    this.notifyPropertyChange("watchStyleClass", this.watchStyleClass);
    this.notifyPropertyChange("ringStyleClass", this.ringStyleClass);
    this.notifyPropertyChange("phoneInputStyleHint", this.phoneInputStyleHint);
  }

  // ---- Apple Watch app (iOS; the row stays collapsed on Android) ----

  get watchAppRowVisibility(): "visible" | "collapse" {
    return this.watchApp.visible ? "visible" : "collapse";
  }

  get watchAppInstalledVisibility(): "visible" | "collapse" {
    return this.watchApp.installed ? "visible" : "collapse";
  }

  get watchAppInstallVisibility(): "visible" | "collapse" {
    return this.watchApp.canInstall ? "visible" : "collapse";
  }

  get watchAppHint(): string {
    return this.watchApp.hint;
  }

  get watchAppHintVisibility(): "visible" | "collapse" {
    return this.watchApp.hint ? "visible" : "collapse";
  }

  onWatchAppInstallTap(): void {
    void openWatchAppInstall();
  }

  private refreshWatchApp(): void {
    this.watchApp = watchAppPrompt();
    this.notifyPropertyChange("watchAppRowVisibility", this.watchAppRowVisibility);
    this.notifyPropertyChange("watchAppInstalledVisibility", this.watchAppInstalledVisibility);
    this.notifyPropertyChange("watchAppInstallVisibility", this.watchAppInstallVisibility);
    this.notifyPropertyChange("watchAppHint", this.watchAppHint);
    this.notifyPropertyChange("watchAppHintVisibility", this.watchAppHintVisibility);
  }

  // ---- battery levels ----

  /**
   * Last-known levels of the glasses, their charging case and the R1
   * (formatBatteryLine), or "" (the row is then hidden) while none is known.
   */
  get batteryLine(): string {
    return this._batteryLine;
  }

  get batteryLineVisibility(): "visible" | "collapse" {
    return this._batteryLine ? "visible" : "collapse";
  }

  private refreshBatteryLine(): void {
    // "connected" covers a charging session too, on both platforms.
    const line = formatBatteryLine(shell.getBatteryLevels(), getGlassesPresence().connected, glassesModelName());
    if (line === this._batteryLine) return;
    this._batteryLine = line;
    this.notifyPropertyChange("batteryLine", line);
    this.notifyPropertyChange("batteryLineVisibility", this.batteryLineVisibility);
  }
}

function segmentClass(selected: boolean): string {
  return selected ? "segment-button segment-button-selected" : "segment-button";
}
