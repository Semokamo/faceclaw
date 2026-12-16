import { File, Folder, knownFolders, path as paths } from "@nativescript/core";
import { GrayImage } from "../../graphics/image";
import { truncateText } from "../../graphics/textwrap";
import { getDefaultLargeFont, getDefaultMediumFont, getDefaultSmallFont } from "../../graphics/ui-fonts";
import { createAppendFile, type AppendFile } from "../../native/append-file";
import { lastPlaybackError, playAudioFile, type AudioPlayback } from "../../native/audio-file-player";
import { voiceControlBridge } from "../../native/voice-control";
import { type InputEvent } from "../../ui/gestures";
import { type Layer, type LayerContext } from "../../ui/layers";
import { MenuLayer, type MenuItem } from "../../ui/menu";
import { Menu } from "../../ui/menu-core";
import { lineStep } from "../../ui/metrics";
import { createInProcessWindow, YieldAtRootLayer, type InProcessAppOptions, type InProcessWindow } from "../../ui/shell/in-process-window";
import { WINDOW_MENU_LAYOUT } from "../../ui/window-menu";
import { pcmLevel, WAV_BYTES_PER_SECOND, wavHeader, wavSeconds } from "./wav";

declare const com: any;

export const RECORDER_WINDOW_ID = "recorder";
export const RECORDER_SURFACE_ID = `window:${RECORDER_WINDOW_ID}`;

/** Under the app's Documents, so the Files app shows them (On My iPhone > Faceclaw > Recordings). */
const RECORDINGS_FOLDER = "Recordings";
const WAV_EXTENSION = ".wav";
/** The Recorder's claim on the glasses' raw microphone tap (voice-control.ts). */
const RAW_CAPTURE_OWNER = "recorder";
/** How often the clock and meter repaint while recording. */
const TICK_MS = 500;
/** How much the meter falls per chunk, so it decays instead of flickering. */
const METER_DECAY = 0.85;
const METER_HEIGHT = 10;
const METER_RADIUS = 3;
const ROW_PAD = 4;
const ROW_GAP = 4;
const TITLE_VALUE = 235;
const TEXT_VALUE = 200;
const HINT_VALUE = 120;
const REC_VALUE = 255;
const METER_TRACK_VALUE = 60;
const SECONDS_PER_MINUTE = 60;
const MINUTES_PER_HOUR = 60;

type Recording = { name: string; path: string; seconds: number; modified: Date };
/** The list's rows: start a recording, or one of them. */
type Row = { kind: "new" } | { kind: "recording"; recording: Recording };

type Session = {
  file: AppendFile;
  path: string;
  dataBytes: number;
  startedAt: number;
  /** Any audio yet: until then the glasses' microphone is still starting (or not connected). */
  heard: boolean;
};

const pad2 = (value: number) => String(value).padStart(2, "0");

/** 1:05, or 1:02:05 past an hour. */
export function formatDuration(totalSeconds: number): string {
  const seconds = Math.floor(totalSeconds);
  const hours = Math.floor(seconds / (SECONDS_PER_MINUTE * MINUTES_PER_HOUR));
  const minutes = Math.floor(seconds / SECONDS_PER_MINUTE) % MINUTES_PER_HOUR;
  const rest = seconds % SECONDS_PER_MINUTE;
  return hours ? `${hours}:${pad2(minutes)}:${pad2(rest)}` : `${minutes}:${pad2(rest)}`;
}

