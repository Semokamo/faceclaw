import { type GrayImage, type UiFont } from "../../graphics/image";
import { truncateText } from "../../graphics/textwrap";
import { lineStep } from "../../ui/metrics";
import { formatStockChange, formatStockPrice } from "./stocks-core";
import { type StocksState } from "./stocks-data";

/** Text brightness: a title, the quotes, and quieter hints. */
const TITLE_VALUE = 150;
const ROW_VALUE = 220;
const HINT_VALUE = 110;
/** Space between the price and the change columns. */
const COLUMN_GAP = 10;

export type StocksArea = { x: number; y: number; width: number; height: number };

/**
 * The quote list: symbol on the left, price and change on the right, as many
 * rows as fit. Shared by the Stocks app and its Glanceboard widget.
 */
export function paintStocks(image: GrayImage, area: StocksArea, state: StocksState, font: UiFont, title = "Stocks"): void {
  const step = lineStep(font);
  let y = area.y;
  const line = (text: string, value: number): void => {
    if (y + font.lineHeight > area.y + area.height) return;
    image.drawText(font, area.x, y, truncateText(font, text, area.width), value);
    y += step;
  };
  if (title) line(title, TITLE_VALUE);
  switch (state.kind) {
    case "no-key":
      line("Add a free Finnhub key:", HINT_VALUE);
      line("Stocks menu > Finnhub key", HINT_VALUE);
      return;
    case "loading":
      line("Loading...", HINT_VALUE);
      return;
    case "error":
      line(state.message, HINT_VALUE);
      return;
    case "ready":
      break;
  }
  if (!state.quotes.length) {
    line(state.missing.length ? `No quotes for ${state.missing.join(", ")}` : "No symbols", HINT_VALUE);
    return;
  }
  const changeWidth = font.measureText("+00.00%");
  for (const quote of state.quotes) {
    if (y + font.lineHeight > area.y + area.height) return;
    const change = formatStockChange(quote.changePercent);
    const price = formatStockPrice(quote.price);
    const changeX = area.x + area.width - font.measureText(change);
    const priceX = area.x + area.width - changeWidth - COLUMN_GAP - font.measureText(price);
    image.drawText(font, area.x, y, truncateText(font, quote.symbol, Math.max(0, priceX - area.x - COLUMN_GAP)), ROW_VALUE);
    image.drawText(font, priceX, y, price, ROW_VALUE);
    image.drawText(font, changeX, y, change, quote.changePercent < 0 ? HINT_VALUE : ROW_VALUE);
    y += step;
  }
}
