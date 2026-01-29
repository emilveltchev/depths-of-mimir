/**
 * Item + Inventory System (roguelike dungeon crawler)
 *
 * - Item base class w/ name, description, type, rarity, effects
 * - Item types: Weapons, Armor, Consumables, Gold/Treasure
 * - Inventory: limited slots, equip/unequip, use, drop
 * - Item generation scales with dungeon level
 * - Rarity system with color coding
 * - Chests containing random items
 *
 * This module is framework-agnostic: provide your own Player/Entity object.
 * Suggested minimal entity interface for stats:
 *   entity.stats = { attack, defense, maxHp, hp, speed }
 */

// -------------------------
// Constants / “Enums”
// -------------------------

export const ItemType = Object.freeze({
  WEAPON: 'weapon',
  ARMOR: 'armor',
  CONSUMABLE: 'consumable',
  GOLD: 'gold',
  TREASURE: 'treasure',
});

export const WeaponType = Object.freeze({
  SWORD: 'sword',
  BOW: 'bow',
  STAFF: 'staff',
});

export const ArmorSlot = Object.freeze({
  HELMET: 'helmet',
  CHEST: 'chest',
  BOOTS: 'boots',
});

export const ConsumableType = Object.freeze({
  HEALTH_POTION: 'health_potion',
  SPEED_POTION: 'speed_potion',
  BOMB: 'bomb',
});

export const Rarity = Object.freeze({
  COMMON: 'common',
  UNCOMMON: 'uncommon',
  RARE: 'rare',
  LEGENDARY: 'legendary',
});

export const RARITY_META = Object.freeze({
  [Rarity.COMMON]: { label: 'Common', color: '#C8C8C8', multiplier: 1.0 },
  [Rarity.UNCOMMON]: { label: 'Uncommon', color: '#3BD16F', multiplier: 1.15 },
  [Rarity.RARE]: { label: 'Rare', color: '#3B82F6', multiplier: 1.35 },
  [Rarity.LEGENDARY]: { label: 'Legendary', color: '#F59E0B', multiplier: 1.75 },
});

// -------------------------
// Helpers
// -------------------------

/** @returns {string} */
function uid() {
  // Good enough for game items; swap for crypto.randomUUID() if desired.
  return `itm_${Math.random().toString(16).slice(2)}_${Date.now().toString(16)}`;
}

/**
 * @param {number} n
 * @param {number} min
 * @param {number} max
 */
function clamp(n, min, max) {
  return Math.max(min, Math.min(max, n));
}

/**
 * RNG adapter. Accepts:
 *  - rng.random(): number in [0,1)
 *  - rng(): number in [0,1)
 *  - undefined => Math.random
 */
function r01(rng) {
  if (!rng) return Math.random();
  if (typeof rng === 'function') return rng();
  if (typeof rng.random === 'function') return rng.random();
  if (typeof rng.next === 'function') return rng.next();
  return Math.random();
}

/** Weighted choice: entries = [{ value, weight }, ...] */
function weightedPick(entries, rng) {
  const total = entries.reduce((s, e) => s + Math.max(0, e.weight || 0), 0);
  if (total <= 0) return entries[0]?.value;
  let roll = r01(rng) * total;
  for (const e of entries) {
    roll -= Math.max(0, e.weight || 0);
    if (roll <= 0) return e.value;
  }
  return entries[entries.length - 1]?.value;
}

function intBetween(min, max, rng) {
  const r = r01(rng);
  return Math.floor(min + r * (max - min + 1));
}

// -------------------------
// Effects
// -------------------------

/**
 * Effect object convention:
 *   {
 *     stat: 'attack'|'defense'|'speed'|'hp'|'maxHp',
 *     op: 'add'|'mul'|'set',
 *     value: number,
 *     durationTurns?: number, // if you implement buffs
 *     sourceId?: string
 *   }
 */

function applyEffect(entity, effect) {
  if (!entity || !entity.stats || !effect) return;
  const { stat, op, value } = effect;
  if (!stat || !op) return;

  if (op === 'add') {
    entity.stats[stat] = (entity.stats[stat] ?? 0) + value;
  } else if (op === 'mul') {
    entity.stats[stat] = (entity.stats[stat] ?? 0) * value;
  } else if (op === 'set') {
    entity.stats[stat] = value;
  }

  // Clamp hp when relevant
  if (stat === 'hp' || stat === 'maxHp') {
    const maxHp = entity.stats.maxHp ?? entity.stats.hp ?? 0;
    if (typeof entity.stats.hp === 'number') {
      entity.stats.hp = clamp(entity.stats.hp, 0, maxHp);
    }
  }
}

