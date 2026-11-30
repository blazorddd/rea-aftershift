// CPU opponent for the Aftershift port, from GAME.md.
// Deterministic given the snapshot: it reads only snapshot fields.
import { Button } from './engine.mjs';
import { nextRandom } from './data.mjs';

export function createCpu({ seed, preferredRange, reactionTicks = 12, stage }) {
  const interval = Math.max(3, Math.floor(reactionTicks));
  const floor = stage?.blastZone && !stage.walls
    ? stage.surfaces.reduce((lowest, surface) => (surface.y > lowest.y ? surface : lowest))
    : undefined;
  return (snapshot, seat) => {
    const fighter = snapshot.fighters[seat];
    const opponent = snapshot.fighters[seat === 0 ? 1 : 0];
    if (fighter.respawn || snapshot.phase !== 'playing') return 0;
    if (floor) {
      const x = fighter.position.x;
      const left = x < floor.x + 24;
      const right = x > floor.x + floor.width - 24;
      if (left || right) {
        const move = left ? Button.Right : Button.Left;
        const jump = fighter.surface === null && fighter.velocity.y >= 0 && fighter.jumpsLeft > 0;
        return move | (jump && !(fighter.previousInput & Button.Jump) ? Button.Jump : 0);
      }
    }
    const offset = opponent.position.x - fighter.position.x;
    const distance = Math.abs(offset);
    const toward = offset > 0 ? Button.Right : Button.Left;
    const roll = nextRandom(seed ^ snapshot.randomState ^ seat) % 100;
    if (snapshot.tick % interval === 0) {
      if (opponent.position.y < fighter.position.y - 40 && distance < preferredRange * 2) return toward | Button.Jump;
      if (opponent.move && distance < preferredRange * 1.4 && roll < 28) return Button.Guard;
      if (distance < preferredRange * 1.8 && roll < 80) {
        return roll < 45 ? Button.Light : roll < 65 ? Button.Heavy : Button.Special;
      }
    }
    if (fighter.previousInput & Button.Guard && snapshot.tick % interval < Math.ceil(interval / 2)) return Button.Guard;
    if (distance > preferredRange) return toward;
    return 0;
  };
}

export function createAftershiftCpu(definition) {
  const bruiser = definition.fighters[1].id === 'forge';
  const stage = definition.stage;
  const fallback = createCpu({ seed: definition.seed, preferredRange: 65, stage });
  const floor = stage.blastZone
    ? stage.surfaces.reduce((lowest, surface) => (surface.y > lowest.y ? surface : lowest))
    : undefined;
  return (snapshot) => {
    if (snapshot.phase !== 'playing' || snapshot.roundTick < 18) return 0;
    const [player, cpu] = snapshot.fighters;
    if (cpu.respawn || cpu.stun || cpu.move || player.respawn) return 0;
    const dx = player.position.x - cpu.position.x;
    const distance = Math.abs(dx);
    const above = cpu.position.y - player.position.y;
    const toward = dx < 0 ? Button.Left : Button.Right;
    const away = dx < 0 ? Button.Right : Button.Left;

    if (floor && (cpu.position.x < floor.x + 20 || cpu.position.x > floor.x + floor.width - 20)) {
      return fallback(snapshot, 1);
    }
    if (snapshot.tick % 11 === 0) {
      const roll = snapshot.randomState % 100;
      if (player.move && distance < 115 && cpu.guard > 20 && roll < 21) return Button.Guard;
      if (bruiser && above > 30 && above < 90 && distance < 71) return Button.Heavy;
      if (Math.abs(above) < 34) {
        if (bruiser && distance > 107 && distance <= 194 && roll < 64) return Button.Special;
        if (!bruiser && distance > 109 && distance < 275 && roll < 70) return Button.Special;
        if (!bruiser && distance > 55 && distance <= 125 && roll < 66) return Button.Heavy;
        if (distance <= 69) return bruiser && roll >= 75 ? Button.Heavy : Button.Light;
      }
    }
    if (cpu.previousInput & Button.Guard && snapshot.tick % 11 < 5) return Button.Guard;
    if (above > 85 && distance < 110 && snapshot.tick % 13 === 0) return toward | Button.Jump;
    if (distance > 62) return toward;
    if (!bruiser && distance < 49) return away;
    return 0;
  };
}
