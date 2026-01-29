// dungeon/src/main.js
// Main integration / bootstrap for Depths of Mimir.
//
// This file wires together:
// - engine.js (Game loop, physics, camera)
// - dungeon-generator.js (procedural levels)
// - sprites.js (procedural sprite sheet)
// - enemies.js (spawning + AI intents)
// - combat.js (ATB combat)
// - items.js (inventory, items, chests)
// - ui.js (HUD, inventory, menus)

import { Game, Player, Entity, TileMap, TILE_SIZE, Renderer } from './engine.js';
import { generateDungeonMeta, TILES as DUN_TILES } from './dungeon-generator.js';
import { createSprites } from './sprites.js';
import { UI, UIScreen } from './ui.js';
import { CombatSystem, createEntity as createCombatEntity } from './combat.js';
import { spawnEnemiesForLevel, makeRng as makeEnemyRng } from './enemies.js';
import { Inventory, Chest, generateItems, ItemType } from './items.js';

// -----------------------------
// Small utilities
// -----------------------------

const clamp = (n, a, b) => Math.max(a, Math.min(b, n));

function tileKey(x, y) {
  return `${x},${y}`;
}

function randInt(rng, min, max) {
  const r = typeof rng?.float === 'function' ? rng.float() : Math.random();
  return min + Math.floor(r * (max - min + 1));
}

function pick(rng, arr) {
  return arr[randInt(rng, 0, Math.max(0, arr.length - 1))];
}

function toWorldPx(tileX, tileY, { inset = 2 } = {}) {
  // Place a 12x12 entity inside a 16x16 tile.
  return {
    x: tileX * TILE_SIZE + inset,
    y: tileY * TILE_SIZE + inset,
  };
}

function toTile(entity) {
  return {
    x: Math.floor((entity.pos.x + entity.size.x * 0.5) / TILE_SIZE),
    y: Math.floor((entity.pos.y + entity.size.y * 0.5) / TILE_SIZE),
  };
}

function distManhattan(a, b) {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

// -----------------------------
// Sprite renderer
// -----------------------------

class SpriteRenderer extends Renderer {
  constructor(canvas, spritesBundle) {
    super(canvas, {
      background: '#0b0f14',
      floor: '#1b2430',
      wall: '#445066',
    });
    this.s = spritesBundle; // {sheet, sprites, animations, animator, particles}
    this._t = 0;
  }

  renderWorld(world, camera, charTiles /* string[][] */) {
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
        const wx = tx * TILE_SIZE;
        const wy = ty * TILE_SIZE;
        const sxy = camera.worldToScreen(wx, wy);

        const ch = charTiles?.[ty]?.[tx];

        // Small deterministic variation for floors/walls.
        const v = (tx * 73856093) ^ (ty * 19349663);
        const floorId = `floor_${Math.abs(v) % 6}`;
        const wallId = `wall_${Math.abs(v) % 6}`;

        let frameId;
        if (ch === DUN_TILES.WALL) frameId = wallId;
        else if (ch === DUN_TILES.DOOR) frameId = 'door_closed';
        else if (ch === DUN_TILES.STAIRS_UP) frameId = 'stairs_up';
        else if (ch === DUN_TILES.STAIRS_DOWN) frameId = 'stairs_down';
        else frameId = floorId;

        const spr = this.s.sprites[frameId];
        if (!spr) {
          // Fallback to base renderer style.
          const t = world.get(tx, ty);
          ctx.fillStyle = t === 1 ? this.palette.wall : this.palette.floor;
          ctx.fillRect(sxy.x, sxy.y, TILE_SIZE, TILE_SIZE);
          continue;
        }

        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(
          this.s.sheet,
          spr.sx,
          spr.sy,
          spr.w,
          spr.h,
          (sxy.x | 0),
          (sxy.y | 0),
          TILE_SIZE,
          TILE_SIZE,
        );
      }
    }
  }

  renderEntities(entities, camera) {
    const { ctx } = this;
    for (const e of entities) {
      const screen = camera.worldToScreen(e.pos.x, e.pos.y);
      if (typeof e.draw === 'function') {
        e.draw(ctx, screen.x, screen.y, camera);
      } else {
        e.render(ctx, camera);
      }
    }
  }
}

// -----------------------------
// World helpers (walkability/LOS)
// -----------------------------

