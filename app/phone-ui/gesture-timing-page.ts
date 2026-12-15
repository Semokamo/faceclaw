import { Dialogs, knownFolders } from "@nativescript/core";
import { clearGestureTimings, gestureTimingCount, gestureTimingReport } from "../g2/gesture-timing";
import { openSettingsPage } from "./settings-list";

declare const UIPasteboard: any;

/** Saved next to the other Faceclaw files (Files app > Faceclaw). */
const REPORT_FILE = "gesture-timing.txt";

/** Settings > Gesture timing: the band gesture timing report (g2/gesture-timing.ts), to copy or save. */
export function openGestureTimingPage(): void {
  openSettingsPage({
    title: "Gesture timing",
    sections: () => [
      {
        rows: [
          { kind: "button", label: "Copy report", run: () => copyReport() },
          { kind: "button", label: `Save to Files (${REPORT_FILE})`, run: () => saveReport() },
          { kind: "button", label: "Clear", destructive: true, run: () => clearGestureTimings() },
        ],
        footer: gestureTimingCount() ? gestureTimingReport() : "Use the band for a while, then come back: each gesture is timed from reaching the phone to its frame going to the glasses.",
      },
    ],
  });
}

async function copyReport(): Promise<void> {
  if (!global.isIOS) return;
  UIPasteboard.generalPasteboard.string = gestureTimingReport();
  await Dialogs.alert({ title: "Copied", message: "Paste the report into a chat or note.", okButtonText: "OK" });
}

async function saveReport(): Promise<void> {
  const file = knownFolders.documents().getFile(REPORT_FILE);
  file.writeTextSync(gestureTimingReport());
  await Dialogs.alert({ title: "Saved", message: `Files > Faceclaw > ${REPORT_FILE}`, okButtonText: "OK" });
}
