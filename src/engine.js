/**
 * dungeon/src/engine.js
 *
 * Core engine for a tile-based roguelike dungeon crawler.
 * - Canvas renderer w/ camera following a target
 * - 16x16 tile world
 * - Entity + Player (8-direction movement)
 * - Tile wall collisions (AABB vs grid)
 * - Game loop with delta time
 */

// -----------------------------
// Math / utilities
// -----------------------------

export const TILE_SIZE = 16;

export class Vec2 {
  constructor(x = 0, y = 0) {
    this.x = x;
    this.y = y;
  }
  clone() {
    return new Vec2(this.x, this.y);
  }
  set(x, y) {
    this.x = x;
    this.y = y;
    return this;
  }
  add(v) {
    this.x += v.x;
    this.y += v.y;
    return this;
  }
  sub(v) {
    this.x -= v.x;
    this.y -= v.y;
    return this;
  }
  scale(s) {
    this.x *= s;
    this.y *= s;
    return this;
  }
  length() {
    return Math.hypot(this.x, this.y);
  }
  normalize() {
    const len = this.length();
    if (len > 1e-8) {
      this.x /= len;
      this.y /= len;
    }
    return this;
  }
  static add(a, b) {
    return new Vec2(a.x + b.x, a.y + b.y);
  }
  static sub(a, b) {
    return new Vec2(a.x - b.x, a.y - b.y);
  }
}

export function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

// -----------------------------
// Input
// -----------------------------

/**
 * Simple keyboard input tracker.
 * Call input.attach(window) once.
 */
export class Input {
  constructor() {
    this.keysDown = new Set();
    this._onKeyDown = (e) => {
      this.keysDown.add(e.code);
    };
    this._onKeyUp = (e) => {
      this.keysDown.delete(e.code);
    };
  }

  attach(target = window) {
    target.addEventListener('keydown', this._onKeyDown);
    target.addEventListener('keyup', this._onKeyUp);
  }

  detach(target = window) {
    target.removeEventListener('keydown', this._onKeyDown);
    target.removeEventListener('keyup', this._onKeyUp);
    this.keysDown.clear();
  }

  isDown(code) {
    return this.keysDown.has(code);
  }

  /**
   * Returns movement vector from WASD or arrow keys.
   * Vector is NOT normalized.
   */
  getMoveVector() {
    const left = this.isDown('ArrowLeft') || this.isDown('KeyA');
    const right = this.isDown('ArrowRight') || this.isDown('KeyD');
    const up = this.isDown('ArrowUp') || this.isDown('KeyW');
    const down = this.isDown('ArrowDown') || this.isDown('KeyS');

    const x = (right ? 1 : 0) - (left ? 1 : 0);
    const y = (down ? 1 : 0) - (up ? 1 : 0);
    return new Vec2(x, y);
  }
}

// -----------------------------
// World / Tilemap
// -----------------------------

/**
 * Tile codes:
 * 0 = floor
 * 1 = wall (solid)
 */
export class TileMap {
  constructor(width, height, tiles = null) {
    this.width = width;
    this.height = height;
    this.tiles = tiles ?? new Array(width * height).fill(0);
  }

  index(x, y) {
    return y * this.width + x;
  }

  inBounds(x, y) {
    return x >= 0 && y >= 0 && x < this.width && y < this.height;
  }

  get(x, y) {
    if (!this.inBounds(x, y)) return 1; // out-of-bounds is solid by default
    return this.tiles[this.index(x, y)] ?? 0;
  }

  set(x, y, v) {
    if (!this.inBounds(x, y)) return;
    this.tiles[this.index(x, y)] = v;
  }

  isWall(x, y) {
    return this.get(x, y) === 1;
  }

