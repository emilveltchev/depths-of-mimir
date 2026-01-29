// sprites.js
// Programmatic 16x16 pixel-art sprite sheet + animation + particles.
// No external images.

/* eslint-disable no-mixed-operators */

// ---------- Canvas helpers ----------
function createCanvas(w, h) {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  if (typeof document !== 'undefined') {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    return c;
  }
  throw new Error('No OffscreenCanvas or DOM canvas available.');
}

function ctx2d(canvas) {
  const ctx = canvas.getContext('2d');
  // crisp pixels
  ctx.imageSmoothingEnabled = false;
  return ctx;
}

function clear(ctx, w, h) {
  ctx.clearRect(0, 0, w, h);
}

function px(ctx, x, y, color) {
  ctx.fillStyle = color;
  ctx.fillRect(x | 0, y | 0, 1, 1);
}

function rect(ctx, x, y, w, h, color) {
  ctx.fillStyle = color;
  ctx.fillRect(x | 0, y | 0, w | 0, h | 0);
}

function strokeRect(ctx, x, y, w, h, color) {
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
}

// Deterministic PRNG for tile variants.
function mulberry32(seed) {
  let a = seed >>> 0;
  return function rand() {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clamp01(v) { return v < 0 ? 0 : v > 1 ? 1 : v; }

// ---------- Palette (dark fantasy) ----------
export const PALETTE = Object.freeze({
  // neutrals
  void: 'rgba(0,0,0,0)',
  ink: '#0b0d10',
  shadow: '#141922',
  stone0: '#1f2430',
  stone1: '#2b3242',
  stone2: '#3a435a',
  stone3: '#56627a',
  bone0: '#c9c2b3',
  bone1: '#a49c8f',
  cloth: '#5c3a4b',
  leather: '#5a3b23',
  wood0: '#3a2819',
  wood1: '#5a3d24',
  steel0: '#7a879a',
  steel1: '#b7c2d6',
  gold0: '#7a5a1f',
  gold1: '#d2b15a',
  // accents
  blood0: '#4a0f13',
  blood1: '#9a1f28',
  acid0: '#145a2b',
  acid1: '#37b05d',
  magic0: '#2a114a',
  magic1: '#7a3cff',
  magic2: '#c08cff',
  fire0: '#5a1c0a',
  fire1: '#d24b1f',
  fire2: '#ffd07a',
});

// ---------- Atlas packing ----------
const TILE = 16;

class Atlas {
  constructor(cols) {
    this.cols = cols;
    this.entries = new Map();
    this.count = 0;
  }

  add(id) {
    if (this.entries.has(id)) throw new Error(`Duplicate sprite id: ${id}`);
    const i = this.count++;
    const col = i % this.cols;
    const row = (i / this.cols) | 0;
    const sx = col * TILE;
    const sy = row * TILE;
    this.entries.set(id, { id, sx, sy, w: TILE, h: TILE, i, col, row });
    return this.entries.get(id);
  }

  get(id) {
    const e = this.entries.get(id);
    if (!e) throw new Error(`Unknown sprite id: ${id}`);
    return e;
  }

  size() {
    const rows = Math.ceil(this.count / this.cols);
    return { w: this.cols * TILE, h: rows * TILE, rows, cols: this.cols };
  }
}

// ---------- Sprite drawing primitives ----------
function ditherNoise(ctx, seed, amount, colors) {
  const rand = mulberry32(seed);
  const n = (amount | 0);
  for (let i = 0; i < n; i++) {
    const x = (rand() * 16) | 0;
    const y = (rand() * 16) | 0;
    const c = colors[(rand() * colors.length) | 0];
    px(ctx, x, y, c);
  }
}

function drawStoneTile(ctx, seed) {
  rect(ctx, 0, 0, 16, 16, PALETTE.stone1);
  // chunky blocks
  const rand = mulberry32(seed);
  for (let i = 0; i < 6; i++) {
    const x = (rand() * 14) | 0;
    const y = (rand() * 14) | 0;
    const w = 2 + ((rand() * 6) | 0);
    const h = 2 + ((rand() * 5) | 0);
    rect(ctx, x, y, w, h, rand() < 0.5 ? PALETTE.stone2 : PALETTE.stone0);
  }
  // cracks
  for (let i = 0; i < 10; i++) {
    const x = (rand() * 16) | 0;
    const y = (rand() * 16) | 0;
    px(ctx, x, y, PALETTE.shadow);
  }
  // edge shading
  for (let x = 0; x < 16; x++) px(ctx, x, 0, PALETTE.stone0);
  for (let y = 0; y < 16; y++) px(ctx, 0, y, PALETTE.stone0);
}

function drawFloorTile(ctx, seed) {
  rect(ctx, 0, 0, 16, 16, PALETTE.stone0);
  const rand = mulberry32(seed);
  // subtle pattern
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      const v = rand();
      if (v < 0.05) px(ctx, x, y, PALETTE.stone2);
      else if (v < 0.08) px(ctx, x, y, PALETTE.stone1);
    }
  }
  // occasional tile seam
  if (rand() < 0.5) {
    const seamY = 8 + ((rand() * 4) | 0) - 2;
    for (let x = 0; x < 16; x++) px(ctx, x, seamY, PALETTE.shadow);
  } else {
    const seamX = 8 + ((rand() * 4) | 0) - 2;
    for (let y = 0; y < 16; y++) px(ctx, seamX, y, PALETTE.shadow);
  }
}

