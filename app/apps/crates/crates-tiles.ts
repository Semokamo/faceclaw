/**
 * Crates' tiles, drawn in shades for the one-colour display: brick walls with mortar and a lit
 * top edge, a faint floor, spots as a ringed diamond, wooden crates (frame, planks, a brace;
 * bright and marked when on a spot), and the worker (head, cap, body, legs). Every size is a
 * share of the tile, so they draw at any tile size.
 */

import type { CratesState } from "./crates-game";

/** What the tiles need from an image (GrayImage has it). */
export type TileCanvas = {
  fillRect(x: number, y: number, width: number, height: number, value: number): void;
  setPixel(x: number, y: number, value: number): void;
  drawLine(x0: number, y0: number, x1: number, y1: number, value: number): void;
};

const SHADE = {
  brick: 78,
  brickLit: 120,
  mortar: 30,
  floor: 14,
  floorDot: 34,
  spot: 170,
  crate: 120,
  crateEdge: 215,
  crateFrame: 175,
  plank: 80,
  crateDone: 225,
  crateDoneMark: 40,
  worker: 255,
  workerShade: 150,
  shadow: 0,
} as const;

const BRICK_ROWS = 3;
const BRICKS_PER_ROW = 2;

export function drawWall(image: TileCanvas, x: number, y: number, t: number, wallAbove: boolean): void {
  image.fillRect(x, y, t, t, SHADE.brick);
  const rowHeight = t / BRICK_ROWS;
  for (let row = 0; row < BRICK_ROWS; row++) {
    const top = Math.round(y + row * rowHeight);
    // Mortar between rows, and the joints, staggered row by row.
    image.fillRect(x, top, t, 1, SHADE.mortar);
    const brick = t / BRICKS_PER_ROW;
    const offset = row % 2 ? brick / 2 : 0;
    for (let joint = offset; joint < t; joint += brick) {
      if (joint > 0) image.fillRect(Math.round(x + joint), top, 1, Math.round(rowHeight), SHADE.mortar);
    }
    // Each brick's lit top edge.
    image.fillRect(x, top + 1, t, 1, SHADE.brickLit);
  }
  // The wall's own top lit when open above, so walls read as blocks.
  if (!wallAbove) image.fillRect(x, y, t, Math.max(1, Math.round(t / 12)), SHADE.brickLit + 40);
}

export function drawFloor(image: TileCanvas, x: number, y: number, t: number): void {
  image.fillRect(x, y, t, t, SHADE.floor);
  const c = Math.floor(t / 2);
  image.setPixel(x + c, y + c, SHADE.floorDot);
}

export function drawSpot(image: TileCanvas, x: number, y: number, t: number): void {
  const cx = x + t / 2, cy = y + t / 2, r = Math.max(3, Math.round(t * 0.22));
  diamond(image, cx, cy, r, SHADE.spot);
  diamond(image, cx, cy, Math.max(1, r - 3), SHADE.spot);
}

export function drawCrate(image: TileCanvas, x: number, y: number, t: number, onSpot: boolean): void {
  const inset = Math.max(1, Math.round(t * 0.08));
  const left = x + inset, top = y + inset, size = t - 2 * inset;
  // A dark gap round it, so neighbouring crates and walls stay apart.
  image.fillRect(left, top, size, size, onSpot ? SHADE.crateDone : SHADE.crate);
  outline(image, left, top, size, size, SHADE.crateEdge);
  const frame = Math.max(2, Math.round(size * 0.16));
  outline(image, left + frame, top + frame, size - 2 * frame, size - 2 * frame, onSpot ? SHADE.crateDoneMark : SHADE.crateFrame);
  if (onSpot) {
    // Done: a dark diamond in the middle.
    diamond(image, left + size / 2, top + size / 2, Math.max(2, Math.round(size * 0.18)), SHADE.crateDoneMark);
    return;
  }
  // Planks inside the frame, and the diagonal brace across them.
  const innerLeft = left + frame, innerTop = top + frame, inner = size - 2 * frame;
  for (let plank = 1; plank < 3; plank++) {
    const py = Math.round(innerTop + (inner * plank) / 3);
    image.fillRect(innerLeft + 1, py, inner - 2, 1, SHADE.plank);
  }
  image.drawLine(innerLeft + 1, innerTop + inner - 2, innerLeft + inner - 2, innerTop + 1, SHADE.crateFrame);
  image.drawLine(innerLeft + 2, innerTop + inner - 2, innerLeft + inner - 2, innerTop + 2, SHADE.crateFrame);
}