  /**
   * Convenience: build from array-of-strings, e.g.
   * [
   *  '################',
   *  '#..............#',
   * ]
   * '#' => wall, '.' => floor
   */
  static fromAscii(lines) {
    const height = lines.length;
    const width = lines[0]?.length ?? 0;
    const tiles = new Array(width * height).fill(0);
    for (let y = 0; y < height; y++) {
      const row = lines[y];
      if (row.length !== width) {
        throw new Error('TileMap.fromAscii: all lines must have same width');
      }
      for (let x = 0; x < width; x++) {
        const ch = row[x];
        tiles[y * width + x] = ch === '#' ? 1 : 0;
      }
    }
    return new TileMap(width, height, tiles);
  }
}

// -----------------------------
// Camera
// -----------------------------

export class Camera {
  constructor(viewWidth, viewHeight) {
    this.viewWidth = viewWidth;
    this.viewHeight = viewHeight;
    this.pos = new Vec2(0, 0); // world-space top-left
    this.target = null;
    this.deadZone = null; // optional {x,y,w,h} in screen space
  }

  follow(entity) {
    this.target = entity;
  }

  resize(w, h) {
    this.viewWidth = w;
    this.viewHeight = h;
  }

  /**
   * Updates camera so that target stays centered (or inside dead zone if set).
   */
  update(world, dt = 0) {
    if (!this.target) return;

    const tx = this.target.pos.x + this.target.size.x * 0.5;
    const ty = this.target.pos.y + this.target.size.y * 0.5;

    if (!this.deadZone) {
      this.pos.x = tx - this.viewWidth * 0.5;
      this.pos.y = ty - this.viewHeight * 0.5;
    } else {
      // Dead zone in screen-space: keep target within it.
      const dz = this.deadZone;
      const targetScreenX = tx - this.pos.x;
      const targetScreenY = ty - this.pos.y;

      if (targetScreenX < dz.x) this.pos.x = tx - dz.x;
      else if (targetScreenX > dz.x + dz.w) this.pos.x = tx - (dz.x + dz.w);

      if (targetScreenY < dz.y) this.pos.y = ty - dz.y;
      else if (targetScreenY > dz.y + dz.h) this.pos.y = ty - (dz.y + dz.h);
    }

    // Clamp camera to world bounds (if provided)
    if (world) {
      const worldPxW = world.width * TILE_SIZE;
      const worldPxH = world.height * TILE_SIZE;
      this.pos.x = clamp(this.pos.x, 0, Math.max(0, worldPxW - this.viewWidth));
      this.pos.y = clamp(this.pos.y, 0, Math.max(0, worldPxH - this.viewHeight));
    }
  }

  worldToScreen(wx, wy) {
    return new Vec2(wx - this.pos.x, wy - this.pos.y);
  }

  screenToWorld(sx, sy) {
    return new Vec2(sx + this.pos.x, sy + this.pos.y);
  }
}

// -----------------------------
// Entities + collisions
// -----------------------------

export class Entity {
  constructor({
    x = 0,
    y = 0,
    w = 12,
    h = 12,
    solid = true,
    color = '#ff00ff',
  } = {}) {
    this.pos = new Vec2(x, y); // top-left in world pixels
    this.vel = new Vec2(0, 0); // pixels/sec
    this.size = new Vec2(w, h);
    this.solid = solid;
    this.color = color;

    // for convenience
    this._remainder = new Vec2(0, 0); // sub-pixel accumulator for stable movement
  }

  get left() {
    return this.pos.x;
  }
  get right() {
    return this.pos.x + this.size.x;
  }
  get top() {
    return this.pos.y;
  }
  get bottom() {
    return this.pos.y + this.size.y;
  }

  update(dt, world) {
    // Default physics: integrate with collision.
    this.moveAndCollide(dt, world);
  }

  /**
   * Moves entity according to vel and resolves collisions against world walls.
   * Axis-separated resolution for robust tile collisions.
   */
  moveAndCollide(dt, world) {
    if (!world) {
      this.pos.x += this.vel.x * dt;
      this.pos.y += this.vel.y * dt;
      return;
    }

    // Use remainder accumulation to reduce jitter at low dt.
    const dx = this.vel.x * dt + this._remainder.x;
    const dy = this.vel.y * dt + this._remainder.y;

    const mx = Math.trunc(dx);
    const my = Math.trunc(dy);

    this._remainder.x = dx - mx;
    this._remainder.y = dy - my;

    this._moveAxis(mx, 0, world);
    this._moveAxis(0, my, world);
  }

