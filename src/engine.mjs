// Aftershift port: a clean-room reimplementation of the behavior in GAME.md.
// Written from the spec, not from the original source. Plain JavaScript,
// no dependencies, Node 22+. The simulation is a fixed 60 Hz tick with a
// seeded xorshift PRNG and no wall clock, DOM, or network.
import { canonical, copy, fingerprint, nextRandom } from './data.mjs';

export const TICK_RATE = 60;
export const SNAPSHOT_VERSION = 2;

export const Button = Object.freeze({
  Left: 1, Right: 2, Jump: 4, Down: 8, Guard: 16, Light: 32, Heavy: 64, Special: 128,
});

const ATTACK_BUTTONS = [
  ['special', Button.Special],
  ['heavy', Button.Heavy],
  ['light', Button.Light],
];

const DEFAULT_BUFFER = 6;
const DEFAULT_INTERMISSION = 90;

// ---- helpers ---------------------------------------------------------------

export function worldBox(box, position, facing) {
  return {
    x: position.x + (facing === 1 ? box.x : -box.x - box.width),
    y: position.y + box.y,
    width: box.width,
    height: box.height,
  };
}

function overlaps(a, b) {
  return a.x < b.x + b.width && a.x + a.width > b.x
    && a.y < b.y + b.height && a.y + a.height > b.y;
}

function chargeRatio(move, limit) {
  return move.charge && limit ? move.charge.held / limit : 0;
}

function chargedVelocity(base, charged, ratio) {
  if (!charged) return { ...base };
  return {
    x: base.x + (charged.x - base.x) * ratio,
    y: base.y + (charged.y - base.y) * ratio,
  };
}

// ---- match -----------------------------------------------------------------

function spawn(definition, seat, stocks) {
  const position = { ...definition.stage.spawns[seat] };
  const surface = definition.stage.surfaces.find((item) =>
    item.y === position.y && position.x >= item.x && position.x <= item.x + item.width);
  const fighter = definition.fighters[seat];
  return {
    position,
    velocity: { x: 0, y: 0 },
    pendingLaunchX: 0,
    facing: seat === 0 ? 1 : -1,
    surface: surface ? surface.id : null,
    dropSurface: null,
    jumpsLeft: fighter.airJumps,
    health: fighter.maxHealth,
    damage: 0,
    guard: fighter.maxGuard,
    guarding: false,
    stun: 0,
    respawn: 0,
    invulnerable: 0,
    stocks,
    move: null,
    bufferedMove: null,
    bufferedJump: null,
    previousInput: 0,
  };
}

