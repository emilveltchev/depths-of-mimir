// ui.js - Canvas-rendered UI/HUD system for a roguelike dungeon crawler
//
// This module is intentionally framework-agnostic. It renders everything to a
// provided 2D canvas context (no HTML UI). It also provides input handlers for
// keys/mouse to drive Inventory, Pause, etc.
//
// Expected (minimal) shapes for game data passed into UI.render/update:
// {
//   player: {
//     hp: number, hpMax: number,
//     gold: number,
//     equipped: { weapon?: Item|null, armor?: Item|null }
//   },
//   floor: number,
//   stats: { floorsCleared:number, enemiesKilled:number, goldCollected:number },
//   inventory: { slots: Array<Item|null>, capacity:number },
//   minimap: {
//     // explored: boolean[][] (rows x cols) OR a function isExplored(x,y)
//     explored?: boolean[][],
//     discovered?: boolean[][], // alias
//     width:number, height:number,
//     playerX:number, playerY:number,
//     // optional: current room / revealed walls not handled here; keep simple.
//   }
// }
//
// Item shape (recommended):
// {
//   id: string,
//   name: string,
//   type: 'weapon'|'armor'|'consumable'|'misc',
//   icon?: HTMLImageElement|{image:HTMLImageElement,sx:number,sy:number,sw:number,sh:number},
//   description?: string,
//   rarity?: string,
//   // optional callbacks
//   onUse?: (game)=>void,
//   onEquip?: (game)=>void,
// }

export const UIScreen = Object.freeze({
  PLAYING: 'playing',
  INVENTORY: 'inventory',
  PAUSED: 'paused',
  TRANSITION: 'transition',
  GAME_OVER: 'game_over',
  VICTORY: 'victory',
});

export class UI {
  /**
   * @param {object} opts
   * @param {HTMLCanvasElement} opts.canvas
   * @param {CanvasRenderingContext2D} opts.ctx
   * @param {(action:{type:string,payload?:any})=>void} [opts.dispatch] callback to notify game
   * @param {object} [opts.images] optional icon images {weapon, armor, heart, coin}
   */
  constructor({ canvas, ctx, dispatch = null, images = {} } = {}) {
    if (!canvas || !ctx) throw new Error('UI requires {canvas, ctx}');
    this.canvas = canvas;
    this.ctx = ctx;
    this.dispatch = dispatch;
    this.images = images;

    // Screen state
    this.screen = UIScreen.PLAYING;
    this._screenStack = []; // optional future use

    // Input state
    this.mouse = { x: 0, y: 0, down: false };
    this.keysDown = new Set();

    // Combat log
    this.log = [];
    this.logMax = 8;

    // Transition overlay
    this.transition = { active: false, text: '', t: 0, durationMs: 900 };

    // Inventory UI state
    this.inv = {
      open: false,
      cols: 8,
      rows: 4,
      slotSize: 44,
      slotPad: 8,
      drag: {
        active: false,
        fromIndex: -1,
        item: null,
        offsetX: 0,
        offsetY: 0,
      },
      hoverIndex: -1,
      tooltip: { visible: false, x: 0, y: 0, lines: [] },
    };

    // Pause menu selection
    this.pause = { selected: 0, options: ['Resume', 'Restart', 'Quit'] };

    // Results screens
    this.results = {
      gameOver: { reason: 'You died.', stats: null },
      victory: { text: 'Victory!', stats: null },
    };

    // Styling
    this.style = {
      font: '14px ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto',
      fontSmall: '12px ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto',
      fontLarge: '28px ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto',
      fg: '#e8e8e8',
      muted: '#b7b7b7',
      panel: 'rgba(0,0,0,0.55)',
      panelStrong: 'rgba(0,0,0,0.75)',
      border: 'rgba(255,255,255,0.15)',
      shadow: 'rgba(0,0,0,0.45)',
      hpBack: 'rgba(255,255,255,0.12)',
      hpFill: '#d84a4a',
      hpFillLow: '#ffb020',
      accent: '#6bd0ff',
      gold: '#f6d06b',
      good: '#86efac',
      bad: '#fb7185',
    };

    // Bindings (optional)
    this.onKeyDown = this.onKeyDown.bind(this);
    this.onKeyUp = this.onKeyUp.bind(this);
    this.onMouseMove = this.onMouseMove.bind(this);
    this.onMouseDown = this.onMouseDown.bind(this);
    this.onMouseUp = this.onMouseUp.bind(this);
  }