function createWorldHelpers(charTiles, width, height, blockersFn) {
  const inBounds = (x, y) => x >= 0 && y >= 0 && x < width && y < height;
  const tileAt = (x, y) => (inBounds(x, y) ? charTiles[y][x] : DUN_TILES.WALL);

  const isWalkableTile = (ch) => ch !== DUN_TILES.WALL;

  const isWalkable = (x, y, opts = {}) => {
    if (!inBounds(x, y)) return false;
    const ch = tileAt(x, y);
    if (!isWalkableTile(ch)) return false;

    // Doors and stairs are walkable.

    // Dynamic blockers (enemies, closed chests, etc.)
    if (typeof blockersFn === 'function') {
      const blocked = blockersFn(x, y, opts);
      if (blocked) return false;
    }

    // Ghost phasing support from enemies.js
    if (opts?.phasing) return true;

    return true;
  };

  // Basic Bresenham-ish LOS (tile-based)
  const hasLineOfSight = (from, to) => {
    const x0 = from.x | 0;
    const y0 = from.y | 0;
    const x1 = to.x | 0;
    const y1 = to.y | 0;

    let dx = Math.abs(x1 - x0);
    let dy = Math.abs(y1 - y0);
    let sx = x0 < x1 ? 1 : -1;
    let sy = y0 < y1 ? 1 : -1;
    let err = dx - dy;

    let x = x0;
    let y = y0;

    // Check line excluding start, including end.
    for (let i = 0; i < 256; i++) {
      if (x === x1 && y === y1) return true;
      const e2 = 2 * err;
      if (e2 > -dy) {
        err -= dy;
        x += sx;
      }
      if (e2 < dx) {
        err += dx;
        y += sy;
      }

      if (!inBounds(x, y)) return false;
      if (!isWalkableTile(tileAt(x, y))) return false;
    }
    return true;
  };

  return { isWalkable, hasLineOfSight, inBounds, tileAt };
}

// -----------------------------
// Entity wrappers
// -----------------------------

class PlayerEntity extends Player {
  constructor(opts, sprites) {
    super(opts);
    this.sprites = sprites;

    // Simple RPG stats used by combat/items.
    this.stats = {
      maxHp: 30,
      hp: 30,
      attack: 6,
      defense: 2,
      speed: 12,
      critChance: 0.12,
      critMult: 1.75,
    };

    this.inventory = new Inventory({ capacity: 24 });

    this.facing = 'down';
    this._animT = 0;
  }

  update(dt, world) {
    // Track facing for animation.
    const mv = this.input ? this.input.getMoveVector() : { x: 0, y: 0 };
    if (mv.x !== 0 || mv.y !== 0) {
      if (Math.abs(mv.x) > Math.abs(mv.y)) this.facing = mv.x > 0 ? 'right' : 'left';
      else this.facing = mv.y > 0 ? 'down' : 'up';
    }
    super.update(dt, world);
    this._animT += dt;
  }

  draw(ctx, sx, sy) {
    const moving = Math.abs(this.vel.x) > 1 || Math.abs(this.vel.y) > 1;
    const animName = moving ? `player_walk_${this.facing}` : `player_idle_${this.facing}`;

    const a = this.sprites.animator;
    a.set(animName, { reset: false });
    a.update(1 / 60); // decouple from dt jitter for crisp animation
    a.draw(ctx, sx, sy);
  }
}

class EnemyEntity extends Entity {
  constructor({ enemy, sprites, worldHelpers }) {
    const px = toWorldPx(enemy.pos.x, enemy.pos.y);
    super({ x: px.x, y: px.y, w: 12, h: 12, solid: true, color: '#ff4d6d' });

    this.enemy = enemy; // enemies.js Enemy
    this.sprites = sprites;
    this.worldHelpers = worldHelpers;

    // AI step timer (tile-based intent)
    this._aiTimer = 0;
    this._aiInterval = 0.35; // seconds

    // Map to a sprite family in sprites.js
    this._spriteKey = enemy.kind === 'skeleton' ? 'enemy_skeleton'
      : enemy.kind === 'slime' ? 'enemy_slime'
        : enemy.kind === 'ghost' ? 'enemy_cultmage'
          : enemy.kind === 'orc' ? 'enemy_goblin'
            : enemy.kind === 'boss' ? 'enemy_cultmage'
              : 'enemy_goblin';
  }

  syncFromTilePos() {
    const px = toWorldPx(this.enemy.pos.x, this.enemy.pos.y);
    this.pos.x = px.x;
    this.pos.y = px.y;
  }

  update(dt, world, ctx) {
    // Engine calls update without ctx; skip AI logic in that case
    if (!ctx) {
      super.update(dt, world);
      return;
    }
    
    // Keep pixel position in sync with tile position (we treat enemies as grid-steppers)
    this._aiTimer += dt;

    if (this._aiTimer >= this._aiInterval) {
      this._aiTimer = 0;

      const playerTile = ctx.playerTile;
      const intent = this.enemy.act({
        playerPos: playerTile,
        playerId: 'player',
        world: this.worldHelpers,
        rng: ctx.rng,
      });

      if (intent.type === 'move') {
        const nx = this.enemy.pos.x + intent.dx;
        const ny = this.enemy.pos.y + intent.dy;
        if (this.worldHelpers.isWalkable(nx, ny, { enemy: this.enemy })) {
          this.enemy.pos.x = nx;
          this.enemy.pos.y = ny;
        }
      } else if (intent.type === 'melee') {
        // Let CombatSystem handle damage; it uses positions for range.
        // No-op here.
      } else if (intent.type === 'ability') {
        // Minimal ability resolution for charge-like behavior.
        if (intent.name === 'charge') {
          const { dx, dy, tiles } = intent.data || {};
          for (let i = 0; i < (tiles ?? 2); i++) {
            const nx = this.enemy.pos.x + dx;
            const ny = this.enemy.pos.y + dy;
            if (!this.worldHelpers.isWalkable(nx, ny, { enemy: this.enemy })) break;
            this.enemy.pos.x = nx;
            this.enemy.pos.y = ny;
          }
        }
      }

      this.syncFromTilePos();
    }

    // Keep solid collisions on walls (but we mostly step by tiles)
    super.update(dt, world);
  }