export function createMatch(definition, rules, restored) {
  const config = copy(definition);
  const configuration = fingerprint({ config, rules: rules.id });
  const newFighters = () => [spawn(config, 0, rules.initialStocks), spawn(config, 1, rules.initialStocks)];
  let state;
  if (restored) {
    state = copy(restored);
  } else {
    state = {
      version: SNAPSHOT_VERSION,
      configuration,
      tick: 0,
      randomState: config.seed,
      phase: 'playing',
      round: 1,
      roundTick: 0,
      roundWins: [0, 0],
      intermissionRemaining: 0,
      winner: null,
      fighters: newFighters(),
      projectiles: [],
      nextProjectile: 0,
      ruleState: copy(rules.initialize(config)),
    };
  }
  let published = copy(state);

  function step(inputs) {
    if (state.phase === 'finished') return { snapshot: copy(published), events: [] };
    const events = [];
    const tick = ++state.tick;

    if (state.phase === 'intermission') {
      if (--state.intermissionRemaining <= 0) {
        state.phase = 'playing';
        state.round++;
        state.roundTick = 0;
        state.intermissionRemaining = 0;
        state.fighters = newFighters();
        for (const seat of [0, 1]) state.fighters[seat].previousInput = inputs[seat];
        events.push({ type: 'round-start', tick: state.tick, round: state.round });
      }
      published = copy(state);
      return { snapshot: copy(published), events };
    }

    state.roundTick++;
    state.randomState = nextRandom(state.randomState);
    for (const seat of [0, 1]) {
      const actor = state.fighters[seat];
      if (actor.respawn > 0 && --actor.respawn === 0) {
        actor.invulnerable = rules.protectionTicks;
        events.push({ type: 'respawn', tick, seat });
      } else if (actor.invulnerable > 0) {
        actor.invulnerable--;
      }
      advanceMove(actor, config.fighters[seat], inputs[seat]);
      const opponent = state.fighters[seat === 0 ? 1 : 0];
      advanceFighter(actor, opponent, config.fighters[seat], config.stage, inputs[seat], tick, config.inputBufferTicks ?? DEFAULT_BUFFER, seat, events);
      if (actor.stun > 0) actor.stun--;
    }

    applyMoveVelocity(config, state);
    const previous = [{ ...state.fighters[0].position }, { ...state.fighters[1].position }];
    for (const seat of [0, 1]) {
      const actor = state.fighters[seat];
      if (actor.pendingLaunchX !== 0) {
        actor.velocity.x = actor.pendingLaunchX;
        actor.pendingLaunchX = 0;
      }
      moveFighter(actor, config.fighters[seat], config.stage, tick, seat, events);
    }
    separateFighters(state.fighters, previous, config.fighters, config.stage);
    resolveCombat(config, state, previous, rules.damageMode, events);

    const decision = rules.evaluate({
      definition: config,
      fighters: copy(state.fighters),
      tick,
      round: state.round,
      roundTick: state.roundTick,
      roundWins: [...state.roundWins],
      timedOut: state.roundTick >= config.timeLimit,
      random: state.randomState / 0x100000000,
      state: copy(state.ruleState),
    });
    state.ruleState = copy(decision.state);
    for (const seat of new Set(decision.stockLosses ?? [])) {
      const actor = state.fighters[seat];
      if (!actor || actor.stocks === 0 || actor.respawn) continue;
      events.push({ type: 'stock-lost', tick, seat });
      state.projectiles = state.projectiles.filter((p) => p.owner !== seat);
      const replacement = spawn(config, seat, actor.stocks - 1);
      replacement.previousInput = inputs[seat];
      if (!replacement.stocks) replacement.health = 0;
      else {
        replacement.respawn = rules.respawnTicks;
        if (!replacement.respawn) {
          replacement.invulnerable = rules.protectionTicks;
          events.push({ type: 'respawn', tick, seat });
        }
      }
      state.fighters[seat] = replacement;
    }

    if (decision.roundWinner !== undefined) {
      if (decision.roundWinner !== 'draw') state.roundWins[decision.roundWinner]++;
      events.push({ type: 'round-end', tick, winner: decision.roundWinner });
    }
    if (decision.matchWinner !== undefined) {
      state.phase = 'finished';
      state.winner = decision.matchWinner;
      state.projectiles = [];
      events.push({ type: 'match-end', tick, winner: decision.matchWinner });
    } else if (decision.roundWinner !== undefined) {
      state.intermissionRemaining = config.intermissionTicks ?? DEFAULT_INTERMISSION;
      state.phase = 'intermission';
      state.projectiles = [];
    }
    published = copy(state);
    return { snapshot: copy(published), events };
  }

  return { definition: config, snapshot: () => copy(published), step };
}

export function snapshotChecksum(snapshot) {
  return fingerprint(snapshot);
}

export function serializeSnapshot(snapshot) {
  return canonical(snapshot);
}

// ---- move / fighter advance ------------------------------------------------

function advanceMove(actor, fighter, input) {
  const move = actor.move;
  if (!move) return;
  const definition = fighter.moves[move.slot];
  if (move.charge && !move.charge.released) {
    const button = ATTACK_BUTTONS.find(([slot]) => slot === move.slot)[1];
    if (input & button) move.charge.held++;
    if (!(input & button) || move.charge.held >= definition.chargeTicks) move.charge.released = true;
    return;
  }
  if (++move.frame >= definition.startup + definition.active + definition.recovery) actor.move = null;
}

