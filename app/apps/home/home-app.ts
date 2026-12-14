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
import { SystemCardWidget, systemBatteriesBlock, systemWeatherBlock } from "../glanceboard/widgets/system-card";
import { drawPixelClock, pixelClockPixel, pixelClockSize } from "./pixel-clock";
import { TelegramCard } from "./telegram-card";
import { NotificationsCard } from "./notifications-card";
import { WeatherCard } from "./weather-card";
import { MusicCard } from "./music-card";
import { requestTelegramFavorites } from "../telegram/telegram-favorites";
import { onTodayStepsChanged, todaySteps } from "../../health/today-steps";
import { wantBandTwist } from "../../native/band-twist-demand";
import { systemTwist } from "../../ui/shell/system-twist";
import { HUB_CARDS, onHubCardsChanged, shownHubCardIds } from "./home-card-layout";
import { formatClockDate, formatClockTime } from "../../ui/clock-format";

export { HOME_WINDOW_ID };
export const HOME_SURFACE_ID = "window:home";

/** One card on the right half: its title, the app a tap opens, and its content. */
type HomeCard = { title: string; appId: string; create: () => GlanceWidget };

/** Gap between the steps icon and the count. */
const STEPS_ICON_GAP = 4;
const STEPS_VALUE = 200;

/** Today's step count with a footprints icon, or null without a count. */
function stepsBlock(): { width: number; height: number; draw: (image: GrayImage, left: number, top: number) => void } | null {
  const steps = todaySteps();
  if (steps === null) return null;
  const font = glanceFont.medium();
  const text = steps.toLocaleString("en-US");
  const icon = renderIcon("footprints", font.lineHeight);
  const iconWidth = icon ? icon.width + STEPS_ICON_GAP : 0;
  return {
    width: iconWidth + Math.ceil(font.measureText(text)),
    height: font.lineHeight,
    draw: (image, left, top) => {
      if (icon) image.drawImage(icon, left, top);
      image.drawText(font, left + iconWidth, top, text, STEPS_VALUE);
    },
  };
}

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

/** The left column's share of the width (time, date, batteries); the card has the rest. */
const CLOCK_SHARE = 0.4;
const APPS_ICON_SIZE = 64;
const APPS_LABEL_GAP = 8;

/** What each card shows; which are shown, and their order, come from home-card-layout. */
const CARD_CONTENT: Record<string, () => GlanceWidget> = {
  telegram: () => new TelegramCard(),
  notifications: () => new NotificationsCard(),
  calendar: () => new CalendarWidget(),
  health: () => new HealthWidget(),
  stocks: () => new StocksWidget(),
  weather: () => new WeatherCard(),
  music: () => new MusicCard(),
  launcher: () => new AppsCard(),
};

/** The shown cards, top to bottom (Settings > Hub cards on the phone). */
export function homeCards(): HomeCard[] {
  const titles = new Map(HUB_CARDS.map((card) => [card.id, card.title]));
  const cards = shownHubCardIds()
    .filter((id) => CARD_CONTENT[id])
    .map((id) => ({ title: titles.get(id) ?? id, appId: id, create: CARD_CONTENT[id]! }));
  return cards.length ? cards : [{ title: "Apps", appId: "launcher", create: CARD_CONTENT.launcher! }];
}

const TITLE_VALUE = 200;
const DATE_VALUE = 170;
/** Space around the pixel clock and the date. */
const CLOCK_MARGIN = 8;
/** Clock pixels are this many times as tall as they are wide. */
const CLOCK_TALLNESS = 1.25;
/** The clock's widest row, for sizing, and the gap between its rows. */
const WIDEST_ROW = "88";
const CLOCK_ROW_GAP = 10;
const DOT_VALUE = 90;
const DOT_SELECTED_VALUE = 230;
const DOT_SIZE = 4;
const DOT_GAP = 6;
/** Space between the card title and the card, and around the card area. */
const CARD_GAP = 4;
/** The card's frame: its gray, corner radius, and the room inside it. */
const CARD_FRAME_VALUE = 150;
const CARD_FRAME_RADIUS = 8;
const CARD_INSET = 10;

/**
 * The home screen: time, date and batteries on the left 40% (the
 * Glanceboard's system card), one card on the right 60%. Swipe up/down for
 * the next card, tap to open its app (Apps opens the app grid), back turns
 * the screen off.
 */
export class HomeLayer implements Layer {
  readonly acceptsDirectional = true;
  private index = 0;
  /**
   * Not drawn: run for its repaints (each minute, battery and setting
   * changes) while the home screen shows.
   */
  private readonly left = new SystemCardWidget({ hideClock: true });
  private card: GlanceWidget | null = null;
  private active = false;
  private offSteps: (() => void) | null = null;
  private releaseTwist: (() => void) | null = null;
  private cards: HomeCard[] = homeCards();

  constructor(
    private readonly requestRender: () => void,
    private readonly launchApp: (appId: string) => void,
  ) {
    // Chosen on the phone: show the new set at once, on the same card if it is still there.
    onHubCardsChanged(() => {
      const current = this.cards[this.index]?.appId;
      this.cards = homeCards();
      this.index = Math.max(0, this.cards.findIndex((card) => card.appId === current));
      if (this.active) this.startCard();
      this.requestRender();
    });
  }