  draw(ctx, sx, sy) {
    const a = this.sprites.animator;
    a.set(this._spriteKey, { reset: false });
    a.update(1 / 60);
    a.draw(ctx, sx, sy);
  }
}

// -----------------------------
// Item/chest placement + icons
// -----------------------------

function spriteIcon(sheet, sprites, frameId) {
  const s = sprites[frameId];
  if (!s) return null;
  return { image: sheet, sx: s.sx, sy: s.sy, sw: s.w, sh: s.h };
}

function attachItemIcon(item, spritesBundle) {
  const { sheet, sprites } = spritesBundle;

  // Basic mapping (UI only)
  let id = 'item_gold';
  if (item.type === ItemType.WEAPON) id = 'item_sword';
  else if (item.type === ItemType.ARMOR) id = 'item_armor';
  else if (item.type === ItemType.CONSUMABLE) {
    const name = (item.name || '').toLowerCase();
    id = name.includes('speed') ? 'item_potion_blue' : 'item_potion_red';
  } else if (item.type === ItemType.TREASURE) id = 'item_axe';

  item.icon = spriteIcon(sheet, sprites, id);
  return item;
}

function attachChestIcon(chest, spritesBundle) {
  chest.iconClosed = spriteIcon(spritesBundle.sheet, spritesBundle.sprites, 'item_chest_closed');
  chest.iconOpen = spriteIcon(spritesBundle.sheet, spritesBundle.sprites, 'item_chest_open');
  return chest;
}

// -----------------------------
// Main bootstrap
// -----------------------------

const MAX_FLOOR = 7;