  // ------------------------------
  // Public API
  // ------------------------------

  /** Call from game loop with delta time in ms */
  update(dtMs, gameState) {
    if (this.transition.active) {
      this.transition.t += dtMs;
      if (this.transition.t >= this.transition.durationMs) {
        this.transition.active = false;
        this.transition.t = 0;
        if (this.screen === UIScreen.TRANSITION) this.screen = UIScreen.PLAYING;
      }
    }

    // Update inventory hover + tooltip
    if (this.screen === UIScreen.INVENTORY) {
      this._updateInventoryHover(gameState);
    } else {
      this.inv.hoverIndex = -1;
      this.inv.tooltip.visible = false;
    }
  }

  /** Render the whole UI. Should be called after game world render. */
  render(gameState) {
    const ctx = this.ctx;
    ctx.save();
    ctx.font = this.style.font;
    ctx.textBaseline = 'top';

    // Base HUD (only hide on results screens)
    if (![UIScreen.GAME_OVER, UIScreen.VICTORY].includes(this.screen)) {
      this._drawHUD(gameState);
      this._drawCombatLog(gameState);
    }

    // Overlays
    if (this.screen === UIScreen.INVENTORY) this._drawInventory(gameState);
    if (this.screen === UIScreen.PAUSED) this._drawPause(gameState);
    if (this.screen === UIScreen.TRANSITION || this.transition.active) this._drawTransition(gameState);
    if (this.screen === UIScreen.GAME_OVER) this._drawGameOver(gameState);
    if (this.screen === UIScreen.VICTORY) this._drawVictory(gameState);

    ctx.restore();
  }

  /**
   * Adds a message to the combat log.
   * @param {string} text
   * @param {'info'|'good'|'bad'} [kind]
   */
  pushLog(text, kind = 'info') {
    const now = Date.now();
    this.log.push({ text, kind, t: now });
    while (this.log.length > this.logMax) this.log.shift();
  }

  /** Show a brief level transition overlay */
  showTransition(text, { durationMs = 900 } = {}) {
    this.transition = { active: true, text, t: 0, durationMs };
    this.screen = UIScreen.TRANSITION;
  }

  showGameOver(stats, reason = 'You died.') {
    this.results.gameOver = { reason, stats };
    this.screen = UIScreen.GAME_OVER;
  }

  showVictory(stats, text = 'You escaped the dungeon!') {
    this.results.victory = { text, stats };
    this.screen = UIScreen.VICTORY;
  }

  setScreen(screen) {
    this.screen = screen;
    this.inv.open = screen === UIScreen.INVENTORY;
  }

  toggleInventory() {
    if (this.screen === UIScreen.GAME_OVER || this.screen === UIScreen.VICTORY) return;
    if (this.screen === UIScreen.INVENTORY) {
      this.screen = UIScreen.PLAYING;
      this.inv.open = false;
      this._cancelDrag();
    } else if (this.screen === UIScreen.PLAYING) {
      this.screen = UIScreen.INVENTORY;
      this.inv.open = true;
    }
  }

  togglePause() {
    if (this.screen === UIScreen.GAME_OVER || this.screen === UIScreen.VICTORY) return;
    if (this.screen === UIScreen.PAUSED) {
      this.screen = UIScreen.PLAYING;
    } else if (this.screen === UIScreen.PLAYING || this.screen === UIScreen.INVENTORY) {
      // If inventory open, close it and pause.
      this.inv.open = false;
      this._cancelDrag();
      this.screen = UIScreen.PAUSED;
    }
  }

  // ------------------------------
  // Input handlers (wire these up to your game)
  // ------------------------------

