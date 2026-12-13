import { type AppDefinition } from "../app-definition";
import { createFuseAppWindow, FUSE_SURFACE_ID, FUSE_WINDOW_ID } from "./fuse-app";

const fuseApp: AppDefinition = {
  appId: "fuse",
  title: "Fuse",
  icon: "layout-grid",
  launch: (ctx) => ctx.launchInProcessApp(FUSE_WINDOW_ID, FUSE_SURFACE_ID, createFuseAppWindow),
};

export default fuseApp;
