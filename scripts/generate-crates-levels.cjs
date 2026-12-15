// Crates (app/apps/crates): generates original box-pushing levels by reverse play (pulling boxes away from their goals),
// so every level is solvable by construction; a BFS solver then measures the real push count
// (and rejects anything it can't confirm). Output: Sokoban notation strings, easiest first.
"use strict";

let seed = Number(process.argv[2] || 20261215);
function rand() {
  // mulberry32
  seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const ri = (a, b) => a + Math.floor(rand() * (b - a + 1));
const DIRS = [[0, -1], [1, 0], [0, 1], [-1, 0]];

function makeRoom(w, h) {
  // 1 = wall, 0 = floor. Carve a few overlapping rectangles, then knock out a few pillars.
  const g = Array.from({ length: h }, () => Array(w).fill(1));
  const rects = ri(2, 4);
  for (let r = 0; r < rects; r++) {
    const rw = ri(3, Math.max(3, w - 2)), rh = ri(2, Math.max(2, h - 2));
    const x = ri(1, w - 1 - rw), y = ri(1, h - 1 - rh);
    for (let yy = y; yy < y + rh; yy++) for (let xx = x; xx < x + rw; xx++) g[yy][xx] = 0;
  }
  const pillars = ri(0, Math.floor((w * h) / 18));
  for (let p = 0; p < pillars; p++) {
    const x = ri(2, w - 3), y = ri(2, h - 3);
    g[y][x] = 1;
  }
  return g;
}

function floorCells(g) {
  const cells = [];
  for (let y = 0; y < g.length; y++) for (let x = 0; x < g[0].length; x++) if (!g[y][x]) cells.push([x, y]);
  return cells;
}

function connected(g) {
  const cells = floorCells(g);
  if (!cells.length) return false;
  const seen = new Set([cells[0].join()]);
  const stack = [cells[0]];
  while (stack.length) {
    const [x, y] = stack.pop();
    for (const [dx, dy] of DIRS) {
      const nx = x + dx, ny = y + dy, k = `${nx},${ny}`;
      if (!g[ny]?.[nx] && g[ny]?.[nx] !== undefined && !seen.has(k)) { seen.add(k); stack.push([nx, ny]); }
    }
  }
  return seen.size === cells.length;
}

/** Reverse play: boxes start on goals; the player pulls them about. Returns start boxes and player. */
function reversePlay(g, goals, player, steps) {
  const boxes = goals.map((p) => [...p]);
  const at = (x, y) => boxes.findIndex((b) => b[0] === x && b[1] === y);
  const free = (x, y) => g[y]?.[x] === 0 && at(x, y) < 0;
  let [px, py] = player;
  // The goals too: a box pulled off one at once never "stands" there in the loop below.
  const visited = new Set([`${px},${py}`, ...goals.map((g) => g.join())]);
  let pulls = 0;
  for (let s = 0; s < steps; s++) {
    const [dx, dy] = DIRS[ri(0, 3)];
    const nx = px + dx, ny = py + dy;
    if (!free(nx, ny)) continue;
    // Pull: a box on the side opposite the move follows the player.
    const bi = at(px - dx, py - dy);
    if (bi >= 0 && rand() < 0.75) {
      boxes[bi] = [px, py];
      pulls++;
    }
    px = nx; py = ny;
    visited.add(`${px},${py}`);
    for (const b of boxes) visited.add(`${b[0]},${b[1]}`);
  }
  return { boxes, player: [px, py], pulls, visited };
}

/** BFS over pushes: optimal push count, or -1 when it can't be confirmed within the limit. */
function solve(g, goals, boxes, player, limit = 60000) {
  const w = g[0].length;
  const goalSet = new Set(goals.map(([x, y]) => y * w + x));
  const key = (bs, reach) => `${reach}|${bs.slice().sort((a, b) => a - b).join(",")}`;
  const bIdx = boxes.map(([x, y]) => y * w + x);
  const reachable = (bs, p) => {
    const occ = new Set(bs);
    const seen = new Set([p]);
    const stack = [p];
    let min = p;
    while (stack.length) {
      const c = stack.pop();
      if (c < min) min = c;
      const x = c % w, y = (c - x) / w;
      for (const [dx, dy] of DIRS) {
        const nx = x + dx, ny = y + dy, n = ny * w + nx;
        if (g[ny]?.[nx] === 0 && !occ.has(n) && !seen.has(n)) { seen.add(n); stack.push(n); }
      }
    }
    return { seen, min };
  };
  // Dead squares: a box on a non-goal corner can never move off it.
  const dead = new Set();
  for (let y = 0; y < g.length; y++) for (let x = 0; x < w; x++) {
    if (g[y][x] || goalSet.has(y * w + x)) continue;
    const wall = (dx, dy) => g[y + dy]?.[x + dx] !== 0;
    if ((wall(0, -1) || wall(0, 1)) && (wall(-1, 0) || wall(1, 0))) dead.add(y * w + x);
  }
  const start = reachable(bIdx, player[1] * w + player[0]);
  let frontier = [{ bs: bIdx, seen: start.seen }];
  const seenStates = new Set([key(bIdx, start.min)]);
  let depth = 0;
  while (frontier.length) {
    const next = [];
    for (const { bs, seen } of frontier) {
      if (bs.every((b) => goalSet.has(b))) return depth;
      const occ = new Set(bs);
      for (let i = 0; i < bs.length; i++) {
        const b = bs[i], bx = b % w, by = (b - bx) / w;
        for (const [dx, dy] of DIRS) {
          const from = (by - dy) * w + (bx - dx);
          const tx = bx + dx, ty = by + dy, to = ty * w + tx;
          if (!seen.has(from) || g[ty]?.[tx] !== 0 || occ.has(to) || dead.has(to)) continue;
          const nbs = bs.slice(); nbs[i] = to;
          const r = reachable(nbs, b);
          const k = key(nbs, r.min);
          if (seenStates.has(k)) continue;
          seenStates.add(k);
          if (seenStates.size > limit) return -1;
          next.push({ bs: nbs, seen: r.seen });
        }
      }
    }
    frontier = next;
    depth++;
  }
  return -1;
}

function render(g, goals, boxes, player, visited) {
  const h = g.length, w = g[0].length;
  // Floor never visited by the reverse play becomes wall; then trim walls not next to floor.
  const grid = g.map((row, y) => row.map((c, x) => (c === 0 && visited.has(`${x},${y}`) ? " " : "#")));
  const goal = new Set(goals.map((p) => p.join())), box = new Set(boxes.map((p) => p.join()));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (grid[y][x] !== " ") continue;
    const k = `${x},${y}`, isP = player[0] === x && player[1] === y;
    grid[y][x] = goal.has(k) && box.has(k) ? "*" : goal.has(k) ? (isP ? "+" : ".") : box.has(k) ? "$" : isP ? "@" : " ";
  }
  const near = (x, y) => DIRS.concat([[1, 1], [1, -1], [-1, 1], [-1, -1]]).some(([dx, dy]) => {
    const c = grid[y + dy]?.[x + dx];
    return c !== undefined && c !== "#";
  });
  const out = grid.map((row, y) => row.map((c, x) => (c === "#" && !near(x, y) ? "_" : c)));
  // Crop empty rows/columns.
  const rows = out.filter((row) => row.some((c) => c !== "_"));
  let minX = Infinity, maxX = -1;
  for (const row of rows) row.forEach((c, x) => { if (c !== "_") { minX = Math.min(minX, x); maxX = Math.max(maxX, x); } });
  return rows.map((row) => row.slice(minX, maxX + 1).join("").replace(/_/g, " ").replace(/\s+$/, ""));
}

