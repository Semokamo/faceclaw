import { getStringSetting, setStringSetting } from "../../native/settings-store";
import { GrayImage } from "../../graphics/image";
import { getDefaultLargeFont, getDefaultSmallFont } from "../../graphics/ui-fonts";
import { type InputEvent } from "../../ui/gestures";
import { type Layer, type LayerContext } from "../../ui/layers";
import { createInProcessWindow, YieldAtRootLayer, type InProcessAppOptions, type InProcessWindow } from "../../ui/shell/in-process-window";
import { BOARD_SIZE, FuseBoard, GOAL_LEVEL, type Direction } from "./fuse-board";

export const FUSE_WINDOW_ID = "fuse";
export const FUSE_SURFACE_ID = `window:${FUSE_WINDOW_ID}`;

const BEST_KEY = "fuse.best";
const CELL_GAP = 6;
const CELL_RADIUS = 5;
const SIDE_GAP = 16;
const EMPTY_OUTLINE = 45;
/** Tile fill rises with level from the first to the goal, so higher tiles stand out. */
const TILE_FILL_MIN = 30;
const TILE_FILL_MAX = 150;
const TILE_TEXT = 255;
const TILE_OUTLINE = 200;
const LABEL_VALUE = 130;
const VALUE_VALUE = 230;
const MESSAGE_VALUE = 240;

/**
 * Fuse, in the Games folder. A swipe (band thumb or watch) slides the tiles; with only
 * a ring, scrolling slides up and down and a tap slides left. When the board is stuck
 * a tap starts again.
 */
class FuseLayer implements Layer {
  readonly acceptsDirectional = true;
  private readonly board = new FuseBoard();
  private best = Number(getStringSetting(BEST_KEY, "0")) || 0;
  /** A ring tap slides left, the next one right, so both are reachable. */
  private tapRight = false;

  paint(ctx: LayerContext): GrayImage {
    const { width, height, padding } = ctx.stack.getBaseSize();
    const image = new GrayImage(width, height, 0);
    const large = getDefaultLargeFont();
    const small = getDefaultSmallFont();
    const areaH = height - padding.top - padding.bottom;
    const cell = Math.floor((areaH - (BOARD_SIZE - 1) * CELL_GAP) / BOARD_SIZE);
    const boardW = BOARD_SIZE * cell + (BOARD_SIZE - 1) * CELL_GAP;
    const left = padding.left;
    const top = padding.top;
    for (let row = 0; row < BOARD_SIZE; row++) {
      for (let col = 0; col < BOARD_SIZE; col++) {
        const level = this.board.cells[row * BOARD_SIZE + col]!;
        const x = left + col * (cell + CELL_GAP);
        const y = top + row * (cell + CELL_GAP);
        if (!level) {
          image.drawRoundedRect(x, y, cell, cell, EMPTY_OUTLINE, CELL_RADIUS);
          continue;
        }
        const share = Math.min(1, (level - 1) / (GOAL_LEVEL - 1));
        image.fillRoundedRect(x, y, cell, cell, Math.round(TILE_FILL_MIN + share * (TILE_FILL_MAX - TILE_FILL_MIN)), CELL_RADIUS);
        if (level >= GOAL_LEVEL) image.drawRoundedRect(x, y, cell, cell, TILE_OUTLINE, CELL_RADIUS);
        const label = String(level);
        image.drawText(large, x + Math.floor((cell - large.measureText(label)) / 2), y + Math.floor((cell - large.lineHeight) / 2), label, TILE_TEXT);
      }
    }
    // The side panel: score, best, and the game's state.
    const sideX = left + boardW + SIDE_GAP;
    let y = top;
    const stat = (label: string, value: string) => {
      image.drawText(small, sideX, y, label, LABEL_VALUE);
      y += small.lineHeight;
      image.drawText(large, sideX, y, value, VALUE_VALUE);
      y += large.lineHeight + CELL_GAP;
    };
    stat("Score", String(this.board.score));
    stat("Best", String(Math.max(this.best, this.board.score)));
    stat("Highest", `${this.board.highest()} / ${GOAL_LEVEL}`);
    const message = this.board.isOver() ? "Stuck. Tap: new game" : this.board.won ? `Level ${GOAL_LEVEL} reached!` : "";
    if (message) image.drawText(small, sideX, y, message, MESSAGE_VALUE);
    return image;
  }

  handleInput(event: InputEvent): void {
    if (this.board.isOver()) {
      if (event.type === "click") this.board.reset();
      return;
    }
    const direction = directionOf(event, () => {
      this.tapRight = !this.tapRight;
      return this.tapRight ? "left" : "right";
    });
    if (!direction || !this.board.slide(direction)) return;
    if (this.board.score > this.best) {
      this.best = this.board.score;
      setStringSetting(BEST_KEY, String(this.best));
    }
  }
}

function directionOf(event: InputEvent, tap: () => Direction): Direction | null {
  switch (event.type) {
    case "swipe-up": case "scroll-up": return "up";
    case "swipe-down": case "scroll-down": return "down";
    case "swipe-left": return "left";
    case "swipe-right": return "right";
    case "click": return tap();
    default: return null;
  }
}

export function createFuseAppWindow(options: InProcessAppOptions): InProcessWindow {
  return createInProcessWindow({
    appId: "fuse",
    windowId: FUSE_WINDOW_ID,
    title: "Fuse",
    iconLetter: "Fu",
    icon: "layout-grid",
    closeable: true,
    actions: options.actions,
    baseLayer: new YieldAtRootLayer(new FuseLayer()),
    submitFrame: options.submitFrame,
    setSurfaceVisible: options.setSurfaceVisible,
    removeSurface: options.removeSurface,
    onClosed: options.onClosed,
  });
}
