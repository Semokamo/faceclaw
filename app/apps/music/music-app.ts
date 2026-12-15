import { getDefaultSmallFont } from "../../graphics/ui-fonts";
import { GrayImage, type UiFont } from "../../graphics/image";
import { wrapText, truncateText } from "../../graphics/textwrap";
import { clamp } from "../../util/numeric-util";
import { directionalFallback, GESTURE_CLICK, type InputEvent, isDirectionalInput } from "../../ui/gestures";
import { MenuLayer, drawSubmenuIndicator, type MenuItem } from "../../ui/menu";
import { Menu, type MenuDrawArgs } from "../../ui/menu-core";
import { centeredTextY, lineStep, tightRowHeight } from "../../ui/metrics";
import { mediaControllerBridge, type MediaControllerState, type MediaQueueItem } from "../../native/media-controller";
import { mediaBrowserBridge, type MediaBrowserApp } from "../../native/media-browser";
import { spotifyService } from "../../native/spotify";
import { MediaBrowseLayer } from "./media-browse";
import { MusicSettingsLayer } from "./music-settings";
import { spotifyMenuItem } from "./spotify-menu";
import { LyricsLayer } from "./lyrics-layer";
import { Layer, type LayerContext } from "../../ui/layers";
import { wantBandTwist } from "../../native/band-twist-demand";
import { createInProcessWindow, YieldAtRootLayer, type InProcessAppOptions, type InProcessWindow } from "../../ui/shell/in-process-window";
import type { Viewport } from "../../ui/viewport";

export const MUSIC_WINDOW_ID = "music";
export const MUSIC_SURFACE_ID = "window:music";

const ART_SIZE = 112;
/**
 * The outline hugging the album art. It is the outermost thing the
 * now-playing page draws toward the window's top and left edges, so it sits
 * at the padding suggested for them and the art just inside it.
 */
const ART_FRAME = 1;
/** Gap between the art and the metadata column. */
const META_GAP = 14;
/** The metadata's first line, the progress bar and the lists, down from the art's top. */
const META_OFFSET_Y = 2;
const PROGRESS_BAR_OFFSET_Y = 116;
const LIST_OFFSET_Y = 128;
/** Clear rows between the time labels' baseline (digits have no descenders) and the bar. */
const PROGRESS_TIME_GAP = 3;
/** Horizontal inset of row text from its selection box. */
const LIST_TEXT_INSET = 6;
/** Width of the bar Menu.drawScrollbar draws, and the room kept for it right of a list's rows. */
const SCROLLBAR_WIDTH = 3;
const SCROLLBAR_GUTTER = 6;
/** How far the setup prompt's text is indented from its hint line. */
const PROMPT_INDENT = 4;
/** Gap between the no-session page's status line, its prompt and its list. */
const SECTION_GAP = 6;
/** A pinch-and-twist step changes the volume by this much; the bar then shows for VOLUME_SHOWN_MS. */
const VOLUME_STEP = 5;
const VOLUME_SHOWN_MS = 1_500;
const VOLUME_BAR_HEIGHT = 7;
const VOLUME_BAR_GAP = 8;
/** How long a fetched queue is reused between paints (the player is asked at most this often). */
const QUEUE_REFRESH_MS = 2_000;
/** The playing song's row in the queue under the controls. */
const QUEUE_ACTIVE_FILL = 55;
const QUEUE_ACTIVE_TEXT = 255;
const QUEUE_TEXT = 150;
const QUEUE_ROW_RADIUS = 4;
/** The song picked with up/down (not the playing one): outlined. */
const QUEUE_PICKED_BORDER = 200;
const QUEUE_EMPTY_TEXT = 90;
const NO_QUEUE_TEXT = "This player doesn't share its playlist";
const CONTROLS_HINT = "▲ ▼ pick · tap play · ◀ ▶ song · pinch+twist volume";

