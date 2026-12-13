import { File, knownFolders } from "@nativescript/core";
import { markLiveData, purgeFixtureData } from "./health-seed";
import { healthStore } from "./health-store-files";
import { parseShortcutHealth, storeShortcutHealth } from "./health-shortcut-import";
import { sleepSessions } from "./apple-health-sync";

/**
 * Health files a Shortcut saved into Faceclaw's folder (Files > On My iPhone > Faceclaw):
 * any file whose name starts with "health" and ends .csv or .txt. Each is read into the
 * Health store and then deleted, so the next run of the shortcut starts fresh.
 */

const FILE_PATTERN = /^health.*\.(csv|txt)$/i;

let lastResult = "";

/** What the last import did, for the Health settings page ("" before any). */
export function shortcutImportStatus(): string {
  return lastResult;
}

/** Import every waiting health file; true when something new was stored. */
export async function importShortcutHealth(): Promise<boolean> {
  let stored = 0;
  let files = 0;
  try {
    const folder = knownFolders.documents();
    for (const entity of await folder.getEntities()) {
      if (!(entity instanceof File) || !FILE_PATTERN.test(entity.name)) continue;
      const parsed = parseShortcutHealth(await entity.readText());
      files++;
      if (parsed.samples.length || parsed.sleep.length) {
        purgeFixtureData();
        markLiveData();
        stored += storeShortcutHealth(parsed, sleepSessions, healthStore());
      }
      lastResult = `Imported ${parsed.samples.length} hours and ${parsed.sleep.length} sleep records from ${entity.name}`
        + (parsed.skipped ? ` (${parsed.skipped} lines not understood)` : "") + ` at ${new Date().toLocaleTimeString()}.`;
      await entity.remove();
    }
  } catch (error) {
    lastResult = `Import failed: ${String((error as Error)?.message ?? error)}`;
  }
  if (!files && !lastResult) lastResult = "";
  return stored > 0;
}
