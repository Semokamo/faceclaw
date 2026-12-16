import { Dialogs } from "@nativescript/core";
import { ALL_APPS } from "../apps/all-apps";
import { hubCardLayout, moveHubCard, resetHubCards, toggleHubCard } from "../apps/home/home-card-layout";
import { launcherEntries } from "../apps/launcher";
import { FOLDER_NAME_MAX_LENGTH, getFolderAssignments, getFolders, renameFolder, resolveFolderName, setAppFolder } from "../apps/launcher/launcher-folders";
import { telegramClient } from "../apps/telegram/telegram-app";
import { type TelegramChatKind } from "../apps/telegram/telegram-client";
import { BUILD_STAMP } from "../build-stamp";
import { openConversationsPage } from "./conversations-page";
import { openDestinationsPage } from "./destinations-page";
import { openGestureTimingPage } from "./gesture-timing-page";
import { openNotesPage } from "./notes-page";
import { openUiFontPage, uiFontLabel } from "./ui-font-page";
import { telegramAnonymousSetting } from "../apps/telegram/telegram-settings";
import { favoriteChatIds, MAX_FAVORITES, onFavoritesChanged, toggleFavoriteChat } from "../apps/telegram/telegram-favorites";
import { appleHealthProblem, appleHealthSyncAvailable, connectAppleHealth } from "../health/apple-health-sync";
import { navigateMiniMapStyleSetting, assistantModelSetting, assistantThinkingOnSetting, assistantThinkingSetting, bandHeightSetting, bandWidthSetting, farsiFontSetting, keepAwakeSetting, displayLayoutSetting, googleCloudApiKeySetting, googleCloudKey, googleMapsApiKeySetting, googleSpeechModelSetting, googleTranslateSetting, useGoogleTranslate, voiceProviderSetting, newNotificationDisplaySetting, screenTimeoutSetting, onAnySettingChanged, phoneInputStyleSetting, type PhoneInputStyle } from "../ui/dashboard-settings";
import { aiServerLine, openAiServerPage } from "./ai-server-settings";
import { ASSISTANT_MODEL_CHOICES } from "../assistant/models";
import { healthShortcutSection } from "./health-shortcut";
import { openChoicePage, openSettingsPage, openTextPage, type SettingsPageSpec, type SettingsRow, type SettingsSection } from "./settings-list";
import { INPUT_STYLE_HINTS, type SettingsViewModel } from "./settings-view-model";

/**
 * The phone's Settings pages in the standard iPhone style (settings-list.ts): the root page,
 * opened by the gear under the mirror, and the pages its rows open.
 */

/** The assistant model IDs the On-phone AI switch moves between (assistant/models.ts). */
const ON_PHONE_MODEL = "qwen";
const ASSISTANT_MODEL_AUTO = "auto";

const INPUT_STYLE_LABELS: Record<PhoneInputStyle, string> = { watch: "Swipes", ring: "Ring" };
const FAVORITE_KINDS: ReadonlyArray<[TelegramChatKind, string]> = [["chat", "Chats"], ["group", "Groups"], ["channel", "Channels"]];
/** Chats listed at first when choosing favourites; "Show more" adds as many again. */
const FAVORITE_CHOICES = 30;
/** Longest wait for a page of chats before showing what is there. */
const CHAT_PAGE_WAIT_MS = 5000;