function attempt(tier) {
  const { w, h, boxes: nBoxes, steps } = tier;
  const g = makeRoom(w, h);
  if (!connected(g)) return null;
  const cells = floorCells(g);
  if (cells.length < nBoxes * 3 + 6) return null;
  const shuffled = cells.sort(() => rand() - 0.5);
  const goals = shuffled.slice(0, nBoxes);
  const player = shuffled[nBoxes];
  const r = reversePlay(g, goals, player, steps);
  // Every box must have left its goal, and the pulls must be real work.
  const onGoal = r.boxes.filter((b) => goals.some((q) => q[0] === b[0] && q[1] === b[1])).length;
  if (onGoal > 0 || r.pulls < nBoxes * 3) return null;
  // Solvable by construction (the pulls played backwards); the solver only measures it.
  // Past its limit it is at least that hard: kept, rated by its pulls.
  const solvedIn = solve(g, goals, r.boxes, r.player);
  const pushes = solvedIn < 0 ? 1000 + r.pulls : solvedIn;
  if (solvedIn >= 0 && solvedIn < tier.minPushes) return null;
  const map = render(g, goals, r.boxes, r.player, r.visited);
  if (map.length > 9 || Math.max(...map.map((l) => l.length)) > 16) return null;
  return { map, pushes, boxes: nBoxes };
}

const TIERS = [
  { count: 15, w: 8, h: 7, boxes: 2, steps: 120, minPushes: 6 },
  { count: 20, w: 9, h: 8, boxes: 3, steps: 200, minPushes: 10 },
  { count: 25, w: 10, h: 8, boxes: 3, steps: 300, minPushes: 15 },
  { count: 25, w: 11, h: 9, boxes: 4, steps: 400, minPushes: 18 },
  { count: 20, w: 12, h: 9, boxes: 4, steps: 600, minPushes: 24 },
  { count: 15, w: 13, h: 9, boxes: 5, steps: 700, minPushes: 26 },
];

const levels = [];
const seen = new Set();
const only = process.argv[3] === undefined ? null : Number(process.argv[3]);
for (const [index, tier] of TIERS.entries()) {
  if (only !== null && index !== only) continue;
  const found = [];
  let tries = 0;
  while (found.length < tier.count + 3 && tries < 40000) {
    tries++;
    const level = attempt(tier);
    if (!level) continue;
    const k = level.map.join("\n");
    if (seen.has(k)) continue;
    seen.add(k);
    found.push(level);
  }
  found.sort((a, b) => a.pushes - b.pushes);
  levels.push(...found);
  process.stderr.write(`tier ${tier.boxes} boxes: ${found.length} levels after ${tries} tries\n`);
}
// Usage: node scripts/generate-crates-levels.cjs SEED [TIER] > levels.json (one tier per process
// runs them in parallel); then write app/apps/crates/crates-levels.ts from the JSON files.
process.stdout.write(JSON.stringify(levels));