  onKeyDown(e, gameState) {
    const key = (e.key || '').toLowerCase();
    this.keysDown.add(key);

    if (key === 'i') {
      this.toggleInventory();
      e.preventDefault?.();
      return;
    }
    if (key === 'escape') {
      this.togglePause();
      e.preventDefault?.();
      return;
    }

    // Pause menu navigation
    if (this.screen === UIScreen.PAUSED) {
      if (key === 'arrowup' || key === 'w') {
        this.pause.selected = (this.pause.selected + this.pause.options.length - 1) % this.pause.options.length;
        e.preventDefault?.();
      }
      if (key === 'arrowdown' || key === 's') {
        this.pause.selected = (this.pause.selected + 1) % this.pause.options.length;
        e.preventDefault?.();
      }
      if (key === 'enter' || key === ' ') {
        this._activatePauseOption(this.pause.options[this.pause.selected]);
        e.preventDefault?.();
      }
      return;
    }

    // Results screens
    if (this.screen === UIScreen.GAME_OVER || this.screen === UIScreen.VICTORY) {
      if (key === 'enter' || key === ' ') {
        // default action: restart
        this._dispatch({ type: 'ui/restart' });
        e.preventDefault?.();
      }
    }
  }

  onKeyUp(e) {
    const key = (e.key || '').toLowerCase();
    this.keysDown.delete(key);
  }

  onMouseMove(e, gameState) {
    const { x, y } = this._eventToCanvasXY(e);
    this.mouse.x = x;
    this.mouse.y = y;

    if (this.screen === UIScreen.INVENTORY) {
      this._updateInventoryHover(gameState);
      if (this.inv.drag.active) {
        // Keep tooltip off while dragging
        this.inv.tooltip.visible = false;
      }
    }
  }

  onMouseDown(e, gameState) {
    const { x, y } = this._eventToCanvasXY(e);
    this.mouse.down = true;
    this.mouse.x = x;
    this.mouse.y = y;

    if (this.screen === UIScreen.INVENTORY) {
      const hit = this._inventoryHitTest(x, y);
      if (hit && hit.index >= 0) {
        const item = this._getInventoryItem(gameState, hit.index);
        if (item) {
          // Start drag
          this.inv.drag.active = true;
          this.inv.drag.fromIndex = hit.index;
          this.inv.drag.item = item;
          this.inv.drag.offsetX = x - hit.rect.x;
          this.inv.drag.offsetY = y - hit.rect.y;
          // Optimistically remove visual item from origin during drag (swap happens on drop)
        }
      }
      return;
    }

    if (this.screen === UIScreen.PAUSED) {
      const opt = this._pauseHitTest(x, y);
      if (opt) {
        this.pause.selected = opt.index;
        this._activatePauseOption(opt.label);
      }
    }

    if (this.screen === UIScreen.GAME_OVER || this.screen === UIScreen.VICTORY) {
      // Click anywhere to restart
      this._dispatch({ type: 'ui/restart' });
    }
  }

  onMouseUp(e, gameState) {
    const { x, y } = this._eventToCanvasXY(e);
    this.mouse.down = false;
    this.mouse.x = x;
    this.mouse.y = y;

    if (this.screen === UIScreen.INVENTORY) {
      const hit = this._inventoryHitTest(x, y);

      // If we were dragging, drop (swap)
      if (this.inv.drag.active) {
        const from = this.inv.drag.fromIndex;
        const to = hit?.index ?? -1;
        if (to >= 0 && to !== from) {
          this._dispatch({ type: 'inventory/move', payload: { from, to } });
        }
        this._cancelDrag();
        return;
      }

      // Otherwise treat as click-to-use/equip
      if (hit && hit.index >= 0) {
        const item = this._getInventoryItem(gameState, hit.index);
        if (item) this._dispatch({ type: 'inventory/activate', payload: { index: hit.index, item } });
      }
    }
  }

  // ------------------------------
  // HUD
  // ------------------------------

