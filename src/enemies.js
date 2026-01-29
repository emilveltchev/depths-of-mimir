// enemies.js
// Enemy system for a roguelike dungeon crawler.
//
// Design goals:
// - Self-contained module with minimal assumptions about the rest of the game.
// - AI behaviors are expressed as intents (move/attack/shoot/etc.) so the caller
//   can resolve them according to its own movement/combat systems.

/** @typedef {{x:number,y:number}} Point */

export const BehaviorType = Object.freeze({
  PATROL: 'patrol',
  CHASE: 'chase',
  FLEE: 'flee',
  RANGED: 'ranged',
  BOSS: 'boss',
});

export const DamageType = Object.freeze({
  PHYSICAL: 'physical',
  MAGIC: 'magic',
});

export function makeRng(seed = 0x12345678) {
  // Tiny deterministic RNG (Mulberry32)
  let t = seed >>> 0;
  return {
    float() {
      t += 0x6D2B79F5;
      let x = Math.imul(t ^ (t >>> 15), 1 | t);
      x ^= x + Math.imul(x ^ (x >>> 7), 61 | x);
      return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
    },
    int(min, maxInclusive) {
      return Math.floor(this.float() * (maxInclusive - min + 1)) + min;
    },
    pick(arr) {
      return arr[this.int(0, Math.max(0, arr.length - 1))];
    },
    chance(p) {
      return this.float() < p;
    },
  };
}

function clamp(n, a, b) {
  return Math.max(a, Math.min(b, n));
}