/**
 * Music controller app: metadata + album art + transport controls for the
 * active Android media session (any player that publishes one) or, on iOS,
 * the Apple Music system player; on both, Spotify through its Web API once
 * signed in from the window menu (optional on Android, where it adds
 * library browsing, shuffle / repeat / like and Spotify on other devices),
 * plus the player's queue when it exposes one
 * (scroll to a track, click to jump). With no session, the front page lists
 * the apps whose library can be browsed (click one to open its
 * MediaBrowseLayer).
 */
class MusicAppLayer implements Layer {
  // Watch swipes skip tracks: right = next, left = previous.
  readonly acceptsDirectional = true;
  /** The no-session front page's picker of apps whose library can be browsed. */
  private readonly libraryMenu = new Menu<MediaBrowserApp>({
    wrap: false,
    rowGap: 1,
    highlight: { radius: 4 },
    getHeight: () => tightRowHeight(getDefaultSmallFont()),
    draw: (args) => this.drawLibraryApp(args),
  });
  /**
   * Whether the browsable-app list has been re-queried since the no-session
   * page last appeared (apps installed since the cached query then show up).
   */
  private libraryAppsFresh = false;
  private art: GrayImage | null = null;
  /** The artVersion `art` was fetched for; -1 = not fetched yet. */
  private artVersion = -1;

  /** Until when the volume bar shows, after up or down changed it. */
  private volumeShownUntil = 0;
  private volumeTimer: ReturnType<typeof setTimeout> | null = null;
  /** The player's queue as last fetched, and when. */
  private queue: MediaQueueItem[] = [];
  private queueAt = 0;
  /** The queue row picked with up/down; null follows the playing song. */
  private picked: number | null = null;

  constructor(private readonly requestRender: () => void) {}