  /** Start or stop the live parts (clock, card data) as the screen shows the home screen or not. */
  setActive(active: boolean): void {
    if (active === this.active) return;
    this.active = active;
    if (active) {
      this.left.start(this.requestRender);
      this.offSteps = onTodayStepsChanged(this.requestRender);
      // Pinch-and-twist on the hub: the volume while music plays, else the brightness.
      this.releaseTwist = wantBandTwist("hub", systemTwist);
      this.startCard();
    } else {
      this.left.stop();
      this.offSteps?.();
      this.offSteps = null;
      this.releaseTwist?.();
      this.releaseTwist = null;
      this.card?.stop();
      this.card = null;
    }
  }

  private startCard(): void {
    this.card?.stop();
    this.index = Math.min(this.index, this.cards.length - 1);
    this.card = this.cards[this.index]!.create();
    if (this.active) this.card.start(this.requestRender);
  }

  get selectedCard(): HomeCard {
    return this.cards[Math.min(this.index, this.cards.length - 1)]!;
  }

  paint(ctx: LayerContext): GrayImage {
    // Painting means the home screen is showing: make sure the clock and card run.
    if (shell.isWindowVisible(HOME_WINDOW_ID)) this.setActive(true);
    const { width, height, padding } = ctx.stack.getBaseSize();
    const image = new GrayImage(width, height, 0);
    // Time, date and batteries take 40%; the card the rest.
    const half = Math.floor(width * CLOCK_SHARE);
    const top = padding.top;
    const bottom = height - padding.bottom;

    this.paintLeft(image, padding.left, top, half - padding.left, bottom - top);

    // Where this card sits among the others: dots between the clock and the card.
    const dotsX = half + CARD_GAP;
    const dotsHeight = this.cards.length * (DOT_SIZE + DOT_GAP) - DOT_GAP;
    let dotY = Math.round((top + bottom - dotsHeight) / 2);
    for (let i = 0; i < this.cards.length; i++) {
      image.fillRect(dotsX, dotY, DOT_SIZE, DOT_SIZE, i === this.index ? DOT_SELECTED_VALUE : DOT_VALUE);
      dotY += DOT_SIZE + DOT_GAP;
    }

    // The card, in a thin rounded frame.
    const frameX = dotsX + DOT_SIZE + CARD_GAP * 2;
    const frameWidth = width - padding.right - frameX;
    image.drawRoundedRect(frameX, top, frameWidth, bottom - top, CARD_FRAME_VALUE, CARD_FRAME_RADIUS);
    if (!this.card) this.card = this.selectedCard.create();
    const cardImage = new GrayImage(Math.max(1, frameWidth - 2 * CARD_INSET), Math.max(1, bottom - top - 2 * CARD_INSET), 0);
    this.card.paint(cardImage);
    image.drawImage(cardImage, frameX + CARD_INSET, top + CARD_INSET);
    return image;
  }

  /**
   * The left half: batteries along the top, then the time as two rows of
   * large pixel digits (hours over minutes), the date, and the weather,
   * centred together in the space below.
   */
  private paintLeft(image: GrayImage, x: number, y: number, width: number, height: number): void {
    let top = y + CLOCK_MARGIN;
    const batteries = systemBatteriesBlock(width - 2 * CLOCK_MARGIN);
    if (batteries) {
      batteries.draw(image, x + Math.round((width - batteries.width) / 2), top);
      top += batteries.height + CLOCK_MARGIN;
    }
    const now = new Date();
    const [time = "", suffix = ""] = formatClockTime(now).split(" ");
    const [hours = "", minutes = ""] = time.split(":");
    const rows = [hours.padStart(2, "0"), minutes];
    const font = glanceFont.medium();
    const date = suffix ? `${suffix}  ${formatClockDate(now)}` : formatClockDate(now);
    const weather = systemWeatherBlock();
    const steps = stepsBlock();
    const below = font.lineHeight + (weather ? CLOCK_MARGIN + weather.height : 0) + (steps ? CLOCK_MARGIN + steps.height : 0);
    const room = y + height - top - below - 2 * CLOCK_MARGIN;
    // Both rows at one size: the size "88" fits in half the room.
    const pixel = pixelClockPixel(WIDEST_ROW, width - 2 * CLOCK_MARGIN, (room - CLOCK_ROW_GAP) / 2, CLOCK_TALLNESS);
    const rowSize = pixel ? pixelClockSize(WIDEST_ROW, pixel) : { width: 0, height: 0 };
    const clockHeight = pixel ? 2 * rowSize.height + CLOCK_ROW_GAP + CLOCK_MARGIN : 0;
    let cursor = top + Math.max(0, Math.round((y + height - top - clockHeight - below) / 2));
    if (pixel) {
      for (const row of rows) {
        const size = pixelClockSize(row, pixel);
        drawPixelClock(image, row, x + Math.round((width - size.width) / 2), cursor, pixel);
        cursor += rowSize.height + CLOCK_ROW_GAP;
      }
      cursor += CLOCK_MARGIN - CLOCK_ROW_GAP;
    }
    image.drawText(font, x + Math.round((width - font.measureText(date)) / 2), cursor, date, DATE_VALUE);
    cursor += font.lineHeight + CLOCK_MARGIN;
    if (weather) {
      weather.draw(image, x + Math.round((width - weather.width) / 2), cursor);
      cursor += weather.height + CLOCK_MARGIN;
    }
    if (steps) steps.draw(image, x + Math.round((width - steps.width) / 2), cursor);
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
    // The cards go round: past the last is the first again, and back.
    const next = (this.index + delta + this.cards.length) % this.cards.length;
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
    if (card.appId === "telegram") requestTelegramFavorites();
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