function drawDoor(ctx, open) {
  clear(ctx, 16, 16);
  // stone frame
  rect(ctx, 2, 1, 12, 14, PALETTE.stone2);
  rect(ctx, 3, 2, 10, 12, PALETTE.stone1);
  // opening / door
  if (open) {
    rect(ctx, 5, 4, 6, 10, PALETTE.ink);
    // floor threshold
    rect(ctx, 4, 13, 8, 2, PALETTE.stone0);
  } else {
    rect(ctx, 5, 4, 6, 10, PALETTE.wood1);
    // planks
    for (let y = 5; y < 14; y += 2) {
      for (let x = 5; x < 11; x++) px(ctx, x, y, PALETTE.wood0);
    }
    // handle
    px(ctx, 10, 9, PALETTE.gold1);
    px(ctx, 10, 10, PALETTE.gold0);
  }
  // grime
  ditherNoise(ctx, open ? 1001 : 1002, 18, [PALETTE.shadow, PALETTE.stone0]);
}

function drawStairs(ctx, dir /* 'up'|'down' */) {
  clear(ctx, 16, 16);
  rect(ctx, 0, 0, 16, 16, PALETTE.stone0);
  // stairwell
  rect(ctx, 3, 3, 10, 10, PALETTE.stone1);
  for (let i = 0; i < 5; i++) {
    rect(ctx, 4, 4 + i * 2, 8, 1, PALETTE.stone2);
  }
  // arrow hint
  if (dir === 'up') {
    px(ctx, 8, 4, PALETTE.bone0);
    px(ctx, 7, 5, PALETTE.bone0);
    px(ctx, 9, 5, PALETTE.bone0);
    rect(ctx, 8, 5, 1, 4, PALETTE.bone0);
  } else {
    rect(ctx, 8, 7, 1, 4, PALETTE.bone0);
    px(ctx, 7, 10, PALETTE.bone0);
    px(ctx, 9, 10, PALETTE.bone0);
    px(ctx, 8, 11, PALETTE.bone0);
  }
}