  paint(ctx: LayerContext): GrayImage {
    const font = getDefaultSmallFont();
    const viewport = ctx.stack.getBaseSize();
    const { width, height, padding } = viewport;
    const image = new GrayImage(width, height, 0);
    const media = mediaControllerBridge.snapshot();

    if (!media.accessEnabled) {
      // The hint line sits at the window's left and bottom padding; the
      // prompt is indented from it, as far from the right padding as the left.
      const lines = wrapText(font, mediaControllerBridge.accessPrompt, width - padding.left - padding.right - 2 * PROMPT_INDENT);
      for (let index = 0; index < lines.length; index++) {
        image.drawText(font, padding.left + PROMPT_INDENT, padding.top + index * lineStep(font), lines[index]!, 180);
      }
      image.drawText(font, padding.left, height - padding.bottom - font.lineHeight, `${GESTURE_CLICK} ${mediaControllerBridge.accessAction}`, 110);
      return image;
    }

    // Lists' selection boxes start at the window's left padding and stop
    // short of the scrollbar, which hugs the right padding.
    const listX = padding.left;
    const rowsRight = width - padding.right - SCROLLBAR_GUTTER;
    const focused = ctx.stack.isFocused();

    if (!media.available) {
      const apps = mediaBrowserBridge.listBrowsableApps(!this.libraryAppsFresh);
      this.libraryAppsFresh = true;
      this.libraryMenu.setItems(apps);
      // The text lines up with the picker's row text.
      const textX = listX + LIST_TEXT_INSET;
      const textWidth = rowsRight - listX - 2 * LIST_TEXT_INSET;
      image.drawText(font, textX, padding.top, global.isIOS ? media.status || "Nothing is playing." : "No active media session.", 180);
      const prompt = global.isIOS
        ? "Browse your library, or start playback on the phone."
        : apps.length
          ? "Browse a music app's library, or start playback on the phone."
          : "Start playback in another app on the phone.";
      let y = padding.top + lineStep(font) + SECTION_GAP;
      for (const line of wrapText(font, prompt, textWidth)) {
        image.drawText(font, textX, y, line, 150);
        y += lineStep(font);
      }
      // Why the last command failed (e.g. playing from the Spotify library with no device open).
      for (const line of media.notice ? wrapText(font, media.notice, textWidth) : []) {
        image.drawText(font, textX, y, line, 200);
        y += lineStep(font);
      }
      if (apps.length) {
        paintListToBottomEdge(image, this.libraryMenu, { x: listX, top: y + SECTION_GAP, width: rowsRight - listX }, viewport, focused, true);
      }
      return image;
    }
    this.libraryAppsFresh = false;

    const artX = padding.left + ART_FRAME;
    const artY = padding.top + ART_FRAME;
    this.drawArt(image, media, artX, artY);

    // The metadata column and the progress bar end at the window's right padding.
    const metaX = artX + ART_SIZE + META_GAP;
    const metaWidth = width - padding.right - metaX;
    const metaStep = lineStep(font) + 1;
    const metaTop = artY + META_OFFSET_Y;
    const progressBarY = artY + PROGRESS_BAR_OFFSET_Y;
    // Line budget above the progress-bar time line: the layout is five slots
    // (title, second title line, artist, album, player app); when the font is
    // too large for all five, the title gets one truncated line instead of
    // wrapping to two, and the rest shift up a slot.
    const maxLines = Math.floor((progressTimeY(font, progressBarY) - metaTop - 4 - font.lineHeight) / metaStep) + 1;
    const titleSlots = maxLines >= 5 ? 2 : 1;
    const title = media.title || "Unknown title";
    const titleLines =
      titleSlots === 2 ? wrapText(font, title, metaWidth).slice(0, 2) : [truncateText(font, title, metaWidth)];
    for (let index = 0; index < titleLines.length; index++) {
      image.drawText(font, metaX, metaTop + index * metaStep, titleLines[index]!, 230);
    }
    image.drawText(font, metaX, metaTop + 4 + titleSlots * metaStep, media.artist || "Unknown artist", 180);
    if (media.album) {
      image.drawText(font, metaX, metaTop + 4 + (titleSlots + 1) * metaStep, truncateText(font, media.album, metaWidth), 150);
    }
    // The player line, or for a few seconds why a command failed.
    image.drawText(
      font,
      metaX,
      metaTop + 4 + (titleSlots + 2) * metaStep,
      truncateText(font, media.notice || media.appName || media.packageName, metaWidth),
      media.notice ? 200 : 110,
    );
    this.drawProgress(image, media, metaX, progressBarY, metaWidth);

    // No side menu: the gestures do it all, and a hold opens the options (menuItems).
    const listTop = artY + LIST_OFFSET_Y;
    const rowWidth = rowsRight - listX - 2 * LIST_TEXT_INSET;
    const volume = Date.now() < this.volumeShownUntil ? mediaControllerBridge.getMediaVolumePercent() : -1;
    if (volume >= 0) {
      const label = `Volume ${volume}`;
      image.drawText(font, listX + LIST_TEXT_INSET, listTop + 1, label, 220);
      const barX = listX + LIST_TEXT_INSET + font.measureText(label) + VOLUME_BAR_GAP;
      const barWidth = rowsRight - LIST_TEXT_INSET - barX;
      const barY = centeredTextY(font, listTop + 1, font.lineHeight) + Math.round((font.lineHeight - VOLUME_BAR_HEIGHT) / 2);
      if (barWidth > 0) {
        image.drawRect(barX, barY, barWidth, VOLUME_BAR_HEIGHT, 65);
        image.fillRect(barX + 1, barY + 1, Math.round((barWidth - 2) * volume / 100), VOLUME_BAR_HEIGHT - 2, 175);
      }
    } else {
      image.drawText(font, listX + LIST_TEXT_INSET, listTop + 1, truncateText(font, CONTROLS_HINT, rowWidth), 110);
    }
    this.drawQueue(image, listX, listTop + lineStep(font) + SECTION_GAP, rowsRight - listX, height - padding.bottom);
    return image;
  }