function advanceFighter(actor, opponent, fighter, stage, input, tick, buffer, seat, events) {
  const pressed = input & ~actor.previousInput;
  actor.previousInput = input;
  if (actor.respawn > 0 || actor.health === 0) return;

  const attack = ATTACK_BUTTONS.find(([, button]) => (pressed & button) !== 0);
  if (attack) actor.bufferedMove = { slot: attack[0], until: tick + buffer };
  if (pressed & Button.Jump) actor.bufferedJump = tick + buffer;
  if (actor.bufferedMove && actor.bufferedMove.until < tick) actor.bufferedMove = null;
  if (actor.bufferedJump !== null && actor.bufferedJump < tick) actor.bufferedJump = null;

  const actionable = actor.stun === 0 && !actor.move;
  actor.guarding = actionable && !!(input & Button.Guard) && actor.guard > 0 && actor.surface !== null;
  if (actionable) {
    if (opponent.position.x !== actor.position.x) {
      actor.facing = opponent.position.x > actor.position.x ? 1 : -1;
    }
    const direction = Number(!!(input & Button.Right)) - Number(!!(input & Button.Left));
    actor.velocity.x = actor.guarding ? 0 : direction * fighter.walkSpeed;
  } else if (actor.surface !== null) {
    actor.velocity.x *= 0.84;
  }

  if (actionable && !actor.guarding && actor.bufferedJump !== null) {
    const surface = stage.surfaces.find((item) => item.id === actor.surface);
    if (surface && surface.oneWay && (input & Button.Down)) {
      actor.dropSurface = surface.id;
      actor.surface = null;
      actor.bufferedJump = null;
    } else if (surface || actor.jumpsLeft > 0) {
      if (!surface) actor.jumpsLeft--;
      actor.surface = null;
      actor.velocity.y = -fighter.jumpSpeed;
      actor.bufferedJump = null;
      events.push({ type: 'jump', seat, tick });
    }
  }

  if (actionable && !actor.guarding && actor.bufferedMove
    && (actor.cooldowns?.[actor.bufferedMove.slot] ?? 0) <= tick) {
    const { slot } = actor.bufferedMove;
    const move = fighter.moves[slot];
    actor.move = { slot, frame: 0, facing: actor.facing, connectedActions: [] };
    if (move.chargeTicks) actor.move.charge = { held: 0, released: false };
    if (move.cooldownTicks) (actor.cooldowns ??= {})[slot] = tick + move.cooldownTicks;
    actor.bufferedMove = null;
    actor.velocity.x = 0;
    events.push({ type: 'attack', tick, seat, slot });
  }

  if (!actor.guarding && actor.stun === 0) {
    actor.guard = Math.min(fighter.maxGuard, actor.guard + fighter.guardRegen);
  }
}

function enforceWalls(actor, fighter, stage) {
  if (!stage.walls) return;
  const bounds = worldBox(fighter.pushbox ?? fighter.hurtbox, actor.position, actor.facing);
  const left = stage.walls.left - bounds.x;
  const right = stage.walls.right - (bounds.x + bounds.width);
  const correction = left > 0 ? left : Math.min(0, right);
  actor.position.x += correction;
  if (correction && Math.sign(actor.velocity.x) !== Math.sign(correction)) actor.velocity.x = 0;
}

function clearUnsupportedSurface(actor, stage) {
  if (actor.surface && !stage.surfaces.some(({ id, x, width }) =>
    id === actor.surface && actor.position.x >= x && actor.position.x <= x + width)) {
    actor.surface = null;
  }
}

function moveFighter(actor, fighter, stage, tick, seat, events) {
  if (actor.respawn > 0 || actor.health === 0) return;
  const previous = { ...actor.position };
  const previousSurface = actor.surface;
  const footOn = (x, surface) => x >= surface.x && x <= surface.x + surface.width;
  actor.position.x += actor.velocity.x;
  enforceWalls(actor, fighter, stage);
  clearUnsupportedSurface(actor, stage);
  if (actor.surface) return;

  actor.velocity.y = Math.min(stage.fallSpeed, actor.velocity.y + stage.gravity);
  actor.position.y += actor.velocity.y;
  const droppingThrough = stage.surfaces.find((surface) => surface.id === actor.dropSurface);
  if (droppingThrough && previous.y > droppingThrough.y + 2) actor.dropSurface = null;
  if (actor.velocity.y < 0) return;
  let landed;
  for (const surface of stage.surfaces) {
    if (surface.id === actor.dropSurface || previous.y > surface.y || actor.position.y < surface.y) continue;
    const progress = (surface.y - previous.y) / (actor.position.y - previous.y || 1);
    const crossingX = previous.x + (actor.position.x - previous.x) * progress;
    if (footOn(crossingX, surface) && footOn(actor.position.x, surface)
      && (!landed || surface.y < landed.y)) landed = surface;
  }
  if (!landed) return;
  actor.position.y = landed.y;
  actor.velocity.y = 0;
  actor.surface = landed.id;
  actor.dropSurface = null;
  actor.jumpsLeft = fighter.airJumps;
  if (previousSurface !== landed.id) events.push({ type: 'land', seat, tick });
}