function removeEffect(entity, effect) {
  // Only safely invert 'add' effects. If you need reversible mul/set, track baselines.
  if (!entity || !entity.stats || !effect) return;
  const { stat, op, value } = effect;
  if (op === 'add') {
    entity.stats[stat] = (entity.stats[stat] ?? 0) - value;
  }

  if (stat === 'hp' || stat === 'maxHp') {
    const maxHp = entity.stats.maxHp ?? entity.stats.hp ?? 0;
    if (typeof entity.stats.hp === 'number') {
      entity.stats.hp = clamp(entity.stats.hp, 0, maxHp);
    }
  }
}

// -------------------------
// Item Classes
// -------------------------

export class Item {
  /**
   * @param {object} opts
   * @param {string} opts.name
   * @param {string} [opts.description]
   * @param {string} opts.type
   * @param {string} [opts.rarity]
   * @param {Array<object>} [opts.effects]
   */
  constructor({ name, description = '', type, rarity = Rarity.COMMON, effects = [] }) {
    this.id = uid();
    this.name = name;
    this.description = description;
    this.type = type;
    this.rarity = rarity;
    this.effects = effects;
  }

  get rarityColor() {
    return (RARITY_META[this.rarity] || RARITY_META[Rarity.COMMON]).color;
  }

  /** Apply all effects (typical for equipment). */
  applyTo(entity) {
    for (const eff of this.effects) applyEffect(entity, eff);
  }

  /** Remove reversible effects (typical for unequip). */
  removeFrom(entity) {
    for (const eff of this.effects) removeEffect(entity, eff);
  }

  toJSON() {
    return {
      id: this.id,
      name: this.name,
      description: this.description,
      type: this.type,
      rarity: this.rarity,
      effects: this.effects,
    };
  }
}

export class Weapon extends Item {
  /**
   * @param {object} opts
   * @param {string} opts.weaponType
   * @param {number} opts.attackBonus
   */
  constructor({ name, description = '', rarity = Rarity.COMMON, weaponType, attackBonus = 1, effects = [] }) {
    super({ name, description, type: ItemType.WEAPON, rarity, effects });
    this.weaponType = weaponType;
    this.attackBonus = attackBonus;

    // Default: weapon boosts attack
    if (!this.effects?.length) {
      this.effects = [{ stat: 'attack', op: 'add', value: this.attackBonus, sourceId: this.id }];
    }
  }
}

export class Armor extends Item {
  /**
   * @param {object} opts
   * @param {string} opts.slot - helmet|chest|boots
   * @param {number} opts.defenseBonus
   */
  constructor({ name, description = '', rarity = Rarity.COMMON, slot, defenseBonus = 1, effects = [] }) {
    super({ name, description, type: ItemType.ARMOR, rarity, effects });
    this.slot = slot;
    this.defenseBonus = defenseBonus;

    // Default: armor boosts defense
    if (!this.effects?.length) {
      this.effects = [{ stat: 'defense', op: 'add', value: this.defenseBonus, sourceId: this.id }];
    }
  }
}

export class Consumable extends Item {
  /**
   * @param {object} opts
   * @param {string} opts.consumableType
   * @param {(user: any, ctx?: any)=>({ok:boolean,message?:string,consumed?:boolean})} opts.onUse
   */
  constructor({ name, description = '', rarity = Rarity.COMMON, consumableType, onUse }) {
    super({ name, description, type: ItemType.CONSUMABLE, rarity, effects: [] });
    this.consumableType = consumableType;
    this.onUse = onUse;
  }

  /**
   * Use the consumable.
   * @param {any} user - entity using the item
   * @param {any} [ctx] - optional context (target, map, combat, etc.)
   */
  use(user, ctx) {
    if (typeof this.onUse !== 'function') {
      return { ok: false, message: 'Nothing happens.', consumed: false };
    }
    const res = this.onUse(user, ctx) || { ok: true, consumed: true };
    // Default to consumed if ok and not specified.
    if (res.ok && typeof res.consumed !== 'boolean') res.consumed = true;
    return res;
  }
}

