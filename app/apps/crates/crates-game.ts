/**
 * Crates: push every crate onto a marked spot. The rules alone (no drawing), so they can be
 * tested: a level in the usual text notation (# wall, . spot, $ crate, * crate on a spot,
 * @ worker, + worker on a spot), moves with undo, and whether it is solved.
 */

export type Direction = "up" | "down" | "left" | "right";

const STEP: Record<Direction, [number, number]> = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };

export type CratesState = {
  width: number;
  height: number;
  /** Row by row: true for a wall. */
  walls: boolean[];
  /** Inside the walls (reachable floor), for drawing the floor only there. */
  inside: boolean[];
  goals: boolean[];
  crates: Set<number>;
  player: number;
  moves: number;
  pushes: number;
  /** Earlier states for undo: where the worker was and which crate moved (from, to). */
  history: Array<{ player: number; crate: [number, number] | null }>;
};

export function parseLevel(map: readonly string[]): CratesState {
  const height = map.length;
  const width = Math.max(...map.map((line) => line.length));
  const size = width * height;
  const walls = Array.from({ length: size }, () => false);
  const goals = Array.from({ length: size }, () => false);
  const crates = new Set<number>();
  let player = 0;
  map.forEach((line, y) => {
    for (let x = 0; x < width; x++) {
      const at = y * width + x;
      const c = line[x] ?? " ";
      if (c === "#") walls[at] = true;
      if (c === "." || c === "*" || c === "+") goals[at] = true;
      if (c === "$" || c === "*") crates.add(at);
      if (c === "@" || c === "+") player = at;
    }
  });
  // The floor the worker can reach (crates don't block it here): drawn as floor.
  const inside = Array.from({ length: size }, () => false);
  const stack = [player];
  inside[player] = true;
  while (stack.length) {
    const at = stack.pop()!;
    const x = at % width, y = (at - x) / width;
    for (const [dx, dy] of Object.values(STEP)) {
      const nx = x + dx, ny = y + dy, next = ny * width + nx;
      if (nx < 0 || ny < 0 || nx >= width || ny >= height || walls[next] || inside[next]) continue;
      inside[next] = true;
      stack.push(next);
    }
  }
  return { width, height, walls, inside, goals, crates, player, moves: 0, pushes: 0, history: [] };
}

/** Walk, or push the crate in front; false when the way is blocked. */
export function move(state: CratesState, direction: Direction): boolean {
  const [dx, dy] = STEP[direction];
  const x = state.player % state.width, y = (state.player - x) / state.width;
  const next = cell(state, x + dx, y + dy);
  if (next === null || state.walls[next]) return false;
  if (state.crates.has(next)) {
    const beyond = cell(state, x + 2 * dx, y + 2 * dy);
    if (beyond === null || state.walls[beyond] || state.crates.has(beyond)) return false;
    state.history.push({ player: state.player, crate: [next, beyond] });
    state.crates.delete(next);
    state.crates.add(beyond);
    state.pushes++;
  } else {
    state.history.push({ player: state.player, crate: null });
  }
  state.player = next;
  state.moves++;
  return true;
}

export function undo(state: CratesState): boolean {
  const last = state.history.pop();
  if (!last) return false;
  if (last.crate) {
    state.crates.delete(last.crate[1]);
    state.crates.add(last.crate[0]);
    state.pushes--;
  }
  state.player = last.player;
  state.moves--;
  return true;
}

export function solved(state: CratesState): boolean {
  for (const crate of state.crates) if (!state.goals[crate]) return false;
  return true;
}

function cell(state: CratesState, x: number, y: number): number | null {
  return x < 0 || y < 0 || x >= state.width || y >= state.height ? null : y * state.width + x;
}