/** The worker: a round head with a cap's brim, shoulders and body, two legs; `facing` turns the brim. */
export function drawWorker(image: TileCanvas, x: number, y: number, t: number, facing: "left" | "right" | "up" | "down"): void {
  const cx = x + t / 2;
  const head = Math.max(2, Math.round(t * 0.16));
  const headY = y + t * 0.27;
  disc(image, cx, headY, head + 1, SHADE.shadow);
  disc(image, cx, headY, head, SHADE.worker);
  // Cap: a band across the top of the head, its brim towards where the worker faces.
  const brim = Math.max(1, Math.round(head * 0.7));
  const capY = Math.round(headY - head);
  image.fillRect(Math.round(cx - head), capY, 2 * head + 1, Math.max(1, Math.round(head * 0.5)), SHADE.workerShade);
  if (facing === "left") image.fillRect(Math.round(cx - head - brim), capY + 1, brim, 1, SHADE.workerShade);
  if (facing === "right") image.fillRect(Math.round(cx + head + 1), capY + 1, brim, 1, SHADE.workerShade);
  // Body: shoulders wider than the waist.
  const bodyTop = Math.round(headY + head + 1);
  const bodyBottom = Math.round(y + t * 0.72);
  for (let row = bodyTop; row <= bodyBottom; row++) {
    const share = (row - bodyTop) / Math.max(1, bodyBottom - bodyTop);
    const half = Math.round(t * (0.24 - 0.08 * share));
    image.fillRect(Math.round(cx - half), row, 2 * half + 1, 1, row === bodyTop ? SHADE.workerShade : SHADE.worker);
  }
  // Arms reaching forward when facing sideways (as if pushing).
  const armY = Math.round(bodyTop + (bodyBottom - bodyTop) * 0.35);
  const arm = Math.round(t * 0.16);
  if (facing === "left") image.fillRect(Math.round(cx - t * 0.24 - arm), armY, arm, 2, SHADE.worker);
  if (facing === "right") image.fillRect(Math.round(cx + t * 0.24), armY, arm, 2, SHADE.worker);
  // Legs.
  const legTop = bodyBottom + 1;
  const legBottom = Math.round(y + t * 0.92);
  const leg = Math.max(1, Math.round(t * 0.09));
  const gap = Math.max(1, Math.round(t * 0.05));
  image.fillRect(Math.round(cx - gap - leg), legTop, leg, legBottom - legTop, SHADE.workerShade);
  image.fillRect(Math.round(cx + gap), legTop, leg, legBottom - legTop, SHADE.workerShade);
}

function outline(image: TileCanvas, x: number, y: number, width: number, height: number, value: number): void {
  image.fillRect(x, y, width, 1, value);
  image.fillRect(x, y + height - 1, width, 1, value);
  image.fillRect(x, y, 1, height, value);
  image.fillRect(x + width - 1, y, 1, height, value);
}

function diamond(image: TileCanvas, cx: number, cy: number, r: number, value: number): void {
  const x = Math.round(cx), y = Math.round(cy);
  image.drawLine(x - r, y, x, y - r, value);
  image.drawLine(x, y - r, x + r, y, value);
  image.drawLine(x + r, y, x, y + r, value);
  image.drawLine(x, y + r, x - r, y, value);
}

function disc(image: TileCanvas, cx: number, cy: number, r: number, value: number): void {
  for (let dy = -r; dy <= r; dy++) {
    const half = Math.floor(Math.sqrt(r * r - dy * dy));
    image.fillRect(Math.round(cx - half), Math.round(cy + dy), 2 * half + 1, 1, value);
  }
}

/** The largest tile that fits the board in the area; never larger than this. */
const MAX_TILE = 30;

/** Draw the whole board centred in the area; returns the tile size used. */
export function drawBoard(image: TileCanvas, state: CratesState, area: { x: number; y: number; width: number; height: number },
  facing: "left" | "right" | "up" | "down"): number {
  const t = Math.max(4, Math.min(MAX_TILE, Math.floor(area.width / state.width), Math.floor(area.height / state.height)));
  const left = Math.round(area.x + (area.width - t * state.width) / 2);
  const top = Math.round(area.y + (area.height - t * state.height) / 2);
  for (let row = 0; row < state.height; row++) {
    for (let col = 0; col < state.width; col++) {
      const at = row * state.width + col;
      const x = left + col * t, y = top + row * t;
      if (state.walls[at]) {
        // Only walls that border the floor: the outer filler stays clear.
        if (bordersInside(state, col, row)) drawWall(image, x, y, t, row > 0 && state.walls[at - state.width]! && bordersInside(state, col, row - 1));
        continue;
      }
      if (!state.inside[at]) continue;
      drawFloor(image, x, y, t);
      if (state.goals[at]) drawSpot(image, x, y, t);
      if (state.crates.has(at)) drawCrate(image, x, y, t, state.goals[at]!);
      if (state.player === at) drawWorker(image, x, y, t, facing);
    }
  }
  return t;
}

function bordersInside(state: CratesState, col: number, row: number): boolean {
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const x = col + dx, y = row + dy;
      if (x >= 0 && y >= 0 && x < state.width && y < state.height && state.inside[y * state.width + x]) return true;
    }
  }
  return false;
}