  /**
   * The playlist playing, under the controls: as many rows as fit, the playing song
   * highlighted and kept in view (the hold menu's "Go to song" jumps to one).
   */
  private drawQueue(image: GrayImage, x: number, top: number, width: number, bottom: number): void {
    const now = Date.now();
    if (now - this.queueAt > QUEUE_REFRESH_MS) {
      this.queue = mediaControllerBridge.getQueue();
      this.queueAt = now;
    }
    const font = getDefaultSmallFont();
    const rowHeight = tightRowHeight(font);
    const rows = Math.floor((bottom - top) / rowHeight);
    if (rows <= 0) return;
    if (!this.queue.length) {
      // The player keeps its queue to itself (iOS shares none for music started outside Faceclaw).
      image.drawText(font, x + LIST_TEXT_INSET, centeredTextY(font, top, rowHeight - 1), truncateText(font, NO_QUEUE_TEXT, width - 2 * LIST_TEXT_INSET), QUEUE_EMPTY_TEXT);
      return;
    }
    const active = Math.max(0, this.queue.findIndex((item) => item.active));
    const picked = this.picked === null ? active : clamp(this.picked, 0, this.queue.length - 1);
    // The picked song second from the top, so the one before it shows too.
    const first = clamp(picked - 1, 0, Math.max(0, this.queue.length - rows));
    for (let row = 0; row < rows && first + row < this.queue.length; row++) {
      const index = first + row;
      const item = this.queue[index]!;
      const y = top + row * rowHeight;
      const playing = index === active && item.active;
      if (playing) image.fillRoundedRect(x, y, width, rowHeight - 1, QUEUE_ACTIVE_FILL, QUEUE_ROW_RADIUS);
      if (index === picked && this.picked !== null && index !== active) image.drawRoundedRect(x, y, width, rowHeight - 1, QUEUE_PICKED_BORDER, QUEUE_ROW_RADIUS);
      const label = `${index + 1}. ${item.title || "Unknown title"}`;
      image.drawText(font, x + LIST_TEXT_INSET, centeredTextY(font, y, rowHeight - 1), truncateText(font, label, width - 2 * LIST_TEXT_INSET), playing ? QUEUE_ACTIVE_TEXT : QUEUE_TEXT);
    }
  }

  private drawLibraryApp({ image, item: app, x, y, width, height, selected }: MenuDrawArgs<MediaBrowserApp>): void {
    const font = getDefaultSmallFont();
    const value = selected ? 255 : 200;
    image.drawText(font, x + LIST_TEXT_INSET, centeredTextY(font, y, height), truncateText(font, app.appName, width - 2 * LIST_TEXT_INSET - 16), value);
    drawSubmenuIndicator(image, font, x, y, width, height, value);
  }

  async handleInput(event: InputEvent, ctx: LayerContext): Promise<void> {
    const media = mediaControllerBridge.snapshot();
    if ((!media.accessEnabled || !media.available) && isDirectionalInput(event)) {
      // Nothing to skip between yet: the setup prompts take select / back.
      return this.handleInput(directionalFallback(event), ctx);
    }
    if (!media.accessEnabled) {
      if (event.type === "click") {
        void mediaControllerBridge.requestAccess();
      } else if (event.type === "double-click") {
        ctx.stack.pop();
      }
      return;
    }
    if (!media.available) {
      this.libraryMenu.setItems(mediaBrowserBridge.listBrowsableApps());
      if (event.type === "scroll-up" || event.type === "scroll-down") {
        await this.libraryMenu.handleInput(event);
      } else if (event.type === "click") {
        const app = this.libraryMenu.selectedItem;
        if (app) this.pushLibraryBrowser(ctx, app);
      }
      return;
    }
    switch (event.type) {
      case "swipe-right":
        if (media.canSkipNext) await mediaControllerBridge.skipNext();
        return;
      case "swipe-left":
        if (media.canSkipPrevious) await mediaControllerBridge.skipPrevious();
        return;
      // Up and down pick a song in the playlist (pinch-and-twist is the volume: twistVolume).
      case "swipe-up":
      case "scroll-up":
        this.pick(-1);
        return;
      case "swipe-down":
      case "scroll-down":
        this.pick(1);
        return;
      case "click": {
        // The picked song plays; the playing one (or none picked) pauses and resumes.
        const target = this.picked === null ? null : this.queue[this.picked];
        this.picked = null;
        if (target && !target.active) await mediaControllerBridge.skipToQueueItem(target.id);
        else if (media.canPlayPause) await mediaControllerBridge.playPause();
        this.requestRender();
        return;
      }
      default:
        return;
    }
  }