function drawPlayer(ctx, dir /*0 up,1 right,2 down,3 left*/, frame /*0|1*/, attacking) {
  clear(ctx, 16, 16);
  // shadow
  rect(ctx, 5, 13, 6, 2, 'rgba(0,0,0,0.35)');

  const body = PALETTE.cloth;
  const hood = PALETTE.shadow;
  const skin = PALETTE.bone1;
  const metal = PALETTE.steel0;

  // bob
  const bob = frame === 1 ? 1 : 0;

  // torso
  rect(ctx, 6, 6 + bob, 4, 5, body);
  // head
  rect(ctx, 6, 3 + bob, 4, 3, hood);
  px(ctx, 7, 4 + bob, skin);
  px(ctx, 8, 4 + bob, skin);

  // legs
  rect(ctx, 6, 11 + bob, 2, 2, PALETTE.leather);
  rect(ctx, 8, 11 + bob, 2, 2, PALETTE.leather);

  // arms + facing hints
  if (dir === 0) {
    // up
    rect(ctx, 5, 7 + bob, 1, 3, body);
    rect(ctx, 10, 7 + bob, 1, 3, body);
    // back cloak
    px(ctx, 7, 8 + bob, PALETTE.shadow);
    px(ctx, 8, 8 + bob, PALETTE.shadow);
  } else if (dir === 2) {
    // down
    rect(ctx, 5, 7 + bob, 1, 3, body);
    rect(ctx, 10, 7 + bob, 1, 3, body);
    // eyes
    px(ctx, 7, 4 + bob, PALETTE.ink);
    px(ctx, 8, 4 + bob, PALETTE.ink);
  } else if (dir === 1) {
    // right
    rect(ctx, 10, 7 + bob, 1, 3, body);
    rect(ctx, 5, 7 + bob, 1, 3, hood);
    px(ctx, 8, 4 + bob, PALETTE.ink);
  } else {
    // left
    rect(ctx, 5, 7 + bob, 1, 3, body);
    rect(ctx, 10, 7 + bob, 1, 3, hood);
    px(ctx, 7, 4 + bob, PALETTE.ink);
  }

  // weapon
  if (attacking) {
    if (dir === 0) {
      rect(ctx, 7, 1, 2, 3, metal);
      rect(ctx, 8, 1, 1, 6, PALETTE.steel1);
    } else if (dir === 2) {
      rect(ctx, 7, 9, 2, 3, metal);
      rect(ctx, 8, 8, 1, 7, PALETTE.steel1);
    } else if (dir === 1) {
      rect(ctx, 11, 7, 4, 1, PALETTE.steel1);
      rect(ctx, 11, 6, 1, 3, metal);
    } else {
      rect(ctx, 1, 7, 4, 1, PALETTE.steel1);
      rect(ctx, 4, 6, 1, 3, metal);
    }
  } else {
    // sheathed dagger hint
    px(ctx, 9, 10 + bob, metal);
    px(ctx, 10, 11 + bob, PALETTE.steel1);
  }
}

function drawEnemyBase(ctx, seed, colors, frame, extras) {
  clear(ctx, 16, 16);
  rect(ctx, 5, 13, 6, 2, 'rgba(0,0,0,0.35)');
  const bob = frame ? 1 : 0;

  // body blob
  rect(ctx, 6, 6 + bob, 4, 5, colors.body);
  rect(ctx, 6, 4 + bob, 4, 2, colors.body2 || colors.body);

  // face
  px(ctx, 7, 5 + bob, colors.eye);
  px(ctx, 8, 5 + bob, colors.eye);

  // accents
  ditherNoise(ctx, seed, 10, [colors.shade, colors.body, colors.body2 || colors.body]);
  if (extras) extras(ctx, bob);
}

function drawGoblin(ctx, frame) {
  drawEnemyBase(ctx, 2001, {
    body: PALETTE.acid0,
    body2: PALETTE.acid1,
    eye: PALETTE.ink,
    shade: PALETTE.shadow,
  }, frame, (c, bob) => {
    // ears
    px(c, 5, 5 + bob, PALETTE.acid1);
    px(c, 10, 5 + bob, PALETTE.acid1);
    // dagger
    rect(c, 10, 9 + bob, 3, 1, PALETTE.steel1);
    px(c, 10, 8 + bob, PALETTE.steel0);
  });
}

function drawSkeleton(ctx, frame) {
  drawEnemyBase(ctx, 2002, {
    body: PALETTE.bone1,
    body2: PALETTE.bone0,
    eye: PALETTE.ink,
    shade: PALETTE.stone0,
  }, frame, (c, bob) => {
    // ribs
    for (let x = 6; x <= 9; x++) px(c, x, 8 + bob, PALETTE.bone0);
    // sword
    rect(c, 3, 7 + bob, 3, 1, PALETTE.steel1);
    rect(c, 4, 6 + bob, 1, 3, PALETTE.steel0);
  });
}