  _moveAxis(px, py, world) {
    if (px === 0 && py === 0) return;

    // Step one pixel at a time for simple/robust tile AABB collision.
    // (Fast enough for small entity counts; can be upgraded later.)
    const steps = Math.max(Math.abs(px), Math.abs(py));
    const sx = steps === 0 ? 0 : px / steps;
    const sy = steps === 0 ? 0 : py / steps;

    for (let i = 0; i < steps; i++) {
      this.pos.x += sx;
      this.pos.y += sy;

      if (this.solid && overlapsAnyWall(this, world)) {
        // revert this step
        this.pos.x -= sx;
        this.pos.y -= sy;

        // stop velocity along the moved axis
        if (sx !== 0) this.vel.x = 0;
        if (sy !== 0) this.vel.y = 0;
        break;
      }
    }
  }

  render(ctx, camera) {
    const screen = camera ? camera.worldToScreen(this.pos.x, this.pos.y) : this.pos;
    ctx.fillStyle = this.color;
    ctx.fillRect(screen.x, screen.y, this.size.x, this.size.y);
  }
}

/**
 * Checks entity AABB overlap against any wall tile.
 */
export function overlapsAnyWall(entity, world) {
  const minTx = Math.floor(entity.left / TILE_SIZE);
  const maxTx = Math.floor((entity.right - 1) / TILE_SIZE);
  const minTy = Math.floor(entity.top / TILE_SIZE);
  const maxTy = Math.floor((entity.bottom - 1) / TILE_SIZE);

  for (let ty = minTy; ty <= maxTy; ty++) {
    for (let tx = minTx; tx <= maxTx; tx++) {
      if (world.isWall(tx, ty)) return true;
    }
  }
  return false;
}

export class Player extends Entity {
  constructor({ x = 0, y = 0, w = 12, h = 12, speed = 90, color = '#00d4ff' } = {}) {
    super({ x, y, w, h, solid: true, color });
    this.speed = speed; // pixels/sec
    this.input = null;
  }

  setInput(input) {
    this.input = input;
  }

  update(dt, world) {
    // 8-direction movement with diagonal normalization.
    const move = this.input ? this.input.getMoveVector() : new Vec2(0, 0);
    if (move.x !== 0 || move.y !== 0) move.normalize();

    this.vel.x = move.x * this.speed;
    this.vel.y = move.y * this.speed;

    super.update(dt, world);
  }
}

// -----------------------------
// Rendering
// -----------------------------

export class Renderer {
  constructor(canvas, { background = '#0b0f14', floor = '#1b2430', wall = '#445066' } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.palette = { background, floor, wall };
    this.imageSmoothing = false;
  }

  setSize(w, h, { devicePixelRatio = window.devicePixelRatio ?? 1 } = {}) {
    // HiDPI support
    this.canvas.width = Math.floor(w * devicePixelRatio);
    this.canvas.height = Math.floor(h * devicePixelRatio);
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;

    this.ctx.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
    this.ctx.imageSmoothingEnabled = this.imageSmoothing;
  }

  clear() {
    const { ctx } = this;
    ctx.fillStyle = this.palette.background;
    ctx.fillRect(0, 0, this.canvas.clientWidth, this.canvas.clientHeight);
  }

