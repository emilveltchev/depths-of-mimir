/**
 * Procedural Dungeon Generator (BSP-based)
 *
 * Produces a connected roguelike dungeon grid with:
 * - Rooms (varying sizes)
 * - Corridors
 * - Doors at corridor/room junctions
 * - Stairs up/down
 *
 * Tiles (single-character):
 *  - WALL:        '#'
 *  - FLOOR:       '.'
 *  - DOOR:        '+'
 *  - STAIRS_UP:   '<'
 *  - STAIRS_DOWN: '>'
 */

export const TILES = Object.freeze({
  WALL: '#',
  FLOOR: '.',
  DOOR: '+',
  STAIRS_UP: '<',
  STAIRS_DOWN: '>',
});

/**
 * @typedef {{x:number,y:number}} Point
 * @typedef {{x:number,y:number,w:number,h:number}} Rect
 * @typedef {{
 *  width:number,
 *  height:number,
 *  tiles:string[][],
 *  level:number,
 *  rooms:Rect[],
 *  entrance:Point,
 *  exit:Point,
 * }} DungeonMeta
 */

/**
 * Generate a dungeon for the given depth/level.
 *
 * @param {number} level - 1-based dungeon level.
 * @param {{
 *   width?: number,
 *   height?: number,
 *   seed?: number | string,
 *   algorithm?: 'bsp',
 *   returnMeta?: boolean,
 *   padding?: number,
 *   minRoomSize?: number,
 *   maxRoomSize?: number,
 *   splitDepth?: number,
 *   extraConnections?: number,
 * }} [options]
 * @returns {string[][] | DungeonMeta}
 */
export function generateDungeon(level = 1, options = {}) {
  const opts = normalizeOptions(level, options);
  const rng = makeRng(opts.seed);

  // Initialize solid walls
  const tiles = makeGrid(opts.width, opts.height, TILES.WALL);

  // BSP partition
  const root = {
    x: 1,
    y: 1,
    w: opts.width - 2,
    h: opts.height - 2,
    left: null,
    right: null,
    room: null,
  };

  splitBsp(root, opts, rng);

  // Create rooms in leaf nodes
  const rooms = [];
  forEachLeaf(root, (leaf) => {
    const room = createRoomInLeaf(leaf, opts, rng);
    leaf.room = room;
    rooms.push(room);
    carveRect(tiles, room, TILES.FLOOR);
  });

  // Connect rooms along the BSP tree
  connectBsp(root, tiles, rng);

  // Optional additional connections (loops) for later levels
  addExtraConnections(rooms, tiles, opts, rng);

  // Ensure connectivity (safety net)
  ensureAllReachable(rooms, tiles, rng);

  // Place stairs (pick far-apart room floor points)
  const { entrance, exit } = placeStairs(rooms, tiles, rng);

  if (opts.returnMeta) {
    return {
      width: opts.width,
      height: opts.height,
      tiles,
      level: opts.level,
      rooms,
      entrance,
      exit,
    };
  }
  return tiles;
}

/**
 * Convenience: generate and always return meta.
 * @param {number} level
 * @param {Parameters<typeof generateDungeon>[1]} [options]
 * @returns {DungeonMeta}
 */
export function generateDungeonMeta(level = 1, options = {}) {
  return /** @type {DungeonMeta} */ (generateDungeon(level, { ...options, returnMeta: true }));
}

// ----------------------------
// Options / difficulty scaling
// ----------------------------

function normalizeOptions(level, options) {
  const lvl = Math.max(1, Math.floor(level || 1));

  // Difficulty scaling: larger map + more splits + more loops as level increases.
  const baseW = 45;
  const baseH = 27;
  const w = clampOdd(options.width ?? (baseW + lvl * 4), 31, 151);
  const h = clampOdd(options.height ?? (baseH + lvl * 3), 21, 101);

  const minRoomSize = Math.max(5, Math.floor(options.minRoomSize ?? (6 + Math.floor(lvl / 4))));
  const maxRoomSize = Math.max(minRoomSize + 2, Math.floor(options.maxRoomSize ?? (12 + Math.floor(lvl / 2))));

  const padding = Math.max(1, Math.floor(options.padding ?? 1));

  // Depth controls complexity: more partitions = more rooms.
  const splitDepth = Math.max(4, Math.floor(options.splitDepth ?? (5 + Math.floor(lvl / 2))));

  // Loops reduce linearity as level goes up.
  const extraConnections = Math.max(0, Math.floor(options.extraConnections ?? Math.min(6, Math.floor(lvl / 2))));

  return {
    level: lvl,
    width: w,
    height: h,
    seed: options.seed,
    algorithm: options.algorithm ?? 'bsp',
    returnMeta: Boolean(options.returnMeta),
    padding,
    minRoomSize,
    maxRoomSize,
    splitDepth,
    extraConnections,
  };
}

