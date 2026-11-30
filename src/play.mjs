// Browser play page for the Aftershift port. Own rendering (original art,
// drawn in code) and own input handling (keyboard + touch). The simulation
// is the port engine from src/engine.mjs; this file only presents it.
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
const padToggle = document.getElementById('padToggle');
const padButtons = [...document.querySelectorAll('#touchpad .padbtn')];

const P1_KEYS = {
  KeyA: Button.Left, KeyD: Button.Right, KeyW: Button.Jump, Space: Button.Jump,
  KeyS: Button.Down, KeyR: Button.Guard, KeyF: Button.Light, KeyG: Button.Heavy, KeyH: Button.Special,
};
const P2_KEYS = {
  ArrowLeft: Button.Left, ArrowRight: Button.Right, ArrowUp: Button.Jump, ArrowDown: Button.Down,
  ShiftRight: Button.Guard, KeyJ: Button.Light, KeyK: Button.Heavy, KeyL: Button.Special,
};

const COLORS = {
  forge: { body: '#e07830', dark: '#8a3d12', light: '#ffb37a', accent: '#ff9a3d', glow: '#ffd34d' },
  relay: { body: '#3a86e0', dark: '#1c4a8a', light: '#8ec2ff', accent: '#6ee7ff', glow: '#b8f4ff' },
};

// Touch: on a touch device, default to P1 (touch) vs CPU, since two players
// on one phone screen is impractical. The pad feeds the same input bitmask
// the keyboard uses.
const isTouchDevice = window.matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window;
let cpuMode = isTouchDevice;
if (isTouchDevice) document.body.classList.add('touch');

let match = null;
let cpu = null;
let held = [0, 0];
let touchHeld = 0;
let timerId = null;
let rafId = null;

// Presentation-only effects state (never feeds the simulation).
const fx = {
  particles: [],
  shake: 0,
  flash: 0,
  flashColor: '#ffffff',
  banner: null, // { text, sub, color, until }
  ghostHealth: [1, 1],
};

function startMatch() {
  const { definition, rules } = referenceConfig(
    ['forge', 'relay'], stageSel.value, ruleSel.value, 42,
  );
  match = createMatch(definition, rules);
  cpu = cpuMode ? createAftershiftCpu(definition) : null;
  held = [0, 0];
  touchHeld = 0;
  fx.particles = [];
  fx.shake = 0;
  fx.flash = 0;
  fx.banner = null;
  fx.ghostHealth = [1, 1];
  // Debug handle (does not affect the simulation): lets automated tests read
  // the current snapshot, e.g. to confirm touch input moves the fighter.
  window.__aftershift = { snapshot: () => match.snapshot(), touchHeld: () => touchHeld };
  if (timerId) clearInterval(timerId);
  timerId = setInterval(tick, 1000 / TICK_RATE);
  if (!rafId) rafId = requestAnimationFrame(render);
}

function tick() {
  const inputs = [held[0] | touchHeld, cpuMode ? cpu(match.snapshot()) : held[1]];
  const { events } = match.step(inputs);
  for (const e of events) onEvent(e);
  const snap = match.snapshot();
  if (snap.phase === 'finished') {
    clearInterval(timerId);
    timerId = null;
  }
}

function onEvent(e) {
  const snap = match.snapshot();
  const def = match.definition;
  const at = (seat) => {
    const f = snap.fighters[seat];
    return { x: f.position.x, y: f.position.y - 60, seat };
  };
  if (e.type === 'hit') {
    const p = at(e.target);
    const heavy = e.damage >= 20;
    spawnSparks(p.x, p.y, heavy ? '#ffd34d' : '#ffe98a', heavy ? 16 : 9);
    fx.shake = Math.max(fx.shake, heavy ? 9 : 4);
  } else if (e.type === 'block') {
    const p = at(e.target);
    spawnSparks(p.x, p.y, '#9fd8ff', 6);
    fx.shake = Math.max(fx.shake, 2);
  } else if (e.type === 'guard-break') {
    const p = at(e.seat);
    spawnSparks(p.x, p.y, '#ff7a5a', 18);
    fx.shake = Math.max(fx.shake, 10);
  } else if (e.type === 'projectile') {
    const p = at(e.seat);
    spawnSparks(p.x + (snap.fighters[e.seat].facing * 30), p.y, '#6ee7ff', 5);
  } else if (e.type === 'land') {
    const f = snap.fighters[e.seat];
    spawnDust(f.position.x, f.position.y, 4);
  } else if (e.type === 'round-start') {
    showBanner(`ROUND ${e.round}`, e.round === 1 ? 'Forge vs Relay' : '', '#e8e8e8', 1100);
    setTimeout(() => showBanner('FIGHT!', '', '#ffd34d', 700), 1100);
  } else if (e.type === 'round-end') {
    const loser = e.winner === 'draw' ? null : 1 - e.winner;
    if (loser !== null) {
      const p = at(loser);
      spawnSparks(p.x, p.y, '#ff5a3a', 26);
      fx.flash = 0.55;
      fx.flashColor = '#ff8a5a';
      fx.shake = Math.max(fx.shake, 12);
    }
    showBanner(e.winner === 'draw' ? 'DRAW' : 'K.O.!', '', '#ff5a3a', 1400);
  } else if (e.type === 'match-end') {
    const name = e.winner === 'draw' ? 'Draw!' : `${e.winner === 0 ? roster.forge.name : roster.relay.name} wins!`;
    showBanner(name, 'Match over', '#ffd34d', 4000);
  }
}