function manhattan(a, b) {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

function sign(n) {
  return n === 0 ? 0 : n > 0 ? 1 : -1;
}

/**
 * Caller-provided world interface (optional):
 * - isWalkable(x, y, opts?) => boolean
 * - hasLineOfSight(from:Point,to:Point, opts?) => boolean
 */
function worldIsWalkable(world, x, y, opts) {
  if (world && typeof world.isWalkable === 'function') return !!world.isWalkable(x, y, opts);
  return true;
}

function worldHasLOS(world, from, to, opts) {
  if (world && typeof world.hasLineOfSight === 'function') return !!world.hasLineOfSight(from, to, opts);
  // Conservative default: assume LOS exists.
  return true;
}

/**
 * Intent returned by Enemy.act(). The game should interpret and resolve.
 * @typedef {(
 *  | {type:'wait'}
 *  | {type:'move', dx:number, dy:number}
 *  | {type:'melee', targetId?:string, targetPos:Point}
 *  | {type:'shoot', projectile:{kind:string, damage:number, speed:number, range:number, damageType:string}, targetPos:Point}
 *  | {type:'ability', name:string, data?:any}
 * )} EnemyIntent
 */

let _idSeq = 1;

export class Enemy {
  /**
   * @param {object} opts
   * @param {string} opts.kind
   * @param {string} opts.name
   * @param {Point} opts.pos
   * @param {number} opts.maxHp
   * @param {number} opts.attack
   * @param {number} opts.defense
   * @param {number} opts.speed
   * @param {string} opts.behavior
   * @param {number} [opts.aggroRange]
   * @param {number} [opts.preferredRange]
   * @param {number} [opts.level]
   */
  constructor(opts) {
    this.id = opts.id ?? `e${_idSeq++}`;
    this.kind = opts.kind;
    this.name = opts.name;

    this.pos = { x: opts.pos.x, y: opts.pos.y };

    this.maxHp = opts.maxHp;
    this.hp = opts.hp ?? opts.maxHp;

    this.attack = opts.attack;
    this.defense = opts.defense;
    this.speed = opts.speed;

    this.behavior = opts.behavior;
    this.level = opts.level ?? 1;

    // AI tuning
    this.aggroRange = opts.aggroRange ?? 6;
    this.preferredRange = opts.preferredRange ?? 4; // for ranged/spacing

    // State
    this.turnsAlive = 0;
    this.cooldowns = Object.create(null);

    // Drops
    this.goldMin = opts.goldMin ?? 0;
    this.goldMax = opts.goldMax ?? 0;
    this.dropTable = opts.dropTable ?? []; // [{id, chance, min, max}]
  }

  isDead() {
    return this.hp <= 0;
  }

  takeDamage(amount, damageType = DamageType.PHYSICAL) {
    // Basic mitigation. You can swap this with your own combat system.
    const mitigated = Math.max(0, Math.floor(amount - this.defense));
    this.hp = Math.max(0, this.hp - mitigated);
    return { dealt: mitigated, damageType };
  }

  heal(amount) {
    this.hp = clamp(this.hp + amount, 0, this.maxHp);
  }

  distanceTo(point) {
    return manhattan(this.pos, point);
  }

  /**
   * Generate drops when the enemy dies.
   * @param {ReturnType<typeof makeRng>} rng
   */
  generateDrops(rng) {
    const drops = [];

    const gold = this.goldMax > 0 ? rng.int(this.goldMin, this.goldMax) : 0;
    if (gold > 0) drops.push({ kind: 'gold', amount: gold });

    for (const entry of this.dropTable) {
      const chance = entry.chance ?? 0;
      if (!rng.chance(chance)) continue;
      const min = entry.min ?? 1;
      const max = entry.max ?? min;
      drops.push({ kind: 'item', id: entry.id, amount: rng.int(min, max) });
    }

    return drops;
  }

  /**
   * Decide what to do this turn.
   * @param {object} ctx
   * @param {Point} ctx.playerPos
   * @param {string} [ctx.playerId]
   * @param {any} [ctx.world]
   * @param {ReturnType<typeof makeRng>} ctx.rng
   * @returns {EnemyIntent}
   */
  act(ctx) {
    this.turnsAlive++;
    this._tickCooldowns();

    const hpFrac = this.hp / this.maxHp;

    // Global flee override
    if (hpFrac <= 0.25 && this.behavior !== BehaviorType.BOSS) {
      return Behaviors.flee(this, ctx);
    }

    switch (this.behavior) {
      case BehaviorType.PATROL:
        return Behaviors.patrol(this, ctx);
      case BehaviorType.CHASE:
        return Behaviors.chase(this, ctx);
      case BehaviorType.RANGED:
        return Behaviors.ranged(this, ctx);
      case BehaviorType.BOSS:
        return Behaviors.boss(this, ctx);
      case BehaviorType.FLEE:
        return Behaviors.flee(this, ctx);
      default:
        return { type: 'wait' };
    }
  }

  _tickCooldowns() {
    for (const k of Object.keys(this.cooldowns)) {
      this.cooldowns[k] = Math.max(0, (this.cooldowns[k] ?? 0) - 1);
    }
  }

  _setCd(name, turns) {
    this.cooldowns[name] = Math.max(this.cooldowns[name] ?? 0, turns);
  }

  _cdReady(name) {
    return (this.cooldowns[name] ?? 0) <= 0;
  }
}

export const Behaviors = {
  /** Wander randomly. */
  patrol(enemy, ctx) {
    // If player is close, switch to chase-like behavior.
    if (enemy.distanceTo(ctx.playerPos) <= enemy.aggroRange) {
      return this.chase(enemy, ctx);
    }

    // Random move (4-dir)
    const dirs = [
      { dx: 1, dy: 0 },
      { dx: -1, dy: 0 },
      { dx: 0, dy: 1 },
      { dx: 0, dy: -1 },
      { dx: 0, dy: 0 }, // sometimes wait
    ];

    for (let i = 0; i < 6; i++) {
      const d = ctx.rng.pick(dirs);
      const nx = enemy.pos.x + d.dx;
      const ny = enemy.pos.y + d.dy;
      if (d.dx === 0 && d.dy === 0) return { type: 'wait' };
      if (worldIsWalkable(ctx.world, nx, ny, { enemy })) return { type: 'move', dx: d.dx, dy: d.dy };
    }

    return { type: 'wait' };
  },

  /** Pursue and melee when adjacent. */
  chase(enemy, ctx) {
    const d = enemy.distanceTo(ctx.playerPos);
    if (d <= 1) {
      return { type: 'melee', targetId: ctx.playerId, targetPos: { ...ctx.playerPos } };
    }

    if (d > enemy.aggroRange) {
      return this.patrol(enemy, ctx);
    }

    const dx = sign(ctx.playerPos.x - enemy.pos.x);
    const dy = sign(ctx.playerPos.y - enemy.pos.y);

    // Try step in the dominant direction first, then alternate.
    const options =
      Math.abs(ctx.playerPos.x - enemy.pos.x) >= Math.abs(ctx.playerPos.y - enemy.pos.y)
        ? [
            { dx, dy: 0 },
            { dx: 0, dy },
          ]
        : [
            { dx: 0, dy },
            { dx, dy: 0 },
          ];

    for (const o of options) {
      const nx = enemy.pos.x + o.dx;
      const ny = enemy.pos.y + o.dy;
      if (o.dx === 0 && o.dy === 0) continue;
      if (worldIsWalkable(ctx.world, nx, ny, { enemy })) return { type: 'move', dx: o.dx, dy: o.dy };
    }

    return { type: 'wait' };
  },

  /** Run away from the player; if blocked, wait. */
  flee(enemy, ctx) {
    const dx = sign(enemy.pos.x - ctx.playerPos.x);
    const dy = sign(enemy.pos.y - ctx.playerPos.y);

    const options =
      Math.abs(enemy.pos.x - ctx.playerPos.x) >= Math.abs(enemy.pos.y - ctx.playerPos.y)
        ? [
            { dx, dy: 0 },
            { dx: 0, dy },
          ]
        : [
            { dx: 0, dy },
            { dx, dy: 0 },
          ];

    for (const o of options) {
      const nx = enemy.pos.x + o.dx;
      const ny = enemy.pos.y + o.dy;
      if (o.dx === 0 && o.dy === 0) continue;
      if (worldIsWalkable(ctx.world, nx, ny, { enemy })) return { type: 'move', dx: o.dx, dy: o.dy };
    }

    return { type: 'wait' };
  },

  /** Keep distance and shoot when possible; otherwise reposition. */
  ranged(enemy, ctx) {
    const d = enemy.distanceTo(ctx.playerPos);

    const hasLos = worldHasLOS(ctx.world, enemy.pos, ctx.playerPos, { enemy });

    // If too close, step away.
    if (d <= 2) {
      return this.flee(enemy, ctx);
    }

    // If in good range and LOS, shoot.
    if (d <= enemy.preferredRange && hasLos) {
      return enemy._rangedAttack(ctx);
    }

    // Otherwise, chase but stop at spacing.
    if (d > enemy.preferredRange) {
      return this.chase(enemy, ctx);
    }

    return { type: 'wait' };
  },

  /** Boss behavior is usually a mix: approach, big attacks, sometimes ranged. */
  boss(enemy, ctx) {
    // Default boss brain: if special ready, use it; else ranged if exists; else chase.
    if (typeof enemy._bossAct === 'function') return enemy._bossAct(ctx);
    return this.chase(enemy, ctx);
  },
};

// ---------------------- Enemy Types ----------------------

export class Slime extends Enemy {
  constructor(pos, level = 1) {
    super({
      kind: 'slime',
      name: 'Slime',
      pos,
      level,
      maxHp: 8 + Math.floor(level * 1.5),
      attack: 2 + Math.floor(level * 0.5),
      defense: 0 + Math.floor(level * 0.2),
      speed: 0.8,
      behavior: BehaviorType.CHASE,
      aggroRange: 5,
      goldMin: 0,
      goldMax: 2 + Math.floor(level / 2),
      dropTable: [
        { id: 'goo', chance: 0.15, min: 1, max: 1 },
      ],
    });
  }
}

export class Skeleton extends Enemy {
  constructor(pos, level = 1) {
    super({
      kind: 'skeleton',
      name: 'Skeleton',
      pos,
      level,
      maxHp: 14 + level * 2,
      attack: 4 + Math.floor(level * 0.7),
      defense: 1 + Math.floor(level * 0.3),
      speed: 1.0,
      behavior: BehaviorType.RANGED,
      aggroRange: 7,
      preferredRange: 5,
      goldMin: 1,
      goldMax: 4 + Math.floor(level / 2),
      dropTable: [
        { id: 'bone', chance: 0.35, min: 1, max: 3 },
        { id: 'arrow', chance: 0.10, min: 1, max: 2 },
      ],
    });

    this._setCd('shoot', 0);
  }

  _rangedAttack(ctx) {
    if (!this._cdReady('shoot')) return { type: 'wait' };
    this._setCd('shoot', 2);
    return {
      type: 'shoot',
      projectile: {
        kind: 'bone',
        damage: this.attack,
        speed: 10,
        range: 7,
        damageType: DamageType.PHYSICAL,
      },
      targetPos: { ...ctx.playerPos },
    };
  }
}

export class Ghost extends Enemy {
  constructor(pos, level = 1) {
    super({
      kind: 'ghost',
      name: 'Ghost',
      pos,
      level,
      maxHp: 12 + level * 2,
      attack: 5 + Math.floor(level * 0.8),
      defense: 0,
      speed: 1.2,
      behavior: BehaviorType.CHASE,
      aggroRange: 8,
      goldMin: 2,
      goldMax: 6 + Math.floor(level / 2),
      dropTable: [
        { id: 'ectoplasm', chance: 0.20, min: 1, max: 1 },
        { id: 'mana_potion', chance: 0.08, min: 1, max: 1 },
      ],
    });

    // Phasing: can pass through walls briefly.
    this.phaseTurnsRemaining = 0;
    this._setCd('phase', 0);
  }

  act(ctx) {
    this.turnsAlive++;
    this._tickCooldowns();

    // Trigger phase when blocked while chasing and phase is ready.
    const d = this.distanceTo(ctx.playerPos);
    if (d <= this.aggroRange && this._cdReady('phase') && this.phaseTurnsRemaining <= 0) {
      const dx = sign(ctx.playerPos.x - this.pos.x);
      const dy = sign(ctx.playerPos.y - this.pos.y);
      const nx = this.pos.x + dx;
      const ny = this.pos.y + dy;
      // If direct step is blocked, phase.
      if (!worldIsWalkable(ctx.world, nx, ny, { enemy: this, phasing: false })) {
        this.phaseTurnsRemaining = 2;
        this._setCd('phase', 6);
        return { type: 'ability', name: 'phase', data: { turns: 2 } };
      }
    }

    if (this.phaseTurnsRemaining > 0) this.phaseTurnsRemaining--;

    // During phase, behave like chase but allow walking through walls.
    if (d <= 1) return { type: 'melee', targetId: ctx.playerId, targetPos: { ...ctx.playerPos } };

    const dx = sign(ctx.playerPos.x - this.pos.x);
    const dy = sign(ctx.playerPos.y - this.pos.y);

    const options =
      Math.abs(ctx.playerPos.x - this.pos.x) >= Math.abs(ctx.playerPos.y - this.pos.y)
        ? [
            { dx, dy: 0 },
            { dx: 0, dy },
          ]
        : [
            { dx: 0, dy },
            { dx, dy: 0 },
          ];

    const phasing = this.phaseTurnsRemaining > 0;
    for (const o of options) {
      const nx = this.pos.x + o.dx;
      const ny = this.pos.y + o.dy;
      if (worldIsWalkable(ctx.world, nx, ny, { enemy: this, phasing })) {
        return { type: 'move', dx: o.dx, dy: o.dy };
      }
    }

    return { type: 'wait' };
  }
}

export class Orc extends Enemy {
  constructor(pos, level = 1) {
    super({
      kind: 'orc',
      name: 'Orc',
      pos,
      level,
      maxHp: 24 + level * 4,
      attack: 8 + Math.floor(level * 1.1),
      defense: 2 + Math.floor(level * 0.4),
      speed: 1.0,
      behavior: BehaviorType.CHASE,
      aggroRange: 8,
      goldMin: 3,
      goldMax: 10 + level,
      dropTable: [
        { id: 'meat', chance: 0.18, min: 1, max: 1 },
        { id: 'rage_tonic', chance: 0.06, min: 1, max: 1 },
      ],
    });

    this._setCd('charge', 0);
  }

  act(ctx) {
    this.turnsAlive++;
    this._tickCooldowns();

    const d = this.distanceTo(ctx.playerPos);

    // Charge: if in a straight-ish line and not too close.
    if (d >= 3 && d <= 6 && this._cdReady('charge')) {
      const dx = sign(ctx.playerPos.x - this.pos.x);
      const dy = sign(ctx.playerPos.y - this.pos.y);
      // Prefer charging along one axis.
      const axis = Math.abs(ctx.playerPos.x - this.pos.x) >= Math.abs(ctx.playerPos.y - this.pos.y) ? 'x' : 'y';
      const step = axis === 'x' ? { dx, dy: 0 } : { dx: 0, dy };

      // Check first two tiles for walkability. If okay, execute charge ability.
      const p1 = { x: this.pos.x + step.dx, y: this.pos.y + step.dy };
      const p2 = { x: this.pos.x + step.dx * 2, y: this.pos.y + step.dy * 2 };
      if (worldIsWalkable(ctx.world, p1.x, p1.y, { enemy: this }) && worldIsWalkable(ctx.world, p2.x, p2.y, { enemy: this })) {
        this._setCd('charge', 5);
        return {
          type: 'ability',
          name: 'charge',
          data: {
            dx: step.dx,
            dy: step.dy,
            tiles: 2,
            impactDamage: this.attack + 4,
          },
        };
      }
    }

    // Otherwise default chase/melee.
    return super.act(ctx);
  }
}

export class BossEnemy extends Enemy {
  /**
   * @param {Point} pos
   * @param {number} level
   * @param {object} [opts]
   */
  constructor(pos, level = 1, opts = {}) {
    super({
      kind: opts.kind ?? 'boss',
      name: opts.name ?? 'Boss',
      pos,
      level,
      maxHp: opts.maxHp ?? (80 + level * 18),
      attack: opts.attack ?? (14 + level * 2),
      defense: opts.defense ?? (4 + Math.floor(level * 0.6)),
      speed: opts.speed ?? 1.0,
      behavior: BehaviorType.BOSS,
      aggroRange: 12,
      preferredRange: 6,
      goldMin: 20 + level * 2,
      goldMax: 40 + level * 4,
      dropTable: opts.dropTable ?? [
        { id: 'boss_key', chance: 1.0, min: 1, max: 1 },
        { id: 'health_potion', chance: 0.60, min: 1, max: 2 },
        { id: 'rare_upgrade', chance: 0.15, min: 1, max: 1 },
      ],
    });

    this._setCd('slam', 0);
    this._setCd('bolt', 0);
  }

  _bossAct(ctx) {
    const d = this.distanceTo(ctx.playerPos);

    // Big slam if adjacent.
    if (d <= 1 && this._cdReady('slam')) {
      this._setCd('slam', 4);
      return {
        type: 'ability',
        name: 'slam',
        data: {
          radius: 1,
          damage: this.attack + 6,
          knockback: 1,
        },
      };
    }

    // Ranged bolt if in LOS.
    if (d <= this.preferredRange && worldHasLOS(ctx.world, this.pos, ctx.playerPos, { enemy: this }) && this._cdReady('bolt')) {
      this._setCd('bolt', 3);
      return {
        type: 'shoot',
        projectile: {
          kind: 'dark_bolt',
          damage: this.attack + 2,
          speed: 12,
          range: 9,
          damageType: DamageType.MAGIC,
        },
        targetPos: { ...ctx.playerPos },
      };
    }

    // Close distance.
    return Behaviors.chase(this, ctx);
  }
}

// ---------------------- Spawning ----------------------

/**
 * @typedef {{x:number,y:number,w:number,h:number, tags?:string[]}} Room
 */

function randomPointInRoom(room, rng, margin = 1) {
  const x0 = room.x + margin;
  const y0 = room.y + margin;
  const x1 = room.x + room.w - 1 - margin;
  const y1 = room.y + room.h - 1 - margin;
  return {
    x: rng.int(Math.min(x0, x1), Math.max(x0, x1)),
    y: rng.int(Math.min(y0, y1), Math.max(y0, y1)),
  };
}

/**
 * Spawn enemies into rooms based on level difficulty.
 *
 * Inputs are intentionally generic.
 * @param {object} opts
 * @param {number} opts.level
 * @param {Room[]} opts.rooms
 * @param {any} [opts.world]
 * @param {ReturnType<typeof makeRng>} [opts.rng]
 * @param {number} [opts.bossEvery] - spawn a boss every N levels
 * @param {string[]} [opts.allowedKinds]
 * @returns {Enemy[]}
 */
export function spawnEnemiesForLevel(opts) {
  const level = opts.level ?? 1;
  const rooms = opts.rooms ?? [];
  const world = opts.world;
  const rng = opts.rng ?? makeRng(level * 1337);
  const bossEvery = opts.bossEvery ?? 5;

  const allowed = new Set(opts.allowedKinds ?? ['slime', 'skeleton', 'ghost', 'orc', 'boss']);

  // Difficulty budget: scale with level and number of rooms.
  const baseBudget = 6 + level * 2;
  const roomFactor = Math.max(1, Math.floor(rooms.length * 0.8));
  let budget = baseBudget + roomFactor;

  const enemies = [];

  // Boss on cadence: put boss in the last (largest) room.
  const shouldBoss = allowed.has('boss') && level % bossEvery === 0 && rooms.length > 0;
  if (shouldBoss) {
    const bossRoom = [...rooms].sort((a, b) => (b.w * b.h) - (a.w * a.h))[0];
    const pos = findWalkablePoint(bossRoom, rng, world, { attempts: 30 });
    enemies.push(new BossEnemy(pos, level));
    budget -= 10 + level; // boss consumes budget
  }

  // Per-room spawns
  for (const room of rooms) {
    if (budget <= 0) break;

    // Skip rooms tagged as safe.
    if (room.tags && room.tags.includes('safe')) continue;

    // Enemies per room depends on budget and room size.
    const roomSize = room.w * room.h;
    const maxInRoom = clamp(Math.floor(roomSize / 30), 1, 4);
    const count = clamp(rng.int(0, maxInRoom), 0, maxInRoom);

    for (let i = 0; i < count && budget > 0; i++) {
      const kind = pickEnemyKindForLevel(level, rng, allowed);
      const pos = findWalkablePoint(room, rng, world, { attempts: 20 });
      const enemy = createEnemy(kind, pos, level);
      enemies.push(enemy);
      budget -= threatCost(enemy);
    }
  }

  return enemies;
}

function findWalkablePoint(room, rng, world, { attempts = 20 } = {}) {
  for (let i = 0; i < attempts; i++) {
    const p = randomPointInRoom(room, rng, 1);
    if (worldIsWalkable(world, p.x, p.y, { spawn: true })) return p;
  }
  // Fallback to room center.
  const cx = room.x + Math.floor(room.w / 2);
  const cy = room.y + Math.floor(room.h / 2);
  return { x: cx, y: cy };
}

function threatCost(enemy) {
  // Rough cost to consume spawn budget.
  const hp = enemy.maxHp;
  const atk = enemy.attack;
  const def = enemy.defense;
  return Math.max(1, Math.floor((hp * 0.08) + (atk * 0.6) + (def * 0.4)));
}

function pickEnemyKindForLevel(level, rng, allowed) {
  // Weighted by level.
  const pool = [];
  if (allowed.has('slime')) pool.push(['slime', 50]);
  if (allowed.has('skeleton')) pool.push(['skeleton', level >= 2 ? 35 : 10]);
  if (allowed.has('ghost')) pool.push(['ghost', level >= 3 ? 25 : 5]);
  if (allowed.has('orc')) pool.push(['orc', level >= 4 ? 22 : 3]);

  const total = pool.reduce((s, [, w]) => s + w, 0);
  let roll = rng.float() * total;
  for (const [k, w] of pool) {
    roll -= w;
    if (roll <= 0) return k;
  }
  return pool.length ? pool[0][0] : 'slime';
}

export function createEnemy(kind, pos, level = 1) {
  switch (kind) {
    case 'slime':
      return new Slime(pos, level);
    case 'skeleton':
      return new Skeleton(pos, level);
    case 'ghost':
      return new Ghost(pos, level);
    case 'orc':
      return new Orc(pos, level);
    case 'boss':
      return new BossEnemy(pos, level);
    default:
      return new Slime(pos, level);
  }
}

export default {
  Enemy,
  Slime,
  Skeleton,
  Ghost,
  Orc,
  BossEnemy,
  Behaviors,
  BehaviorType,
  DamageType,
  spawnEnemiesForLevel,
  createEnemy,
  makeRng,
};
