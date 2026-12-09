import { GrayImage } from "../../graphics/image";
import { renderIcon } from "../../graphics/icons";
import { type InputEvent } from "../../ui/gestures";
import { type Layer, type LayerContext } from "../../ui/layers";
import { createInProcessWindow, type InProcessAppOptions, type InProcessWindow } from "../../ui/shell/in-process-window";
import { shell } from "../../ui/shell/shell";
import { HOME_WINDOW_ID, LAUNCHER_WINDOW_ID } from "../../ui/shell/window-ids";
import { glanceFont } from "../glanceboard/glance-font";
import { type GlanceWidget } from "../glanceboard/widget";
import { CalendarWidget } from "../glanceboard/widgets/calendar-widget";
import { HealthWidget } from "../glanceboard/widgets/health-widget";
import { StocksWidget } from "../glanceboard/widgets/stocks-widget";
import { SystemCardWidget } from "../glanceboard/widgets/system-card";
import { drawPixelClock, pixelClockPixelSize, pixelClockSize } from "./pixel-clock";
import { WeatherCard } from "./weather-card";
import { formatClockDate, formatClockTime } from "../../ui/clock-format";

export { HOME_WINDOW_ID };
export const HOME_SURFACE_ID = "window:home";

/** One card on the right half: its title, the app a tap opens, and its content. */
type HomeCard = { title: string; appId: string; create: () => GlanceWidget };

/** The Apps card: a tap opens the app grid. */
class AppsCard implements GlanceWidget {
  start(): void {}
  stop(): void {}
  paint(image: GrayImage): void {
    const icon = renderIcon("layout-grid", APPS_ICON_SIZE);
    image.drawImage(icon, Math.round((image.width - icon.width) / 2), Math.round(image.height / 2 - icon.height));
    const font = glanceFont.medium();
    const label = "All apps";
    image.drawText(font, Math.round((image.width - font.measureText(label)) / 2), Math.round(image.height / 2 + APPS_LABEL_GAP), label, TITLE_VALUE);
  }
}

const APPS_ICON_SIZE = 64;
const APPS_LABEL_GAP = 8;

/** The cards, top to bottom. Keep Apps last. */
export const HOME_CARDS: readonly HomeCard[] = [
  { title: "Calendar", appId: "calendar", create: () => new CalendarWidget() },
  { title: "Health", appId: "health", create: () => new HealthWidget() },
  { title: "Stocks", appId: "stocks", create: () => new StocksWidget() },
  { title: "Weather", appId: "weather", create: () => new WeatherCard() },
  { title: "Apps", appId: "launcher", create: () => new AppsCard() },
];

const TITLE_VALUE = 200;
const DATE_VALUE = 170;
/** Space around the pixel clock and the date. */
const CLOCK_MARGIN = 8;
/** The pixel clock takes at most this share of the left half's height. */
const CLOCK_MAX_HEIGHT_SHARE = 0.45;
const DIVIDER_VALUE = 40;
const DOT_VALUE = 90;
const DOT_SELECTED_VALUE = 230;
const DOT_SIZE = 4;
const DOT_GAP = 6;
/** Space between the card title and the card, and around the card area. */
const CARD_GAP = 4;

/**
 * The home screen: time, date and batteries on the left half (the
 * Glanceboard's system card), one card on the right half. Swipe up/down for
 * the next card, tap to open its app (Apps opens the app grid), back turns
 * the screen off.
 */
export class HomeLayer implements Layer {
  readonly acceptsDirectional = true;
  private index = 0;
  /** Batteries, weather, timers and notification icons, under the pixel clock. */
  private readonly left = new SystemCardWidget({ hideClock: true });
  private card: GlanceWidget | null = null;
  private active = false;

  constructor(
    private readonly requestRender: () => void,
    private readonly launchApp: (appId: string) => void,
  ) {}

  /** Start or stop the live parts (clock, card data) as the screen shows the home screen or not. */
  setActive(active: boolean): void {
    if (active === this.active) return;
    this.active = active;
    if (active) {
      this.left.start(this.requestRender);
      this.startCard();
    } else {
      this.left.stop();
      this.card?.stop();
      this.card = null;
    }
  }

  private startCard(): void {
    this.card?.stop();
    this.card = HOME_CARDS[this.index]!.create();
    if (this.active) this.card.start(this.requestRender);
  }

  get selectedCard(): HomeCard {
    return HOME_CARDS[this.index]!;
  }