window.addEventListener('load', async () => {
  const canvas = /** @type {HTMLCanvasElement} */ (document.getElementById('game'));
  const loadingEl = document.getElementById('loading');
  const loadingFill = document.getElementById('loading-fill');
  const loadingText = document.getElementById('loading-text');

  const setLoading = (pct, text) => {
    if (loadingFill) loadingFill.style.width = `${Math.round(clamp(pct, 0, 1) * 100)}%`;
    if (loadingText) loadingText.textContent = text;
  };

  setLoading(0.05, 'Forging sprites...');

  // Create sprite assets (procedural)
  const spritesBundle = createSprites();

  setLoading(0.25, 'Preparing UI...');

  // UI overlays are drawn on the same canvas after world render.
  const ui = new UI({
    canvas,
    ctx: canvas.getContext('2d'),
    dispatch: (action) => onUIAction(action),
  });

  // Mobile buttons -> synthesize keyboard events for engine Input
  wireMobileControls();

  // Runtime state
  const run = {
    floor: 1,
    seed: Date.now(),

    // Assets
    spritesBundle,

    // World
    charTiles: null,
    meta: null,
    world: null, // TileMap for collisions

    // Entities
    player: null,
    enemies: [], // EnemyEntity[]
    entities: [], // Game entities list

    // Pickups
    floorItems: new Map(), // key => {x,y,item}
    chests: new Map(), // key => {x,y,chest}

    // Progress
    stats: { floorsCleared: 0, enemiesKilled: 0, goldCollected: 0 },

    // Minimap explored
    explored: null,

    // Systems
    combat: null,

    // Modes
    state: 'loading', // playing | inventory | paused | transition | game_over | victory

    // Enemy rng / drop rng
    rng: makeEnemyRng((Date.now() ^ 0xC0FFEE) >>> 0),
  };

  const resize = () => {
    // Pick a comfortable internal resolution.
    const maxW = 1100;
    const maxH = 700;
    const w = Math.min(window.innerWidth, maxW);
    const h = Math.min(window.innerHeight, maxH);
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
    // Actual backbuffer is managed by renderer.setSize().
    game?.resizeToCanvas?.();
  };

  window.addEventListener('resize', resize);

  // Create a renderer that uses sprites.
  const renderer = new SpriteRenderer(canvas, spritesBundle);

  // Build initial level
  setLoading(0.35, 'Generating dungeon (Floor 1)...');
  let world, player, entities, worldHelpers;
  try {
    const result = buildLevel(run, 1, spritesBundle, ui, setLoading);
    world = result.world;
    player = result.player;
    entities = result.entities;
    worldHelpers = result.worldHelpers;
  } catch (e) {
    console.error('buildLevel failed:', e);
    setLoading(1, 'Error: ' + e.message);
    return;
  }
  run.world = world;
  run.player = player;
  run.entities = entities;

  // Game engine
  const game = new Game({
    canvas,
    world,
    entities,
    player,
    renderer,
  });

  // Patch in our extra integration
  const baseUpdate = game.update.bind(game);
  const baseRender = game.render.bind(game);

  game.update = (dt) => {
    const dtMs = dt * 1000;

    // Keep canvas sizes synced.
    game.resizeToCanvas();

    // UI should tick even while paused for transitions.
    ui.update(dtMs, buildUIState(run));

    // Keep our state machine in sync with UI overlays.
    run.state = ui.screen === UIScreen.INVENTORY ? 'inventory'
      : ui.screen === UIScreen.PAUSED ? 'paused'
        : ui.screen === UIScreen.TRANSITION ? 'transition'
          : ui.screen === UIScreen.GAME_OVER ? 'game_over'
            : ui.screen === UIScreen.VICTORY ? 'victory'
              : 'playing';

    if (run.state === 'paused' || run.state === 'inventory' || run.state === 'game_over' || run.state === 'victory') {
      // Freeze world simulation.
      if (run.player) {
        run.player.vel.x = 0;
        run.player.vel.y = 0;
      }
      return;
    }

    if (run.state === 'transition') {
      // Transition is short; keep world mostly frozen.
      return;
    }

    // --- PLAYING ---

    // Update enemies with tile-AI
    const playerTile = toTile(run.player);
    for (const ee of run.enemies) ee.update(dt, run.world, { playerTile, rng: run.rng });

    // Sync combat positions (tile coords)
    syncCombatPositions(run);

    // Let enemies act automatically in combat (one action per frame max)
    if (run.combat) {
      const next = run.combat.nextActor();
      if (next && next.team === 'enemy') {
        run.combat.step();
      }
    }

    // World physics update (player + generic entity collision)
    baseUpdate(dt);

    // Interactions: pickups, chests, stairs
    handleTileInteractions(run, ui);

    // Death check
    if (run.player?.stats?.hp <= 0 && run.state !== 'game_over') {
      run.state = 'game_over';
      ui.showGameOver({ ...run.stats, floorsCleared: run.stats.floorsCleared }, 'You were slain in the depths.');
    }
  };

  game.render = () => {
    renderer.clear();
    
    // Debug: draw something to verify rendering works
    if (!window._debugLogged) {
      console.log('Render debug:', {
        world: !!run.world,
        charTiles: !!run.charTiles,
        camera: game.camera?.pos,
        canvasSize: { w: canvas.width, h: canvas.height },
        player: run.player?.pos,
      });
      window._debugLogged = true;
    }
    
    renderer.renderWorld(run.world, game.camera, run.charTiles);

    // Draw map entities
    renderer.renderEntities(game.entities, game.camera);

    // Draw item drops & chests (simple sprite blits)
    drawPickupsAndChests(renderer.ctx, game.camera, run, spritesBundle);

    // Particles
    spritesBundle.particles.update(1 / 60);
    spritesBundle.particles.draw(renderer.ctx, { scale: 1 });

    // UI on top
    ui.render(buildUIState(run));
  };

  // Level transitions (stairs) trigger this event.
  window.addEventListener('dungeon/nextFloor', (ev) => {
    const nextFloor = Number(ev?.detail?.floor ?? (run.floor + 1));
    loadFloor(run, clamp(nextFloor, 1, MAX_FLOOR), spritesBundle, ui, game);
    run.state = 'playing';
    ui.setScreen(UIScreen.PLAYING);
  });

  // Wire UI input
  window.addEventListener('keydown', (e) => {
    // UI consumes I / ESC / pause navigation.
    ui.onKeyDown(e, buildUIState(run));

    // Attack
    if ((e.code === 'Space' || e.key === ' ') && run.state === 'playing') {
      tryPlayerAttack(run, ui);
      e.preventDefault?.();
    }
  });
  window.addEventListener('keyup', (e) => ui.onKeyUp(e));
  canvas.addEventListener('mousemove', (e) => ui.onMouseMove(e, buildUIState(run)));
  canvas.addEventListener('mousedown', (e) => ui.onMouseDown(e, buildUIState(run)));
  canvas.addEventListener('mouseup', (e) => ui.onMouseUp(e, buildUIState(run)));

  // Initial sizing
  resize();

  // Finish loading
  setLoading(1, 'Ready');
  if (loadingEl) loadingEl.classList.add('hidden');

  run.state = 'playing';
  ui.setScreen(UIScreen.PLAYING);

  game.start();

  // ---------------------------
  // UI dispatch handler
  // ---------------------------

  function onUIAction(action) {
    if (!action || !action.type) return;

    if (action.type === 'ui/restart') {
      // Hard reset
      run.floor = 1;
      run.stats = { floorsCleared: 0, enemiesKilled: 0, goldCollected: 0 };
      run.rng = makeEnemyRng((Date.now() ^ 0xBADC0DE) >>> 0);
      loadFloor(run, 1, spritesBundle, ui, game);
      run.state = 'playing';
      ui.setScreen(UIScreen.PLAYING);
      return;
    }

    if (action.type === 'ui/quit') {
      // In-browser quit: just pause and show a hint.
      run.state = 'paused';
      ui.setScreen(UIScreen.PAUSED);
      ui.pushLog('Quit is not available in-browser. Press ESC to resume.', 'info');
      return;
    }

    if (action.type === 'inventory/move') {
      const { from, to } = action.payload || {};
      const inv = run.player?.inventory;
      if (!inv) return;
      const a = inv.items[from];
      const b = inv.items[to];
      if (a === undefined || b === undefined) return;
      inv.items[from] = b;
      inv.items[to] = a;
      return;
    }

    if (action.type === 'inventory/activate') {
      const { item } = action.payload || {};
      const inv = run.player?.inventory;
      if (!item || !inv) return;

      if (item.type === ItemType.CONSUMABLE) {
        const res = inv.use(item.id, run.player, {});
        if (res?.message) ui.pushLog(res.message, res.ok ? 'good' : 'bad');
        return;
      }

      if (item.type === ItemType.WEAPON || item.type === ItemType.ARMOR) {
        const res = inv.equip(item.id, run.player);
        if (res?.message) ui.pushLog(res.message, res.ok ? 'good' : 'bad');
        return;
      }

      ui.pushLog('Nothing happens.', 'info');
    }
  }
});