  /** Move the pick through the playlist, from the playing song when nothing is picked. */
  private pick(step: number): void {
    if (!this.queue.length) return;
    const from = this.picked ?? Math.max(0, this.queue.findIndex((item) => item.active));
    this.picked = clamp(from + step, 0, this.queue.length - 1);
    this.requestRender();
  }

  /** A pinch-and-twist step: the volume, up or down. */
  twistVolume(direction: 1 | -1): void {
    this.changeVolume(direction * VOLUME_STEP);
    this.requestRender();
  }

  private changeVolume(delta: number): void {
    const volume = mediaControllerBridge.getMediaVolumePercent();
    if (volume < 0) return;
    mediaControllerBridge.setMediaVolumePercent(clamp(volume + delta, 0, 100));
    this.volumeShownUntil = Date.now() + VOLUME_SHOWN_MS;
    if (this.volumeTimer !== null) clearTimeout(this.volumeTimer);
    this.volumeTimer = setTimeout(() => {
      this.volumeTimer = null;
      this.requestRender();
    }, VOLUME_SHOWN_MS);
  }

  /**
   * The options a hold opens: go to a song in the playlist, shuffle or in order (and the
   * player's other actions), the library's playlists, and the lyrics view.
   */
  menuItems(): MenuItem[] {
    const media = mediaControllerBridge.snapshot();
    const items: MenuItem[] = [];
    const queue = media.available ? mediaControllerBridge.getQueue() : [];
    if (queue.length) {
      items.push({ label: "Go to song", onSelect: (ctx) => { ctx.stack.pop(); this.openQueue(ctx, queue); } });
    }
    if (media.available && mediaControllerBridge.sendCustomAction) {
      for (const custom of media.customActions ?? []) {
        items.push({ label: custom.name, onSelect: (ctx) => { ctx.stack.pop(); void mediaControllerBridge.sendCustomAction?.(custom.action); } });
      }
    }
    if (mediaBrowserBridge.listBrowsableApps().length > 0) {
      items.push({ label: "Playlists", onSelect: (ctx) => { ctx.stack.pop(); this.openBrowse(ctx); } });
    }
    return items;
  }

  /** The playlist as a menu, the playing song selected; a tap plays the one chosen. */
  private openQueue(ctx: LayerContext, queue: MediaQueueItem[]): void {
    const layer = new MenuLayer(
      "Go to song",
      queue.map((item) => ({
        label: `${item.active ? "> " : ""}${item.title || "(untitled)"}`,
        onSelect: (menuCtx: LayerContext) => {
          menuCtx.stack.pop();
          void mediaControllerBridge.skipToQueueItem(item.id);
        },
      })),
    );
    const active = queue.findIndex((item) => item.active);
    if (active >= 0) layer.selectItem(active);
    ctx.stack.push(layer);
  }

  /**
   * Open the media-library browser (the Android Auto MediaBrowserService
   * path) from the now-playing page: with one browsable player installed go
   * straight to its library, otherwise offer a picker first. (With no session
   * the picker is the front page itself.)
   */
  private openBrowse(ctx: LayerContext): void {
    const apps = mediaBrowserBridge.listBrowsableApps(true);
    if (!apps.length) return;
    if (apps.length === 1) {
      this.pushLibraryBrowser(ctx, apps[0]!);
      return;
    }
    ctx.stack.push(
      new MenuLayer(
        "Browse library",
        apps.map((app) => ({
          label: app.appName,
          onSelect: (menuCtx: LayerContext) => {
            menuCtx.stack.pop();
            this.pushLibraryBrowser(menuCtx, app);
          },
        })),
      ),
    );
  }