export function settingsRootSpec(model: SettingsViewModel): SettingsPageSpec {
  return {
    title: "Settings",
    watch: (refresh) => {
      const onModel = () => refresh();
      model.on("propertyChange", onModel);
      const offs = [onAnySettingChanged(refresh), onFavoritesChanged(refresh)];
      return () => {
        model.off("propertyChange", onModel);
        for (const off of offs) off();
      };
    },
    sections: () => {
      const sections: SettingsSection[] = [
        // Which build is installed.
        { rows: [{ kind: "info", label: "Build", value: BUILD_STAMP }, { kind: "nav", label: "Gesture timing", open: openGestureTimingPage }] },
        {
          header: "Glasses",
          rows: [
            { kind: "nav", label: "Display mode", value: displayLayoutSetting.displayValue(), open: openDisplayModePage },
            { kind: "nav", label: "Band height", value: bandHeightSetting.displayValue(), open: () => openEnumPage(bandHeightSetting) },
            { kind: "nav", label: "Band width", value: bandWidthSetting.displayValue(), open: () => openEnumPage(bandWidthSetting) },
            { kind: "nav", label: "English font", value: uiFontLabel(), open: openUiFontPage },
            { kind: "nav", label: "Farsi font", value: farsiFontSetting.displayValue(), open: () => openEnumPage(farsiFontSetting) },
            { kind: "nav", label: "Screen timeout", value: screenTimeoutSetting.displayValue(), open: () => openEnumPage(screenTimeoutSetting) },
            { kind: "nav", label: "Notification pop-ups", value: newNotificationDisplaySetting.displayValue(), open: () => openEnumPage(newNotificationDisplaySetting) },
            ...(global.isIOS ? [{ kind: "switch" as const, label: "Stay awake in background", on: keepAwakeSetting.get(), set: (on: boolean) => keepAwakeSetting.set(on) }] : []),
            { kind: "switch", label: "Auto brightness", on: model.brightnessAuto, set: (on) => model.onBrightnessAutoChange({ value: on }) },
            { kind: "slider", min: 2, max: 100, value: model.brightnessPercent, enabled: model.brightnessSliderEnabled, set: (value) => model.onBrightnessChange({ value }) },
          ],
        },
        {
          header: "Phone",
          footer: model.phoneInputStyleHint,
          rows: [{ kind: "nav", label: "Input style", value: INPUT_STYLE_LABELS[phoneInputStyleSetting.get()], open: openInputStylePage }],
        },
        {
          header: "Home screen",
          rows: [
            { kind: "nav", label: "Hub cards", value: `${hubCardLayout().filter((card) => card.shown).length} shown`, open: openHubCardsPage },
            { kind: "nav", label: "App folders", value: `${getFolders().size}`, open: openAppFoldersPage },
            { kind: "nav", label: "Telegram", value: `${favoriteChatIds().length}`, open: openFavoritesPage },
            { kind: "nav", label: "Conversations", open: openConversationsPage },
            { kind: "nav", label: "Notes", open: openNotesPage },
          ],
        },
        {
          header: "Services",
          rows: [
            { kind: "nav", label: "AI server", value: aiServerLine() === "Not set" ? "Not set" : "Set", open: openAiServerPage },
            // The on-phone model (Apple Intelligence on iPhone): offline, for simple requests. Off goes back to Auto.
            ...(ASSISTANT_MODEL_CHOICES.includes(ON_PHONE_MODEL) ? [{
              kind: "switch" as const, label: "On-phone AI", on: assistantModelSetting.get() === ON_PHONE_MODEL,
              set: (on: boolean) => assistantModelSetting.set(on ? ON_PHONE_MODEL : ASSISTANT_MODEL_AUTO),
            }] : []),
            { kind: "switch", label: "AI thinking", on: assistantThinkingOnSetting.get(), set: (on: boolean) => assistantThinkingOnSetting.set(on) },
            ...(assistantThinkingOnSetting.get() ? [{ kind: "nav" as const, label: "Thinking level", value: assistantThinkingSetting.displayValue(), open: () => openEnumPage(assistantThinkingSetting) }] : []),
            { kind: "nav", label: "Destinations", open: openDestinationsPage },
            { kind: "nav", label: "Navigate map", value: navigateMiniMapStyleSetting.displayValue(), open: () => openEnumPage(navigateMiniMapStyleSetting) },
            { kind: "nav", label: "Google Maps key", value: googleMapsApiKeySetting.get().trim() ? "Set" : "Not set", open: openGoogleMapsKeyPage },
            { kind: "nav", label: "Google speech & translation", value: voiceProviderSetting.get() === "google" || useGoogleTranslate() ? "On" : "Off", open: openGoogleSpeechPage },
            ...(appleHealthSyncAvailable() ? [{ kind: "nav" as const, label: "Health", open: openHealthPage }] : []),
          ],
        },
      ];
      if (model.watchAppRowVisibility === "visible") {
        sections.push({
          header: "Apple Watch",
          footer: model.watchAppHint || undefined,
          rows: model.watchAppInstalledVisibility === "visible"
            ? [{ kind: "info", label: "Watch app", value: "Installed" }]
            : model.watchAppInstallVisibility === "visible"
              ? [{ kind: "button", label: "Install the watch app", run: () => model.onWatchAppInstallTap() }]
              : [{ kind: "info", label: "Watch app", value: "Not installed" }],
        });
      }
      if (model.batteryLine) sections.push({ header: "Battery", rows: [{ kind: "info", label: "Levels", value: model.batteryLine }] });
      sections.push({ footer: "More settings are in the Settings app on the glasses.", rows: [] });
      return sections;
    },
  };
}