function verticalContact(first, second, priorFirst, priorSecond, fraction) {
  const firstY = priorFirst.y + (first.y - priorFirst.y) * fraction;
  const secondY = priorSecond.y + (second.y - priorSecond.y) * fraction;
  return firstY < secondY + second.height && firstY + first.height > secondY;
}

function separateFighters(fighters, prior, definitions, stage) {
  const [a, b] = fighters;
  if (a.respawn || b.respawn || !a.health || !b.health) return;
  const firstShape = definitions[0].pushbox ?? definitions[0].hurtbox;
  const secondShape = definitions[1].pushbox ?? definitions[1].hurtbox;
  const first = worldBox(firstShape, a.position, a.facing);
  const second = worldBox(secondShape, b.position, b.facing);
  const priorFirst = worldBox(firstShape, prior[0], a.facing);
  const priorSecond = worldBox(secondShape, prior[1], b.facing);
  const priorDirection = priorFirst.x <= priorSecond.x ? -1 : 1;
  const gap = (left, right) => right.x - (left.x + left.width);
  const initialGap = priorDirection === -1 ? gap(priorFirst, priorSecond) : gap(priorSecond, priorFirst);
  const finalGap = priorDirection === -1 ? gap(first, second) : gap(second, first);
  const sweptContact = initialGap >= 0 && finalGap < 0
    && verticalContact(first, second, priorFirst, priorSecond, initialGap / (initialGap - finalGap));
  if (!sweptContact && !overlaps(first, second)) return;
  const direction = sweptContact ? priorDirection : first.x <= second.x ? -1 : 1;
  const depth = direction === -1 ? -gap(first, second) : -gap(second, first);
  const aBefore = a.position.x;
  const bBefore = b.position.x;
  a.position.x += direction * depth / 2;
  b.position.x -= direction * depth / 2;
  enforceWalls(a, definitions[0], stage);
  enforceWalls(b, definitions[1], stage);
  const missing = depth - Math.abs(a.position.x - aBefore) - Math.abs(b.position.x - bBefore);
  if (missing > 0) {
    if (Math.abs(a.position.x - aBefore) < depth / 2) b.position.x -= direction * missing;
    else a.position.x += direction * missing;
    enforceWalls(a, definitions[0], stage);
    enforceWalls(b, definitions[1], stage);
  }
  clearUnsupportedSurface(a, stage);
  clearUnsupportedSurface(b, stage);
}

// ---- combat ------------------------------------------------------------------

function getProjectileDefinition(definition, projectile) {
  const action = definition.fighters[projectile.owner].moves[projectile.slot].actions[projectile.action];
  if (!action || action.type !== 'projectile') throw new RangeError('Unknown projectile action');
  const shape = action.variants
    ? (projectile.variant === undefined ? undefined : action.variants[projectile.variant]?.projectile)
    : (projectile.variant === undefined ? action.projectile : undefined);
  if (!shape) throw new RangeError('Unknown projectile variant');
  return shape;
}

function applyMoveVelocity(definition, state) {
  for (const seat of [0, 1]) {
    const actor = state.fighters[seat];
    const move = actor.move;
    if (!move || move.charge?.released === false) continue;
    const authored = definition.fighters[seat].moves[move.slot];
    for (const action of authored.actions) {
      if (action.type !== 'impulse' || action.frame !== move.frame) continue;
      const velocity = chargedVelocity(action.velocity, action.chargedVelocity, chargeRatio(move, authored.chargeTicks));
      actor.velocity = { x: velocity.x * move.facing, y: velocity.y };
      if (actor.velocity.y < 0) actor.surface = null;
    }
  }
}

function firstContact(from, to, target) {
  if (overlaps(from, target)) return 0;
  let enter = 0;
  let exit = 1;
  for (const [start, end, low, high] of [
    [from.x, to.x, target.x - from.width, target.x + target.width],
    [from.y, to.y, target.y - from.height, target.y + target.height],
  ]) {
    const travel = end - start;
    if (!travel) {
      if (start <= low || start >= high) return null;
      continue;
    }
    enter = Math.max(enter, Math.min((low - start) / travel, (high - start) / travel));
    exit = Math.min(exit, Math.max((low - start) / travel, (high - start) / travel));
  }
  return enter < exit ? enter : null;
}