function drawSlime(ctx, frame) {
  clear(ctx, 16, 16);
  rect(ctx, 5, 13, 6, 2, 'rgba(0,0,0,0.35)');
  const wob = frame ? 1 : 0;
  rect(ctx, 4 - wob, 8, 8 + wob * 2, 5, PALETTE.magic0);
  rect(ctx, 5 - wob, 6, 6 + wob * 2, 3, PALETTE.magic1);
  px(ctx, 6, 8, PALETTE.magic2);
  px(ctx, 9, 8, PALETTE.magic2);
  // drip
  if (frame) px(ctx, 8, 13, PALETTE.magic1);
}

function drawBat(ctx, frame) {
  clear(ctx, 16, 16);
  const wing = frame ? 1 : 0;
  rect(ctx, 6, 7, 4, 4, PALETTE.shadow);
  // wings
  rect(ctx, 2, 7 - wing, 4, 2 + wing * 2, PALETTE.stone0);
  rect(ctx, 10, 7 - wing, 4, 2 + wing * 2, PALETTE.stone0);
  px(ctx, 7, 8, PALETTE.blood1);
  px(ctx, 8, 8, PALETTE.blood1);
  rect(ctx, 5, 11, 6, 2, 'rgba(0,0,0,0.2)');
}

function drawCultMage(ctx, frame) {
  drawEnemyBase(ctx, 2005, {
    body: PALETTE.magic0,
    body2: PALETTE.cloth,
    eye: PALETTE.magic2,
    shade: PALETTE.shadow,
  }, frame, (c, bob) => {
    // staff
    rect(c, 11, 4 + bob, 1, 9, PALETTE.wood1);
    px(c, 10, 5 + bob, PALETTE.wood0);
    px(c, 12, 5 + bob, PALETTE.wood0);
    // orb
    px(c, 11, 3 + bob, PALETTE.magic2);
    px(c, 11, 2 + bob, PALETTE.magic1);
  });
}

function drawItem(ctx, kind) {
  clear(ctx, 16, 16);
  if (kind === 'sword') {
    rect(ctx, 8, 2, 1, 10, PALETTE.steel1);
    rect(ctx, 7, 3, 1, 8, PALETTE.steel0);
    rect(ctx, 6, 10, 5, 1, PALETTE.gold1);
    rect(ctx, 8, 11, 1, 3, PALETTE.wood1);
    px(ctx, 8, 14, PALETTE.wood0);
  } else if (kind === 'axe') {
    rect(ctx, 8, 3, 1, 11, PALETTE.wood1);
    rect(ctx, 7, 2, 3, 3, PALETTE.steel1);
    px(ctx, 6, 3, PALETTE.steel0);
    px(ctx, 10, 3, PALETTE.steel0);
  } else if (kind === 'potion_red') {
    rect(ctx, 6, 6, 4, 7, PALETTE.blood1);
    rect(ctx, 7, 7, 2, 5, PALETTE.fire2);
    rect(ctx, 6, 5, 4, 1, PALETTE.steel0);
    rect(ctx, 7, 3, 2, 2, PALETTE.steel1);
  } else if (kind === 'potion_blue') {
    rect(ctx, 6, 6, 4, 7, PALETTE.magic1);
    rect(ctx, 7, 7, 2, 5, PALETTE.magic2);
    rect(ctx, 6, 5, 4, 1, PALETTE.steel0);
    rect(ctx, 7, 3, 2, 2, PALETTE.steel1);
  } else if (kind === 'armor') {
    rect(ctx, 5, 5, 6, 7, PALETTE.steel0);
    rect(ctx, 6, 6, 4, 5, PALETTE.steel1);
    rect(ctx, 4, 6, 1, 4, PALETTE.steel0);
    rect(ctx, 11, 6, 1, 4, PALETTE.steel0);
    px(ctx, 7, 8, PALETTE.shadow);
    px(ctx, 8, 8, PALETTE.shadow);
  } else if (kind === 'gold') {
    rect(ctx, 5, 9, 6, 3, PALETTE.gold0);
    rect(ctx, 6, 8, 4, 1, PALETTE.gold1);
    ditherNoise(ctx, 3001, 12, [PALETTE.gold1, PALETTE.gold0]);
  } else if (kind === 'chest_closed') {
    rect(ctx, 4, 7, 8, 6, PALETTE.wood1);
    rect(ctx, 4, 6, 8, 2, PALETTE.wood0);
    rect(ctx, 4, 9, 8, 1, PALETTE.shadow);
    rect(ctx, 7, 9, 2, 2, PALETTE.gold1);
  } else if (kind === 'chest_open') {
    rect(ctx, 4, 9, 8, 4, PALETTE.wood1);
    rect(ctx, 4, 6, 8, 3, PALETTE.wood0);
    rect(ctx, 5, 7, 6, 1, PALETTE.ink);
    rect(ctx, 6, 10, 4, 1, PALETTE.gold1);
  }
}