  paint(ctx: LayerContext): GrayImage {
    // Painting means the home screen is showing: make sure the clock and card run.
    if (shell.isWindowVisible(HOME_WINDOW_ID)) this.setActive(true);
    const { width, height, padding } = ctx.stack.getBaseSize();
    const image = new GrayImage(width, height, 0);
    const half = Math.floor(width / 2);
    const top = padding.top;
    const bottom = height - padding.bottom;

    const leftWidth = half - padding.left;
    const clockBottom = this.paintClock(image, padding.left, top, leftWidth, bottom - top);
    const left = new GrayImage(leftWidth, Math.max(1, bottom - clockBottom), 0);
    this.left.paint(left);
    image.drawImage(left, padding.left, clockBottom);
    image.fillRect(half, top, 1, bottom - top, DIVIDER_VALUE);

    const font = glanceFont.small();
    const cardX = half + CARD_GAP * 2;
    const dotsX = width - padding.right - DOT_SIZE;
    const cardWidth = dotsX - CARD_GAP - cardX;
    image.drawText(font, cardX, top, this.selectedCard.title, TITLE_VALUE);
    const cardTop = top + font.lineHeight + CARD_GAP;
    if (!this.card) this.card = this.selectedCard.create();
    const cardImage = new GrayImage(cardWidth, Math.max(1, bottom - cardTop), 0);
    this.card.paint(cardImage);
    image.drawImage(cardImage, cardX, cardTop);

    // Where this card sits among the others.
    const dotsHeight = HOME_CARDS.length * (DOT_SIZE + DOT_GAP) - DOT_GAP;
    let dotY = Math.round((top + bottom - dotsHeight) / 2);
    for (let i = 0; i < HOME_CARDS.length; i++) {
      image.fillRect(dotsX, dotY, DOT_SIZE, DOT_SIZE, i === this.index ? DOT_SELECTED_VALUE : DOT_VALUE);
      dotY += DOT_SIZE + DOT_GAP;
    }
    return image;
  }

  /**
   * The large pixel clock and the date under it, centred in the left half.
   * Returns where the space below them starts.
   */
  private paintClock(image: GrayImage, x: number, y: number, width: number, height: number): number {
    const now = new Date();
    const [time = "", suffix = ""] = formatClockTime(now).split(" ");
    const pixel = pixelClockPixelSize(time, width - 2 * CLOCK_MARGIN, Math.floor(height * CLOCK_MAX_HEIGHT_SHARE));
    let cursor = y + CLOCK_MARGIN;
    if (pixel) {
      const size = pixelClockSize(time, pixel);
      drawPixelClock(image, time, x + Math.round((width - size.width) / 2), cursor, pixel);
      cursor += size.height + CLOCK_MARGIN;
    }
    const font = glanceFont.medium();
    const date = suffix ? `${suffix}  ${formatClockDate(now)}` : formatClockDate(now);
    image.drawText(font, x + Math.round((width - font.measureText(date)) / 2), cursor, date, DATE_VALUE);
    return cursor + font.lineHeight + CLOCK_MARGIN;
  }

  handleInput(event: InputEvent, ctx: LayerContext): void {
    switch (event.type) {
      case "scroll-up":
      case "swipe-up":
        this.move(-1);
        break;
      case "scroll-down":
      case "swipe-down":
        this.move(1);
        break;
      case "click":
        this.open();
        return;
      case "double-click":
        // Back on the home screen: screen off (the next wake comes back here).
        shell.sleep();
        return;
      default:
        return;
    }
    ctx.actions.requestRender();
  }

  private move(delta: -1 | 1): void {
    const next = Math.max(0, Math.min(HOME_CARDS.length - 1, this.index + delta));
    if (next === this.index) return;
    this.index = next;
    this.startCard();
  }

  private open(): void {
    const card = this.selectedCard;
    if (card.appId === "launcher") {
      shell.focusWindow(LAUNCHER_WINDOW_ID);
      this.requestRender();
      return;
    }
    this.launchApp(card.appId);
  }

  onRemoved(): void {
    this.setActive(false);
  }
}

export function createHomeWindow(options: InProcessAppOptions, launchApp: (appId: string) => void): InProcessWindow {
  let layer: HomeLayer | null = null;
  let foreground = false;
  let screenOn = true;
  const sync = (): void => layer?.setActive(foreground && screenOn);
  const app = createInProcessWindow({
    appId: "home",
    windowId: HOME_WINDOW_ID,
    title: "Home",
    iconLetter: "H",
    icon: "layout-grid",
    closeable: false,
    actions: options.actions,
    baseLayer: (layer = new HomeLayer(() => app.requestRender(), launchApp)),
    submitFrame: options.submitFrame,
    setSurfaceVisible: options.setSurfaceVisible,
    removeSurface: options.removeSurface,
    onForegroundChanged: (isForeground) => {
      foreground = isForeground;
      sync();
    },
    setScreenOn: (on) => {
      screenOn = on;
      sync();
    },
    onClosed: () => {
      layer?.setActive(false);
      options.onClosed();
    },
  });
  return app;
}