// -----------------------------
// Level building / transitions
// -----------------------------

function buildLevel(run, floor, spritesBundle, ui, setLoading = () => {}) {
  setLoading(0.45, `Carving rooms (Floor ${floor})...`);
  const meta = generateDungeonMeta(floor, { seed: `${run.seed}:${floor}` });
  const charTiles = meta.tiles;

  // Collision map: walls are solid; everything else is floor.
  const tiles = new Array(meta.width * meta.height);
  for (let y = 0; y < meta.height; y++) {
    for (let x = 0; x < meta.width; x++) {
      const ch = charTiles[y][x];
      tiles[y * meta.width + x] = ch === DUN_TILES.WALL ? 1 : 0;
    }
  }
  const world = new TileMap(meta.width, meta.height, tiles);

  // Dynamic blockers: block on enemies (tile-space) and unopened chests.
  const blockers = (x, y, opts) => {
    // Enemy tiles
    for (const ee of run.enemies || []) {
      if (ee.enemy?.isDead?.()) continue;
      if (ee.enemy?.pos?.x === x && ee.enemy?.pos?.y === y) {
        // Allow the enemy itself to consider its current tile walkable.
        if (opts?.enemy && opts.enemy.id === ee.enemy.id) return false;
        return true;
      }
    }

    // Closed chests occupy a tile (walkable? treat as walkable but interactable).
    // We keep them walkable so player can stand on them and open.
    return false;
  };

  const worldHelpers = createWorldHelpers(charTiles, meta.width, meta.height, blockers);

  setLoading(0.60, 'Summoning adventurer...');

  const ppx = toWorldPx(meta.entrance.x, meta.entrance.y);
  const player = new PlayerEntity({ x: ppx.x, y: ppx.y, w: 12, h: 12, speed: 95 }, spritesBundle);

  // Seed inventory with a starter potion.
  const starter = attachItemIcon(generateItems(1, 1)[0], spritesBundle);
  player.inventory.add(starter);

  setLoading(0.70, 'Spawning monsters...');

  // Spawn enemies
  run.enemies = [];
  const spawned = spawnEnemiesForLevel({ level: floor, rooms: meta.rooms, world: worldHelpers, rng: makeEnemyRng((floor * 1337) ^ (run.seed & 0xffffffff)) });
  for (const enemy of spawned) {
    const ee = new EnemyEntity({ enemy, sprites: spritesBundle, worldHelpers });
    run.enemies.push(ee);
  }

  // Build entities array used by engine.Game
  const entities = [player, ...run.enemies];

  // Items + chests
  setLoading(0.80, 'Scattering loot...');
  run.floorItems = new Map();
  run.chests = new Map();

  placeItemsAndChests(run, meta, spritesBundle, worldHelpers);

  // Minimap explored
  run.explored = new Array(meta.height);
  for (let y = 0; y < meta.height; y++) run.explored[y] = new Array(meta.width).fill(false);

  // Combat system per floor
  setLoading(0.92, 'Sharpening blades...');
  run.player = player;  // Must set before buildCombat
  try {
    run.combat = buildCombat(run, ui);
  } catch (e) {
    console.error('buildCombat failed:', e);
  }
  setLoading(0.95, 'Almost ready...');

  // Save
  run.floor = floor;
  run.meta = meta;
  run.charTiles = charTiles;
  run.world = world;

  // Camera follow is set by engine.Game (player)

  return { world, player, entities, worldHelpers };
}

