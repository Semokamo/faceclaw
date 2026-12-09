import { GrayImage } from "../../graphics/image";
import { getDefaultSmallFont } from "../../graphics/ui-fonts";
import { textSettingMenuItem } from "../../ui/dashboard-settings";
import { type InputEvent } from "../../ui/gestures";
import { type Layer, type LayerContext } from "../../ui/layers";
import { type MenuItem } from "../../ui/menu";
import {
  createInProcessWindow,
  YieldAtRootLayer,
  type InProcessAppOptions,
  type InProcessWindow,
} from "../../ui/shell/in-process-window";
import { finnhubApiKeySetting, onStocksChanged, refreshStocks, REFRESH_INTERVAL_MS, stockSymbolsSetting, stocksState } from "./stocks-data";
import { paintStocks } from "./stocks-view";

export const STOCKS_WINDOW_ID = "stocks";
export const STOCKS_SURFACE_ID = "window:stocks";

/** The quote list; a tap refreshes it now. */
class StocksLayer implements Layer {
  paint(ctx: LayerContext): GrayImage {
    const { width, height, padding } = ctx.stack.getBaseSize();
    const image = new GrayImage(width, height, 0);
    paintStocks(image, {
      x: padding.left,
      y: padding.top,
      width: width - padding.left - padding.right,
      height: height - padding.top - padding.bottom,
    }, stocksState(), getDefaultSmallFont(), "");
    return image;
  }

  handleInput(event: InputEvent): void {
    if (event.type === "click") void refreshStocks(true);
  }
}

/** The app menu (middle pinch): refresh, and the two settings, edited on the phone. */
function stocksMenuItems(): MenuItem[] {
  return [
    { label: "Refresh", onSelect: (ctx) => { ctx.stack.pop(); void refreshStocks(true); } },
    textSettingMenuItem(stockSymbolsSetting),
    textSettingMenuItem(finnhubApiKeySetting),
  ];
}

export function createStocksAppWindow(options: InProcessAppOptions): InProcessWindow {
  let tick: ReturnType<typeof setInterval> | null = null;
  let unsubscribe = (): void => {};
  const app = createInProcessWindow({
    appId: "stocks",
    windowId: STOCKS_WINDOW_ID,
    title: "Stocks",
    iconLetter: "St",
    icon: "trending-up",
    closeable: true,
    actions: options.actions,
    menuItems: stocksMenuItems,
    baseLayer: new YieldAtRootLayer(new StocksLayer()),
    submitFrame: options.submitFrame,
    setSurfaceVisible: options.setSurfaceVisible,
    removeSurface: options.removeSurface,
    onClosed: () => {
      unsubscribe();
      if (tick !== null) clearInterval(tick);
      tick = null;
      options.onClosed();
    },
  });
  unsubscribe = onStocksChanged(app.requestRender);
  tick = setInterval(() => void refreshStocks(), REFRESH_INTERVAL_MS);
  void refreshStocks();
  return app;
}