function showBanner(text, sub, color, ms) {
  fx.banner = { text, sub, color, until: performance.now() + ms };
}

function spawnSparks(x, y, color, count) {
  for (let i = 0; i < count; i++) {
    const a = Math.random() * Math.PI * 2;
    const sp = 2 + Math.random() * 6;
    fx.particles.push({
      x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 2,
      life: 14 + Math.random() * 10, maxLife: 24, size: 2 + Math.random() * 3,
      color, grav: 0.35,
    });
  }
}

function spawnDust(x, y, count) {
  for (let i = 0; i < count; i++) {
    fx.particles.push({
      x: x + (Math.random() - 0.5) * 40, y: y - 4, vx: (Math.random() - 0.5) * 2.4,
      vy: -0.5 - Math.random() * 1.2, life: 16 + Math.random() * 8, maxLife: 24,
      size: 3 + Math.random() * 3, color: '#8a8fa3', grav: 0.12,
    });
  }
}

// ---------- Input: keyboard ----------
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

// ---------- Input: touch pad (P1) ----------
for (const btn of padButtons) {
  const bit = Number(btn.dataset.bit);
  const press = (e) => {
    e.preventDefault();
    try { btn.setPointerCapture(e.pointerId); } catch (_) { /* older browsers */ }
    touchHeld |= bit;
    btn.classList.add('held');
  };
  const release = (e) => {
    e.preventDefault();
    touchHeld &= ~bit;
    btn.classList.remove('held');
  };
  btn.addEventListener('pointerdown', press);
  btn.addEventListener('pointerup', release);
  btn.addEventListener('pointercancel', release);
  btn.addEventListener('lostpointercapture', release);
  btn.addEventListener('contextmenu', (e) => e.preventDefault());
}
padToggle.addEventListener('click', () => {
  document.body.classList.toggle('showpad');
  padToggle.classList.toggle('active', document.body.classList.contains('showpad'));
});
if (isTouchDevice) padToggle.classList.add('active');

// ---------- Controls ----------
function syncModeBtn() {
  modeBtn.textContent = cpuMode ? 'Mode: vs CPU' : 'Mode: local 2P';
}
modeBtn.addEventListener('click', () => {
  cpuMode = !cpuMode;
  syncModeBtn();
  startMatch();
});
restartBtn.addEventListener('click', startMatch);
stageSel.addEventListener('change', startMatch);
ruleSel.addEventListener('change', startMatch);
syncModeBtn();

// ---------- Render loop (presentation only; the sim runs on its own 60 Hz interval) ----------
function render() {
  rafId = requestAnimationFrame(render);
  if (!match) return;
  // Decay shake and flash; age particles.
  fx.shake = Math.max(0, fx.shake * 0.88 - 0.15);
  fx.flash = Math.max(0, fx.flash - 0.03);
  for (const p of fx.particles) {
    p.x += p.vx; p.y += p.vy; p.vy += p.grav; p.vx *= 0.96; p.life -= 1;
  }
  fx.particles = fx.particles.filter((p) => p.life > 0);
  draw();
}

