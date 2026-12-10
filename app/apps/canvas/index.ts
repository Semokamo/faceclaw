import { type AppDefinition } from "../app-definition";
import { createCanvasAppWindow, CANVAS_SURFACE_ID, CANVAS_WINDOW_ID } from "./canvas-app";

const canvasApp: AppDefinition = {
  appId: "canvas",
  title: "Canvas",
  icon: "image",
  // Draws with the Neural Band's pointer mode, which only the iPhone app has.
  isSupported: () => Boolean(global.isIOS),
  launch: (ctx) => ctx.launchInProcessApp(CANVAS_WINDOW_ID, CANVAS_SURFACE_ID, createCanvasAppWindow),
};

export default canvasApp;