function loadFloor(run, floor, spritesBundle, ui, game) {
  const { world, player, entities } = buildLevel(run, floor, spritesBundle, ui);

  // Swap into engine
  game.world = world;
  game.entities = entities;
  game.player = player;
  game.camera.follow(player);

  // Ensure input hooked
  player.setInput(game.input);

  // Mark cleared floors
  run.stats.floorsCleared = Math.max(run.stats.floorsCleared, floor - 1);
}

function placeItemsAndChests(run, meta, spritesBundle, worldHelpers) {
  const rng = run.rng;

  // Choose rooms excluding entrance room (approx: closest room center)
  const rooms = meta.rooms || [];

  // Place some loose items
  const itemCount = clamp(2 + Math.floor(meta.level * 0.8), 2, 10);
  for (let i = 0; i < itemCount; i++) {
    const room = pick(rng, rooms);
    if (!room) continue;

    const x = randInt(rng, room.x + 1, room.x + room.w - 2);
    const y = randInt(rng, room.y + 1, room.y + room.h - 2);

    // Avoid placing on stairs
    const ch = meta.tiles[y][x];
    if (ch === DUN_TILES.STAIRS_UP || ch === DUN_TILES.STAIRS_DOWN) continue;

    const it = attachItemIcon(generateItems(meta.level, 1, rng)[0], spritesBundle);
    run.floorItems.set(tileKey(x, y), { x, y, item: it });
  }

  // Place a few chests
  const chestCount = clamp(1 + Math.floor(meta.level / 2), 1, 4);
  for (let i = 0; i < chestCount; i++) {
    const room = pick(rng, rooms);
    if (!room) continue;

    const x = randInt(rng, room.x + 1, room.x + room.w - 2);
    const y = randInt(rng, room.y + 1, room.y + room.h - 2);

    const ch = meta.tiles[y][x];
    if (ch === DUN_TILES.STAIRS_UP || ch === DUN_TILES.STAIRS_DOWN) continue;

    const chest = attachChestIcon(Chest.generate(meta.level, rng), spritesBundle);
    run.chests.set(tileKey(x, y), { x, y, chest });
  }

  // Ensure entrance tile is clear
  run.floorItems.delete(tileKey(meta.entrance.x, meta.entrance.y));
  run.chests.delete(tileKey(meta.entrance.x, meta.entrance.y));

  // Ensure exit tile is clear
  run.floorItems.delete(tileKey(meta.exit.x, meta.exit.y));
  run.chests.delete(tileKey(meta.exit.x, meta.exit.y));
}

function buildCombat(run, ui) {
  const combat = new CombatSystem({
    mode: 'atb',
    onLog: (line) => ui.pushLog(line, 'info'),
  });

  // Player combat entity
  combat.addEntity(createCombatEntity({
    id: 'player',
    name: 'You',
    team: 'player',
    stats: run.player.stats,
    pos: { x: 0, y: 0 },
  }));

  // Enemies
  for (const ee of run.enemies) {
    const e = ee.enemy;
    combat.addEntity(createCombatEntity({
      id: e.id,
      name: e.name,
      team: 'enemy',
      stats: {
        maxHP: e.maxHp,
        hp: e.hp,
        attack: e.attack,
        defense: e.defense,
        speed: Math.max(1, Math.round(e.speed * 10)),
        critChance: 0.08,
        critMult: 1.6,
      },
      pos: { x: e.pos.x, y: e.pos.y },
    }));
  }

  // Death -> remove enemy entity + drop loot
  combat.on('death', (ev) => {
    if (ev?.team !== 'enemy') return;

    run.stats.enemiesKilled++;

    // Remove from entity lists
    run.enemies = run.enemies.filter(ee => ee.enemy.id !== ev.id);
    run.entities = run.entities.filter(ent => !(ent instanceof EnemyEntity && ent.enemy.id === ev.id));

    // Drop loot on enemy tile
    const dead = ev.id;
    const ee = null;
    // We don’t have the Enemy instance here; best-effort: just drop a random item.
    const dropTile = findSafeDropTileNear(run, toTile(run.player));
    if (dropTile) {
      const it = attachItemIcon(generateItems(run.floor, 1, run.rng)[0], run._spritesBundle ?? run.__spritesBundle ?? { ...run, ...{} });
      // Fallback if above is weird: use plain item without icon.
      run.floorItems.set(tileKey(dropTile.x, dropTile.y), { x: dropTile.x, y: dropTile.y, item: it });
    }

    ui.pushLog('Enemy defeated!', 'good');
  });

  combat.on('end', ({ winner }) => {
    if (winner === 'enemy') {
      run.state = 'game_over';
      ui.showGameOver({ ...run.stats }, 'You succumbed to your wounds.');
    }
  });

  combat.start();
  return combat;
}