/** A setting's values as a checkmark list. */
function openEnumPage<T extends string>(setting: { label: string; description?: string; values: readonly T[]; get(): T; set(value: T): void; displayValue(value?: T): string }): void {
  openChoicePage<T>({
    title: setting.label,
    footer: setting.description,
    current: () => setting.get(),
    load: () => setting.values.map((value) => ({ value, label: setting.displayValue(value) })),
    choose: (value) => { if (value !== setting.get()) setting.set(value); },
  });
}

function openDisplayModePage(): void {
  openChoicePage({
    title: "Display mode",
    current: () => displayLayoutSetting.get(),
    // Full Screen is offered only with a bottom or popup app switcher.
    load: () => displayLayoutSetting.values
      .filter((value) => !displayLayoutSetting.isDisabled(value))
      .map((value) => ({ value, label: displayLayoutSetting.displayValue(value) })),
    choose: (value) => { if (value !== displayLayoutSetting.get()) displayLayoutSetting.set(value); },
  });
}

function openInputStylePage(): void {
  openChoicePage<PhoneInputStyle>({
    title: "Input style",
    footer: `Swipes: ${INPUT_STYLE_HINTS.watch}\n\nRing: ${INPUT_STYLE_HINTS.ring}`,
    current: () => phoneInputStyleSetting.get(),
    load: () => (["watch", "ring"] as const).map((value) => ({ value, label: INPUT_STYLE_LABELS[value] })),
    choose: (value) => { if (value !== phoneInputStyleSetting.get()) phoneInputStyleSetting.set(value); },
  });
}

function openGoogleMapsKeyPage(): void {
  openTextPage({
    title: "Google Maps key",
    value: googleMapsApiKeySetting.get(),
    secure: true,
    hint: "API key",
    footer: "Navigate uses it for places, routes, public transport and the map picture. The key needs Routes API, Places API (New) and Maps Static API turned on. Leave empty to remove it.",
    save: (text) => { googleMapsApiKeySetting.set(text.trim()); },
  });
}

function openGoogleSpeechPage(): void {
  openSettingsPage({
    title: "Google speech & translation",
    watch: onAnySettingChanged,
    sections: () => {
      const ownKey = googleCloudApiKeySetting.get().trim();
      const keySet = googleCloudKey().length > 0;
      return [
        {
          footer: "Empty uses the Google Maps key. Either way, turn on, for the key in Google Cloud: Generative Language API (Gemini), Cloud Speech-to-Text API and Cloud Translation API.",
          rows: [{
            kind: "nav", label: "Key", value: ownKey ? "Own key" : keySet ? "Maps key" : "Not set",
            open: () => openTextPage({
              title: "Google Cloud key", value: ownKey, secure: true, hint: "API key (empty: Maps key)",
              save: (text) => { googleCloudApiKeySetting.set(text.trim()); },
            }),
          }],
        },
        {
          footer: "Transcription: Translate, Captions, Transcribe and voice input hear English and Farsi through Google instead of the phone (or your own server).\n\nTranslation: Translate and Captions translate with Google Translate.",
          rows: [
            { kind: "switch", label: "Use for transcription", on: voiceProviderSetting.get() === "google",
              set: (on) => voiceProviderSetting.set(on ? "google" : "onboard") },
            { kind: "nav", label: "Speech model", value: googleSpeechModelSetting.displayValue(), open: () => openEnumPage(googleSpeechModelSetting) },
            { kind: "switch", label: "Use for translation", on: googleTranslateSetting.get(), set: (on) => googleTranslateSetting.set(on) },
          ],
        },
      ];
    },
  });
}

