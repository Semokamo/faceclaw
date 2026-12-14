import { Frame, knownFolders, path as paths } from "@nativescript/core";
import { listDirectory, readTextFile, writeTextToDownloads } from "../native/file-access";
import { renameSpeaker, speakersIn, SPEAKERS_FILE_SUFFIX } from "../apps/conversate/speaker-names";
import { openSettingsPage, openTextPage, type SettingsRow } from "./settings-list";

declare const android: any;

/** Where Conversate saves its transcripts (file-access.ts writeTextToDownloads). */
function downloadsPath(): string {
  return global.isAndroid
    ? String(android.os.Environment.getExternalStoragePublicDirectory(android.os.Environment.DIRECTORY_DOWNLOADS).getAbsolutePath())
    : paths.join(knownFolders.documents().path, "Downloads");
}

/** "conversation-2026-12-13_14-05-speakers.txt" → "2026-12-13 14-05". */
function conversationLabel(file: string): string {
  return file.replace(/^conversation-/, "").replace(SPEAKERS_FILE_SUFFIX, "").replace("_", " ");
}

/** Conversate's speaker-labelled transcripts, newest first: tap one to rename or merge its speakers. */
export function openConversationsPage(): void {
  openSettingsPage({
    title: "Conversations",
    sections: () => {
      const files = (listDirectory(downloadsPath()) ?? [])
        .filter((entry) => !entry.isDirectory && entry.name.startsWith("conversation-") && entry.name.endsWith(SPEAKERS_FILE_SUFFIX))
        .map((entry) => entry.name)
        .sort()
        .reverse();
      return [{
        footer: "Conversate's transcripts with who said what. Tap one to rename speakers or merge two that are the same person.",
        rows: files.length
          ? files.map((file): SettingsRow => ({ kind: "nav", label: conversationLabel(file), open: () => openSpeakersPage(file) }))
          : [{ kind: "info", label: "None yet", value: "" }],
      }];
    },
  });
}

function openSpeakersPage(file: string): void {
  const filePath = paths.join(downloadsPath(), file);
  openSettingsPage({
    title: conversationLabel(file),
    sections: () => {
      const text = readTextFile(filePath) ?? "";
      return [{
        footer: "Tap a speaker to rename it, or to merge it into another.",
        rows: speakersIn(text).map(({ name, lines }): SettingsRow => ({
          kind: "nav", label: name, value: `${lines} line${lines === 1 ? "" : "s"}`, open: () => openSpeakerPage(file, filePath, name),
        })),
      }];
    },
  });
}

function openSpeakerPage(file: string, filePath: string, name: string): void {
  const apply = (to: string): void => {
    const text = readTextFile(filePath);
    if (text !== null) writeTextToDownloads(file, renameSpeaker(text, name, to));
  };
  openSettingsPage({
    title: name,
    sections: () => {
      const others = speakersIn(readTextFile(filePath) ?? "").map((speaker) => speaker.name).filter((other) => other !== name);
      return [
        { rows: [{ kind: "button", label: "Rename", run: () => openTextPage({ title: `Rename ${name}`, value: name, save: (text) => { apply(text); setTimeout(() => Frame.topmost()?.goBack(), 0); } }) }] },
        {
          header: "Merge into",
          footer: "The same person split in two: their lines take the name you tap.",
          rows: others.length
            // This speaker is gone once merged: back to the list.
            ? others.map((other): SettingsRow => ({ kind: "button", label: other, run: () => { apply(other); Frame.topmost()?.goBack(); } }))
            : [{ kind: "info", label: "No other speakers", value: "" }],
        },
      ];
    },
  });
}