function drawProjectile(ctx, kind, frame) {
  clear(ctx, 16, 16);
  if (kind === 'arrow') {
    rect(ctx, 2, 8, 10, 1, PALETTE.wood1);
    px(ctx, 12, 8, PALETTE.steel1);
    px(ctx, 13, 8, PALETTE.steel0);
    px(ctx, 2, 7, PALETTE.bone0);
    px(ctx, 2, 9, PALETTE.bone0);
  } else if (kind === 'fireball') {
    const f = frame ? 1 : 0;
    rect(ctx, 6 - f, 6 - f, 4 + f * 2, 4 + f * 2, PALETTE.fire1);
    rect(ctx, 7 - f, 7 - f, 2 + f * 2, 2 + f * 2, PALETTE.fire2);
    ditherNoise(ctx, 4001 + frame, 10, [PALETTE.fire2, PALETTE.fire1, PALETTE.fire0]);
  } else if (kind === 'magic_bolt') {
    const f = frame ? 1 : 0;
    rect(ctx, 4, 8, 8, 1, PALETTE.magic2);
    px(ctx, 3, 8, PALETTE.magic1);
    px(ctx, 12, 8, PALETTE.magic1);
    if (f) { px(ctx, 5, 7, PALETTE.magic1); px(ctx, 10, 9, PALETTE.magic1); }
  }
}

function drawEffect(ctx, kind, frame) {
  clear(ctx, 16, 16);
  if (kind === 'hit') {
    // 2-frame radial flash
    const r = frame ? 5 : 3;
    const col = frame ? 'rgba(255,255,255,0.65)' : 'rgba(255,255,255,0.9)';
    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 16; x++) {
        const dx = x - 8;
        const dy = y - 8;
        if (dx * dx + dy * dy <= r * r) {
          if (((x + y + frame) & 1) === 0) px(ctx, x, y, col);
        }
      }
    }
  } else if (kind === 'death_puff') {
    // 4-frame expanding smoke
    const rr = 2 + frame * 2;
    const a = 0.75 - frame * 0.15;
    const col = `rgba(180,190,210,${clamp01(a)})`;
    for (let i = 0; i < 28; i++) {
      const ang = (i / 28) * Math.PI * 2;
      const x = (8 + Math.cos(ang) * rr + (i % 3) - 1) | 0;
      const y = (8 + Math.sin(ang) * rr + ((i * 7) % 3) - 1) | 0;
      if (x >= 0 && x < 16 && y >= 0 && y < 16) px(ctx, x, y, col);
    }
    rect(ctx, 7, 7, 2, 2, `rgba(220,230,255,${clamp01(a + 0.1)})`);
  }
}