/** A new recording's file name: Recording 2026-12-16 21.43.05.wav (sorts by time). */
function recordingFileName(date: Date): string {
  const day = `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
  const time = `${pad2(date.getHours())}.${pad2(date.getMinutes())}.${pad2(date.getSeconds())}`;
  return `Recording ${day} ${time}${WAV_EXTENSION}`;
}

function recordingsFolder(): Folder {
  return knownFolders.documents().getFolder(RECORDINGS_FOLDER);
}

function listRecordings(): Recording[] {
  try {
    return recordingsFolder().getEntitiesSync()
      .filter((entity) => entity.name.toLowerCase().endsWith(WAV_EXTENSION))
      .map((entity) => {
        const file = File.fromPath(entity.path);
        return { name: entity.name.slice(0, -WAV_EXTENSION.length), path: entity.path, seconds: wavSeconds(file.size), modified: file.lastModified };
      })
      .sort((a, b) => b.modified.getTime() - a.modified.getTime());
  } catch {
    return [];
  }
}

/** Android's glasses session for the raw tap; iOS binds its own (voice-control.ios.ts setRawSession). */
function activeCommunicator(): unknown {
  if (!global.isAndroid) return null;
  try {
    return com.faceclaw.app.FaceclawBleCommunicator.getActive();
  } catch {
    return null;
  }
}

/**
 * The Recorder: records the glasses' microphone to WAV files the phone can play and share
 * (Files > Faceclaw > Recordings). A tap starts and stops; recording goes on with the screen
 * off or another app in front, and stops when the app is closed. Tap a recording to play or
 * delete it.
 */
class RecorderLayer implements Layer {
  private session: Session | null = null;
  private level = 0;
  private message = "";
  private playback: AudioPlayback | null = null;
  private playingPath = "";
  private tick: ReturnType<typeof setInterval> | null = null;
  private unsubscribe: (() => void)[] = [];
  private readonly list = new Menu<Row>({
    wrap: false,
    rowGap: ROW_GAP,
    highlight: { radius: 6 },
    getHeight: (row) => row.kind === "new"
      ? lineStep(getDefaultMediumFont()) + 2 * ROW_PAD + ROW_GAP
      : lineStep(getDefaultMediumFont()) + lineStep(getDefaultSmallFont()) + 2 * ROW_PAD + ROW_GAP,
    draw: ({ image, item, x, y, width }) => this.drawRow(image, item, x, y, width),
  });

  constructor(private readonly render: () => void) {
    this.refresh();
  }

  get recording(): boolean {
    return this.session !== null;
  }

  paint(ctx: LayerContext): GrayImage {
    const { width, height, padding } = ctx.stack.getBaseSize();
    const image = new GrayImage(width, height, 0);
    const box = { x: padding.left, y: padding.top, width: width - padding.left - padding.right, height: height - padding.top - padding.bottom };
    if (this.session) this.paintRecording(image, box);
    else {
      const small = getDefaultSmallFont();
      const listHeight = this.message ? box.height - lineStep(small) : box.height;
      this.list.paint(image, { ...box, height: listHeight }, ctx.stack.isFocused());
      if (this.message) image.drawText(small, box.x, box.y + listHeight, truncateText(small, this.message, box.width), HINT_VALUE);
    }
    return image;
  }

  private paintRecording(image: GrayImage, box: { x: number; y: number; width: number; height: number }): void {
    const large = getDefaultLargeFont();
    const small = getDefaultSmallFont();
    const session = this.session!;
    const seconds = session.dataBytes / WAV_BYTES_PER_SECOND;
    let y = box.y + Math.round(box.height / 4);
    const title = session.heard ? "● Recording" : "Starting the glasses' microphone…";
    image.drawText(small, box.x + Math.round((box.width - small.measureText(title)) / 2), y, title, session.heard ? REC_VALUE : HINT_VALUE);
    y += lineStep(small) * 2;
    const clock = formatDuration(seconds);
    image.drawText(large, box.x + Math.round((box.width - large.measureText(clock)) / 2), y, clock, TITLE_VALUE);
    y += lineStep(large) * 2;
    const meterWidth = Math.round(box.width * 2 / 3);
    const meterX = box.x + Math.round((box.width - meterWidth) / 2);
    image.fillRoundedRect(meterX, y, meterWidth, METER_HEIGHT, METER_TRACK_VALUE, METER_RADIUS);
    const filled = Math.round(meterWidth * this.level);
    if (filled > 0) image.fillRoundedRect(meterX, y, filled, METER_HEIGHT, REC_VALUE, METER_RADIUS);
    y += METER_HEIGHT + lineStep(small);
    const hint = "Tap: stop and save";
    image.drawText(small, box.x + Math.round((box.width - small.measureText(hint)) / 2), y, hint, HINT_VALUE);
  }

  private drawRow(image: GrayImage, row: Row, x: number, y: number, width: number): void {
    const medium = getDefaultMediumFont();
    const small = getDefaultSmallFont();
    const left = x + ROW_PAD;
    const inner = width - 2 * ROW_PAD;
    if (row.kind === "new") {
      image.drawText(medium, left, y + ROW_PAD, "● New recording", TITLE_VALUE);
      return;
    }
    const { recording } = row;
    const playing = this.playback?.playing && this.playingPath === recording.path;
    image.drawText(medium, left, y + ROW_PAD, truncateText(medium, `${playing ? "▶ " : ""}${recording.name}`, inner), TEXT_VALUE);
    const detail = playing && this.playback
      ? `${formatDuration(this.playback.position)} / ${formatDuration(recording.seconds)}`
      : formatDuration(recording.seconds);
    image.drawText(small, left, y + ROW_PAD + lineStep(medium), detail, HINT_VALUE);
  }

  async handleInput(event: InputEvent, ctx: LayerContext): Promise<void> {
    if (this.session) {
      if (event.type === "click") this.stop();
      this.render();
      return;
    }
    const mapped: InputEvent = event.type === "swipe-up" ? { ...event, type: "scroll-up" }
      : event.type === "swipe-down" ? { ...event, type: "scroll-down" } : event;
    if (mapped.type === "click") {
      const row = this.list.selectedItem;
      if (row?.kind === "new") this.start();
      else if (row?.kind === "recording") this.openRecording(row.recording, ctx);
      this.render();
      return;
    }
    if (await this.list.handleInput(mapped)) this.render();
  }

  private openRecording(recording: Recording, ctx: LayerContext): void {
    const playing = this.playback?.playing && this.playingPath === recording.path;
    ctx.stack.push(new MenuLayer(recording.name, [
      { label: playing ? "Stop playing" : "Play on the phone", onSelect: (menu) => { menu.stack.pop(); if (playing) this.stopPlayback(); else this.play(recording); this.render(); } },
      {
        label: "Delete",
        onSelect: (menu) => {
          menu.stack.pop();
          menu.stack.push(new MenuLayer(`Delete ${recording.name}?`, [
            { label: "Delete", onSelect: (confirm) => { confirm.stack.pop(); this.remove(recording); this.render(); } },
            { label: "Cancel", onSelect: (confirm) => confirm.stack.pop() },
          ], WINDOW_MENU_LAYOUT));
        },
      },
    ], WINDOW_MENU_LAYOUT));
  }

  menuItems(): MenuItem[] {
    return [this.session
      ? { label: "Stop and save", onSelect: (ctx: LayerContext) => { ctx.stack.pop(); this.stop(); this.render(); } }
      : { label: "New recording", onSelect: (ctx: LayerContext) => { ctx.stack.pop(); this.start(); this.render(); } }];
  }

  start(): void {
    if (this.session) return;
    this.stopPlayback();
    const name = recordingFileName(new Date());
    const path = paths.join(recordingsFolder().path, name);
    const file = createAppendFile(path);
    if (!file) { this.message = "Couldn't create the recording file."; return; }
    file.append(wavHeader(0));
    this.session = { file, path, dataBytes: 0, startedAt: Date.now(), heard: false };
    this.message = "";
    this.level = 0;
    const take = (pcm: Uint8Array) => this.write(pcm);
    // The raw tap while nothing else listens; a running speech capture's audio while one does.
    this.unsubscribe = [voiceControlBridge.onRawPcm(take), voiceControlBridge.onCapturePcm(take)];
    voiceControlBridge.startRawCapture({ communicator: activeCommunicator(), owner: RAW_CAPTURE_OWNER });
    this.tick = setInterval(() => this.render(), TICK_MS);
  }

  private write(pcm: Uint8Array): void {
    const session = this.session;
    if (!session || !pcm.byteLength) return;
    try {
      session.file.append(pcm);
      session.dataBytes += pcm.byteLength;
      session.heard = true;
      this.level = Math.max(pcmLevel(pcm), this.level * METER_DECAY);
    } catch (error) {
      this.message = `Recording stopped: ${String((error as Error)?.message ?? error)}`;
      this.stop();
      this.render();
    }
  }

  /** Stop recording and finish the file (an empty one is removed). */
  stop(): void {
    const session = this.session;
    if (!session) return;
    this.session = null;
    for (const off of this.unsubscribe) off();
    this.unsubscribe = [];
    voiceControlBridge.stopRawCapture(RAW_CAPTURE_OWNER);
    if (this.tick !== null) clearInterval(this.tick);
    this.tick = null;
    try {
      session.file.writeAt(0, wavHeader(session.dataBytes));
      session.file.close();
    } catch (error) {
      console.warn(`Recorder: finishing ${session.path} failed: ${error}`);
    }
    if (!session.dataBytes) {
      try { File.fromPath(session.path).removeSync(); } catch { /* already gone */ }
      this.message = "Nothing was recorded: are the glasses connected?";
    } else {
      this.message = `Saved: ${formatDuration(session.dataBytes / WAV_BYTES_PER_SECOND)}`;
    }
    this.refresh(0);
  }

  private play(recording: Recording): void {
    this.stopPlayback();
    if (recording.seconds <= 0) { this.message = "That recording is empty."; return; }
    this.playback = playAudioFile(recording.path, () => {
      this.playback = null;
      this.playingPath = "";
      if (this.tick !== null && !this.session) { clearInterval(this.tick); this.tick = null; }
      this.render();
    });
    if (!this.playback) { this.message = `Can't play it: ${lastPlaybackError()}`; return; }
    this.playingPath = recording.path;
    this.message = "";
    // The position under the row moves while it plays.
    if (this.tick === null) this.tick = setInterval(() => this.render(), TICK_MS);
  }

  private stopPlayback(): void {
    this.playback?.stop();
    this.playback = null;
    this.playingPath = "";
    if (this.tick !== null && !this.session) { clearInterval(this.tick); this.tick = null; }
  }

  private remove(recording: Recording): void {
    if (this.playingPath === recording.path) this.stopPlayback();
    try {
      File.fromPath(recording.path).removeSync();
      this.message = "Deleted.";
    } catch (error) {
      this.message = `Couldn't delete it: ${String((error as Error)?.message ?? error)}`;
    }
    this.refresh(Math.max(0, (this.list.selectedIndex ?? 1) - 1));
  }

  private refresh(selected = this.list.selectedIndex ?? 0): void {
    const rows: Row[] = [{ kind: "new" }, ...listRecordings().map((recording): Row => ({ kind: "recording", recording }))];
    this.list.setItems(rows, Math.min(selected, rows.length - 1));
  }

  /** The window closed: a recording in progress is saved, playback stops. */
  close(): void {
    this.stop();
    this.stopPlayback();
  }
}

export function createRecorderAppWindow(options: InProcessAppOptions): InProcessWindow {
  let render = () => {};
  const recorder = new RecorderLayer(() => render());
  const created = createInProcessWindow({
    appId: "recorder",
    windowId: RECORDER_WINDOW_ID,
    title: "Recorder",
    iconLetter: "Re",
    icon: "circle-dot",
    closeable: true,
    menuItems: () => recorder.menuItems(),
    actions: options.actions,
    baseLayer: new YieldAtRootLayer(recorder),
    submitFrame: options.submitFrame,
    setSurfaceVisible: options.setSurfaceVisible,
    removeSurface: options.removeSurface,
    onClosed: () => { recorder.close(); options.onClosed(); },
  });
  render = created.requestRender;
  return created;
}
