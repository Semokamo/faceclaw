import { type GrayImage } from "../../graphics/image";
import { wrapText } from "../../graphics/textwrap";
import { weatherBridge, type WeatherState } from "../../native/weather";
import { lineStep } from "../../ui/metrics";
import { glanceFont } from "../glanceboard/glance-font";
import { type GlanceWidget } from "../glanceboard/widget";
import { formatTemperature } from "../weather/temperature-format";

const PAD = 8;
/** Refresh when the reading is older than this while the card shows. */
const STALE_MS = 30 * 60_000;
/** Forecast periods listed under the current reading. */
const FORECAST_ROWS = 3;
const TEXT_VALUE = 220;
const HINT_VALUE = 120;

/** The home screen's weather card: where, now, and the next few forecast periods. */
export class WeatherCard implements GlanceWidget {
  private unsubscribe: (() => void) | null = null;
  private state: WeatherState = weatherBridge.snapshot();

  start(requestRender: () => void): void {
    this.stop();
    this.unsubscribe = weatherBridge.onStateChange((state) => {
      this.state = state;
      requestRender();
    });
    const updated = this.state.lastUpdatedMs;
    if (updated === null || Date.now() - updated > STALE_MS) void weatherBridge.refreshNow().catch(() => {});
  }

  stop(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  paint(image: GrayImage): void {
    const small = glanceFont.small();
    const large = glanceFont.large();
    const width = image.width - 2 * PAD;
    let y = PAD;
    const line = (text: string, value: number, font = small): void => {
      for (const part of wrapText(font, text, width)) {
        if (y + font.lineHeight > image.height - PAD) return;
        image.drawText(font, PAD, y, part, value);
        y += lineStep(font);
      }
    };
    const { current, forecast, phase } = this.state;
    if (!current) {
      line(phase === "permission-required" ? "Open Weather once to allow location" : phase === "error" ? this.state.status : "Loading weather...", HINT_VALUE);
      return;
    }
    if (this.state.locationName) line(this.state.locationName, HINT_VALUE);
    if (current.temperatureF !== null) line(formatTemperature(current.temperatureF), TEXT_VALUE, large);
    if (current.description) line(current.description, TEXT_VALUE);
    y += PAD;
    for (const period of forecast.slice(0, FORECAST_ROWS)) {
      const temperature = period.temperatureF !== null ? ` ${formatTemperature(period.temperatureF)}` : "";
      line(`${period.name}${temperature} ${period.shortForecast}`, HINT_VALUE);
    }
  }
}