// ---------- Public sprite sheet generator ----------
export function generateSpriteSheet(options = {}) {
  const cols = options.cols ?? 16;
  const atlas = new Atlas(cols);

  // Define IDs in draw order (stable layout)
  const ids = [];
  const push = (id) => { atlas.add(id); ids.push(id); };

  // Player: 4 dirs * 2 walk frames + 4 dirs * 2 attack frames
  const DIRS = ['up', 'right', 'down', 'left'];
  for (const d of DIRS) { push(`player_${d}_0`); push(`player_${d}_1`); }
  for (const d of DIRS) { push(`player_${d}_atk0`); push(`player_${d}_atk1`); }

  // Tiles
  for (let i = 0; i < 6; i++) push(`wall_${i}`);
  for (let i = 0; i < 6; i++) push(`floor_${i}`);
  push('door_closed');
  push('door_open');
  push('stairs_up');
  push('stairs_down');

  // Enemies (5 types, 2 frames each)
  const ENEMIES = ['goblin', 'skeleton', 'slime', 'bat', 'cultmage'];
  for (const e of ENEMIES) { push(`enemy_${e}_0`); push(`enemy_${e}_1`); }

  // Items
  const ITEMS = ['sword', 'axe', 'potion_red', 'potion_blue', 'armor', 'gold', 'chest_closed', 'chest_open'];
  for (const it of ITEMS) push(`item_${it}`);

  // Projectiles (some animated)
  push('proj_arrow');
  push('proj_fireball_0');
  push('proj_fireball_1');
  push('proj_magic_0');
  push('proj_magic_1');

  // Effects
  push('fx_hit_0');
  push('fx_hit_1');
  push('fx_death_0');
  push('fx_death_1');
  push('fx_death_2');
  push('fx_death_3');

  const { w, h } = atlas.size();
  const canvas = createCanvas(w, h);
  const ctx = ctx2d(canvas);
  clear(ctx, w, h);

  // Draw each sprite into atlas
  const tmp = createCanvas(16, 16);
  const tctx = ctx2d(tmp);

  for (const id of ids) {
    clear(tctx, 16, 16);

    // Player
    if (id.startsWith('player_')) {
      const parts = id.split('_');
      const dir = parts[1];
      const tail = parts[2];
      const dirIdx = DIRS.indexOf(dir);
      const isAtk = tail.startsWith('atk');
      const frame = isAtk ? (tail === 'atk1' ? 1 : 0) : (tail === '1' ? 1 : 0);
      drawPlayer(tctx, dirIdx, frame, isAtk);
    }

    // Tiles
    else if (id.startsWith('wall_')) {
      const n = parseInt(id.split('_')[1], 10) || 0;
      drawStoneTile(tctx, 100 + n * 1337);
      // make it a wall by darkening bottom and adding top edge
      rect(tctx, 0, 10, 16, 6, PALETTE.stone0);
      for (let x = 0; x < 16; x++) px(tctx, x, 10, PALETTE.shadow);
      ditherNoise(tctx, 999 + n, 22, [PALETTE.shadow, PALETTE.stone0]);
    }

    else if (id.startsWith('floor_')) {
      const n = parseInt(id.split('_')[1], 10) || 0;
      drawFloorTile(tctx, 500 + n * 777);
    }

    else if (id === 'door_closed') drawDoor(tctx, false);
    else if (id === 'door_open') drawDoor(tctx, true);
    else if (id === 'stairs_up') drawStairs(tctx, 'up');
    else if (id === 'stairs_down') drawStairs(tctx, 'down');

    // Enemies
    else if (id.startsWith('enemy_')) {
      const parts = id.split('_');
      const type = parts[1];
      const frame = parts[2] === '1' ? 1 : 0;
      if (type === 'goblin') drawGoblin(tctx, frame);
      else if (type === 'skeleton') drawSkeleton(tctx, frame);
      else if (type === 'slime') drawSlime(tctx, frame);
      else if (type === 'bat') drawBat(tctx, frame);
      else if (type === 'cultmage') drawCultMage(tctx, frame);
    }

    // Items
    else if (id.startsWith('item_')) {
      drawItem(tctx, id.slice('item_'.length));
    }

    // Projectiles
    else if (id === 'proj_arrow') drawProjectile(tctx, 'arrow', 0);
    else if (id === 'proj_fireball_0') drawProjectile(tctx, 'fireball', 0);
    else if (id === 'proj_fireball_1') drawProjectile(tctx, 'fireball', 1);
    else if (id === 'proj_magic_0') drawProjectile(tctx, 'magic_bolt', 0);
    else if (id === 'proj_magic_1') drawProjectile(tctx, 'magic_bolt', 1);

    // Effects
    else if (id.startsWith('fx_hit_')) {
      drawEffect(tctx, 'hit', id.endsWith('_1') ? 1 : 0);
    } else if (id.startsWith('fx_death_')) {
      const frame = parseInt(id.split('_')[2], 10) || 0;
      drawEffect(tctx, 'death_puff', frame);
    }

    else {
      // fallback debug tile
      rect(tctx, 0, 0, 16, 16, '#f0f');
    }

    // blit
    const { sx, sy } = atlas.get(id);
    ctx.drawImage(tmp, sx, sy);
  }

  const sprites = Object.freeze(Object.fromEntries([...atlas.entries.entries()].map(([k, v]) => [k, v])));

  // Animation definitions reference sprite IDs.
  const animations = Object.freeze({
    // player
    player_idle_up: { frames: ['player_up_0'], fps: 1, loop: true },
    player_idle_right: { frames: ['player_right_0'], fps: 1, loop: true },
    player_idle_down: { frames: ['player_down_0'], fps: 1, loop: true },
    player_idle_left: { frames: ['player_left_0'], fps: 1, loop: true },

    player_walk_up: { frames: ['player_up_0', 'player_up_1'], fps: 6, loop: true },
    player_walk_right: { frames: ['player_right_0', 'player_right_1'], fps: 6, loop: true },
    player_walk_down: { frames: ['player_down_0', 'player_down_1'], fps: 6, loop: true },
    player_walk_left: { frames: ['player_left_0', 'player_left_1'], fps: 6, loop: true },

    player_attack_up: { frames: ['player_up_atk0', 'player_up_atk1'], fps: 10, loop: false },
    player_attack_right: { frames: ['player_right_atk0', 'player_right_atk1'], fps: 10, loop: false },
    player_attack_down: { frames: ['player_down_atk0', 'player_down_atk1'], fps: 10, loop: false },
    player_attack_left: { frames: ['player_left_atk0', 'player_left_atk1'], fps: 10, loop: false },

    // enemies
    enemy_goblin: { frames: ['enemy_goblin_0', 'enemy_goblin_1'], fps: 5, loop: true },
    enemy_skeleton: { frames: ['enemy_skeleton_0', 'enemy_skeleton_1'], fps: 4, loop: true },
    enemy_slime: { frames: ['enemy_slime_0', 'enemy_slime_1'], fps: 3, loop: true },
    enemy_bat: { frames: ['enemy_bat_0', 'enemy_bat_1'], fps: 8, loop: true },
    enemy_cultmage: { frames: ['enemy_cultmage_0', 'enemy_cultmage_1'], fps: 4, loop: true },

    // projectiles
    proj_fireball: { frames: ['proj_fireball_0', 'proj_fireball_1'], fps: 12, loop: true },
    proj_magic: { frames: ['proj_magic_0', 'proj_magic_1'], fps: 12, loop: true },

    // effects
    fx_hit: { frames: ['fx_hit_0', 'fx_hit_1'], fps: 16, loop: false },
    fx_death: { frames: ['fx_death_0', 'fx_death_1', 'fx_death_2', 'fx_death_3'], fps: 14, loop: false },
  });

  return { canvas, sprites, animations, tileSize: TILE, cols };
}