  private pushLibraryBrowser(ctx: LayerContext, app: MediaBrowserApp): void {
    ctx.stack.push(
      new MediaBrowseLayer({
        app,
        onPlayed: (browseCtx) => browseCtx.stack.pop(),
        onLeave: (browseCtx) => browseCtx.stack.pop(),
      }),
    );
  }

  /** The elapsed/duration labels and, under them, the bar at (x, barY), `width` wide. */
  private drawProgress(image: GrayImage, media: MediaControllerState, x: number, barY: number, width: number): void {
    if (media.durationMs <= 0 || media.positionMs < 0) return;
    const font = getDefaultSmallFont();
    const elapsed = formatMediaTime(media.positionMs);
    const duration = formatMediaTime(media.durationMs);
    const timeY = progressTimeY(font, barY);
    image.drawText(font, x, timeY, elapsed, 140);
    image.drawText(font, x + width - font.measureText(duration), timeY, duration, 140);

    image.drawRect(x, barY, width, 5, 55);
    const progress = clamp(media.positionMs / media.durationMs, 0, 1);
    image.fillRect(x + 1, barY + 1, Math.round((width - 2) * progress), 3, 170);
  }

  /** The album art, or a placeholder, in the ART_SIZE box at (artX, artY), with its outline around it. */
  private drawArt(image: GrayImage, media: MediaControllerState, artX: number, artY: number): void {
    // Keyed on artVersion, not the strings: players (e.g. Spotify) publish
    // metadata before the art bitmap is downloaded, or with the previous
    // track's bitmap after a quick double skip, then re-emit the same
    // strings with the right bitmap attached.
    if (media.artVersion !== this.artVersion) {
      this.artVersion = media.artVersion;
      this.art = mediaControllerBridge.getAlbumArt(ART_SIZE);
    }
    if (this.art) {
      // Center within the art box.
      const dx = artX + Math.max(0, ((ART_SIZE - this.art.width) / 2) | 0);
      const dy = artY + Math.max(0, ((ART_SIZE - this.art.height) / 2) | 0);
      image.bitBlt(this.art, dx, dy);
      image.drawRect(dx - ART_FRAME, dy - ART_FRAME, this.art.width + 2 * ART_FRAME, this.art.height + 2 * ART_FRAME, 60);
    } else {
      // The placeholder's outline is where a full-size cover's would be.
      image.drawRect(artX - ART_FRAME, artY - ART_FRAME, ART_SIZE + 2 * ART_FRAME, ART_SIZE + 2 * ART_FRAME, 60);
      const font = getDefaultSmallFont();
      image.drawText(
        font,
        artX + Math.round((ART_SIZE - font.measureText("no art")) / 2),
        artY + Math.round((ART_SIZE - font.lineHeight) / 2),
        "no art",
        90,
      );
    }
  }
}

