import { importShortcutHealth, shortcutImportStatus } from "../health/health-shortcut-files";
import { openSettingsPage, type SettingsSection } from "./settings-list";

/**
 * The Health page's Shortcuts section: getting Apple Health data in through an iOS
 * Shortcut when HealthKit itself isn't available to this build (see health-shortcut-import.ts).
 */
export function healthShortcutSection(): SettingsSection {
  return {
    header: "Through a Shortcut",
    footer: shortcutImportStatus() || "For when Connect can't get access: a Shortcut reads Apple Health and saves a file that Faceclaw imports when Health opens.",
    rows: [
      { kind: "nav", label: "How to set it up", open: openShortcutHelpPage },
      { kind: "button", label: "Import now", run: async () => { await importShortcutHealth(); } },
    ],
  };
}

const STEPS = [
  "Open the Shortcuts app and make a new shortcut.",
  "Add \"Find Health Samples\": Type Steps, Start Date is in the last 2 days, Group By Hour.",
  "Add \"Repeat with Each\" on those samples. Inside it add \"Text\" with: steps,[Start Date],[End Date],[Value]. Tap each date and set Date Format to ISO 8601.",
  "After the repeat, add \"Combine Text\" (New Lines).",
  "Do the same for Heart Rate, Active Energy, Blood Oxygen and Heart Rate Variability (their names first, e.g. heart rate,...), and for Sleep Analysis with the value being the sleep stage (sleep,[Start Date],[End Date],[Value]). Combine all the texts into one.",
  "Add \"Save File\": turn off Ask Where to Save, choose On My iPhone > Faceclaw, name it health.csv, and turn on Overwrite.",
  "In Shortcuts > Automation, add a Time of Day automation (for example every morning and evening) that runs this shortcut, set to Run Immediately.",
  "Faceclaw imports the file the next time Health opens on the glasses (or with Import now), then deletes it.",
];

function openShortcutHelpPage(): void {
  openSettingsPage({
    title: "Health Shortcut",
    sections: () => STEPS.map((step, index): SettingsSection => ({ header: `Step ${index + 1}`, footer: step, rows: [] })),
  });
}