export class Gold extends Item {
  constructor({ amount = 1, rarity = Rarity.COMMON } = {}) {
    super({
      name: 'Gold',
      description: 'Shiny coins used to buy goods and services.',
      type: ItemType.GOLD,
      rarity,
      effects: [],
    });
    this.amount = amount;
  }

  toJSON() {
    return { ...super.toJSON(), amount: this.amount };
  }
}

export class Treasure extends Item {
  constructor({ name = 'Treasure', description = 'A valuable trinket.', value = 10, rarity = Rarity.UNCOMMON } = {}) {
    super({ name, description, type: ItemType.TREASURE, rarity, effects: [] });
    this.value = value;
  }

  toJSON() {
    return { ...super.toJSON(), value: this.value };
  }
}

// -------------------------
// Inventory
// -------------------------

export class Inventory {
  /**
   * @param {object} opts
   * @param {number} [opts.capacity] - number of slots (8-12 recommended)
   */
  constructor({ capacity = 10 } = {}) {
    this.capacity = clamp(capacity, 1, 99);
    /** @type {Item[]} */
    this.items = [];
    /** Equipment slots */
    this.equipment = {
      weapon: null,
      helmet: null,
      chest: null,
      boots: null,
    };
    /** Optional: store currency separately if desired */
    this.gold = 0;
  }

  get size() {
    return this.items.length;
  }

  get isFull() {
    return this.items.length >= this.capacity;
  }

  /**
   * Add an item to inventory.
   * Gold auto-deposits into this.gold (does not consume a slot).
   */
  add(item) {
    if (!item) return { ok: false, message: 'No item.' };

    if (item.type === ItemType.GOLD && typeof item.amount === 'number') {
      this.gold += item.amount;
      return { ok: true, message: `Picked up ${item.amount} gold.`, itemAdded: false };
    }

    if (this.isFull) return { ok: false, message: 'Inventory full.' };
    this.items.push(item);
    return { ok: true, message: `Picked up ${item.name}.`, itemAdded: true };
  }

  /** Find item index by id */
  indexOf(itemId) {
    return this.items.findIndex((it) => it.id === itemId);
  }

  /** Remove an item from inventory by id (does not unequip automatically). */
  remove(itemId) {
    const idx = this.indexOf(itemId);
    if (idx < 0) return { ok: false, message: 'Item not found.' };
    const [removed] = this.items.splice(idx, 1);
    return { ok: true, item: removed };
  }

  /**
   * Drop by id. Returns the dropped item for placing on the map.
   * If dropping equipped item, unequips first.
   */
  drop(itemId, entity) {
    // If equipped, unequip first
    for (const slot of Object.keys(this.equipment)) {
      const it = this.equipment[slot];
      if (it && it.id === itemId) {
        this.unequip(slot, entity);
        break;
      }
    }

    const res = this.remove(itemId);
    if (!res.ok) return res;
    return { ok: true, item: res.item, message: `Dropped ${res.item.name}.` };
  }

  /**
   * Equip a weapon/armor item by id.
   * @param {string} itemId
   * @param {any} entity - entity to apply effects to (optional but recommended)
   */
  equip(itemId, entity) {
    const idx = this.indexOf(itemId);
    if (idx < 0) return { ok: false, message: 'Item not in inventory.' };
    const item = this.items[idx];

    let slot = null;
    if (item.type === ItemType.WEAPON) slot = 'weapon';
    else if (item.type === ItemType.ARMOR) slot = item.slot;

    if (!slot || !(slot in this.equipment)) return { ok: false, message: 'Item is not equippable.' };

    // Unequip existing
    if (this.equipment[slot]) {
      this.unequip(slot, entity);
    }

    this.equipment[slot] = item;
    item.applyTo(entity);
    return { ok: true, message: `Equipped ${item.name}.`, slot, item };
  }

  /**
   * Unequip a slot.
   * @param {'weapon'|'helmet'|'chest'|'boots'} slot
   * @param {any} entity
   */
  unequip(slot, entity) {
    const item = this.equipment[slot];
    if (!item) return { ok: false, message: 'Nothing equipped.' };
    item.removeFrom(entity);
    this.equipment[slot] = null;
    return { ok: true, message: `Unequipped ${item.name}.`, item };
  }