function findSafeDropTileNear(run, originTile) {
  // Find a nearby walkable tile for drops.
  const { meta } = run;
  if (!meta) return null;
  for (let r = 0; r <= 3; r++) {
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        const x = originTile.x + dx;
        const y = originTile.y + dy;
        if (x < 0 || y < 0 || x >= meta.width || y >= meta.height) continue;
        const ch = meta.tiles[y][x];
        if (ch === DUN_TILES.WALL) continue;
        const k = tileKey(x, y);
        if (run.floorItems.has(k) || run.chests.has(k)) continue;
        return { x, y };
      }
    }
  }
  return null;
}

function syncCombatPositions(run) {
  if (!run.combat) return;

  const pTile = toTile(run.player);
  const p = run.combat.get('player');
  if (p) {
    p.pos.x = pTile.x;
    p.pos.y = pTile.y;
    p.stats.hp = run.player.stats.hp;
    p.stats.maxHP = run.player.stats.maxHp;
    p.stats.attack = run.player.stats.attack;
    p.stats.defense = run.player.stats.defense;
    p.stats.speed = run.player.stats.speed;
  }

  for (const ee of run.enemies) {
    const e = ee.enemy;
    const ce = run.combat.get(e.id);
    if (!ce) continue;
    ce.pos.x = e.pos.x;
    ce.pos.y = e.pos.y;
    ce.stats.hp = e.hp;
    ce.stats.maxHP = e.maxHp;
    ce.stats.attack = e.attack;
    ce.stats.defense = e.defense;
    ce.stats.speed = Math.max(1, Math.round(e.speed * 10));
    ce.alive = !e.isDead();
  }
}

function tryPlayerAttack(run, ui) {
  if (!run.combat) return;

  const pTile = toTile(run.player);

  // Pick nearest enemy within 1 tile.
  let best = null;
  for (const ee of run.enemies) {
    if (ee.enemy.isDead()) continue;
    const d = distManhattan(pTile, ee.enemy.pos);
    if (d > 1) continue;
    if (!best || d < best.d) best = { d, id: ee.enemy.id };
  }

  if (!best) {
    ui.pushLog('No enemy in range.', 'info');
    return;
  }

  const res = run.combat.requestAttack('player', best.id, { mode: 'melee' });
  if (!res?.ok) ui.pushLog('Attack failed.', 'bad');

  // Apply HP changes back to gameplay stats immediately.
  const p = run.combat.get('player');
  if (p) run.player.stats.hp = p.stats.hp;

  const target = run.combat.get(best.id);
  const ee = run.enemies.find(x => x.enemy.id === best.id);
  if (target && ee) ee.enemy.hp = target.stats.hp;

  // Emit some particles for feedback.
  if (target && ee) {
    const px = ee.pos.x + ee.size.x * 0.5;
    const py = ee.pos.y + ee.size.y * 0.5;
    run.__sprites?.particles?.emitSparks?.(px, py, 10);
  }
}

function handleTileInteractions(run, ui) {
  const t = toTile(run.player);

  // Explore minimap around player
  reveal(run, t.x, t.y);

  // Items
  const k = tileKey(t.x, t.y);
  const drop = run.floorItems.get(k);
  if (drop) {
    const beforeGold = run.player.inventory.gold;
    const res = run.player.inventory.add(drop.item);
    if (res?.message) ui.pushLog(res.message, res.ok ? 'good' : 'bad');

    // Track gold collected
    const deltaGold = run.player.inventory.gold - beforeGold;
    if (deltaGold > 0) run.stats.goldCollected += deltaGold;

    if (res?.ok) run.floorItems.delete(k);
  }

  // Chests
  const chestEntry = run.chests.get(k);
  if (chestEntry && chestEntry.chest && !chestEntry.chest.opened) {
    const opened = chestEntry.chest.open();
    if (opened?.message) ui.pushLog(opened.message, 'info');
    for (const it of opened.items || []) {
      attachItemIcon(it, run.__spritesBundle || run._spritesBundle || spritesBundleFallback());
      const beforeGold = run.player.inventory.gold;
      const res = run.player.inventory.add(it);
      if (res?.message) ui.pushLog(res.message, res.ok ? 'good' : 'bad');
      const deltaGold = run.player.inventory.gold - beforeGold;
      if (deltaGold > 0) run.stats.goldCollected += deltaGold;
    }
  }

  // Stairs down / up
  const ch = run.charTiles?.[t.y]?.[t.x];
  if (ch === DUN_TILES.STAIRS_DOWN) {
    // Next floor / victory
    if (run.floor >= MAX_FLOOR) {
      run.state = 'victory';
      ui.showVictory({ ...run.stats, floorsCleared: MAX_FLOOR }, 'You escaped the Depths of Mimir!');
      return;
    }

    run.state = 'transition';
    ui.showTransition(`Descending to Floor ${run.floor + 1}...`);

    // After a short delay, build next floor.
    setTimeout(() => {
      // game instance is not directly available here; main loop calls load via UI dispatch.
      // We trigger a restart-like path by using a custom event.
      window.dispatchEvent(new CustomEvent('dungeon/nextFloor', { detail: { floor: run.floor + 1 } }));
    }, 250);
  }

  if (ch === DUN_TILES.STAIRS_UP && run.floor > 1) {
    run.state = 'transition';
    ui.showTransition(`Ascending to Floor ${run.floor - 1}...`);
    setTimeout(() => {
      window.dispatchEvent(new CustomEvent('dungeon/nextFloor', { detail: { floor: run.floor - 1 } }));
    }, 250);
  }
}