// ---- hub cards ----

function openHubCardsPage(): void {
  openSettingsPage({
    title: "Hub cards",
    watch: (refresh) => onAnySettingChanged(refresh),
    sections: () => [
      {
        footer: "Top to bottom, as on the hub. Tap a card to show, hide or move it.",
        rows: hubCardLayout().map((card): SettingsRow => ({
          kind: "nav", label: card.title, value: card.shown ? "Shown" : "Hidden", open: () => openHubCardPage(card.id),
        })),
      },
      { rows: [{ kind: "button", label: "Reset to default", run: () => resetHubCards() }] },
    ],
  });
}

function openHubCardPage(id: string): void {
  const card = () => hubCardLayout().find((entry) => entry.id === id);
  openSettingsPage({
    title: card()?.title ?? "Card",
    watch: (refresh) => onAnySettingChanged(refresh),
    sections: () => {
      const cards = hubCardLayout();
      const index = cards.findIndex((entry) => entry.id === id);
      const current = cards[index];
      if (!current) return [];
      return [
        {
          rows: [{
            kind: "switch", label: "Show on the hub", on: current.shown,
            set: () => {
              if (!toggleHubCard(id)) void Dialogs.alert({ title: "Hub cards", message: "Keep at least one card on the hub.", okButtonText: "OK" });
            },
          }],
        },
        {
          footer: `Place ${index + 1} of ${cards.length}.`,
          rows: [
            ...(index > 0 ? [{ kind: "button" as const, label: "Move up", run: () => moveHubCard(id, -1) }] : []),
            ...(index < cards.length - 1 ? [{ kind: "button" as const, label: "Move down", run: () => moveHubCard(id, 1) }] : []),
          ],
        },
      ];
    },
  });
}

// ---- app folders ----

const NO_FOLDER = "";

function openAppFoldersPage(): void {
  openSettingsPage({
    title: "App folders",
    watch: (refresh) => onAnySettingChanged(refresh),
    sections: () => {
      const apps = launcherEntries(ALL_APPS);
      const assignments = getFolderAssignments();
      const folders = Array.from(getFolders().keys());
      const appRow = (app: { appId: string; label: string }): SettingsRow => ({
        kind: "nav", label: app.label, open: () => openAppFolderChoice(app),
      });
      return [
        ...folders.map((folder): SettingsSection => ({
          header: folder,
          rows: [
            ...apps.filter((app) => assignments[app.appId] === folder).map(appRow),
            {
              kind: "nav", label: "Rename folder",
              open: () => openTextPage({
                title: `Rename ${folder}`, value: folder,
                save: (text) => { renameFolder(folder, resolveFolderName(text.slice(0, FOLDER_NAME_MAX_LENGTH))); },
              }),
            },
          ],
        })),
        { header: "Not in a folder", footer: "Tap an app to move it into a folder.", rows: apps.filter((app) => !assignments[app.appId]).map(appRow) },
      ];
    },
  });
}

function openAppFolderChoice(app: { appId: string; label: string }): void {
  openChoicePage<string>({
    title: app.label,
    current: () => getFolderAssignments()[app.appId] ?? NO_FOLDER,
    load: () => [
      { value: NO_FOLDER, label: "No folder" },
      ...Array.from(getFolders().keys()).map((folder) => ({ value: folder, label: folder })),
    ],
    choose: (folder) => setAppFolder(app.appId, folder || null),
    more: [{
      kind: "nav", label: "New folder…",
      open: () => openTextPage({
        title: "New folder", value: "", hint: "Folder name",
        save: (text) => {
          const name = resolveFolderName(text.slice(0, FOLDER_NAME_MAX_LENGTH));
          if (!name) return "Enter a name.";
          setAppFolder(app.appId, name);
          return null;
        },
      }),
    }],
  });
}