function clampOdd(n, min, max) {
  const clamped = Math.max(min, Math.min(max, Math.floor(n)));
  return clamped % 2 === 0 ? clamped + 1 : clamped;
}

// ---------
// RNG utils
// ---------

function makeRng(seed) {
  // Deterministic RNG: xmur3 + sfc32
  if (seed === undefined || seed === null) {
    // Non-deterministic fallback
    return {
      float: () => Math.random(),
      int: (min, max) => min + Math.floor(Math.random() * (max - min + 1)),
      pick: (arr) => arr[Math.floor(Math.random() * arr.length)],
      shuffle: (arr) => {
        for (let i = arr.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [arr[i], arr[j]] = [arr[j], arr[i]];
        }
        return arr;
      },
    };
  }

  const str = String(seed);
  const seedFn = xmur3(str);
  const a = seedFn();
  const b = seedFn();
  const c = seedFn();
  const d = seedFn();
  const rand = sfc32(a, b, c, d);

  return {
    float: () => rand(),
    int: (min, max) => min + Math.floor(rand() * (max - min + 1)),
    pick: (arr) => arr[Math.floor(rand() * arr.length)],
    shuffle: (arr) => {
      for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
      }
      return arr;
    },
  };
}

function xmur3(str) {
  let h = 1779033703 ^ str.length;
  for (let i = 0; i < str.length; i++) {
    h = Math.imul(h ^ str.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  return function () {
    h = Math.imul(h ^ (h >>> 16), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    h ^= h >>> 16;
    return h >>> 0;
  };
}

function sfc32(a, b, c, d) {
  return function () {
    a >>>= 0;
    b >>>= 0;
    c >>>= 0;
    d >>>= 0;
    let t = (a + b) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    d = (d + 1) | 0;
    t = (t + d) | 0;
    c = (c + t) | 0;
    return (t >>> 0) / 4294967296;
  };
}

// ---------
// Grid util
// ---------

function makeGrid(w, h, fill) {
  const grid = new Array(h);
  for (let y = 0; y < h; y++) {
    const row = new Array(w);
    row.fill(fill);
    grid[y] = row;
  }
  return grid;
}

function inBounds(tiles, x, y) {
  return y >= 0 && y < tiles.length && x >= 0 && x < tiles[0].length;
}

function getTile(tiles, x, y) {
  if (!inBounds(tiles, x, y)) return TILES.WALL;
  return tiles[y][x];
}

function setTile(tiles, x, y, v) {
  if (inBounds(tiles, x, y)) tiles[y][x] = v;
}

function carveRect(tiles, rect, value) {
  for (let y = rect.y; y < rect.y + rect.h; y++) {
    for (let x = rect.x; x < rect.x + rect.w; x++) {
      setTile(tiles, x, y, value);
    }
  }
}

// ----
// BSP
// ----

function splitBsp(node, opts, rng, depth = 0) {
  if (depth >= opts.splitDepth) return;

  const canSplitH = node.h >= opts.minRoomSize * 2 + opts.padding * 2 + 4;
  const canSplitV = node.w >= opts.minRoomSize * 2 + opts.padding * 2 + 4;
  if (!canSplitH && !canSplitV) return;

  // Choose split orientation: bias along longer dimension.
  let splitVertical;
  if (canSplitV && canSplitH) {
    splitVertical = node.w > node.h ? true : node.h > node.w ? false : rng.float() < 0.5;
  } else {
    splitVertical = canSplitV;
  }

  if (splitVertical) {
    const min = opts.minRoomSize + opts.padding + 2;
    const max = node.w - (opts.minRoomSize + opts.padding + 2);
    if (max <= min) return;
    const cut = rng.int(min, max);
    node.left = { x: node.x, y: node.y, w: cut, h: node.h, left: null, right: null, room: null };
    node.right = { x: node.x + cut, y: node.y, w: node.w - cut, h: node.h, left: null, right: null, room: null };
  } else {
    const min = opts.minRoomSize + opts.padding + 2;
    const max = node.h - (opts.minRoomSize + opts.padding + 2);
    if (max <= min) return;
    const cut = rng.int(min, max);
    node.left = { x: node.x, y: node.y, w: node.w, h: cut, left: null, right: null, room: null };
    node.right = { x: node.x, y: node.y + cut, w: node.w, h: node.h - cut, left: null, right: null, room: null };
  }

  // Slight randomness to stop over-splitting sometimes.
  const stopChance = Math.min(0.35, 0.10 + depth * 0.03);
  if (rng.float() < stopChance) return;

  splitBsp(node.left, opts, rng, depth + 1);
  splitBsp(node.right, opts, rng, depth + 1);
}

function forEachLeaf(node, fn) {
  if (!node.left && !node.right) {
    fn(node);
    return;
  }
  if (node.left) forEachLeaf(node.left, fn);
  if (node.right) forEachLeaf(node.right, fn);
}

function createRoomInLeaf(leaf, opts, rng) {
  const pad = opts.padding;
  const maxW = Math.min(opts.maxRoomSize, leaf.w - pad * 2);
  const maxH = Math.min(opts.maxRoomSize, leaf.h - pad * 2);
  const minW = Math.min(opts.minRoomSize, maxW);
  const minH = Math.min(opts.minRoomSize, maxH);

  const w = rng.int(minW, Math.max(minW, maxW));
  const h = rng.int(minH, Math.max(minH, maxH));

  const x = rng.int(leaf.x + pad, leaf.x + Math.max(pad, leaf.w - pad - w));
  const y = rng.int(leaf.y + pad, leaf.y + Math.max(pad, leaf.h - pad - h));

  return { x, y, w, h };
}

function roomCenter(room) {
  return {
    x: Math.floor(room.x + room.w / 2),
    y: Math.floor(room.y + room.h / 2),
  };
}

function pickRoom(node, rng) {
  // Return a room from this subtree.
  const rooms = [];
  forEachLeaf(node, (leaf) => {
    if (leaf.room) rooms.push(leaf.room);
  });
  return rooms.length ? rng.pick(rooms) : null;
}

function connectBsp(node, tiles, rng) {
  if (!node.left || !node.right) return;

  connectBsp(node.left, tiles, rng);
  connectBsp(node.right, tiles, rng);

  const r1 = pickRoom(node.left, rng);
  const r2 = pickRoom(node.right, rng);
  if (!r1 || !r2) return;

  const c1 = roomCenter(r1);
  const c2 = roomCenter(r2);

  carveCorridorWithDoors(tiles, c1, c2, rng);
}

// ---------------------------
// Corridors + door placement
// ---------------------------

function carveCorridorWithDoors(tiles, a, b, rng) {
  // L-shaped corridor; randomize bend order.
  const horizFirst = rng.float() < 0.5;

  if (horizFirst) {
    carveLine(tiles, a.x, a.y, b.x, a.y);
    carveLine(tiles, b.x, a.y, b.x, b.y);
  } else {
    carveLine(tiles, a.x, a.y, a.x, b.y);
    carveLine(tiles, a.x, b.y, b.x, b.y);
  }

  // Place doors at corridor/room boundaries near endpoints.
  maybePlaceDoorAtJunction(tiles, a);
  maybePlaceDoorAtJunction(tiles, b);
}

function carveLine(tiles, x1, y1, x2, y2) {
  const dx = Math.sign(x2 - x1);
  const dy = Math.sign(y2 - y1);

  let x = x1;
  let y = y1;
  setTile(tiles, x, y, TILES.FLOOR);

  while (x !== x2 || y !== y2) {
    if (x !== x2) x += dx;
    else if (y !== y2) y += dy;
    setTile(tiles, x, y, TILES.FLOOR);
  }
}

function maybePlaceDoorAtJunction(tiles, p) {
  // We want a door where a corridor enters a room: a floor tile with
  // two opposite floors and two opposite walls (a choke point).
  // Search in a small radius around p.
  const candidates = [];
  for (let oy = -2; oy <= 2; oy++) {
    for (let ox = -2; ox <= 2; ox++) {
      const x = p.x + ox;
      const y = p.y + oy;
      if (!inBounds(tiles, x, y)) continue;
      if (tiles[y][x] !== TILES.FLOOR) continue;

      // Skip if already stairs.
      if (tiles[y][x] === TILES.STAIRS_UP || tiles[y][x] === TILES.STAIRS_DOWN) continue;

      const n = getTile(tiles, x, y - 1);
      const s = getTile(tiles, x, y + 1);
      const w = getTile(tiles, x - 1, y);
      const e = getTile(tiles, x + 1, y);

      const nsFloors = isWalkable(n) && isWalkable(s);
      const weWalls = isWall(w) && isWall(e);

      const weFloors = isWalkable(w) && isWalkable(e);
      const nsWalls = isWall(n) && isWall(s);

      if ((nsFloors && weWalls) || (weFloors && nsWalls)) {
        candidates.push({ x, y });
      }
    }
  }

  if (candidates.length) {
    const d = candidates[Math.floor(candidates.length / 2)];
    setTile(tiles, d.x, d.y, TILES.DOOR);
  }
}

function isWall(t) {
  return t === TILES.WALL;
}

function isWalkable(t) {
  return t === TILES.FLOOR || t === TILES.DOOR || t === TILES.STAIRS_UP || t === TILES.STAIRS_DOWN;
}

// ------------------
// Extra connections
// ------------------

function addExtraConnections(rooms, tiles, opts, rng) {
  if (opts.extraConnections <= 0 || rooms.length < 3) return;

  // Connect random room pairs to create loops.
  for (let i = 0; i < opts.extraConnections; i++) {
    const r1 = rng.pick(rooms);
    const r2 = rng.pick(rooms);
    if (r1 === r2) continue;
    const c1 = roomCenter(r1);
    const c2 = roomCenter(r2);
    carveCorridorWithDoors(tiles, c1, c2, rng);
  }
}

// -----------------------
// Connectivity guarantee
// -----------------------

function ensureAllReachable(rooms, tiles, rng) {
  if (!rooms.length) return;

  // Pick a start point in the first room.
  const start = randomPointInRoom(rooms[0], rng);
  let reachable = flood(tiles, start.x, start.y);

  // Try to connect unreachable rooms by tunneling from nearest reachable tile.
  let guard = 0;
  while (reachable.count < countWalkable(tiles) && guard++ < 200) {
    const target = findUnreachableRoomPoint(rooms, reachable.visited, rng);
    if (!target) break;

    const from = findNearestReachable(tiles, reachable.visited, target);
    if (!from) break;

    carveCorridorWithDoors(tiles, from, target, rng);
    reachable = flood(tiles, start.x, start.y);
  }
}

function countWalkable(tiles) {
  let c = 0;
  for (let y = 0; y < tiles.length; y++) {
    for (let x = 0; x < tiles[0].length; x++) {
      if (isWalkable(tiles[y][x])) c++;
    }
  }
  return c;
}

function flood(tiles, sx, sy) {
  const h = tiles.length;
  const w = tiles[0].length;
  const visited = new Array(h);
  for (let y = 0; y < h; y++) visited[y] = new Array(w).fill(false);

  const q = [{ x: sx, y: sy }];
  visited[sy][sx] = true;
  let count = 1;

  while (q.length) {
    const p = q.shift();
    const neigh = [
      { x: p.x + 1, y: p.y },
      { x: p.x - 1, y: p.y },
      { x: p.x, y: p.y + 1 },
      { x: p.x, y: p.y - 1 },
    ];
    for (const n of neigh) {
      if (!inBounds(tiles, n.x, n.y)) continue;
      if (visited[n.y][n.x]) continue;
      if (!isWalkable(tiles[n.y][n.x])) continue;
      visited[n.y][n.x] = true;
      count++;
      q.push(n);
    }
  }

  return { visited, count };
}

function randomPointInRoom(room, rng) {
  return {
    x: rng.int(room.x + 1, room.x + room.w - 2),
    y: rng.int(room.y + 1, room.y + room.h - 2),
  };
}

function findUnreachableRoomPoint(rooms, visited, rng) {
  const candidates = [];
  for (const r of rooms) {
    const p = {
      x: Math.floor(r.x + r.w / 2),
      y: Math.floor(r.y + r.h / 2),
    };
    if (visited[p.y]?.[p.x]) continue;
    candidates.push(p);
  }
  return candidates.length ? rng.pick(candidates) : null;
}

function findNearestReachable(tiles, visited, target) {
  // Scan a window expanding around the target until we find reachable.
  const maxR = Math.max(tiles.length, tiles[0].length);
  for (let r = 1; r < maxR; r++) {
    for (let oy = -r; oy <= r; oy++) {
      for (let ox = -r; ox <= r; ox++) {
        // perimeter only
        if (Math.abs(ox) !== r && Math.abs(oy) !== r) continue;
        const x = target.x + ox;
        const y = target.y + oy;
        if (!inBounds(tiles, x, y)) continue;
        if (!visited[y][x]) continue;
        if (!isWalkable(tiles[y][x])) continue;
        return { x, y };
      }
    }
  }
  return null;
}

// ------
// Stairs
// ------

function placeStairs(rooms, tiles, rng) {
  // Pick two rooms far apart by center distance.
  let best = null;
  for (let i = 0; i < rooms.length; i++) {
    for (let j = i + 1; j < rooms.length; j++) {
      const a = roomCenter(rooms[i]);
      const b = roomCenter(rooms[j]);
      const d = (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
      if (!best || d > best.d) best = { i, j, d };
    }
  }

  const rA = best ? rooms[best.i] : rooms[0];
  const rB = best ? rooms[best.j] : rooms[Math.min(1, rooms.length - 1)];

  const entrance = randomPointInRoom(rA, rng);
  const exit = randomPointInRoom(rB, rng);

  setTile(tiles, entrance.x, entrance.y, TILES.STAIRS_UP);
  setTile(tiles, exit.x, exit.y, TILES.STAIRS_DOWN);

  return { entrance, exit };
}