function resolveCombat(definition, state, previousPositions, damageMode, events) {
  const contacts = [];
  const existing = new Set(state.projectiles.map(({ id }) => id));
  const hurtboxes = state.fighters.map((actor, seat) =>
    worldBox(definition.fighters[seat].hurtbox, actor.position, actor.facing));
  const vulnerable = state.fighters.map((actor) => actor.health > 0 && !actor.respawn && !actor.invulnerable);
  const guard = state.fighters.map((actor) => actor.guarding);
  const landed = new Set();
  for (const event of events) if (event.type === 'land') landed.add(event.seat);

  for (const attacker of [0, 1]) {
    const target = attacker === 0 ? 1 : 0;
    const actor = state.fighters[attacker];
    const move = actor.move;
    if (!move || move.charge?.released === false) continue;
    const actions = definition.fighters[attacker].moves[move.slot].actions;
    const sourceOffsetX = actor.position.x - state.fighters[target].position.x;
    if (move.followup?.frame === move.frame) {
      const action = actions[move.followup.action];
      if (vulnerable[target] && action.type === 'hitbox' && action.followup) {
        contacts.push({ attacker, target, facing: move.facing, slot: move.slot, sourceOffsetX, impact: action.followup.impact });
      }
      delete move.followup;
    }
    for (const [index, action] of actions.entries()) {
      if (action.type === 'projectile' && action.frame === move.frame) {
        const projectile = spawnProjectile(definition, state, attacker, move, action, index);
        state.projectiles.push(projectile);
        events.push({ type: 'projectile', tick: state.tick, seat: attacker, id: projectile.id });
      }
      if (action.type !== 'hitbox' || move.frame < action.frame || move.frame >= action.frame + action.duration) continue;
      if (action.onLanding && (!landed.has(attacker) || (move.landedAt !== undefined && move.landedAt !== move.frame))) continue;
      if (action.onLanding) move.landedAt = move.frame;
      if (!move.connectedActions.includes(index) && vulnerable[target]
        && overlaps(worldBox(action.box, actor.position, move.facing), hurtboxes[target])) {
        contacts.push({
          attacker, target, facing: move.facing, slot: move.slot, sourceOffsetX, impact: action.impact,
          followup: action.followup && { move, action: index, frame: move.frame + action.followup.delay },
        });
        move.connectedActions.push(index);
      }
    }
  }

  state.projectiles = state.projectiles.filter((projectile) => {
    const target = projectile.owner === 0 ? 1 : 0;
    const alreadySpawned = existing.has(projectile.id);
    const shape = getProjectileDefinition(definition, projectile);
    const previous = worldBox(shape.box, projectile.position, projectile.facing);
    const targetPosition = state.fighters[target].position;
    if (alreadySpawned) {
      if (--projectile.remaining === 0) return false;
      moveProjectile(projectile, shape, definition.stage, targetPosition.x);
    }
    const current = worldBox(shape.box, projectile.position, projectile.facing);
    const age = shape.lifetime - projectile.remaining;
    if (!vulnerable[target] || age < (shape.armTicks ?? 0) || state.tick < (projectile.nextHitTick ?? 0)) return true;
    const targetEnd = hurtboxes[target];
    let sourceOffsetX = current.x + current.width / 2 - targetPosition.x;
    if (alreadySpawned) {
      const targetStart = previousPositions[target];
      const dx = targetPosition.x - targetStart.x;
      const dy = targetPosition.y - targetStart.y;
      const relativeEnd = { ...current, x: current.x - dx, y: current.y - dy };
      const startHurtbox = { ...targetEnd, x: targetEnd.x - dx, y: targetEnd.y - dy };
      const fraction = firstContact(previous, relativeEnd, startHurtbox);
      if (fraction === null) return true;
      sourceOffsetX = previous.x + previous.width / 2 - targetStart.x + (relativeEnd.x - previous.x) * fraction;
    } else if (!overlaps(current, targetEnd)) {
      return true;
    }
    contacts.push({ attacker: projectile.owner, target, facing: projectile.facing, slot: projectile.slot, sourceOffsetX, impact: shape.impact });
    if (!shape.rehitTicks) return false;
    projectile.nextHitTick = state.tick + shape.rehitTicks;
    return true;
  });

  for (const { impact, attacker, target, facing, slot, sourceOffsetX, followup } of contacts) {
    const victim = state.fighters[target];
    const tick = state.tick;
    const towardSource = Math.sign(sourceOffsetX) || -facing;
    if (!impact.unblockable && guard[target] && victim.facing === towardSource) {
      const hadGuard = victim.guard > 0;
      victim.guard = Math.max(0, victim.guard - impact.guardDamage);
      events.push({ type: 'block', tick, attacker, target, slot, damage: 0 });
      if (hadGuard && victim.guard === 0) {
        victim.guarding = false;
        victim.stun = Math.max(36, victim.stun);
        events.push({ type: 'guard-break', tick, seat: target });
      }
      continue;
    }
    if (damageMode === 'health') victim.health = Math.max(0, victim.health - impact.damage);
    else victim.damage += impact.damage;
    const multiplier = damageMode === 'percent' ? 1 + victim.damage / 100 : 1;
    victim.velocity.x = impact.knockback.x * (impact.knockbackFromContact ? -towardSource : facing) * multiplier;
    victim.velocity.y = impact.knockback.y * multiplier;
    if (victim.velocity.y < 0) victim.surface = null;
    victim.stun = Math.max(victim.stun, impact.hitstun);
    victim.pendingLaunchX = victim.stun === 0 ? victim.velocity.x : 0;
    victim.move = null;
    victim.guarding = false;
    if (followup) followup.move.followup = { action: followup.action, frame: followup.frame };
    events.push({ type: 'hit', tick, attacker, target, slot, damage: impact.damage });
  }
}