  /**
   * Use a consumable by id.
   * Removes it from inventory if consumed.
   */
  use(itemId, user, ctx) {
    const idx = this.indexOf(itemId);
    if (idx < 0) return { ok: false, message: 'Item not in inventory.' };
    const item = this.items[idx];
    if (item.type !== ItemType.CONSUMABLE) return { ok: false, message: 'Item is not usable.' };

    const res = item.use(user, ctx);
    if (res?.ok && res?.consumed) {
      this.items.splice(idx, 1);
    }
    return res;
  }

  /** Convenience: total attack/defense bonuses from equipped items (if you don’t apply effects directly). */
  getEquipmentSummary() {
    const eq = this.equipment;
    return {
      weapon: eq.weapon?.name ?? null,
      helmet: eq.helmet?.name ?? null,
      chest: eq.chest?.name ?? null,
      boots: eq.boots?.name ?? null,
    };
  }
}

// -------------------------
// Item Generation
// -------------------------

export function rarityWeightsForLevel(level) {
  const L = Math.max(1, level | 0);

  // As level increases, shift weights from common -> uncommon -> rare -> legendary
  const common = clamp(70 - L * 3, 15, 70);
  const uncommon = clamp(22 + L * 1.5, 20, 45);
  const rare = clamp(7 + L * 1.2, 8, 30);
  const legendary = clamp(-1 + L * 0.35, 0.5, 10);

  return {
    [Rarity.COMMON]: common,
    [Rarity.UNCOMMON]: uncommon,
    [Rarity.RARE]: rare,
    [Rarity.LEGENDARY]: legendary,
  };
}

export function pickRarity(level, rng) {
  const w = rarityWeightsForLevel(level);
  return weightedPick(
    [
      { value: Rarity.COMMON, weight: w[Rarity.COMMON] },
      { value: Rarity.UNCOMMON, weight: w[Rarity.UNCOMMON] },
      { value: Rarity.RARE, weight: w[Rarity.RARE] },
      { value: Rarity.LEGENDARY, weight: w[Rarity.LEGENDARY] },
    ],
    rng,
  );
}

function rollCategory(level, rng) {
  // Slightly more consumables early; more equipment later.
  const L = Math.max(1, level | 0);
  return weightedPick(
    [
      { value: 'weapon', weight: 28 + L * 0.6 },
      { value: 'armor', weight: 28 + L * 0.6 },
      { value: 'consumable', weight: 30 - L * 0.4 },
      { value: 'gold', weight: 14 },
    ],
    rng,
  );
}

function scaledBonus(level, rarity, baseMin, baseMax, rng) {
  const L = Math.max(1, level | 0);
  const mult = (RARITY_META[rarity] || RARITY_META[Rarity.COMMON]).multiplier;

  const lvlBoost = 1 + (L - 1) * 0.12; // gentle scaling
  const base = intBetween(baseMin, baseMax, rng);
  return Math.max(1, Math.round(base * lvlBoost * mult));
}

function genWeapon(level, rarity, rng) {
  const weaponType = weightedPick(
    [
      { value: WeaponType.SWORD, weight: 40 },
      { value: WeaponType.BOW, weight: 35 },
      { value: WeaponType.STAFF, weight: 25 },
    ],
    rng,
  );

  const atk = scaledBonus(level, rarity, 1, 3, rng);

  const names = {
    [WeaponType.SWORD]: ['Rusty Sword', 'Iron Sword', 'Steel Blade', 'Knight Sword', 'Dragonfang'],
    [WeaponType.BOW]: ['Simple Bow', 'Hunting Bow', 'Composite Bow', 'Elven Longbow', 'Stormstring'],
    [WeaponType.STAFF]: ['Wooden Staff', 'Apprentice Staff', 'Runed Staff', 'Archmage Staff', 'Starcaller'],
  };
  const tier = clamp(Math.floor((level - 1) / 3), 0, 4);
  const baseName = names[weaponType][tier];

  return new Weapon({
    name: prefixByRarity(baseName, rarity),
    description: `A ${weaponType} that increases attack by ${atk}.`,
    rarity,
    weaponType,
    attackBonus: atk,
  });
}