function reveal(run, px, py) {
  if (!run.explored) return;
  const r = 4;
  for (let dy = -r; dy <= r; dy++) {
    for (let dx = -r; dx <= r; dx++) {
      const x = px + dx;
      const y = py + dy;
      if (y < 0 || x < 0 || y >= run.explored.length || x >= run.explored[0].length) continue;
      run.explored[y][x] = true;
    }
  }
}

function drawPickupsAndChests(ctx, camera, run, spritesBundle) {
  // Draw items
  for (const { x, y, item } of run.floorItems.values()) {
    const wx = x * TILE_SIZE;
    const wy = y * TILE_SIZE;
    const sxy = camera.worldToScreen(wx, wy);
    const icon = item?.icon;
    if (icon?.image) {
      ctx.drawImage(icon.image, icon.sx, icon.sy, icon.sw, icon.sh, (sxy.x | 0), (sxy.y | 0), TILE_SIZE, TILE_SIZE);
    }
  }

  // Draw chests
  for (const { x, y, chest } of run.chests.values()) {
    const wx = x * TILE_SIZE;
    const wy = y * TILE_SIZE;
    const sxy = camera.worldToScreen(wx, wy);
    const icon = chest.opened ? chest.iconOpen : chest.iconClosed;
    if (icon?.image) {
      ctx.drawImage(icon.image, icon.sx, icon.sy, icon.sw, icon.sh, (sxy.x | 0), (sxy.y | 0), TILE_SIZE, TILE_SIZE);
    }
  }
}

function buildUIState(run) {
  const player = run.player;
  const inv = player?.inventory;

  // Convert Inventory.items to fixed slots.
  const capacity = inv?.capacity ?? 0;
  const slots = new Array(capacity).fill(null);
  for (let i = 0; i < capacity; i++) slots[i] = inv.items[i] ?? null;

  // UI expects equipped: {weapon, armor}
  const equipped = {
    weapon: inv?.equipment?.weapon ?? null,
    armor: inv?.equipment?.chest ?? inv?.equipment?.helmet ?? inv?.equipment?.boots ?? null,
  };

  // Expose player state in the UI's expected schema.
  return {
    player: {
      hp: player?.stats?.hp ?? 0,
      hpMax: player?.stats?.maxHp ?? 1,
      gold: inv?.gold ?? 0,
      equipped,
    },
    floor: run.floor,
    stats: { ...run.stats },
    inventory: {
      slots,
      capacity,
    },
    minimap: {
      explored: run.explored,
      width: run.meta?.width ?? 0,
      height: run.meta?.height ?? 0,
      playerX: toTile(player ?? { pos: { x: 0, y: 0 }, size: { x: 0, y: 0 } }).x,
      playerY: toTile(player ?? { pos: { x: 0, y: 0 }, size: { x: 0, y: 0 } }).y,
    },
  };
}

function wireMobileControls() {
  const root = document.getElementById('mobile-controls');
  if (!root) return;

  const press = (code, down) => {
    const type = down ? 'keydown' : 'keyup';
    const evt = new KeyboardEvent(type, { code, bubbles: true });
    window.dispatchEvent(evt);
  };

  for (const btn of root.querySelectorAll('button[data-key]')) {
    const code = btn.getAttribute('data-key');
    if (!code) continue;

    btn.addEventListener('touchstart', (e) => {
      e.preventDefault();
      press(code, true);
    }, { passive: false });

    btn.addEventListener('touchend', (e) => {
      e.preventDefault();
      press(code, false);
    }, { passive: false });

    // Also allow mouse
    btn.addEventListener('mousedown', (e) => {
      e.preventDefault();
      press(code, true);
    });
    btn.addEventListener('mouseup', (e) => {
      e.preventDefault();
      press(code, false);
    });
  }
}

// Placeholder when handleTileInteractions needs icons but doesn’t have a reference.
function spritesBundleFallback() {
  return { sheet: null, sprites: {} };
}