export function createMusicAppWindow(options: InProcessAppOptions): InProcessWindow {
  let unsubscribe: (() => void) | null = null;
  let progressTimer: ReturnType<typeof setInterval> | null = null;
  // Called only on input, after `app` below exists.
  const musicLayer = new MusicAppLayer(() => app.requestRender());
  const stopProgressTimer = () => {
    if (progressTimer !== null) {
      clearInterval(progressTimer);
      progressTimer = null;
    }
  };
  let releaseTwist: (() => void) | null = null;
  /** While lyrics are shown the window has no frame and the screen stays on (a middle hold still turns it off). */
  let lyricsShown = false;
  const app = createInProcessWindow({
    appId: "music",
    windowId: MUSIC_WINDOW_ID,
    title: "Music",
    iconLetter: "M",
    icon: "music",
    closeable: true,
    // Music settings choose among Android media apps (iOS has Apple Music
    // alone); Spotify's sign-in is optional on Android, where its media
    // session works without it.
    menuItems: () => {
      const spotify = spotifyService();
      return [
        ...musicLayer.menuItems(),
        {
          // Only the words, following the song (lyrics-layer.ts); back leaves it.
          label: "Lyrics only",
          onSelect: (ctx: LayerContext) => {
            ctx.stack.pop();
            lyricsShown = true;
            app.setImmersive(true);
            ctx.stack.push(new LyricsLayer(() => app.requestRender(), () => {
              lyricsShown = false;
              app.setImmersive(false);
            }));
          },
        },
        ...(global.isIOS ? [] : [{
          label: "Music settings",
          onSelect: (ctx: LayerContext) => {
            ctx.stack.pop();
            ctx.stack.push(new MusicSettingsLayer());
          },
        }]),
        ...(spotify ? [spotifyMenuItem(spotify)] : []),
      ];
    },
    actions: options.actions,
    baseLayer: new YieldAtRootLayer(musicLayer),
    holdOpensMenu: true,
    keepsScreenOn: () => lyricsShown,
    // In front, the band's pinch-and-twist turns the volume (up/down pick songs).
    onForegroundChanged: (foreground) => {
      releaseTwist?.();
      releaseTwist = foreground ? wantBandTwist("music", (direction) => musicLayer.twistVolume(direction)) : null;
    },
    submitFrame: options.submitFrame,
    setSurfaceVisible: options.setSurfaceVisible,
    removeSurface: options.removeSurface,
    onClosed: () => {
      releaseTwist?.();
      releaseTwist = null;
      lyricsShown = false;
      stopProgressTimer();
      unsubscribe?.();
      unsubscribe = null;
      options.onClosed();
    },
  });
  unsubscribe = mediaControllerBridge.onStateChange((state) => {
    if (state.playbackState === "playing" && state.durationMs > 0 && state.positionMs >= 0) {
      progressTimer ??= setInterval(() => app.requestRender(), 1_000);
    } else {
      stopProgressTimer();
    }
    app.requestRender();
  });
  return app;
}

/**
 * Paint a list that scrolls under fixed content: from `top` down to the
 * window's bottom edge, where a row cut off for scrolling meets the edge,
 * with that edge's padding inside the list after its last row. Selection
 * boxes start one pixel above `top`. The scrollbar, when asked for, stays
 * inside the window's right and bottom padding.
 */
function paintListToBottomEdge<T>(
  image: GrayImage,
  menu: Menu<T>,
  rows: { x: number; top: number; width: number },
  viewport: Viewport,
  focused: boolean,
  scrollbar = false,
): void {
  const { width, height, padding } = viewport;
  const boxTop = rows.top - 1;
  if (boxTop >= height || rows.width <= 0) return;
  menu.paint(image, { x: rows.x, y: boxTop, width: rows.width, height: height - boxTop, padBottom: padding.bottom }, focused);
  const trackHeight = height - padding.bottom - rows.top;
  if (scrollbar && trackHeight > 0) {
    menu.drawScrollbar(image, width - padding.right - SCROLLBAR_WIDTH, rows.top, trackHeight);
  }
}

/**
 * Line top of the elapsed/duration labels: their baseline sits a fixed gap
 * above the progress bar (at barY), so the labels hug the bar whatever the
 * font's height (a taller face grows upward into the metadata's line budget).
 */
function progressTimeY(font: UiFont, barY: number): number {
  return barY - PROGRESS_TIME_GAP - font.ascent;
}

function formatMediaTime(milliseconds: number): string {
  const totalSeconds = Math.max(0, Math.floor(milliseconds / 1_000));
  const seconds = totalSeconds % 60;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const minutes = totalMinutes % 60;
  const hours = Math.floor(totalMinutes / 60);
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`
    : `${minutes}:${String(seconds).padStart(2, "0")}`;
}