function genArmor(level, rarity, rng) {
  const slot = weightedPick(
    [
      { value: ArmorSlot.HELMET, weight: 34 },
      { value: ArmorSlot.CHEST, weight: 32 },
      { value: ArmorSlot.BOOTS, weight: 34 },
    ],
    rng,
  );

  const def = scaledBonus(level, rarity, 1, 3, rng);

  const names = {
    [ArmorSlot.HELMET]: ['Cloth Hood', 'Leather Cap', 'Iron Helm', 'Great Helm', 'Crown of Wards'],
    [ArmorSlot.CHEST]: ['Torn Tunic', 'Leather Jerkin', 'Chainmail', 'Plate Cuirass', 'Aegis Carapace'],
    [ArmorSlot.BOOTS]: ['Worn Boots', 'Leather Boots', 'Iron Greaves', 'Knight Boots', 'Steps of the Titan'],
  };
  const tier = clamp(Math.floor((level - 1) / 3), 0, 4);
  const baseName = names[slot][tier];

  return new Armor({
    name: prefixByRarity(baseName, rarity),
    description: `Armor (${slot}) that increases defense by ${def}.`,
    rarity,
    slot,
    defenseBonus: def,
  });
}

function genConsumable(level, rarity, rng) {
  const t = weightedPick(
    [
      { value: ConsumableType.HEALTH_POTION, weight: 45 },
      { value: ConsumableType.SPEED_POTION, weight: 30 },
      { value: ConsumableType.BOMB, weight: 25 },
    ],
    rng,
  );

  if (t === ConsumableType.HEALTH_POTION) {
    const heal = scaledBonus(level, rarity, 8, 16, rng);
    return new Consumable({
      name: prefixByRarity('Health Potion', rarity),
      description: `Restores ${heal} HP.`,
      rarity,
      consumableType: t,
      onUse: (user) => {
        if (!user?.stats) return { ok: false, message: 'No effect.', consumed: false };
        const before = user.stats.hp ?? 0;
        user.stats.hp = clamp(before + heal, 0, user.stats.maxHp ?? before + heal);
        const gained = (user.stats.hp ?? 0) - before;
        return { ok: true, message: `Healed ${gained} HP.`, consumed: true };
      },
    });
  }

  if (t === ConsumableType.SPEED_POTION) {
    const bonus = Math.max(1, Math.round(scaledBonus(level, rarity, 1, 2, rng) / 2));
    const durationTurns = clamp(3 + Math.floor(level / 3), 3, 8);
    return new Consumable({
      name: prefixByRarity('Speed Potion', rarity),
      description: `Gain +${bonus} speed for ${durationTurns} turns.`,
      rarity,
      consumableType: t,
      onUse: (user, ctx) => {
        // If you have a buff system, push a timed effect; else apply immediately.
        if (ctx?.buffs && Array.isArray(ctx.buffs)) {
          ctx.buffs.push({
            kind: 'statBuff',
            stat: 'speed',
            op: 'add',
            value: bonus,
            durationTurns,
            sourceId: 'speed_potion',
          });
          // Also apply now if your buff system doesn’t auto-apply.
          if (user?.stats) user.stats.speed = (user.stats.speed ?? 0) + bonus;
          return { ok: true, message: `Speed increased for ${durationTurns} turns.`, consumed: true };
        }

        if (user?.stats) user.stats.speed = (user.stats.speed ?? 0) + bonus;
        return { ok: true, message: `Speed increased by ${bonus}.`, consumed: true };
      },
    });
  }

  // Bomb
  const dmg = scaledBonus(level, rarity, 10, 20, rng);
  return new Consumable({
    name: prefixByRarity('Bomb', rarity),
    description: `Deals ${dmg} damage to a target (or in an area, depending on your combat system).`,
    rarity,
    consumableType: ConsumableType.BOMB,
    onUse: (_user, ctx) => {
      const target = ctx?.target;
      if (target?.stats && typeof target.stats.hp === 'number') {
        target.stats.hp = clamp(target.stats.hp - dmg, 0, target.stats.maxHp ?? target.stats.hp);
        return { ok: true, message: `Bomb deals ${dmg} damage!`, consumed: true };
      }
      // If your game resolves explosions elsewhere, just emit an event.
      if (typeof ctx?.emit === 'function') {
        ctx.emit('explosion', { damage: dmg });
        return { ok: true, message: 'The bomb explodes!', consumed: true };
      }
      return { ok: true, message: 'The bomb explodes (no target).', consumed: true };
    },
  });
}