// ---- projectiles -------------------------------------------------------------

function groundAt(stage, x, y) {
  return stage.surfaces.reduce((floor, surface) =>
    x >= surface.x && x <= surface.x + surface.width && y <= surface.y && (!floor || surface.y < floor.y)
      ? surface : floor, undefined);
}

function orbitPosition(center, motion, age) {
  const angle = (age % motion.period) / motion.period * 2 * Math.PI;
  return {
    x: center.x + Math.round(motion.radius.x * Math.cos(angle) * 1024) / 1024,
    y: center.y + Math.round(motion.radius.y * Math.sin(angle) * 1024) / 1024,
  };
}

function orbitCenterX(stage, radius, x) {
  const left = stage.walls?.left ?? stage.blastZone?.x;
  const right = stage.walls?.right ?? (stage.blastZone ? stage.blastZone.x + stage.blastZone.width : undefined);
  if (left === undefined || right === undefined || right - left < radius * 2) return x;
  return Math.max(left + radius, Math.min(right - radius, x));
}

function chooseVariant(action, state) {
  if (!action.variants?.length) return undefined;
  state.randomState = nextRandom(state.randomState);
  const total = action.variants.reduce((sum, option) => sum + option.weight, 0);
  let pick = Math.floor(state.randomState / 0x100000000 * total);
  return action.variants.findIndex(({ weight }) => (pick -= weight) < 0);
}

function spawnProjectile(definition, state, owner, move, action, index) {
  const variant = chooseVariant(action, state);
  const shape = variant === undefined ? action.projectile : action.variants[variant].projectile;
  const ratio = chargeRatio(move, definition.fighters[owner].moves[move.slot].chargeTicks);
  const velocity = chargedVelocity(shape.velocity, shape.chargedVelocity, ratio);
  const { x, y } = state.fighters[owner].position;
  const projectile = {
    id: state.nextProjectile++,
    owner,
    slot: move.slot,
    action: index,
    facing: move.facing,
    position: { x: x + action.offset.x * move.facing, y: y + action.offset.y },
    velocity: { x: velocity.x * move.facing, y: velocity.y },
    remaining: shape.lifetime,
  };
  if (variant !== undefined) projectile.variant = variant;
  const { stage } = definition;
  if (shape.motion?.type === 'ground') {
    if (stage.walls) projectile.position.x = Math.max(stage.walls.left, Math.min(stage.walls.right, projectile.position.x));
    const floor = groundAt(stage, projectile.position.x, y);
    projectile.ground = floor?.id ?? null;
    if (floor) {
      projectile.position.y = floor.y - shape.box.y - shape.box.height;
      projectile.velocity.y = 0;
    }
  } else if (shape.motion?.type === 'orbit') {
    const target = state.fighters[owner === 0 ? 1 : 0].position;
    const floor = groundAt(stage, target.x, target.y);
    const x0 = target.x + action.offset.x * move.facing;
    const centerX = orbitCenterX(stage, shape.motion.radius.x, x0);
    projectile.orbitCenter = { x: centerX, y: (floor?.y ?? target.y) + action.offset.y };
    projectile.position = orbitPosition(projectile.orbitCenter, shape.motion, 0);
  }
  return projectile;
}

