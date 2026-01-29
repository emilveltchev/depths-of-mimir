/**
 * combat.js - Lightweight combat module for a roguelike dungeon crawler.
 *
 * Design goals:
 * - "Feels good" without locking you into a renderer.
 * - Speed-based initiative (ATB-style): faster units act more often.
 * - Melee + ranged attacks with simple distance/range rules.
 * - Damage randomness + critical hits.
 * - Combat log + events for UI.
 * - Optional, simple attack "animations" via DOM class toggles or a custom animator.
 *
 * Usage:
 *   import { CombatSystem, createEntity } from './combat.js';
 */

/** @typedef {'player'|'enemy'} Team */
/** @typedef {'melee'|'ranged'} AttackMode */

/**
 * @typedef {Object} Stats
 * @property {number} maxHP
 * @property {number} hp
 * @property {number} attack
 * @property {number} defense
 * @property {number} speed          // higher = acts more often
 * @property {number} [critChance]   // 0..1
 * @property {number} [critMult]     // e.g. 1.5, 2
 */

/**
 * @typedef {Object} Entity
 * @property {string} id
 * @property {string} name
 * @property {Team} team
 * @property {Stats} stats
 * @property {{x:number,y:number}} [pos]
 * @property {HTMLElement|null} [el] // optional: used by default DOM animator
 * @property {boolean} [alive]
 * @property {number} [nextActAt]    // internal scheduler
 */

/**
 * Small event emitter.
 */
class Emitter {
  constructor() { this._handlers = new Map(); }
  on(event, fn) {
    const arr = this._handlers.get(event) ?? [];
    arr.push(fn);
    this._handlers.set(event, arr);
    return () => this.off(event, fn);
  }
  off(event, fn) {
    const arr = this._handlers.get(event);
    if (!arr) return;
    const i = arr.indexOf(fn);
    if (i >= 0) arr.splice(i, 1);
  }
  emit(event, payload) {
    const arr = this._handlers.get(event);
    if (!arr) return;
    for (const fn of [...arr]) {
      try { fn(payload); } catch (e) { /* don't crash combat on UI errors */ }
    }
  }
}

/**
 * Default RNG wrapper so you can inject a seeded RNG.
 */
function defaultRng() {
  return Math.random();
}

function clamp(n, a, b) {
  return Math.max(a, Math.min(b, n));
}

function dist(a, b) {
  const ax = a?.pos?.x ?? 0;
  const ay = a?.pos?.y ?? 0;
  const bx = b?.pos?.x ?? 0;
  const by = b?.pos?.y ?? 0;
  return Math.hypot(ax - bx, ay - by);
}

/**
 * Creates a combat entity with sane defaults.
 *
 * @param {Partial<Entity> & {id:string,name:string,team:Team,stats:Partial<Stats>}} input
 * @returns {Entity}
 */
export function createEntity(input) {
  const s = input.stats ?? {};
  const maxHP = Math.max(1, Math.floor(s.maxHP ?? s.hp ?? 10));
  const hp = clamp(Math.floor(s.hp ?? maxHP), 0, maxHP);
  return {
    id: input.id,
    name: input.name,
    team: input.team,
    pos: input.pos ?? { x: 0, y: 0 },
    el: input.el ?? null,
    alive: hp > 0,
    nextActAt: 0,
    stats: {
      maxHP,
      hp,
      attack: Math.max(0, Math.floor(s.attack ?? 3)),
      defense: Math.max(0, Math.floor(s.defense ?? 1)),
      speed: Math.max(1, Number(s.speed ?? 10)),
      critChance: clamp(Number(s.critChance ?? 0.1), 0, 1),
      critMult: Math.max(1, Number(s.critMult ?? 1.75)),
    },
  };
}

/**
 * Default simple DOM animator.
 * Adds transient CSS classes to attacker/defender elements.
 * You can style these globally (recommended):
 *   .combat-attack { transform: translateX(4px); }
 *   .combat-hit { filter: brightness(1.4); }
 *   .combat-crit { outline: 2px solid gold; }
 *   .combat-death { opacity: 0.3; }
 */
