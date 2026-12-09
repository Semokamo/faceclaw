import { type GrayImage } from "../../../graphics/image";
import { onStocksChanged, refreshStocks, REFRESH_INTERVAL_MS, stocksState } from "../../stocks/stocks-data";
import { paintStocks } from "../../stocks/stocks-view";
import { glanceFont } from "../glance-font";
import { type GlanceWidget } from "../widget";

const PAD = 8;

/** The Stocks app's quote list, refreshed while the board shows it. */
export class StocksWidget implements GlanceWidget {
  private timer: ReturnType<typeof setInterval> | null = null;
  private unsubscribe: (() => void) | null = null;

  start(requestRender: () => void): void {
    this.stop();
    this.unsubscribe = onStocksChanged(requestRender);
    void refreshStocks();
    this.timer = setInterval(() => void refreshStocks(), REFRESH_INTERVAL_MS);
  }

  stop(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  paint(image: GrayImage): void {
    paintStocks(image, { x: PAD, y: PAD, width: image.width - 2 * PAD, height: image.height - 2 * PAD }, stocksState(), glanceFont.small());
  }
}