function moveProjectile(projectile, shape, stage, targetX) {
  if (shape.motion?.type === 'orbit') {
    const previous = projectile.position;
    const center = projectile.orbitCenter;
    if (shape.motion.trackX) {
      const goal = orbitCenterX(stage, shape.motion.radius.x, targetX);
      center.x += (goal - center.x) * shape.motion.trackX;
    }
    projectile.position = orbitPosition(center, shape.motion, shape.lifetime - projectile.remaining);
    projectile.velocity = { x: projectile.position.x - previous.x, y: projectile.position.y - previous.y };
    return;
  }
  projectile.position.x += projectile.velocity.x;
  if (shape.motion?.type === 'ground') {
    const { position, velocity } = projectile;
    const bottom = shape.box.y + shape.box.height;
    const floor = groundAt(stage, position.x, position.y + bottom);
    if (floor?.id === projectile.ground) return;
    velocity.y = Math.min(stage.fallSpeed, velocity.y + (shape.gravity ?? stage.gravity));
    projectile.ground = null;
    if (floor && position.y + bottom + velocity.y >= floor.y) {
      position.y = floor.y - bottom;
      velocity.y = 0;
      projectile.ground = floor.id;
    } else position.y += velocity.y;
  } else {
    projectile.velocity.y += shape.gravity ?? 0;
    projectile.position.y += projectile.velocity.y;
  }
}

// ---- rules -------------------------------------------------------------------

function compare(a, b) {
  if (a === b) return 'draw';
  return a > b ? 0 : 1;
}

function isOutside(fighter, stage) {
  const zone = stage.blastZone;
  if (!zone || fighter.respawn > 0) return false;
  const { x, y } = fighter.position;
  return x < zone.x || x > zone.x + zone.width || y < zone.y || y > zone.y + zone.height;
}

export const healthRules = {
  id: 'health-v1',
  damageMode: 'health',
  initialStocks: 0,
  respawnTicks: 0,
  protectionTicks: 0,
  initialize: () => null,
  evaluate({ fighters, definition, timedOut, roundWins, round }) {
    const [first, second] = fighters;
    const firstHealth = isOutside(first, definition.stage) ? 0 : first.health;
    const secondHealth = isOutside(second, definition.stage) ? 0 : second.health;
    if (!timedOut && firstHealth > 0 && secondHealth > 0) return { state: null };
    const roundWinner = compare(
      firstHealth * definition.fighters[1].maxHealth,
      secondHealth * definition.fighters[0].maxHealth,
    );
    const wins = [roundWins[0], roundWins[1]];
    if (roundWinner !== 'draw') wins[roundWinner]++;
    const matchWinner = Math.max(...wins) >= 2 || round === 3 ? compare(...wins) : undefined;
    return { state: null, roundWinner, matchWinner };
  },
};

export const stockRules = {
  id: 'stock-v1',
  damageMode: 'percent',
  initialStocks: 3,
  respawnTicks: 45,
  protectionTicks: 75,
  initialize: () => null,
  evaluate({ fighters, definition, timedOut }) {
    const stockLosses = [];
    const stocks = [fighters[0].stocks, fighters[1].stocks];
    for (const seat of [0, 1]) {
      if (stocks[seat] > 0 && isOutside(fighters[seat], definition.stage)) {
        stocks[seat]--;
        stockLosses.push(seat);
      }
    }
    if (!timedOut && stocks[0] > 0 && stocks[1] > 0) return { state: null, stockLosses };
    let winner = compare(...stocks);
    if (winner === 'draw' && stocks[0] > 0) {
      const firstDamage = stockLosses.includes(0) ? 0 : fighters[0].damage;
      const secondDamage = stockLosses.includes(1) ? 0 : fighters[1].damage;
      winner = compare(secondDamage, firstDamage);
    }
    return { state: null, stockLosses, roundWinner: winner, matchWinner: winner };
  },
};