function defaultAnimator(ev) {
  const { attacker, defender, kind, critical } = ev;
  const a = attacker?.el;
  const d = defender?.el;
  const pulse = (el, cls, ms = 120) => {
    if (!el) return;
    el.classList.add(cls);
    setTimeout(() => el.classList.remove(cls), ms);
  };

  if (kind === 'attack') {
    pulse(a, 'combat-attack', 120);
  } else if (kind === 'hit') {
    pulse(d, 'combat-hit', 160);
    if (critical) pulse(d, 'combat-crit', 240);
  } else if (kind === 'miss') {
    pulse(d, 'combat-miss', 140);
  } else if (kind === 'death') {
    if (d) d.classList.add('combat-death');
  }
}

/**
 * @typedef {Object} CombatOptions
 * @property {'atb'|'turn'} [mode]           // atb = speed-based scheduler; turn = strict alternating by initiative
 * @property {() => number} [rng]            // returns 0..1
 * @property {(line:string, meta?:any)=>void} [onLog]
 * @property {(ev:any)=>void} [onAnimation]  // if omitted, uses defaultAnimator (DOM-class pulses)
 * @property {number} [meleeRange]
 * @property {number} [rangedRange]
 * @property {number} [variance]             // e.g. 0.15 => +/-15%
 * @property {number} [speedToDelay]         // converts speed to time between actions (ATB)
 */

export class CombatSystem {
  /** @param {CombatOptions} [opts] */
  constructor(opts = {}) {
    this.mode = opts.mode ?? 'atb';
    this.rng = opts.rng ?? defaultRng;
    this.variance = clamp(Number(opts.variance ?? 0.15), 0, 0.75);
    this.meleeRange = Number(opts.meleeRange ?? 1.25);
    this.rangedRange = Number(opts.rangedRange ?? 6.5);

    // Action scheduler: nextActAt advances in abstract "time".
    // delay = speedToDelay / speed.
    this.speedToDelay = Number(opts.speedToDelay ?? 100);

    this.emitter = new Emitter();
    if (opts.onLog) this.on('log', ({ line, meta }) => opts.onLog(line, meta));

    this.animator = opts.onAnimation ?? ((ev) => {
      // If running in Node/non-DOM, default animator is a no-op.
      if (typeof document === 'undefined') return;
      defaultAnimator(ev);
    });

    /** @type {Map<string, Entity>} */
    this.entities = new Map();

    this._now = 0;
    this._started = false;
    this._ended = false;

    // In turn mode, we maintain an explicit index order.
    this._turnOrder = [];
    this._turnIndex = 0;

    // For player-directed actions in ATB: player may only act on their own turns.
    this._pendingPlayerAction = null;

    /** @type {string[]} */
    this.log = [];
  }

  on(event, fn) { return this.emitter.on(event, fn); }

  /** @returns {Entity[]} */
  list() { return [...this.entities.values()]; }

  /** @param {Entity} e */
  addEntity(e) {
    this.entities.set(e.id, e);
    this.emitter.emit('state', this.snapshot());
  }

  /** @param {string} id */
  get(id) { return this.entities.get(id) ?? null; }

  /**
   * Call once when a combat starts.
   */
  start() {
    this._started = true;
    this._ended = false;
    this._now = 0;

    for (const e of this.entities.values()) {
      e.alive = e.stats.hp > 0;
      e.nextActAt = 0;
    }

    if (this.mode === 'turn') {
      this._turnOrder = this._computeTurnOrder();
      this._turnIndex = 0;
    }

    this._log(`Combat started.`);
    this.emitter.emit('start', this.snapshot());
    this.emitter.emit('state', this.snapshot());
  }