function genGold(level, _rarity, rng) {
  const L = Math.max(1, level | 0);
  const amount = intBetween(3 + L * 2, 10 + L * 5, rng);
  return new Gold({ amount });
}

function genTreasure(level, rarity, rng) {
  const L = Math.max(1, level | 0);
  const baseValue = intBetween(10, 25, rng);
  const mult = (RARITY_META[rarity] || RARITY_META[Rarity.COMMON]).multiplier;
  const value = Math.round(baseValue * (1 + L * 0.08) * mult);

  const names = ['Silver Ring', 'Jeweled Chalice', 'Ancient Idol', 'Royal Signet', 'Cursed Relic'];
  const name = names[intBetween(0, names.length - 1, rng)];
  return new Treasure({ name: prefixByRarity(name, rarity), value, rarity, description: `Worth about ${value} gold.` });
}

export function prefixByRarity(name, rarity) {
  if (rarity === Rarity.COMMON) return name;
  if (rarity === Rarity.UNCOMMON) return `Fine ${name}`;
  if (rarity === Rarity.RARE) return `Enchanted ${name}`;
  if (rarity === Rarity.LEGENDARY) return `Mythic ${name}`;
  return name;
}

/**
 * Generate a single item appropriate for a dungeon level.
 * @param {number} level
 * @param {any} [rng]
 */
export function generateItem(level = 1, rng) {
  const rarity = pickRarity(level, rng);
  const cat = rollCategory(level, rng);

  if (cat === 'weapon') return genWeapon(level, rarity, rng);
  if (cat === 'armor') return genArmor(level, rarity, rng);
  if (cat === 'consumable') return genConsumable(level, rarity, rng);
  if (cat === 'gold') return genGold(level, rarity, rng);

  // Fallback: occasional treasure
  return genTreasure(level, rarity, rng);
}

export function generateItems(level = 1, count = 1, rng) {
  const out = [];
  for (let i = 0; i < count; i++) out.push(generateItem(level, rng));
  return out;
}

// -------------------------
// Chests
// -------------------------

export class Chest {
  /**
   * @param {object} opts
   * @param {number} opts.level
   * @param {Item[]} opts.items
   */
  constructor({ level = 1, items = [] } = {}) {
    this.id = uid();
    this.level = level;
    this.items = items;
    this.opened = false;
  }

  /**
   * Open the chest and return contained items. (Call once)
   */
  open() {
    if (this.opened) return { ok: false, message: 'Chest already opened.', items: [] };
    this.opened = true;
    return { ok: true, message: 'You open the chest.', items: this.items };
  }

  /**
   * Generate a chest for a dungeon level.
   * @param {number} level
   * @param {any} [rng]
   * @param {object} [opts]
   * @param {[number,number]} [opts.itemCountRange]
   */
  static generate(level = 1, rng, { itemCountRange = [1, 3] } = {}) {
    const [minC, maxC] = itemCountRange;
    const count = intBetween(minC, maxC, rng);

    // Chests skew a bit richer than floor drops.
    const items = [];
    for (let i = 0; i < count; i++) {
      const it = generateItem(level + 1, rng);
      items.push(it);
    }

    // Add some guaranteed gold sometimes.
    if (r01(rng) < 0.7) items.push(genGold(level + 1, Rarity.COMMON, rng));

    return new Chest({ level, items });
  }
}

// -------------------------
// Optional CommonJS compatibility
// -------------------------

// eslint-disable-next-line no-undef
if (typeof module !== 'undefined' && typeof module.exports !== 'undefined') {
  // eslint-disable-next-line no-undef
  module.exports = {
    ItemType,
    WeaponType,
    ArmorSlot,
    ConsumableType,
    Rarity,
    RARITY_META,
    Item,
    Weapon,
    Armor,
    Consumable,
    Gold,
    Treasure,
    Inventory,
    Chest,
    rarityWeightsForLevel,
    pickRarity,
    prefixByRarity,
    generateItem,
    generateItems,
  };
}
