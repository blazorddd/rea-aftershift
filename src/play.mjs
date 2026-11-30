// Browser play page for the Aftershift port. Own rendering (simple shapes),
// own input handling. The simulation is the port engine from src/engine.mjs.
import { Button, createMatch, TICK_RATE } from './engine.mjs';
import { referenceConfig, roster } from './content.mjs';
import { createAftershiftCpu } from './cpu.mjs';

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const restartBtn = document.getElementById('restart');
const modeBtn = document.getElementById('mode');
const stageSel = document.getElementById('stage');
const ruleSel = document.getElementById('rule');
const boxesChk = document.getElementById('boxes');

const P1_KEYS = {
  KeyA: Button.Left, KeyD: Button.Right, KeyW: Button.Jump, Space: Button.Jump,
  KeyS: Button.Down, KeyR: Button.Guard, KeyF: Button.Light, KeyG: Button.Heavy, KeyH: Button.Special,
};
const P2_KEYS = {
  ArrowLeft: Button.Left, ArrowRight: Button.Right, ArrowUp: Button.Jump, ArrowDown: Button.Down,
  ShiftRight: Button.Guard, KeyJ: Button.Light, KeyK: Button.Heavy, KeyL: Button.Special,
};

const COLORS = {
  forge: { body: '#e07830', dark: '#8a3d12', light: '#ffb37a' },
  relay: { body: '#3a86e0', dark: '#1c4a8a', light: '#8ec2ff' },
};

let cpuMode = false;
let match = null;
let cpu = null;
let held = [0, 0];
let timerId = null;

function startMatch() {
  const { definition, rules } = referenceConfig(
    ['forge', 'relay'], stageSel.value, ruleSel.value, 42,
  );
  match = createMatch(definition, rules);
  cpu = cpuMode ? createAftershiftCpu(definition) : null;
  held = [0, 0];
  if (timerId) clearInterval(timerId);
  timerId = setInterval(tick, 1000 / TICK_RATE);
}

function tick() {
  const inputs = [held[0], cpuMode ? cpu(match.snapshot()) : held[1]];
  match.step(inputs);
  draw();
  const snap = match.snapshot();
  if (snap.phase === 'finished') {
    clearInterval(timerId);
    timerId = null;
  }
}

const keys = new Set();
window.addEventListener('keydown', (e) => {
  if (e.code in P1_KEYS || e.code in P2_KEYS) e.preventDefault();
  keys.add(e.code);
  updateHeld();
});
window.addEventListener('keyup', (e) => {
  keys.delete(e.code);
  updateHeld();
});
window.addEventListener('blur', () => { keys.clear(); updateHeld(); });

function updateHeld() {
  let first = 0;
  let second = 0;
  for (const code of keys) {
    first |= P1_KEYS[code] ?? 0;
    second |= P2_KEYS[code] ?? 0;
  }
  held = [first, second];
}

modeBtn.addEventListener('click', () => {
  cpuMode = !cpuMode;
  modeBtn.textContent = cpuMode ? 'Mode: vs CPU' : 'Mode: local 2P';
  startMatch();
});
restartBtn.addEventListener('click', startMatch);
stageSel.addEventListener('change', startMatch);
ruleSel.addEventListener('change', startMatch);