// ---------- Animator (sprite sheet animation player) ----------
export class Animator {
  constructor({ sheet, sprites, animations }) {
    this.sheet = sheet;
    this.sprites = sprites;
    this.animations = animations;

    this.name = null;
    this.t = 0;
    this.frameIndex = 0;
    this.done = false;
  }

  set(name, { reset = true } = {}) {
    if (!this.animations[name]) throw new Error(`Unknown animation: ${name}`);
    if (this.name === name && !reset) return;
    this.name = name;
    this.t = 0;
    this.frameIndex = 0;
    this.done = false;
  }

  update(dt) {
    if (!this.name) return;
    const a = this.animations[this.name];
    const fps = a.fps ?? 8;
    const frameDur = 1 / fps;

    if (this.done) return;
    this.t += dt;
    while (this.t >= frameDur) {
      this.t -= frameDur;
      this.frameIndex++;
      if (this.frameIndex >= a.frames.length) {
        if (a.loop) this.frameIndex = 0;
        else { this.frameIndex = a.frames.length - 1; this.done = true; break; }
      }
    }
  }

  currentFrameId() {
    if (!this.name) return null;
    const a = this.animations[this.name];
    return a.frames[this.frameIndex];
  }

  draw(ctx, x, y, { scale = 1, frameId = null, alpha = 1 } = {}) {
    const id = frameId ?? this.currentFrameId();
    if (!id) return;
    const s = this.sprites[id];
    if (!s) throw new Error(`Unknown sprite frame: ${id}`);
    const prevAlpha = ctx.globalAlpha;
    ctx.globalAlpha = alpha;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(
      this.sheet,
      s.sx, s.sy, s.w, s.h,
      (x | 0), (y | 0),
      (s.w * scale) | 0, (s.h * scale) | 0
    );
    ctx.globalAlpha = prevAlpha;
  }
}

