import { type AppDefinition } from "../app-definition";
import { createStocksAppWindow, STOCKS_SURFACE_ID, STOCKS_WINDOW_ID } from "./stocks-app";

const stocksApp: AppDefinition = {
  appId: "stocks",
  title: "Stocks",
  icon: "trending-up",
  launch: (ctx) => ctx.launchInProcessApp(STOCKS_WINDOW_ID, STOCKS_SURFACE_ID, createStocksAppWindow),
};

export default stocksApp;