function draw() {
  const snap = match.snapshot();
  const def = match.definition;
  const stageId = def.stage.id || (def.stage.blastZone ? 'overpass' : 'freight');
  // Screen shake (visual only).
  const sx = fx.shake > 0.3 ? (Math.random() - 0.5) * fx.shake : 0;
  const sy = fx.shake > 0.3 ? (Math.random() - 0.5) * fx.shake * 0.6 : 0;
  ctx.save();
  ctx.translate(sx, sy);
  ctx.clearRect(-20, -20, canvas.width + 40, canvas.height + 40);

  // World view: x -20..980, y -240..520, fitted to the canvas.
  const scale = Math.min(canvas.width / 1000, canvas.height / 760);
  const offX = (canvas.width - 1000 * scale) / 2;
  const offY = (canvas.height - 760 * scale) / 2;
  const X = (x) => (x + 20) * scale + offX;
  const Y = (y) => (y + 240) * scale + offY;
  const W = (w) => w * scale;
  const H = (h) => h * scale;

  drawBackground(stageId, X, Y, W, H, snap.tick);

  // Stage surfaces (platforms).
  for (const s of def.stage.surfaces) {
    drawPlatform(X(s.x), Y(s.y), W(s.width), H(12), stageId, s.oneWay);
  }
  if (def.stage.walls) {
    ctx.fillStyle = '#1b2030';
    ctx.fillRect(X(def.stage.walls.left - 12), Y(-240), W(12), H(760));
    ctx.fillRect(X(def.stage.walls.right), Y(-240), W(12), H(760));
  }
  if (def.stage.blastZone) {
    ctx.strokeStyle = 'rgba(255, 90, 90, 0.45)';
    ctx.lineWidth = 2;
    ctx.setLineDash([8, 8]);
    ctx.strokeRect(X(def.stage.blastZone.x), Y(def.stage.blastZone.y), W(def.stage.blastZone.width), H(def.stage.blastZone.height));
    ctx.setLineDash([]);
  }

  // Projectiles (Relay pulse shot: glowing orb with a trail).
  for (const p of snap.projectiles) {
    const shape = def.fighters[p.owner].moves[p.slot].actions[p.action].projectile;
    const px = X(p.position.x + shape.box.x + shape.box.width / 2);
    const py = Y(p.position.y + shape.box.y + shape.box.height / 2);
    const r = W(shape.box.width) / 2;
    const grad = ctx.createRadialGradient(px, py, 1, px, py, r * 2.2);
    grad.addColorStop(0, 'rgba(184, 244, 255, 0.95)');
    grad.addColorStop(0.4, 'rgba(110, 231, 255, 0.7)');
    grad.addColorStop(1, 'rgba(110, 231, 255, 0)');
    ctx.fillStyle = grad;
    ctx.beginPath(); ctx.arc(px, py, r * 2.2, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#e8fbff';
    ctx.beginPath(); ctx.arc(px, py, r * 0.55, 0, Math.PI * 2); ctx.fill();
  }

  // Fighters.
  for (const seat of [0, 1]) drawFighter(seat, snap, def, X, Y, W, H);

  // Particles.
  for (const p of fx.particles) {
    ctx.globalAlpha = Math.max(0, p.life / p.maxLife);
    ctx.fillStyle = p.color;
    ctx.fillRect(X(p.x) - p.size / 2, Y(p.y) - p.size / 2, p.size, p.size);
  }
  ctx.globalAlpha = 1;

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

  drawHUD(snap, def);
  drawBanner();

  // Vignette.
  const vig = ctx.createRadialGradient(
    canvas.width / 2, canvas.height / 2, Math.min(canvas.width, canvas.height) * 0.45,
    canvas.width / 2, canvas.height / 2, Math.max(canvas.width, canvas.height) * 0.75,
  );
  vig.addColorStop(0, 'rgba(0,0,0,0)');
  vig.addColorStop(1, 'rgba(0,0,0,0.35)');
  ctx.fillStyle = vig;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // KO flash.
  if (fx.flash > 0) {
    ctx.globalAlpha = fx.flash;
    ctx.fillStyle = fx.flashColor;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.globalAlpha = 1;
  }
  ctx.restore();
}

function drawBackground(stageId, X, Y, W, H, tick) {
  const cw = canvas.width;
  const ch = canvas.height;
  if (stageId === 'freight') {
    // Dusk industrial sky.
    const sky = ctx.createLinearGradient(0, 0, 0, ch * 0.72);
    sky.addColorStop(0, '#241a38');
    sky.addColorStop(0.55, '#6e3450');
    sky.addColorStop(1, '#e07830');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, cw, ch * 0.72);
    // Low sun.
    const sunX = cw * 0.72, sunY = ch * 0.52, sunR = 34;
    const glow = ctx.createRadialGradient(sunX, sunY, 4, sunX, sunY, sunR * 3.4);
    glow.addColorStop(0, 'rgba(255, 190, 90, 0.85)');
    glow.addColorStop(1, 'rgba(255, 190, 90, 0)');
    ctx.fillStyle = glow;
    ctx.beginPath(); ctx.arc(sunX, sunY, sunR * 3.4, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#ffd98a';
    ctx.beginPath(); ctx.arc(sunX, sunY, sunR, 0, Math.PI * 2); ctx.fill();
    // Distant container stacks (silhouette).
    ctx.fillStyle = '#1d1630';
    const stacks = [[0.02, 0.42, 0.16], [0.2, 0.48, 0.12], [0.34, 0.44, 0.18], [0.55, 0.5, 0.1], [0.68, 0.45, 0.16], [0.86, 0.47, 0.12]];
    for (const [fx0, fy0, fw] of stacks) {
      ctx.fillRect(cw * fx0, ch * fy0, cw * fw, ch * 0.72 - ch * fy0);
      ctx.fillRect(cw * fx0 + cw * 0.01, ch * fy0 - ch * 0.05, cw * (fw - 0.02), ch * 0.05);
    }
    // Gantry crane silhouette.
    ctx.strokeStyle = '#1d1630';
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(cw * 0.08, ch * 0.62); ctx.lineTo(cw * 0.08, ch * 0.18);
    ctx.lineTo(cw * 0.42, ch * 0.18); ctx.lineTo(cw * 0.42, ch * 0.30);
    ctx.moveTo(cw * 0.08, ch * 0.30); ctx.lineTo(cw * 0.30, ch * 0.30);
    ctx.stroke();
    // Mid containers (muted colors, with top highlight and a label bar).
    const boxes = [
      [0.04, 0.58, 0.13, '#4a6a8a'], [0.19, 0.60, 0.11, '#7a5a3a'], [0.32, 0.58, 0.14, '#3f7a5a'],
      [0.48, 0.61, 0.10, '#8a4a4a'], [0.60, 0.58, 0.13, '#4a6a8a'], [0.75, 0.60, 0.12, '#6a5a8a'], [0.89, 0.59, 0.09, '#7a5a3a'],
    ];
    for (const [bx0, by0, bw, col] of boxes) {
      ctx.fillStyle = col;
      ctx.fillRect(cw * bx0, ch * by0, cw * bw, ch * 0.72 - ch * by0);
      ctx.fillStyle = 'rgba(255,255,255,0.14)';
      ctx.fillRect(cw * bx0, ch * by0, cw * bw, 4);
      ctx.fillStyle = 'rgba(0,0,0,0.25)';
      ctx.fillRect(cw * bx0, ch * by0 + 10, cw * bw, 3);
    }
    // Ground haze band.
    ctx.fillStyle = 'rgba(20, 16, 32, 0.55)';
    ctx.fillRect(0, ch * 0.66, cw, ch * 0.06);
  } else {
    // Sunset city skyline (overpass).
    const sky = ctx.createLinearGradient(0, 0, 0, ch * 0.7);
    sky.addColorStop(0, '#2a1745');
    sky.addColorStop(0.5, '#b23a5a');
    sky.addColorStop(1, '#ff7a3d');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, cw, ch * 0.7);
    // Sun.
    const sunX = cw * 0.3, sunY = ch * 0.48, sunR = 30;
    const glow = ctx.createRadialGradient(sunX, sunY, 4, sunX, sunY, sunR * 3.2);
    glow.addColorStop(0, 'rgba(255, 214, 120, 0.9)');
    glow.addColorStop(1, 'rgba(255, 214, 120, 0)');
    ctx.fillStyle = glow;
    ctx.beginPath(); ctx.arc(sunX, sunY, sunR * 3.2, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#ffe9a8';
    ctx.beginPath(); ctx.arc(sunX, sunY, sunR, 0, Math.PI * 2); ctx.fill();
    // Clouds (slow drift by tick).
    ctx.fillStyle = 'rgba(255, 190, 160, 0.25)';
    for (let i = 0; i < 4; i++) {
      const cx = ((cw * (0.15 + i * 0.24) + tick * 0.12) % (cw + 160)) - 80;
      const cy = ch * (0.12 + (i % 2) * 0.09);
      ctx.beginPath();
      ctx.ellipse(cx, cy, 52, 12, 0, 0, Math.PI * 2);
      ctx.ellipse(cx + 30, cy + 4, 38, 10, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    // Far skyline.
    ctx.fillStyle = '#3a2560';
    const far = [[0, 0.34, 0.09], [0.1, 0.28, 0.07], [0.18, 0.36, 0.1], [0.29, 0.3, 0.06], [0.36, 0.38, 0.11], [0.48, 0.32, 0.08], [0.57, 0.37, 0.09], [0.67, 0.29, 0.07], [0.75, 0.35, 0.1], [0.86, 0.31, 0.08], [0.95, 0.36, 0.05]];
    for (const [bx0, by0, bw] of far) ctx.fillRect(cw * bx0, ch * by0, cw * bw, ch * 0.7 - ch * by0);
    // Near skyline with lit windows.
    ctx.fillStyle = '#241640';
    const near = [[0.02, 0.44, 0.12], [0.16, 0.4, 0.1], [0.28, 0.46, 0.13], [0.43, 0.42, 0.09], [0.54, 0.47, 0.12], [0.68, 0.43, 0.1], [0.8, 0.46, 0.11], [0.93, 0.44, 0.07]];
    for (const [bx0, by0, bw] of near) ctx.fillRect(cw * bx0, ch * by0, cw * bw, ch * 0.7 - ch * by0);
    ctx.fillStyle = 'rgba(255, 214, 120, 0.75)';
    for (let i = 0; i < 26; i++) {
      const wx = cw * (0.03 + ((i * 37) % 92) / 100);
      const wy = ch * (0.44 + ((i * 53) % 18) / 100);
      ctx.fillRect(wx, wy, 3, 4);
    }
    // Bridge cables.
    ctx.strokeStyle = 'rgba(20, 12, 32, 0.8)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, ch * 0.42); ctx.quadraticCurveTo(cw * 0.5, ch * 0.6, cw, ch * 0.42);
    ctx.stroke();
  }
  // Lower ground fill (below the horizon line).
  ctx.fillStyle = stageId === 'freight' ? '#191423' : '#1c1230';
  ctx.fillRect(0, ch * 0.7, cw, ch * 0.3);
}

function drawPlatform(x, y, w, h, stageId, oneWay) {
  // Deck: dark body, lighter top edge, hazard or rivet detail.
  ctx.fillStyle = stageId === 'freight' ? '#39415c' : '#3a3450';
  ctx.fillRect(x, y, w, h + 26);
  ctx.fillStyle = stageId === 'freight' ? '#5a6a8f' : '#6a5a8f';
  ctx.fillRect(x, y, w, 5);
  ctx.fillStyle = 'rgba(0,0,0,0.3)';
  ctx.fillRect(x, y + h + 22, w, 4);
  if (!oneWay) {
    // Hazard stripes on the front edge of solid decks.
    ctx.save();
    ctx.beginPath(); ctx.rect(x, y + h + 8, w, 8); ctx.clip();
    for (let sx = x - 16; sx < x + w + 16; sx += 16) {
      ctx.fillStyle = (Math.floor((sx - x) / 16) % 2 === 0) ? '#d8a93a' : '#1c1c22';
      ctx.beginPath();
      ctx.moveTo(sx, y + h + 16); ctx.lineTo(sx + 8, y + h + 8); ctx.lineTo(sx + 16, y + h + 8); ctx.lineTo(sx + 8, y + h + 16);
      ctx.closePath(); ctx.fill();
    }
    ctx.restore();
  } else {
    ctx.fillStyle = 'rgba(255,255,255,0.10)';
    for (let rx = x + 10; rx < x + w - 6; rx += 26) ctx.fillRect(rx, y + h + 4, 4, 4);
  }
}

function drawFighter(seat, snap, def, X, Y, W, H) {
  const f = snap.fighters[seat];
  const info = def.fighters[seat];
  const c = COLORS[info.id];
  const hb = info.hurtbox;
  const baseX = f.position.x;
  const baseY = f.position.y;
  const dir = f.facing;
  const grounded = f.surface !== null;
  const down = f.health <= 0 || f.respawn > 0;
  const bob = grounded && !f.move ? Math.sin(snap.tick * 0.12 + seat * 2.1) * 1.6 : 0;
  const walking = grounded && Math.abs(f.velocity.x) > 0.5 && !f.move;
  const stepPhase = walking ? Math.sin(snap.tick * 0.45) : 0;
  const lean = f.move ? (f.move.frame < 6 ? 0.12 : 0.22) * dir : (walking ? 0.06 * dir : 0);

  // Shadow.
  const groundY = groundYAt(def, baseX, baseY);
  ctx.fillStyle = 'rgba(0,0,0,0.35)';
  ctx.beginPath();
  ctx.ellipse(X(baseX), Y(groundY + 4), W(30), H(5), 0, 0, Math.PI * 2);
  ctx.fill();

  ctx.save();
  ctx.globalAlpha = down ? 0.45 : (f.invulnerable > 0 && Math.floor(snap.tick / 4) % 2 === 0 ? 0.4 : 1);
  // Local frame: origin at the fighter's feet, x right in facing direction.
  ctx.translate(X(baseX), Y(baseY + bob));
  ctx.scale(dir * 1, 1);
  const s = Math.min(W(1), H(1));
  const bodyW = W(hb.width);
  const bodyH = H(-hb.y);
  const top = -bodyH;
  const mid = top + bodyH * 0.42;

  if (down) {
    // Lying flat.
    ctx.fillStyle = c.dark;
    ctx.fillRect(-bodyW * 0.7, -H(14), bodyW * 1.4, H(14));
    ctx.fillStyle = c.body;
    ctx.beginPath(); ctx.arc(bodyW * 0.55, -H(14), H(13), 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  } else {
    // Legs.
    const legSwing = walking ? stepPhase * 7 : 0;
    ctx.fillStyle = c.dark;
    ctx.fillRect(-bodyW * 0.32 + legSwing, -H(34), W(11), H(34));
    ctx.fillRect(bodyW * 0.1 - legSwing, -H(34), W(11), H(34));
    // Torso (slightly leaning when attacking).
    ctx.save();
    ctx.translate(0, mid);
    ctx.rotate(lean * 0.5);
    ctx.translate(0, -mid);
    ctx.fillStyle = c.body;
    roundRect(-bodyW * 0.42, top + H(6), bodyW * 0.84, bodyH * 0.52, 7);
    ctx.fillStyle = c.dark;
    ctx.fillRect(-bodyW * 0.42, top + H(6) + bodyH * 0.36, bodyW * 0.84, H(7));
    // Back arm.
    ctx.fillStyle = c.dark;
    ctx.fillRect(-bodyW * 0.42 - W(6), top + H(16), W(9), H(26));
    // Front arm: extended when attacking, bent otherwise.
    const attacking = !!f.move;
    const armLen = attacking ? W(34) : W(16);
    const armY = top + H(18);
    ctx.fillStyle = c.body;
    ctx.fillRect(bodyW * 0.3, armY, armLen, H(10));
    ctx.fillStyle = c.light;
    ctx.fillRect(bodyW * 0.3 + armLen - W(7), armY, W(9), H(12));
    // Element accent on the front fist.
    if (f.move && f.move.slot === 'special') {
      const fx0 = bodyW * 0.3 + armLen + W(4);
      const fy = armY + H(6);
      const pulse = 6 + Math.sin(snap.tick * 0.5) * 2;
      const g = ctx.createRadialGradient(fx0, fy, 1, fx0, fy, pulse * 2.4);
      g.addColorStop(0, c.glow);
      g.addColorStop(0.5, c.accent);
      g.addColorStop(1, 'rgba(255,120,40,0)');
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(fx0, fy, pulse * 2.4, 0, Math.PI * 2); ctx.fill();
    }
    // Head.
    ctx.fillStyle = c.body;
    ctx.beginPath(); ctx.arc(bodyW * 0.05, top - H(2), H(15), 0, Math.PI * 2); ctx.fill();
    // Visor.
    ctx.fillStyle = '#10131a';
    ctx.fillRect(bodyW * 0.05 + W(2), top - H(7), W(14), H(5));
    ctx.fillStyle = c.light;
    ctx.fillRect(bodyW * 0.05 + W(4), top - H(6), W(6), H(3));
    // Crest: Forge gets a flame tuft, Relay a fin.
    ctx.fillStyle = c.accent;
    if (info.id === 'forge') {
      ctx.beginPath();
      ctx.moveTo(bodyW * 0.05 - W(6), top - H(14));
      ctx.lineTo(bodyW * 0.05 + W(2), top - H(26));
      ctx.lineTo(bodyW * 0.05 + W(9), top - H(13));
      ctx.closePath(); ctx.fill();
    } else {
      ctx.beginPath();
      ctx.moveTo(bodyW * 0.05 - W(8), top - H(10));
      ctx.lineTo(bodyW * 0.05 + W(10), top - H(20));
      ctx.lineTo(bodyW * 0.05 + W(10), top - H(8));
      ctx.closePath(); ctx.fill();
    }
    ctx.restore();

    // Guard shield.
    if (f.guarding) {
      ctx.strokeStyle = 'rgba(159, 216, 255, 0.9)';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(bodyW * 0.5, -bodyH * 0.5, bodyH * 0.62, -Math.PI * 0.45, Math.PI * 0.45);
      ctx.stroke();
      ctx.fillStyle = 'rgba(159, 216, 255, 0.12)';
      ctx.beginPath();
      ctx.arc(bodyW * 0.5, -bodyH * 0.5, bodyH * 0.62, -Math.PI * 0.45, Math.PI * 0.45);
      ctx.closePath(); ctx.fill();
    }
    // Stun stars.
    if (f.stun > 0) {
      ctx.fillStyle = '#ffe14d';
      ctx.font = `bold ${Math.round(H(16))}px sans-serif`;
      for (let i = 0; i < 3; i++) {
        const a = snap.tick * 0.15 + (i * Math.PI * 2) / 3;
        ctx.fillText('*', Math.cos(a) * W(26), top - H(26) + Math.sin(a) * H(6));
      }
    }
    ctx.restore();
  }

  // Health bar above the fighter (with a damage ghost) + name + guard.
  const frac = info.maxHealth ? f.health / info.maxHealth : 0;
  const bx = X(baseX - hb.width / 2);
  const by = Y(baseY + hb.y - 22);
  const bw = W(hb.width);
  ctx.fillStyle = '#10131a';
  ctx.fillRect(bx, by, bw, H(8));
  ctx.fillStyle = frac > 0.5 ? '#58c96b' : frac > 0.25 ? '#e0b13a' : '#e05252';
  ctx.fillRect(bx, by, bw * frac, H(8));
  ctx.fillStyle = '#dfe3ec';
  ctx.font = '12px sans-serif';
  const label = `${info.name}${def.stage.blastZone ? `  stocks ${f.stocks}  dmg ${Math.round(f.damage)}` : ''}`;
  ctx.fillText(label, bx, by - 6);
  // Guard meter under the health bar.
  const gfrac = info.maxGuard ? f.guard / info.maxGuard : 0;
  ctx.fillStyle = '#10131a';
  ctx.fillRect(bx, by + H(10), bw, H(4));
  ctx.fillStyle = '#5aa8e8';
  ctx.fillRect(bx, by + H(10), bw * gfrac, H(4));
}

function groundYAt(def, x, y) {
  // The surface the fighter stands on, or the lowest surface under them.
  let best = null;
  for (const s of def.stage.surfaces) {
    if (x >= s.x && x <= s.x + s.width && s.y >= y - 4) {
      if (best === null || s.y < best) best = s.y;
    }
  }
  return best === null ? y : best;
}

function roundRect(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
  ctx.fill();
}

function drawHUD(snap, def) {
  const cw = canvas.width;
  // Ghost health (damage flash): ease the shown value toward the real one.
  for (let seat = 0; seat < 2; seat++) {
    const info = def.fighters[seat];
    const frac = info.maxHealth ? snap.fighters[seat].health / info.maxHealth : 0;
    if (frac < fx.ghostHealth[seat]) fx.ghostHealth[seat] = Math.max(frac, fx.ghostHealth[seat] - 0.012);
    else fx.ghostHealth[seat] = frac;
  }
  const barW = cw * 0.38, barH = 18, barY = 16;
  const leftX = 16, rightX = cw - 16 - barW;
  const midX = cw / 2;
  // Left bar (Forge, drains right to left from the center).
  drawHealthBar(leftX, barY, barW, barH, fx.ghostHealth[0], snap.fighters[0].health / def.fighters[0].maxHealth, false);
  // Right bar (Relay, drains left to right from the center).
  drawHealthBar(rightX, barY, barW, barH, fx.ghostHealth[1], snap.fighters[1].health / def.fighters[1].maxHealth, true);
  // Names + round-win dots.
  ctx.font = 'bold 15px sans-serif';
  ctx.fillStyle = '#ffb37a';
  ctx.fillText(roster.forge.name, leftX + 2, barY + barH + 20);
  ctx.fillStyle = '#8ec2ff';
  ctx.textAlign = 'right';
  ctx.fillText(roster.relay.name, rightX + barW - 2, barY + barH + 20);
  ctx.textAlign = 'left';
  for (let i = 0; i < 2; i++) {
    ctx.fillStyle = snap.roundWins[0] > i ? '#ffd34d' : '#333a4d';
    ctx.beginPath(); ctx.arc(leftX + 8 + i * 18, barY + barH + 34, 5, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = snap.roundWins[1] > i ? '#ffd34d' : '#333a4d';
    ctx.beginPath(); ctx.arc(rightX + barW - 8 - i * 18, barY + barH + 34, 5, 0, Math.PI * 2); ctx.fill();
  }
  // Timer in the middle.
  const secs = Math.max(0, Math.ceil((def.timeLimit - snap.roundTick) / TICK_RATE));
  ctx.fillStyle = '#1d2230';
  ctx.strokeStyle = '#444c63';
  ctx.lineWidth = 2;
  ctx.beginPath(); ctx.arc(midX, barY + barH / 2, 24, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  ctx.fillStyle = secs <= 10 ? '#ff7a5a' : '#e8e8e8';
  ctx.font = 'bold 20px sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(String(secs), midX, barY + barH / 2 + 7);
  ctx.textAlign = 'left';
  // Phase line under the timer.
  ctx.font = '13px sans-serif';
  ctx.fillStyle = '#b9bec9';
  ctx.textAlign = 'center';
  const phase = snap.phase === 'finished'
    ? (snap.winner === 'draw' ? 'Draw!' : `${snap.winner === 0 ? roster.forge.name : roster.relay.name} wins the match!`)
    : snap.phase === 'intermission' ? `Round ${snap.round} over — next round...` : `Round ${snap.round}`;
  ctx.fillText(phase, midX, barY + barH + 20);
  ctx.textAlign = 'left';
}

function drawHealthBar(x, y, w, h, ghostFrac, frac, flip) {
  // Background.
  ctx.fillStyle = '#10131a';
  ctx.fillRect(x, y, w, h);
  // Ghost (recent damage, light red) sits where health used to be.
  const grad = ctx.createLinearGradient(x, y, x + w, y);
  grad.addColorStop(0, '#58c96b');
  grad.addColorStop(0.55, '#e0b13a');
  grad.addColorStop(1, '#e05252');
  const ghostW = w * ghostFrac;
  const curW = w * frac;
  ctx.fillStyle = 'rgba(224, 82, 82, 0.75)';
  if (flip) ctx.fillRect(x, y, ghostW, h);
  else ctx.fillRect(x + w - ghostW, y, ghostW, h);
  // Current health (gradient, anchored to the outer edge).
  ctx.fillStyle = grad;
  if (flip) ctx.fillRect(x, y, curW, h);
  else ctx.fillRect(x + w - curW, y, curW, h);
  // Border.
  ctx.strokeStyle = '#444c63';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(x, y, w, h);
}

function drawBanner() {
  if (!fx.banner) return;
  const now = performance.now();
  if (now > fx.banner.until) { fx.banner = null; return; }
  const remain = fx.banner.until - now;
  const total = 1400;
  const alpha = remain < 300 ? remain / 300 : 1;
  const scale = remain > total - 150 ? 1 + (total - remain) / 150 * 0.25 : 1;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(canvas.width / 2, canvas.height * 0.38);
  ctx.scale(scale, scale);
  ctx.font = 'bold 64px sans-serif';
  ctx.textAlign = 'center';
  ctx.lineWidth = 8;
  ctx.strokeStyle = 'rgba(0,0,0,0.7)';
  ctx.strokeText(fx.banner.text, 0, 0);
  ctx.fillStyle = fx.banner.color;
  ctx.fillText(fx.banner.text, 0, 0);
  if (fx.banner.sub) {
    ctx.font = '20px sans-serif';
    ctx.fillStyle = '#e8e8e8';
    ctx.strokeText(fx.banner.sub, 0, 34);
    ctx.fillText(fx.banner.sub, 0, 34);
  }
  ctx.restore();
  ctx.textAlign = 'left';
}

startMatch();