function draw() {
  const snap = match.snapshot();
  const def = match.definition;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  // World view: x -20..980, y -240..520, fitted to the canvas.
  const scale = Math.min(canvas.width / 1000, canvas.height / 760);
  const offX = (canvas.width - 1000 * scale) / 2;
  const offY = (canvas.height - 760 * scale) / 2;
  const X = (x) => (x + 20) * scale + offX;
  const Y = (y) => (y + 240) * scale + offY;
  const W = (w) => w * scale;
  const H = (h) => h * scale;

  // Stage surfaces.
  ctx.fillStyle = '#2c3247';
  for (const s of def.stage.surfaces) {
    ctx.fillRect(X(s.x), Y(s.y), W(s.width), H(10));
  }
  if (def.stage.walls) {
    ctx.fillStyle = '#232839';
    ctx.fillRect(X(def.stage.walls.left - 12), Y(-240), W(12), H(760));
    ctx.fillRect(X(def.stage.walls.right), Y(-240), W(12), H(760));
  }
  if (def.stage.blastZone) {
    ctx.strokeStyle = '#5a3a3a';
    ctx.setLineDash([6, 6]);
    ctx.strokeRect(X(def.stage.blastZone.x), Y(def.stage.blastZone.y), W(def.stage.blastZone.width), H(def.stage.blastZone.height));
    ctx.setLineDash([]);
  }

  // Projectiles.
  for (const p of snap.projectiles) {
    const shape = def.fighters[p.owner].moves[p.slot].actions[p.action].projectile;
    ctx.fillStyle = '#ffd34d';
    ctx.fillRect(X(p.position.x + shape.box.x), Y(p.position.y + shape.box.y), W(shape.box.width), H(shape.box.height));
  }

  // Fighters (own art: simple body + head + facing tick).
  for (const seat of [0, 1]) {
    const f = snap.fighters[seat];
    const info = def.fighters[seat];
    const c = COLORS[info.id];
    const hb = info.hurtbox;
    const x = X(f.position.x + (f.facing === 1 ? hb.x : -hb.x - hb.width));
    const y = Y(f.position.y + hb.y);
    ctx.globalAlpha = f.invulnerable > 0 && Math.floor(snap.tick / 4) % 2 === 0 ? 0.4 : 1;
    ctx.fillStyle = c.body;
    ctx.fillRect(x, y, W(hb.width), H(hb.height));
    ctx.fillStyle = c.dark;
    ctx.fillRect(x, y, W(hb.width), H(14));
    // Facing tick.
    ctx.fillStyle = c.light;
    const fx = f.facing === 1 ? x + W(hb.width) - W(8) : x + W(2);
    ctx.fillRect(fx, y + H(18), W(6), H(6));
    // Guard shimmer.
    if (f.guarding) {
      ctx.strokeStyle = '#9fd8ff';
      ctx.lineWidth = 3;
      ctx.strokeRect(x - W(4), y - H(4), W(hb.width) + W(8), H(hb.height) + H(8));
    }
    // Stun stars.
    if (f.stun > 0) {
      ctx.fillStyle = '#ffe14d';
      ctx.font = '16px sans-serif';
      ctx.fillText('*', x + W(hb.width) / 2 - 4, y - 8);
    }
    ctx.globalAlpha = 1;
    // Health bar above the fighter.
    const frac = info.maxHealth ? f.health / info.maxHealth : 0;
    ctx.fillStyle = '#10131a';
    ctx.fillRect(x, y - H(16), W(hb.width), H(8));
    ctx.fillStyle = frac > 0.5 ? '#58c96b' : frac > 0.25 ? '#e0b13a' : '#e05252';
    ctx.fillRect(x, y - H(16), W(hb.width) * frac, H(8));
    // Name + stocks/damage.
    ctx.fillStyle = '#dfe3ec';
    ctx.font = '12px sans-serif';
    const label = `${info.name}${def.stage.blastZone ? `  stocks ${f.stocks}  dmg ${Math.round(f.damage)}` : ''}`;
    ctx.fillText(label, x, y - 20);
  }

  // Hitboxes (debug).
  if (boxesChk.checked) {
    for (const seat of [0, 1]) {
      const f = snap.fighters[seat];
      if (!f.move) continue;
      const info = def.fighters[seat];
      for (const action of info.moves[f.move.slot].actions) {
        if (action.type !== 'hitbox') continue;
        if (f.move.frame < action.frame || f.move.frame >= action.frame + action.duration) continue;
        const bx = f.position.x + (f.move.facing === 1 ? action.box.x : -action.box.x - action.box.width);
        ctx.strokeStyle = '#ff5a5a';
        ctx.lineWidth = 2;
        ctx.strokeRect(X(bx), Y(f.position.y + action.box.y), W(action.box.width), H(action.box.height));
      }
    }
  }

  // HUD.
  ctx.fillStyle = '#e8e8e8';
  ctx.font = 'bold 18px sans-serif';
  const secs = Math.max(0, Math.ceil((def.timeLimit - snap.roundTick) / TICK_RATE));
  ctx.fillText(`${roster.forge.name}  ${snap.roundWins[0]}`, 16, 28);
  ctx.fillText(`${snap.roundWins[1]}  ${roster.relay.name}`, canvas.width - 150, 28);
  ctx.fillText(`${secs}s`, canvas.width / 2 - 14, 28);
  ctx.font = '14px sans-serif';
  ctx.fillStyle = '#b9bec9';
  const phase = snap.phase === 'finished'
    ? (snap.winner === 'draw' ? 'Draw!' : `${snap.winner === 0 ? roster.forge.name : roster.relay.name} wins the match!`)
    : snap.phase === 'intermission' ? `Round ${snap.round} over — next round...` : `Round ${snap.round}`;
  ctx.fillText(phase, canvas.width / 2 - 60, 52);
}

startMatch();