  _drawHUD(gameState) {
    const ctx = this.ctx;
    const w = this.canvas.width;

    const pad = 12;
    const topY = 10;

    // Left HUD panel (HP)
    const panelH = 44;
    this._panel(pad, topY, 280, panelH);

    const hp = gameState?.player?.hp ?? 0;
    const hpMax = Math.max(1, gameState?.player?.hpMax ?? 1);
    const ratio = Math.max(0, Math.min(1, hp / hpMax));

    // HP label + bar
    ctx.fillStyle = this.style.fg;
    ctx.font = this.style.font;
    ctx.fillText('HP', pad + 10, topY + 10);

    const barX = pad + 44;
    const barY = topY + 12;
    const barW = 210;
    const barH = 18;

    // Bar background
    ctx.fillStyle = this.style.hpBack;
    ctx.fillRect(barX, barY, barW, barH);

    // Fill
    const fillW = Math.floor(barW * ratio);
    ctx.fillStyle = ratio < 0.25 ? this.style.hpFillLow : this.style.hpFill;
    ctx.fillRect(barX, barY, fillW, barH);

    // Border
    ctx.strokeStyle = this.style.border;
    ctx.strokeRect(barX, barY, barW, barH);

    // Numbers
    ctx.fillStyle = this.style.fg;
    ctx.font = this.style.fontSmall;
    const hpText = `${hp}/${hpMax}`;
    const tw = ctx.measureText(hpText).width;
    ctx.fillText(hpText, barX + (barW - tw) / 2, barY + 2);

    // Right HUD panel (floor, gold, equipment)
    const rightW = 320;
    this._panel(w - pad - rightW, topY, rightW, panelH);

    const floor = gameState?.floor ?? 1;
    const gold = gameState?.player?.gold ?? 0;

    ctx.font = this.style.font;
    ctx.fillStyle = this.style.fg;
    ctx.fillText(`Floor: ${floor}`, w - pad - rightW + 10, topY + 10);

    ctx.fillStyle = this.style.gold;
    ctx.fillText(`Gold: ${gold}`, w - pad - rightW + 110, topY + 10);

    // Equipped icons
    const eq = gameState?.player?.equipped ?? {};
    const iconSize = 26;
    const iconY = topY + 10;
    const weaponX = w - pad - 70;
    const armorX = w - pad - 36;

    this._drawItemIcon(eq.weapon, weaponX, iconY, iconSize, 'W');
    this._drawItemIcon(eq.armor, armorX, iconY, iconSize, 'A');

    // Minimap panel (top-left under HP)
    this._drawMinimap(gameState, pad, topY + panelH + 10);
  }

  _drawMinimap(gameState, x, y) {
    const ctx = this.ctx;
    const mm = gameState?.minimap;

    const panelW = 180;
    const panelH = 180;
    this._panel(x, y, panelW, panelH);

    ctx.fillStyle = this.style.fg;
    ctx.font = this.style.font;
    ctx.fillText('Map', x + 10, y + 8);

    if (!mm || !mm.width || !mm.height) {
      ctx.fillStyle = this.style.muted;
      ctx.font = this.style.fontSmall;
      ctx.fillText('(unavailable)', x + 10, y + 30);
      return;
    }

    const gridX = x + 10;
    const gridY = y + 30;
    const gridW = panelW - 20;
    const gridH = panelH - 40;

    const cell = Math.floor(Math.min(gridW / mm.width, gridH / mm.height));
    const offX = gridX + Math.floor((gridW - cell * mm.width) / 2);
    const offY = gridY + Math.floor((gridH - cell * mm.height) / 2);

    const explored = mm.explored || mm.discovered;

    for (let my = 0; my < mm.height; my++) {
      for (let mx = 0; mx < mm.width; mx++) {
        const ex = typeof mm.isExplored === 'function'
          ? mm.isExplored(mx, my)
          : !!(explored && explored[my] && explored[my][mx]);

        if (!ex) continue;
        ctx.fillStyle = 'rgba(255,255,255,0.20)';
        ctx.fillRect(offX + mx * cell, offY + my * cell, cell - 1, cell - 1);
      }
    }

    // Player marker
    const px = Math.max(0, Math.min(mm.width - 1, mm.playerX ?? 0));
    const py = Math.max(0, Math.min(mm.height - 1, mm.playerY ?? 0));
    ctx.fillStyle = this.style.accent;
    ctx.fillRect(offX + px * cell, offY + py * cell, cell - 1, cell - 1);

    // Border
    ctx.strokeStyle = this.style.border;
    ctx.strokeRect(gridX, gridY, gridW, gridH);
  }

  // ------------------------------
  // Combat log
  // ------------------------------

  _drawCombatLog(gameState) {
    const ctx = this.ctx;
    const w = this.canvas.width;
    const h = this.canvas.height;

    const pad = 12;
    const panelW = 420;
    const panelH = 140;
    const x = w - pad - panelW;
    const y = h - pad - panelH;

    this._panel(x, y, panelW, panelH);

    ctx.font = this.style.font;
    ctx.fillStyle = this.style.fg;
    ctx.fillText('Log', x + 10, y + 8);

    const lines = this.log.slice(-this.logMax);
    const startY = y + 30;
    const lineH = 14;

    ctx.font = this.style.fontSmall;
    for (let i = 0; i < lines.length; i++) {
      const entry = lines[lines.length - 1 - i];
      const yy = startY + i * lineH;
      ctx.fillStyle = entry.kind === 'good' ? this.style.good
        : entry.kind === 'bad' ? this.style.bad
          : this.style.fg;
      ctx.fillText(entry.text, x + 10, yy);
    }
  }