  /**
   * Snapshot for UI.
   */
  snapshot() {
    return {
      started: this._started,
      ended: this._ended,
      mode: this.mode,
      now: this._now,
      entities: this.list().map(e => ({
        id: e.id,
        name: e.name,
        team: e.team,
        alive: e.alive,
        pos: e.pos,
        stats: { ...e.stats },
        nextActAt: e.nextActAt,
      })),
      log: [...this.log],
      turn: this.mode === 'turn' ? this._turnOrder[this._turnIndex]?.id ?? null : null,
      ready: this.mode === 'atb' ? this._whoActsNext()?.id ?? null : null,
    };
  }

  /**
   * Returns winning team when combat ends, else null.
   * @returns {Team|null}
   */
  winner() {
    const alive = this.list().filter(e => e.alive);
    const teams = new Set(alive.map(e => e.team));
    if (teams.size <= 1) return alive[0]?.team ?? null;
    return null;
  }

  /**
   * Schedules or immediately performs the player's attack.
   *
   * In ATB mode: call this when the player is the next actor (see snapshot().ready).
   * In TURN mode: call this when it's the player's turn (see snapshot().turn).
   *
   * @param {string} attackerId
   * @param {string} defenderId
   * @param {{mode?:AttackMode}} [opts]
   */
  requestAttack(attackerId, defenderId, opts = {}) {
    const attacker = this.get(attackerId);
    const defender = this.get(defenderId);
    if (!attacker || !defender) return { ok: false, reason: 'bad_id' };
    if (!attacker.alive) return { ok: false, reason: 'attacker_dead' };
    if (!defender.alive) return { ok: false, reason: 'defender_dead' };

    const action = { type: 'attack', attackerId, defenderId, mode: opts.mode ?? 'melee' };

    // If action is not currently legal timing-wise, store it for the next legal moment.
    if (!this._isActorAllowedToAct(attacker)) {
      this._pendingPlayerAction = action;
      return { ok: true, queued: true };
    }

    this._pendingPlayerAction = null;
    const res = this._resolveAttack(attacker, defender, action.mode);
    this._afterAction(attacker);
    this._checkEnd();
    this.emitter.emit('state', this.snapshot());
    return { ok: true, queued: false, result: res };
  }

  /**
   * Advance combat by one "action".
   * - In ATB: finds the next entity to act and performs AI for enemies; for players, uses queued action if present.
   * - In TURN: advances to the next entity in turn order.
   *
   * You typically call step() in your game loop when combat is active.
   */
  step() {
    if (!this._started || this._ended) return { ok: false, reason: 'not_active' };

    if (this.mode === 'turn') {
      const actor = this._turnOrder[this._turnIndex];
      if (!actor || !actor.alive) {
        this._advanceTurn();
        return this.step();
      }
      // Player turn must be driven by requestAttack(). Enemies act automatically.
      if (actor.team === 'enemy') {
        this._enemyAct(actor);
        this._advanceTurn();
        this._checkEnd();
        this.emitter.emit('state', this.snapshot());
        return { ok: true, kind: 'enemy_action' };
      }

      // Player turn: if a pending action exists for this actor, consume it.
      if (this._pendingPlayerAction && this._pendingPlayerAction.attackerId === actor.id) {
        const { defenderId, mode } = this._pendingPlayerAction;
        const defender = this.get(defenderId);
        if (defender?.alive) {
          this._resolveAttack(actor, defender, mode);
          this._pendingPlayerAction = null;
          this._advanceTurn();
          this._checkEnd();
          this.emitter.emit('state', this.snapshot());
          return { ok: true, kind: 'player_action' };
        }
        // Defender died before action; clear.
        this._pendingPlayerAction = null;
      }

      return { ok: true, kind: 'awaiting_player' };
    }

    // ATB mode
    const actor = this._whoActsNext();
    if (!actor) return { ok: false, reason: 'no_actor' };

    // Advance abstract time to actor's moment.
    this._now = Math.max(this._now, actor.nextActAt);

    if (actor.team === 'enemy') {
      this._enemyAct(actor);
      this._afterAction(actor);
      this._checkEnd();
      this.emitter.emit('state', this.snapshot());
      return { ok: true, kind: 'enemy_action', actorId: actor.id };
    }

    // Player actor: only act if action is queued; otherwise pause.
    if (this._pendingPlayerAction && this._pendingPlayerAction.attackerId === actor.id) {
      const defender = this.get(this._pendingPlayerAction.defenderId);
      if (defender?.alive) {
        this._resolveAttack(actor, defender, this._pendingPlayerAction.mode);
      } else {
        this._log(`${actor.name} hesitates... target is already down.`);
      }
      this._pendingPlayerAction = null;
      this._afterAction(actor);
      this._checkEnd();
      this.emitter.emit('state', this.snapshot());
      return { ok: true, kind: 'player_action', actorId: actor.id };
    }

    return { ok: true, kind: 'awaiting_player', actorId: actor.id };
  }