  renderWorld(world, camera) {
    const { ctx } = this;
    const viewW = camera.viewWidth;
    const viewH = camera.viewHeight;

    // Visible tile range
    const startTx = Math.max(0, Math.floor(camera.pos.x / TILE_SIZE));
    const startTy = Math.max(0, Math.floor(camera.pos.y / TILE_SIZE));
    const endTx = Math.min(world.width - 1, Math.floor((camera.pos.x + viewW) / TILE_SIZE));
    const endTy = Math.min(world.height - 1, Math.floor((camera.pos.y + viewH) / TILE_SIZE));

    for (let ty = startTy; ty <= endTy; ty++) {
      for (let tx = startTx; tx <= endTx; tx++) {
        const t = world.get(tx, ty);
        const wx = tx * TILE_SIZE;
        const wy = ty * TILE_SIZE;
        const s = camera.worldToScreen(wx, wy);

        if (t === 1) {
          ctx.fillStyle = this.palette.wall;
          ctx.fillRect(s.x, s.y, TILE_SIZE, TILE_SIZE);
        } else {
          ctx.fillStyle = this.palette.floor;
          ctx.fillRect(s.x, s.y, TILE_SIZE, TILE_SIZE);
        }
      }
    }
  }

  renderEntities(entities, camera) {
    const { ctx } = this;
    for (const e of entities) e.render(ctx, camera);
  }
}

// -----------------------------
// Game loop / engine
// -----------------------------

export class Game {
  constructor({
    canvas,
    world,
    entities = [],
    player = null,
    input = new Input(),
    renderer = null,
    camera = null,
    maxDt = 1 / 20,
  }) {
    if (!canvas) throw new Error('Game: canvas is required');
    if (!world) throw new Error('Game: world is required');

    this.canvas = canvas;
    this.world = world;

    this.entities = entities;
    this.player = player;

    this.input = input;
    this.renderer = renderer ?? new Renderer(canvas);

    const viewW = canvas.clientWidth || canvas.width;
    const viewH = canvas.clientHeight || canvas.height;
    this.camera = camera ?? new Camera(viewW, viewH);

    this.maxDt = maxDt;

    this._running = false;
    this._rafId = null;
    this._lastT = 0;

    if (this.player) {
      this.player.setInput(this.input);
      if (!this.entities.includes(this.player)) this.entities.push(this.player);
      this.camera.follow(this.player);
    }

    // Sensible pixel-art defaults
    this.renderer.imageSmoothing = false;
  }

  start() {
    if (this._running) return;
    this._running = true;
    this.input.attach(window);

    // Ensure renderer/camera sizes match
    this.resizeToCanvas();

    this._lastT = performance.now();
    const tick = (t) => {
      if (!this._running) return;
      const rawDt = (t - this._lastT) / 1000;
      this._lastT = t;

      // Clamp dt to avoid tunneling after tab-switch / breakpoint.
      const dt = Math.min(this.maxDt, Math.max(0, rawDt));

      this.update(dt);
      this.render();

      this._rafId = requestAnimationFrame(tick);
    };

    this._rafId = requestAnimationFrame(tick);
  }

  stop() {
    if (!this._running) return;
    this._running = false;
    if (this._rafId) cancelAnimationFrame(this._rafId);
    this._rafId = null;
    this.input.detach(window);
  }

  resizeToCanvas() {
    const w = this.canvas.clientWidth || this.canvas.width;
    const h = this.canvas.clientHeight || this.canvas.height;
    this.renderer.setSize(w, h);
    this.camera.resize(w, h);
  }

  addEntity(e) {
    this.entities.push(e);
  }

  update(dt) {
    // Update entities
    for (const e of this.entities) e.update(dt, this.world);

    // Update camera after entities move
    this.camera.update(this.world, dt);
  }

  render() {
    this.renderer.clear();
    this.renderer.renderWorld(this.world, this.camera);
    this.renderer.renderEntities(this.entities, this.camera);
  }
}

// -----------------------------
// Optional helper: quick default map
// -----------------------------

export function makeTestWorld(width = 40, height = 24) {
  const world = new TileMap(width, height);

  // border walls
  for (let x = 0; x < width; x++) {
    world.set(x, 0, 1);
    world.set(x, height - 1, 1);
  }
  for (let y = 0; y < height; y++) {
    world.set(0, y, 1);
    world.set(width - 1, y, 1);
  }

  // a few interior walls
  for (let x = 4; x < width - 4; x++) {
    if (x % 6 === 0) {
      for (let y = 4; y < height - 4; y++) world.set(x, y, 1);
    }
  }

  return world;
}
