/**
 * Fuse: a sliding puzzle on a square board. Every slide moves all tiles as far as they
 * go; two touching tiles of the same level fuse into one of the next level, and a new
 * level-1 (sometimes level-2) tile appears in an empty cell.
 */
export const BOARD_SIZE = 4;
/** The level that wins the game. */
export const GOAL_LEVEL = 11;
/** The share of new tiles that start at level 2 instead of 1. */
const LEVEL_TWO_CHANCE = 0.1;
const START_TILES = 2;

/** The number a tile shows: 2 for level 1, doubling with each level (2048 at the goal). */
export function tileValue(level: number): number {
  return 2 ** level;
}

export type Direction = "up" | "down" | "left" | "right";
/** Cells row by row; 0 is empty, else the tile's level. */
export type Cells = number[];

export class FuseBoard {
  cells: Cells = [];
  score = 0;
  won = false;

  constructor(private readonly random: () => number = Math.random) {
    this.reset();
  }

  reset(): void {
    this.cells = Array.from({ length: BOARD_SIZE * BOARD_SIZE }, () => 0);
    this.score = 0;
    this.won = false;
    for (let i = 0; i < START_TILES; i++) this.spawn();
  }

  /** Slide every tile one way; false when nothing moved (and no tile appears). */
  slide(direction: Direction): boolean {
    let moved = false;
    for (let line = 0; line < BOARD_SIZE; line++) {
      const indexes = lineIndexes(direction, line);
      const before = indexes.map((index) => this.cells[index]!);
      const { after, gained } = fuseLine(before);
      if (after.some((value, i) => value !== before[i])) moved = true;
      after.forEach((value, i) => { this.cells[indexes[i]!] = value; });
      this.score += gained;
    }
    if (!moved) return false;
    if (this.cells.some((level) => level >= GOAL_LEVEL)) this.won = true;
    this.spawn();
    return true;
  }

  /** No slide changes anything: the board is full with no equal neighbours. */
  isOver(): boolean {
    for (let row = 0; row < BOARD_SIZE; row++) {
      for (let col = 0; col < BOARD_SIZE; col++) {
        const level = this.cells[row * BOARD_SIZE + col]!;
        if (level === 0) return false;
        if (col + 1 < BOARD_SIZE && this.cells[row * BOARD_SIZE + col + 1] === level) return false;
        if (row + 1 < BOARD_SIZE && this.cells[(row + 1) * BOARD_SIZE + col] === level) return false;
      }
    }
    return true;
  }

  highest(): number {
    return Math.max(...this.cells);
  }

  private spawn(): void {
    const empty = this.cells.flatMap((level, index) => (level === 0 ? [index] : []));
    if (!empty.length) return;
    const index = empty[Math.floor(this.random() * empty.length)]!;
    this.cells[index] = this.random() < LEVEL_TWO_CHANCE ? 2 : 1;
  }
}

/** The cells of one row or column, starting from the edge the tiles slide toward. */
function lineIndexes(direction: Direction, line: number): number[] {
  const out: number[] = [];
  for (let step = 0; step < BOARD_SIZE; step++) {
    const far = BOARD_SIZE - 1 - step;
    if (direction === "left") out.push(line * BOARD_SIZE + step);
    else if (direction === "right") out.push(line * BOARD_SIZE + far);
    else if (direction === "up") out.push(step * BOARD_SIZE + line);
    else out.push(far * BOARD_SIZE + line);
  }
  return out;
}

/**
 * Pack a line toward its start, fusing each pair of equal neighbours once. A fused tile
 * scores the number it shows (tileValue).
 */
export function fuseLine(line: readonly number[]): { after: number[]; gained: number } {
  const tiles = line.filter((level) => level !== 0);
  const after: number[] = [];
  let gained = 0;
  for (let i = 0; i < tiles.length; i++) {
    if (i + 1 < tiles.length && tiles[i] === tiles[i + 1]) {
      const level = tiles[i]! + 1;
      after.push(level);
      gained += tileValue(level);
      i++;
    } else after.push(tiles[i]!);
  }
  while (after.length < line.length) after.push(0);
  return { after, gained };
}