  // ------------------------------
  // Inventory
  // ------------------------------

  _drawInventory(gameState) {
    const ctx = this.ctx;
    const w = this.canvas.width;
    const h = this.canvas.height;

    // Dim background
    ctx.fillStyle = 'rgba(0,0,0,0.55)';
    ctx.fillRect(0, 0, w, h);

    const title = 'Inventory (I to close)';

    const cols = this.inv.cols;
    const rows = this.inv.rows;
    const slotSize = this.inv.slotSize;
    const pad = this.inv.slotPad;

    const gridW = cols * slotSize + (cols - 1) * pad;
    const gridH = rows * slotSize + (rows - 1) * pad;

    const panelW = Math.max(520, gridW + 40);
    const panelH = Math.max(360, gridH + 80);
    const x = Math.floor((w - panelW) / 2);
    const y = Math.floor((h - panelH) / 2);

    this._panel(x, y, panelW, panelH, { strong: true });

    ctx.font = this.style.font;
    ctx.fillStyle = this.style.fg;
    ctx.fillText(title, x + 16, y + 14);

    // Equipped section
    const eq = gameState?.player?.equipped ?? {};
    ctx.font = this.style.fontSmall;
    ctx.fillStyle = this.style.muted;
    ctx.fillText('Equipped', x + 16, y + 44);

    const iconSize = 34;
    const eqY = y + 62;
    this._drawItemIcon(eq.weapon, x + 16, eqY, iconSize, 'W');
    this._drawItemIcon(eq.armor, x + 16 + iconSize + 10, eqY, iconSize, 'A');

    // Grid
    const gridX = x + 16;
    const gridY = y + 110;

    const cap = gameState?.inventory?.capacity ?? (cols * rows);
    const slots = gameState?.inventory?.slots ?? [];

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const idx = r * cols + c;
        const sx = gridX + c * (slotSize + pad);
        const sy = gridY + r * (slotSize + pad);

        const enabled = idx < cap;
        const isHover = idx === this.inv.hoverIndex;

        // Slot background
        ctx.fillStyle = enabled ? 'rgba(255,255,255,0.06)' : 'rgba(255,255,255,0.02)';
        ctx.fillRect(sx, sy, slotSize, slotSize);

        // Slot border
        ctx.strokeStyle = isHover ? this.style.accent : this.style.border;
        ctx.strokeRect(sx, sy, slotSize, slotSize);

        // Item icon
        const item = enabled ? (slots[idx] ?? null) : null;
        const isDraggedOrigin = this.inv.drag.active && this.inv.drag.fromIndex === idx;
        if (item && !isDraggedOrigin) {
          this._drawItemIcon(item, sx + 6, sy + 6, slotSize - 12, null);
        }
      }
    }

    // Instructions
    ctx.font = this.style.fontSmall;
    ctx.fillStyle = this.style.muted;
    ctx.fillText('Click: use/equip  •  Drag: move  •  ESC: pause', x + 16, y + panelH - 22);

    // Tooltip
    if (this.inv.tooltip.visible) this._drawTooltip(this.inv.tooltip);

    // Drag item overlay
    if (this.inv.drag.active && this.inv.drag.item) {
      const size = slotSize - 12;
      const dx = this.mouse.x - this.inv.drag.offsetX + 6;
      const dy = this.mouse.y - this.inv.drag.offsetY + 6;
      ctx.save();
      ctx.globalAlpha = 0.9;
      this._drawItemIcon(this.inv.drag.item, dx, dy, size, null);
      ctx.restore();
    }
  }

  _updateInventoryHover(gameState) {
    const { x, y } = this.mouse;
    const hit = this._inventoryHitTest(x, y);
    this.inv.hoverIndex = hit?.index ?? -1;

    if (!hit || hit.index < 0) {
      this.inv.tooltip.visible = false;
      return;
    }

    const item = this._getInventoryItem(gameState, hit.index);
    if (!item || this.inv.drag.active) {
      this.inv.tooltip.visible = false;
      return;
    }

    // Build tooltip lines
    const lines = [];
    lines.push(item.name || 'Unknown item');
    if (item.rarity) lines.push(`Rarity: ${item.rarity}`);
    if (item.type) lines.push(`Type: ${item.type}`);
    if (item.description) {
      lines.push('');
      lines.push(...this._wrapText(String(item.description), 36));
    }

    this.inv.tooltip = {
      visible: true,
      x: hit.rect.x + hit.rect.w + 10,
      y: hit.rect.y,
      lines,
    };
  }

  _inventoryHitTest(mx, my) {
    const w = this.canvas.width;
    const h = this.canvas.height;

    const cols = this.inv.cols;
    const rows = this.inv.rows;
    const slotSize = this.inv.slotSize;
    const pad = this.inv.slotPad;

    const gridW = cols * slotSize + (cols - 1) * pad;
    const gridH = rows * slotSize + (rows - 1) * pad;

    const panelW = Math.max(520, gridW + 40);
    const panelH = Math.max(360, gridH + 80);
    const px = Math.floor((w - panelW) / 2);
    const py = Math.floor((h - panelH) / 2);

    const gridX = px + 16;
    const gridY = py + 110;

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const idx = r * cols + c;
        const x = gridX + c * (slotSize + pad);
        const y = gridY + r * (slotSize + pad);
        if (mx >= x && mx <= x + slotSize && my >= y && my <= y + slotSize) {
          return { index: idx, rect: { x, y, w: slotSize, h: slotSize } };
        }
      }
    }
    return null;
  }

  _getInventoryItem(gameState, index) {
    const cap = gameState?.inventory?.capacity ?? (this.inv.cols * this.inv.rows);
    if (index < 0 || index >= cap) return null;
    const slots = gameState?.inventory?.slots ?? [];
    return slots[index] ?? null;
  }

  _cancelDrag() {
    this.inv.drag.active = false;
    this.inv.drag.fromIndex = -1;
    this.inv.drag.item = null;
  }

  // ------------------------------
  // Pause menu
  // ------------------------------

  _drawPause(gameState) {
    const ctx = this.ctx;
    const w = this.canvas.width;
    const h = this.canvas.height;

    ctx.fillStyle = 'rgba(0,0,0,0.55)';
    ctx.fillRect(0, 0, w, h);

    const panelW = 420;
    const panelH = 280;
    const x = Math.floor((w - panelW) / 2);
    const y = Math.floor((h - panelH) / 2);

    this._panel(x, y, panelW, panelH, { strong: true });

    ctx.font = this.style.fontLarge;
    ctx.fillStyle = this.style.fg;
    ctx.fillText('Paused', x + 20, y + 18);

    ctx.font = this.style.font;
    const baseY = y + 90;
    const itemH = 42;

    for (let i = 0; i < this.pause.options.length; i++) {
      const label = this.pause.options[i];
      const yy = baseY + i * itemH;
      const isSel = i === this.pause.selected;

      ctx.fillStyle = isSel ? 'rgba(107,208,255,0.20)' : 'rgba(255,255,255,0.06)';
      ctx.fillRect(x + 20, yy, panelW - 40, 34);
      ctx.strokeStyle = isSel ? this.style.accent : this.style.border;
      ctx.strokeRect(x + 20, yy, panelW - 40, 34);

      ctx.fillStyle = this.style.fg;
      ctx.fillText(label, x + 34, yy + 8);
    }

    ctx.font = this.style.fontSmall;
    ctx.fillStyle = this.style.muted;
    ctx.fillText('ESC: resume  •  ↑/↓: select  •  Enter: confirm', x + 20, y + panelH - 24);
  }

  _pauseHitTest(mx, my) {
    const w = this.canvas.width;
    const h = this.canvas.height;
    const panelW = 420;
    const panelH = 280;
    const x = Math.floor((w - panelW) / 2);
    const y = Math.floor((h - panelH) / 2);

    const baseY = y + 90;
    const itemH = 42;
    for (let i = 0; i < this.pause.options.length; i++) {
      const yy = baseY + i * itemH;
      const rx = x + 20, ry = yy, rw = panelW - 40, rh = 34;
      if (mx >= rx && mx <= rx + rw && my >= ry && my <= ry + rh) {
        return { index: i, label: this.pause.options[i] };
      }
    }
    return null;
  }

  _activatePauseOption(label) {
    if (label === 'Resume') this.togglePause();
    else if (label === 'Restart') this._dispatch({ type: 'ui/restart' });
    else if (label === 'Quit') this._dispatch({ type: 'ui/quit' });
  }

  // ------------------------------
  // Transition / Results
  // ------------------------------

  _drawTransition(gameState) {
    const ctx = this.ctx;
    const w = this.canvas.width;
    const h = this.canvas.height;

    const text = this.transition.text || `Descending to Floor ${gameState?.floor ?? ''}...`;
    const t = this.transition.active ? (this.transition.t / Math.max(1, this.transition.durationMs)) : 0;
    const alpha = this.transition.active ? Math.max(0, Math.min(1, (t < 0.2 ? t / 0.2 : t > 0.8 ? (1 - t) / 0.2 : 1))) : 1;

    ctx.save();
    ctx.fillStyle = `rgba(0,0,0,${0.55 * alpha})`;
    ctx.fillRect(0, 0, w, h);

    ctx.font = this.style.fontLarge;
    ctx.fillStyle = `rgba(232,232,232,${alpha})`;
    const tw = ctx.measureText(text).width;
    ctx.fillText(text, (w - tw) / 2, h * 0.42);

    ctx.restore();
  }

  _drawGameOver(gameState) {
    const ctx = this.ctx;
    const w = this.canvas.width;
    const h = this.canvas.height;

    ctx.fillStyle = 'rgba(0,0,0,0.78)';
    ctx.fillRect(0, 0, w, h);

    const panelW = 540;
    const panelH = 360;
    const x = Math.floor((w - panelW) / 2);
    const y = Math.floor((h - panelH) / 2);
    this._panel(x, y, panelW, panelH, { strong: true });

    ctx.font = this.style.fontLarge;
    ctx.fillStyle = this.style.bad;
    ctx.fillText('Game Over', x + 22, y + 20);

    ctx.font = this.style.font;
    ctx.fillStyle = this.style.fg;
    ctx.fillText(this.results.gameOver.reason || 'You died.', x + 22, y + 70);

    const stats = this.results.gameOver.stats || gameState?.stats || null;
    const lines = this._formatStats(stats);

    ctx.font = this.style.font;
    ctx.fillStyle = this.style.fg;
    for (let i = 0; i < lines.length; i++) {
      ctx.fillText(lines[i], x + 22, y + 118 + i * 26);
    }

    ctx.font = this.style.fontSmall;
    ctx.fillStyle = this.style.muted;
    ctx.fillText('Press Enter / Click to restart', x + 22, y + panelH - 28);
  }

  _drawVictory(gameState) {
    const ctx = this.ctx;
    const w = this.canvas.width;
    const h = this.canvas.height;

    ctx.fillStyle = 'rgba(0,0,0,0.72)';
    ctx.fillRect(0, 0, w, h);

    const panelW = 560;
    const panelH = 380;
    const x = Math.floor((w - panelW) / 2);
    const y = Math.floor((h - panelH) / 2);
    this._panel(x, y, panelW, panelH, { strong: true });

    ctx.font = this.style.fontLarge;
    ctx.fillStyle = this.style.good;
    ctx.fillText('Victory', x + 22, y + 20);

    ctx.font = this.style.font;
    ctx.fillStyle = this.style.fg;
    ctx.fillText(this.results.victory.text || 'You win!', x + 22, y + 70);

    const stats = this.results.victory.stats || gameState?.stats || null;
    const lines = this._formatStats(stats);

    ctx.font = this.style.font;
    ctx.fillStyle = this.style.fg;
    for (let i = 0; i < lines.length; i++) {
      ctx.fillText(lines[i], x + 22, y + 118 + i * 26);
    }

    ctx.font = this.style.fontSmall;
    ctx.fillStyle = this.style.muted;
    ctx.fillText('Press Enter / Click to restart', x + 22, y + panelH - 28);
  }

  _formatStats(stats) {
    if (!stats) return ['(no stats)'];
    const floors = stats.floorsCleared ?? stats.floors ?? 0;
    const kills = stats.enemiesKilled ?? stats.kills ?? 0;
    const gold = stats.goldCollected ?? stats.gold ?? 0;
    return [
      `Floors cleared: ${floors}`,
      `Enemies killed: ${kills}`,
      `Gold collected: ${gold}`,
    ];
  }

  // ------------------------------
  // Drawing helpers
  // ------------------------------

  _panel(x, y, w, h, { strong = false } = {}) {
    const ctx = this.ctx;
    ctx.save();

    // shadow
    ctx.fillStyle = this.style.shadow;
    ctx.fillRect(x + 2, y + 3, w, h);

    ctx.fillStyle = strong ? this.style.panelStrong : this.style.panel;
    ctx.fillRect(x, y, w, h);

    ctx.strokeStyle = this.style.border;
    ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);

    ctx.restore();
  }

  _drawItemIcon(item, x, y, size, fallbackLetter = null) {
    const ctx = this.ctx;

    // Frame
    ctx.fillStyle = 'rgba(255,255,255,0.06)';
    ctx.fillRect(x, y, size, size);
    ctx.strokeStyle = this.style.border;
    ctx.strokeRect(x + 0.5, y + 0.5, size - 1, size - 1);

    if (!item) {
      if (fallbackLetter) {
        ctx.font = this.style.fontSmall;
        ctx.fillStyle = this.style.muted;
        ctx.fillText(fallbackLetter, x + size / 2 - 4, y + size / 2 - 6);
      }
      return;
    }

    const icon = item.icon;
    if (icon && icon.image && typeof icon.sx === 'number') {
      // Sprite frame
      try {
        ctx.drawImage(icon.image, icon.sx, icon.sy, icon.sw, icon.sh, x + 3, y + 3, size - 6, size - 6);
        return;
      } catch (_) {
        // fall through
      }
    }
    if (icon && typeof icon === 'object' && typeof icon.width === 'number') {
      // HTMLImageElement
      try {
        ctx.drawImage(icon, x + 3, y + 3, size - 6, size - 6);
        return;
      } catch (_) {
        // fall through
      }
    }

    // Fallback: colored tile + first letter
    const name = item.name || '';
    const letter = (name.trim()[0] || fallbackLetter || '?').toUpperCase();

    ctx.fillStyle = 'rgba(107,208,255,0.14)';
    ctx.fillRect(x + 3, y + 3, size - 6, size - 6);

    ctx.font = 'bold 14px ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto';
    ctx.fillStyle = this.style.fg;
    const tw = ctx.measureText(letter).width;
    ctx.fillText(letter, x + (size - tw) / 2, y + (size - 14) / 2);
  }

  _drawTooltip(tip) {
    const ctx = this.ctx;
    ctx.save();
    ctx.font = this.style.fontSmall;

    const pad = 10;
    const lineH = 14;

    const maxW = Math.min(320, this.canvas.width - 20);

    // measure
    let w = 0;
    for (const line of tip.lines) w = Math.max(w, ctx.measureText(line).width);
    w = Math.min(maxW, w);
    const h = tip.lines.length * lineH + pad * 2;

    let x = tip.x;
    let y = tip.y;

    // clamp within canvas
    if (x + w + pad * 2 > this.canvas.width - 10) x = this.canvas.width - 10 - (w + pad * 2);
    if (y + h > this.canvas.height - 10) y = this.canvas.height - 10 - h;

    this._panel(x, y, w + pad * 2, h, { strong: true });

    ctx.fillStyle = this.style.fg;
    for (let i = 0; i < tip.lines.length; i++) {
      const line = tip.lines[i];
      ctx.fillStyle = i === 0 ? this.style.fg : this.style.muted;
      ctx.fillText(line, x + pad, y + pad + i * lineH);
    }

    ctx.restore();
  }

  _wrapText(text, maxChars) {
    const words = text.split(/\s+/).filter(Boolean);
    const lines = [];
    let line = '';
    for (const w of words) {
      if (!line) { line = w; continue; }
      if ((line + ' ' + w).length <= maxChars) line += ' ' + w;
      else { lines.push(line); line = w; }
    }
    if (line) lines.push(line);
    return lines;
  }

  _eventToCanvasXY(e) {
    // Works for MouseEvent & PointerEvent
    const rect = this.canvas.getBoundingClientRect();
    const cx = (e.clientX - rect.left) * (this.canvas.width / rect.width);
    const cy = (e.clientY - rect.top) * (this.canvas.height / rect.height);
    return { x: cx, y: cy };
  }

  _dispatch(action) {
    if (typeof this.dispatch === 'function') this.dispatch(action);
  }
}