// ---------- Particle system (blood, sparks, magic) ----------
export class ParticleSystem {
  constructor() {
    this.particles = [];
  }

  emit(kind, x, y, count = 10, opts = {}) {
    const rand = mulberry32((opts.seed ?? ((Math.random() * 1e9) | 0)) >>> 0);
    const base = {
      life: opts.life ?? (kind === 'sparks' ? 0.25 : kind === 'magic' ? 0.6 : 0.45),
      speed: opts.speed ?? (kind === 'sparks' ? 90 : kind === 'magic' ? 70 : 75),
      gravity: opts.gravity ?? (kind === 'blood' ? 220 : kind === 'sparks' ? 120 : 40),
      drag: opts.drag ?? 4.5,
      size: opts.size ?? (kind === 'sparks' ? 1 : 1),
    };

    for (let i = 0; i < count; i++) {
      const ang = (rand() * Math.PI * 2);
      const sp = base.speed * (0.35 + rand() * 0.85);
      const vx = Math.cos(ang) * sp;
      const vy = Math.sin(ang) * sp * 0.85;

      let color;
      if (kind === 'blood') color = rand() < 0.25 ? PALETTE.blood0 : PALETTE.blood1;
      else if (kind === 'sparks') color = rand() < 0.5 ? PALETTE.fire2 : PALETTE.fire1;
      else color = rand() < 0.5 ? PALETTE.magic2 : PALETTE.magic1;

      this.particles.push({
        x, y,
        vx, vy,
        life: base.life * (0.6 + rand() * 0.8),
        age: 0,
        gravity: base.gravity,
        drag: base.drag,
        size: base.size,
        color,
        kind,
      });
    }
  }

  emitBlood(x, y, count = 12, opts) { this.emit('blood', x, y, count, opts); }
  emitSparks(x, y, count = 10, opts) { this.emit('sparks', x, y, count, opts); }
  emitMagic(x, y, count = 14, opts) { this.emit('magic', x, y, count, opts); }

  update(dt) {
    const ps = this.particles;
    for (let i = ps.length - 1; i >= 0; i--) {
      const p = ps[i];
      p.age += dt;
      if (p.age >= p.life) { ps.splice(i, 1); continue; }
      // integrate
      p.vy += p.gravity * dt;
      const drag = Math.exp(-p.drag * dt);
      p.vx *= drag;
      p.vy *= drag;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
    }
  }

  draw(ctx, { scale = 1 } = {}) {
    ctx.imageSmoothingEnabled = false;
    for (const p of this.particles) {
      const a = 1 - (p.age / p.life);
      ctx.globalAlpha = a;
      ctx.fillStyle = p.color;
      const sz = (p.size * scale) | 0;
      // clamp to at least 1 pixel
      const w = Math.max(1, sz);
      ctx.fillRect((p.x * scale) | 0, (p.y * scale) | 0, w, w);
    }
    ctx.globalAlpha = 1;
  }
}

// ---------- Convenience: build everything ----------
export function createSprites() {
  const { canvas, sprites, animations } = generateSpriteSheet();
  const animator = new Animator({ sheet: canvas, sprites, animations });
  const particles = new ParticleSystem();
  return { sheet: canvas, sprites, animations, animator, particles };
}
