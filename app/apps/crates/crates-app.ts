import { GrayImage } from "../../graphics/image";
import { getDefaultMediumFont, getDefaultSmallFont } from "../../graphics/ui-fonts";
import { getStringSetting, setStringSetting } from "../../native/settings-store";
import { type InputEvent } from "../../ui/gestures";
import { type Layer, type LayerContext } from "../../ui/layers";
import { MenuLayer, type MenuItem } from "../../ui/menu";
import { lineStep } from "../../ui/metrics";
import { createInProcessWindow, YieldAtRootLayer, type InProcessAppOptions, type InProcessWindow } from "../../ui/shell/in-process-window";
import { WINDOW_MENU_LAYOUT } from "../../ui/window-menu";
import { move, parseLevel, solved, undo, type CratesState, type Direction } from "./crates-game";
import { CRATES_LEVELS } from "./crates-levels";
import { drawBoard } from "./crates-tiles";

export const CRATES_WINDOW_ID = "crates";
export const CRATES_SURFACE_ID = `window:${CRATES_WINDOW_ID}`;

/** The level being played (0-based), kept so the game goes on where it was left. */
const LEVEL_KEY = "crates.level";
/** The left column: level and counts; the board takes the rest. */
const PANEL_WIDTH = 120;
const PANEL_GAP = 8;
const TITLE_VALUE = 235;
const TEXT_VALUE = 190;
const HINT_VALUE = 120;
const SOLVED_VALUE = 255;

type Axis = "vertical" | "horizontal";

function savedLevel(): number {
  const level = Number.parseInt(getStringSetting(LEVEL_KEY, "0"), 10);
  return Number.isFinite(level) ? Math.min(Math.max(0, level), CRATES_LEVELS.length - 1) : 0;
}

/**
 * Crates, a box-pushing puzzle: push every crate onto a marked spot. Band swipes walk the
 * worker in four directions; the ring scrolls along one direction at a time and a tap switches
 * between up/down and left/right. Undo, restart and other levels are in the window's menu.
 */
class CratesLayer implements Layer {
  readonly acceptsDirectional = true;
  private level = savedLevel();
  private state: CratesState = parseLevel(CRATES_LEVELS[this.level]!);
  private facing: Direction = "down";
  private axis: Axis = "vertical";

  paint(ctx: LayerContext): GrayImage {
    const { width, height, padding } = ctx.stack.getBaseSize();
    const image = new GrayImage(width, height, 0);
    const small = getDefaultSmallFont();
    const medium = getDefaultMediumFont();
    let y = padding.top;
    const x = padding.left;
    image.drawText(medium, x, y, `Level ${this.level + 1}`, TITLE_VALUE);
    y += lineStep(medium);
    image.drawText(small, x, y, `of ${CRATES_LEVELS.length}`, HINT_VALUE);
    y += lineStep(small) * 2;
    image.drawText(small, x, y, `Moves ${this.state.moves}`, TEXT_VALUE);
    y += lineStep(small);
    image.drawText(small, x, y, `Pushes ${this.state.pushes}`, TEXT_VALUE);
    y += lineStep(small) * 2;
    if (solved(this.state)) {
      image.drawText(medium, x, y, "Solved!", SOLVED_VALUE);
      y += lineStep(medium);
      image.drawText(small, x, y, "Tap: next level", TEXT_VALUE);
    } else {
      // Only the ring needs this: band swipes go any way.
      image.drawText(small, x, y, this.axis === "vertical" ? "Ring: up/down" : "Ring: left/right", HINT_VALUE);
      y += lineStep(small);
      image.drawText(small, x, y, "Tap: switch", HINT_VALUE);
    }
    const boardX = x + PANEL_WIDTH + PANEL_GAP;
    drawBoard(image, this.state, {
      x: boardX,
      y: padding.top,
      width: width - padding.right - boardX,
      height: height - padding.top - padding.bottom,
    }, this.facing);
    return image;
  }

  handleInput(event: InputEvent, ctx: LayerContext): void {
    const done = solved(this.state);
    switch (event.type) {
      case "swipe-up": this.walk("up"); break;
      case "swipe-down": this.walk("down"); break;
      case "swipe-left": this.walk("left"); break;
      case "swipe-right": this.walk("right"); break;
      case "scroll-up": this.walk(this.axis === "vertical" ? "up" : "left"); break;
      case "scroll-down": this.walk(this.axis === "vertical" ? "down" : "right"); break;
      case "click":
        if (done) this.goTo(this.level + 1);
        else this.axis = this.axis === "vertical" ? "horizontal" : "vertical";
        break;
      default:
        return;
    }
    ctx.actions.requestRender();
  }

  menuItems(): MenuItem[] {
    const item = (label: string, run: () => void, disabled = false): MenuItem => ({
      label,
      disabled: () => disabled,
      onSelect: (ctx: LayerContext) => { ctx.stack.pop(); run(); ctx.actions.requestRender(); },
    });
    return [
      item("Undo", () => undo(this.state), !this.state.history.length),
      item("Restart level", () => this.goTo(this.level), !this.state.history.length),
      item("Next level", () => this.goTo(this.level + 1), this.level >= CRATES_LEVELS.length - 1),
      item("Previous level", () => this.goTo(this.level - 1), this.level === 0),
      {
        label: "Choose level",
        onSelect: (ctx: LayerContext) => {
          ctx.stack.pop();
          ctx.stack.push(new MenuLayer("Level", CRATES_LEVELS.map((_, index) => ({
            label: `${index === this.level ? "✓ " : ""}Level ${index + 1}`,
            onSelect: (pick: LayerContext) => { pick.stack.pop(); this.goTo(index); pick.actions.requestRender(); },
          })), WINDOW_MENU_LAYOUT));
        },
      },
    ];
  }

  private walk(direction: Direction): void {
    if (solved(this.state)) return;
    this.facing = direction;
    move(this.state, direction);
  }

  private goTo(level: number): void {
    this.level = Math.min(Math.max(0, level), CRATES_LEVELS.length - 1);
    this.state = parseLevel(CRATES_LEVELS[this.level]!);
    this.facing = "down";
    setStringSetting(LEVEL_KEY, String(this.level));
  }
}

export function createCratesAppWindow(options: InProcessAppOptions): InProcessWindow {
  const game = new CratesLayer();
  return createInProcessWindow({
    appId: "crates",
    windowId: CRATES_WINDOW_ID,
    title: "Crates",
    iconLetter: "Cr",
    icon: "package",
    closeable: true,
    menuItems: () => game.menuItems(),
    actions: options.actions,
    baseLayer: new YieldAtRootLayer(game),
    submitFrame: options.submitFrame,
    setSurfaceVisible: options.setSurfaceVisible,
    removeSurface: options.removeSurface,
    onClosed: options.onClosed,
  });
}