  /**
   * Helper for UIs: returns the entity that can act next in ATB mode.
   * @returns {Entity|null}
   */
  nextActor() {
    if (this.mode !== 'atb') return null;
    return this._whoActsNext();
  }

  /**
   * Returns whether a given actor may act now (timing-wise).
   */
  _isActorAllowedToAct(actor) {
    if (this._ended) return false;
    if (this.mode === 'turn') {
      return this._turnOrder[this._turnIndex]?.id === actor.id;
    }
    // ATB
    return this._whoActsNext()?.id === actor.id;
  }

  _computeTurnOrder() {
    const alive = this.list().filter(e => e.alive);
    // high speed first; stable tie-breaker by name then id
    return alive
      .slice()
      .sort((a, b) => (b.stats.speed - a.stats.speed) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  }

  _advanceTurn() {
    // Recompute when someone dies or at end of round.
    // For simplicity: recompute each time to reflect deaths.
    this._turnOrder = this._computeTurnOrder();
    if (this._turnOrder.length === 0) {
      this._turnIndex = 0;
      return;
    }
    const currentId = this._turnOrder[this._turnIndex]?.id;
    // Advance index.
    this._turnIndex = (this._turnIndex + 1) % this._turnOrder.length;
    // Prevent getting stuck if recompute changed order drastically.
    if (currentId && this._turnOrder[this._turnIndex]?.id === currentId && this._turnOrder.length > 1) {
      this._turnIndex = (this._turnIndex + 1) % this._turnOrder.length;
    }
  }

  _whoActsNext() {
    const alive = this.list().filter(e => e.alive);
    if (alive.length === 0) return null;
    let best = alive[0];
    for (const e of alive) {
      if (e.nextActAt < best.nextActAt) best = e;
    }
    // If multiple tie, pick higher speed.
    const tied = alive.filter(e => e.nextActAt === best.nextActAt);
    if (tied.length > 1) {
      tied.sort((a, b) => (b.stats.speed - a.stats.speed) || a.id.localeCompare(b.id));
      return tied[0];
    }
    return best;
  }

  _afterAction(actor) {
    // Schedule actor's next action.
    const delay = this.speedToDelay / Math.max(1, actor.stats.speed);
    actor.nextActAt = this._now + delay;
  }

  _enemyAct(enemy) {
    // Minimal but decent-feeling AI:
    // - prefer lowest HP% player target
    // - choose melee if in range else ranged if in range else "miss" (out of range)
    const players = this.list().filter(e => e.alive && e.team === 'player');
    if (players.length === 0) return;

    players.sort((a, b) => (a.stats.hp / a.stats.maxHP) - (b.stats.hp / b.stats.maxHP));
    const target = players[0];

    const d = dist(enemy, target);
    let mode = 'melee';
    if (d <= this.meleeRange) mode = 'melee';
    else if (d <= this.rangedRange) mode = 'ranged';
    else mode = 'ranged';

    this._resolveAttack(enemy, target, mode);
  }

  /**
   * Core damage formula.
   */
  _rollDamage(attacker, defender, mode) {
    // Base damage: attack minus defense, with floor.
    const atk = attacker.stats.attack;
    const def = defender.stats.defense;

    // Mode modifiers.
    const modeMult = mode === 'ranged' ? 0.95 : 1.0;

    let base = Math.max(1, Math.floor((atk * modeMult) - (def * 0.75)));

    // Randomness +/- variance
    const r = (1 - this.variance) + (2 * this.variance * this.rng());
    base = Math.max(1, Math.floor(base * r));

    // Critical hit
    const crit = this.rng() < (attacker.stats.critChance ?? 0);
    if (crit) base = Math.max(1, Math.floor(base * (attacker.stats.critMult ?? 1.5)));

    return { amount: base, crit };
  }

  _resolveAttack(attacker, defender, mode) {
    if (!attacker.alive || !defender.alive) return { ok: false, reason: 'dead' };

    const d = dist(attacker, defender);
    const range = mode === 'ranged' ? this.rangedRange : this.meleeRange;

    this.animator({ kind: 'attack', attacker, defender, mode });
    this.emitter.emit('animation', { kind: 'attack', attackerId: attacker.id, defenderId: defender.id, mode });

    if (d > range) {
      this._log(`${attacker.name} attacks, but is out of range!`);
      this.animator({ kind: 'miss', attacker, defender, mode });
      this.emitter.emit('animation', { kind: 'miss', attackerId: attacker.id, defenderId: defender.id, mode });
      return { ok: true, hit: false, outOfRange: true };
    }

    // Small hit chance bias using speed difference (feels good: fast targets evade slightly).
    const speedDiff = (defender.stats.speed - attacker.stats.speed);
    const evade = clamp(0.05 + (speedDiff > 0 ? speedDiff / 200 : 0), 0.05, 0.25);
    const hitRoll = this.rng();
    if (hitRoll < evade) {
      this._log(`${attacker.name} misses ${defender.name}.`);
      this.animator({ kind: 'miss', attacker, defender, mode });
      this.emitter.emit('animation', { kind: 'miss', attackerId: attacker.id, defenderId: defender.id, mode });
      return { ok: true, hit: false, outOfRange: false };
    }

    const { amount, crit } = this._rollDamage(attacker, defender, mode);
    defender.stats.hp = clamp(defender.stats.hp - amount, 0, defender.stats.maxHP);

    const verb = mode === 'ranged' ? 'shoots' : 'hits';
    const critText = crit ? ' CRITICAL!' : '';
    this._log(`${attacker.name} ${verb} ${defender.name} for ${amount} damage!${critText}`);

    this.animator({ kind: 'hit', attacker, defender, mode, damage: amount, critical: crit });
    this.emitter.emit('animation', { kind: 'hit', attackerId: attacker.id, defenderId: defender.id, mode, damage: amount, critical: crit });

    if (defender.stats.hp <= 0) {
      defender.alive = false;
      this._log(`${defender.name} dies.`);
      this.animator({ kind: 'death', attacker, defender, mode });
      this.emitter.emit('death', { id: defender.id, name: defender.name, team: defender.team, killedBy: attacker.id });
      this.emitter.emit('animation', { kind: 'death', defenderId: defender.id });
    }

    this.emitter.emit('hit', {
      attackerId: attacker.id,
      defenderId: defender.id,
      mode,
      damage: amount,
      critical: crit,
      defenderHP: defender.stats.hp,
    });

    return { ok: true, hit: true, damage: amount, critical: crit, defenderHP: defender.stats.hp };
  }

  _checkEnd() {
    const w = this.winner();
    if (!w) return;
    if (this._ended) return;
    this._ended = true;
    this._log(`Combat ends. ${w} wins.`);
    this.emitter.emit('end', { winner: w, snapshot: this.snapshot() });
  }

  _log(line, meta) {
    this.log.push(line);
    // Keep log from growing forever.
    if (this.log.length > 200) this.log.splice(0, this.log.length - 200);
    this.emitter.emit('log', { line, meta });
  }
}

// Optional CommonJS compatibility (if your bundler/engine uses require())
// eslint-disable-next-line no-undef
if (typeof module !== 'undefined' && typeof module.exports !== 'undefined') {
  // eslint-disable-next-line no-undef
  module.exports = { CombatSystem, createEntity };
}