// ---- Telegram favourites ----

function openFavoritesPage(): void {
  openSettingsPage({
    title: "Telegram",
    watch: (refresh) => {
      const offs = [onFavoritesChanged(refresh), telegramClient().onChange(refresh)];
      return () => { for (const off of offs) off(); };
    },
    sections: () => {
      const client = telegramClient();
      if (client.state !== "ready") return [{ footer: "Sign in to Telegram on the glasses first.", rows: [] }];
      const favorites = favoriteChatIds();
      return [
        {
          footer: "Open chats without marking their messages as seen.",
          rows: [{ kind: "switch", label: "Read anonymously", on: telegramAnonymousSetting.get(), set: (on: boolean) => { telegramAnonymousSetting.set(on); } }],
        },
        {
          header: "Favourites",
          footer: `They show on the hub's Telegram card. Up to ${MAX_FAVORITES}; tap one to remove it.`,
          rows: favorites.length
            ? favorites.map((id): SettingsRow => ({
              kind: "check", label: client.ensureChat(id)?.title ?? "…", checked: true, choose: () => { toggleFavoriteChat(id); },
            }))
            : [{ kind: "info", label: "None yet", value: "" }],
        },
        {
          header: "Add from",
          rows: FAVORITE_KINDS.map(([kind, label]): SettingsRow => ({ kind: "nav", label, open: () => openFavoriteKindPage(kind, label) })),
        },
      ];
    },
  });
}

function openFavoriteKindPage(kind: TelegramChatKind, title: string): void {
  let shown = FAVORITE_CHOICES;
  const client = telegramClient();
  const fill = (refresh: () => void) => {
    if (client.chatList(kind).length >= shown || client.chatsComplete) return;
    void loadChatPage().then(refresh);
  };
  openSettingsPage({
    title,
    start: fill,
    watch: (refresh) => onFavoritesChanged(refresh),
    sections: () => {
      const favorites = new Set(favoriteChatIds());
      const chats = client.chatList(kind).slice(0, shown);
      const more = !client.chatsComplete || client.chatList(kind).length > shown;
      return [{
        footer: `Most recent first. Up to ${MAX_FAVORITES} favourites in all.`,
        rows: [
          ...chats.map((chat): SettingsRow => ({
            kind: "check", label: chat.title || "(no title)", checked: favorites.has(chat.id),
            choose: () => {
              if (!toggleFavoriteChat(chat.id)) void Dialogs.alert({ title, message: `At most ${MAX_FAVORITES}: remove one first.`, okButtonText: "OK" });
            },
          })),
          ...(chats.length ? [] : [{ kind: "info" as const, label: client.chatsComplete ? "None found" : "Loading…", value: "" }]),
          ...(more ? [{ kind: "button" as const, label: "Show more", run: async () => { shown += FAVORITE_CHOICES; await loadChatPage(); } }] : []),
        ],
      }];
    },
  });

  /** Load one page of chats (resolves on the client's next change, or after a while). */
  function loadChatPage(): Promise<void> {
    if (client.chatsComplete) return Promise.resolve();
    return new Promise<void>((resolve) => {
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

// ---- Health ----

function openHealthPage(): void {
  let status = "";
  openSettingsPage({
    title: "Health",
    sections: () => [
      {
        header: "Apple Health",
        footer: status || appleHealthProblem() || "Steps, heart rate, oxygen, HRV, energy and sleep for the Health app. Connect asks iOS for access.",
        rows: [{
          kind: "button", label: "Connect Apple Health",
          run: async () => {
            try {
              await connectAppleHealth();
              status = appleHealthProblem() || "Connected. If nothing shows, allow Faceclaw in the Health app: Profile, Apps, Faceclaw.";
            } catch (error) {
              status = `Couldn't connect: ${String((error as Error)?.message ?? error)}`;
            }
          },
        }],
      },
      healthShortcutSection(),
    ],
  });
}
