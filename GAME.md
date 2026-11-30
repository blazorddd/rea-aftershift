# GAME.md — Aftershift (2D Fighter Framework)

A two-player fighting game. Two fighters meet on a stage, health and a timer
decide each round, best of three rounds wins the match. A stock rule set also
exists (three stocks, ring-outs). The simulation is a fixed 60 Hz tick with a
seeded random source and no wall clock, DOM, or network. This spec is written
from recorded play of the original engine, so a port built from it reproduces
the original frame for frame.

## Identity

- Title: Aftershift (reference game of the 2D Fighter Framework).
- Fighters: Forge (bruiser) and Relay (zoner). Fighter ids and names are part
  of the recorded behavior: they feed the configuration fingerprint, so a port
  must use the same ids and names to reproduce the snapshot bytes.
- Stages: Freight Terminal (enclosed deck) and Skyline Overpass (platforms
  over a blast zone).
- Rule sets: health (best of 3 rounds, 45 second timer) and stock (3 stocks,
  110 second timer, ring-outs).
- Language of the original: TypeScript, no runtime dependencies. The port may
  use any language; this spec uses JavaScript numbers (IEEE 754 doubles) and
  the same operation order, so floating point results match bit for bit.

## Clock and determinism

- Tick rate: 60 Hz. One `step` call advances exactly one tick.
- No wall clock, no DOM, no global random source. The only randomness is a
  32-bit xorshift PRNG held in `randomState`, seeded from the match
  definition's `seed`.
- PRNG (`nextRandom`): given a 32-bit unsigned value `v` (0 is replaced by
  `0x9e3779b9` first), `v ^= v << 13; v ^= v >>> 17; v ^= v << 5;` and the
  result is returned as an unsigned 32-bit integer.
- `randomState` advances once per playing tick, before the fighters update.
  It also advances once per projectile-variant choice (Aftershift has no
  variants, so this never fires in its matches).
- The rule hook receives `random = randomState / 4294967296` (2 to the 32).
- A match is fully determined by its definition (fighters, stage, seed,
  time limit, intermission ticks, input buffer ticks) and the input pair per
  tick. Two runs of the same inputs produce byte-identical snapshots.
- Checksum: the snapshot checksum is an FNV-1a 32-bit hash of the canonical
  JSON of the snapshot. Canonical JSON sorts object keys recursively (arrays
  keep their order). The hash starts at 2166136261; for each character code
  `c` of the canonical string, `hash = Math.imul(hash ^ c, 16777619)`; the
  result is `(hash >>> 0).toString(16)` padded to 8 hex digits.
- Snapshot version is 2. `configuration` is the checksum of
  `{ config: <match definition>, rules: <rule set id> }` (canonical JSON).

## Inputs

Each tick takes one held-input bitmask per seat (0 to 255):

| Bit | Value | Meaning |
|---|---|---|
| Left | 1 | walk left |
| Right | 2 | walk right |
| Jump | 4 | jump |
| Down | 8 | down (drop through a one-way surface with Jump) |
| Guard | 16 | guard |
| Light | 32 | light attack |
| Heavy | 64 | heavy attack |
| Special | 128 | special attack |

Keyboard (demo): P1 A/D move, W or Space jump, S down, R guard, F/G/H
light/heavy/special. P2 arrows move/jump/down, Right Shift guard, J/K/L
light/heavy/special. A button press is an edge: `pressed = input &
~previousInput`, where `previousInput` is the previous tick's held mask.
`previousInput` is stored per fighter and updated every tick the fighter
updates (see advanceFighter). Fresh jumps and attacks buffer for 6 ticks by
default (`inputBufferTicks`, 6 when unset).

## State (snapshot)

A snapshot is the whole match state after a tick:

- `version`: 2.
- `configuration`: checksum string (see above).
- `tick`: total ticks stepped (starts 0, increments once per step call while
  the phase is not finished; a step call on a finished match changes nothing).
- `randomState`: current PRNG state (unsigned 32-bit).
- `phase`: `playing`, `intermission`, or `finished`.
- `round`: current round number, starting at 1.
- `roundTick`: ticks elapsed in the current round (0 at round start).
- `roundWins`: `[wins of seat 0, wins of seat 1]`.
- `intermissionRemaining`: ticks left in the intermission (0 while playing).
- `winner`: `0`, `1`, `'draw'`, or null (null until the match ends).
- `fighters`: two fighter states (see below).
- `projectiles`: array of projectile states (see below).
- `nextProjectile`: next projectile id to assign.
- `ruleState`: the rule set's JSON state (`null` for the health and stock
  rule sets).

Fighter state:

- `position`: `{ x, y }` (feet position; y grows downward).
- `velocity`: `{ x, y }`.
- `pendingLaunchX`: horizontal launch to consume on the next movement tick
  (0 unless a hit with 0 hitstun set it).
- `facing`: 1 (right) or -1 (left).
- `surface`: id of the surface the fighter stands on, or null.
- `dropSurface`: id of the one-way surface being dropped through, or null.
- `jumpsLeft`: air jumps remaining (reset to `airJumps` on landing).
- `health`: current health (0 to maxHealth).
- `damage`: accumulated percent damage (stock rules only; 0 under health).
- `guard`: current guard meter (0 to maxGuard).
- `guarding`: true while holding guard and able to guard.
- `stun`: hitstun ticks remaining.
- `respawn`: respawn ticks remaining (stock rules only; 0 under health).
- `invulnerable`: invulnerability ticks remaining (stock rules only).
- `stocks`: stocks remaining (0 under health rules).
- `move`: null, or `{ slot, frame, facing, connectedActions: [action index,
  ...], charge?, followup?, landedAt? }`. `charge` is `{ held, released }`
  and exists only for a move with `chargeTicks`. `followup` is
  `{ action, frame }`. `landedAt` is a tick frame number, present only after
  an on-landing hitbox connects.
- `cooldowns`: object mapping a move slot to the tick until which it is on
  cooldown (only present when a move with `cooldownTicks` was used).
- `bufferedMove`: `{ slot, until }` or null.
- `bufferedJump`: a tick number or null.
- `previousInput`: the previous tick's held input mask.

Projectile state:

- `id`: integer, assigned from `nextProjectile` in spawn order.
- `owner`: seat that fired it (0 or 1).
- `slot`: the move slot that spawned it.
- `action`: index of the projectile action in the move.
- `position`: `{ x, y }`.
- `velocity`: `{ x, y }`.
- `facing`: 1 or -1.
- `remaining`: ticks of lifetime left.
- `variant`: variant index, only when the action has variants.
- `ground`: surface id the projectile rides, or null (ground motion only).
- `orbitCenter`: `{ x, y }` (orbit motion only).
- `nextHitTick`: earliest tick it may hit again (rehit projectiles only).

## Tick order (step)

One `step([input0, input1])` call:

1. If the phase is `finished`, return the published snapshot with no events.
   The tick does not advance.
2. `tick` increments by 1.
3. If the phase is `intermission`: `intermissionRemaining` decrements by 1.
   If it reaches 0, start the next round: phase becomes `playing`, `round`
   increments, `roundTick` becomes 0, `intermissionRemaining` becomes 0,
   both fighters are respawned fresh (see Spawn), each fighter's
   `previousInput` is set to the input passed to this step, and a
   `round-start` event is emitted (tick = current tick, round = new round).
   Publish and return. No fighter, combat, or rule update happens on this
   tick. (`randomState` does not advance on an intermission tick.)
4. `roundTick` increments by 1. `randomState` advances once
   (`nextRandom`).
5. For each seat in order 0 then 1:
   a. If `respawn > 0` and decrementing it reaches 0, set `invulnerable`
      to the rule's `protectionTicks` and emit a `respawn` event. Otherwise,
      if `invulnerable > 0`, decrement it.
   b. Advance the fighter's active move (see advanceMove).
   c. Advance the fighter (see advanceFighter), which may emit `jump` or
      `attack` events.
   d. If `stun > 0`, decrement it.
6. Apply move velocities (see applyMoveVelocity).
7. Save both fighters' positions. For each seat in order 0 then 1: if
   `pendingLaunchX` is not 0, set `velocity.x` to it and clear it. Then move
   the fighter (see moveFighter), which may emit a `land` event.
8. Separate the fighters (see separateFighters).
9. Resolve combat (see resolveCombat), which may emit `projectile`, `hit`,
   `block`, and `guard-break` events.
10. Evaluate the rules with the context `{ definition, fighters, tick,
    round, roundTick, roundWins, timedOut, random, state }`, where
    `timedOut` is `roundTick >= timeLimit` and `random` is
    `randomState / 4294967296`. Store the returned rule state.
11. For each seat in the decision's `stockLosses` (in order, each seat once):
    if the fighter's stocks are 0 or it is respawning, skip it. Otherwise
    emit a `stock-lost` event, remove that seat's projectiles, and replace
    the fighter with a fresh spawn with `stocks - 1`. The replacement's
    `previousInput` is set to the input passed to this step. If the
    replacement has 0 stocks, its health is set to 0. Otherwise its
    `respawn` is set to the rule's `respawnTicks`; if that is 0, its
    `invulnerable` is set to the rule's `protectionTicks` and a `respawn`
    event is emitted.
12. If the decision has a `roundWinner`: if it is not `'draw'`, increment
    that seat's `roundWins`; emit a `round-end` event (tick, winner).
13. If the decision has a `matchWinner`: phase becomes `finished`, `winner`
    is set, projectiles are cleared, and a `match-end` event is emitted.
    Otherwise, if the decision has a `roundWinner`: `intermissionRemaining`
    is set to `intermissionTicks` (66 in Aftershift, 90 by default), phase
    becomes `intermission`, and projectiles are cleared.
14. Publish the snapshot (a deep copy, frozen) and return it with the
    events of this tick, in the order they were emitted.

## Spawn

A fresh fighter for a seat:

- `position`: a copy of the stage spawn point for the seat.
- `surface`: the id of the surface whose `y` equals the spawn `y` and whose
  `x` range contains the spawn `x`, or null.
- `facing`: seat 0 faces right (1), seat 1 faces left (-1).
- `velocity`: `{ x: 0, y: 0 }`. `pendingLaunchX`: 0.
- `dropSurface`: null. `jumpsLeft`: the fighter's `airJumps`.
- `health`: `maxHealth`. `damage`: 0. `guard`: `maxGuard`.
- `guarding`: false. `stun`: 0. `respawn`: 0. `invulnerable`: 0.
- `stocks`: the rule's `initialStocks`.
- `move`: null. `bufferedMove`: null. `bufferedJump`: null.
- `previousInput`: 0 (except a round reset, which sets it to the inputs of
  the reset step, and a stock replacement, which sets it to the inputs of
  the stock-loss step).

## advanceMove

If the fighter has no active move, do nothing. Otherwise, if the move is
charging (`charge` exists and `charge.released` is false): if the attack
button for the move's slot is held, increment `charge.held`; if the button
is released or `charge.held` reaches the move's `chargeTicks`, set
`charge.released` to true. Return without advancing the frame. Otherwise,
increment `move.frame` by 1; if it reaches
`startup + active + recovery`, the move ends (`move` becomes null).

## advanceFighter

`pressed = input & ~previousInput`; then `previousInput = input`. If
`respawn > 0` or `health === 0`, return (nothing else happens).

- Buffering: attack buttons are checked in the order special, heavy, light;
  the first pressed button sets `bufferedMove = { slot, until: tick +
  buffer }`. A pressed Jump sets `bufferedJump = tick + buffer`. A buffered
  move or jump whose `until` is before the current tick is cleared.
  (`buffer` is `inputBufferTicks`, 6 by default.)
- `actionable` is true when `stun === 0` and there is no active move.
- `guarding` is true when actionable, the Guard button is held, `guard > 0`,
  and the fighter stands on a surface.
- If actionable: face the opponent (if the x positions differ, face toward
  the opponent). `direction` is 1 for Right held, -1 for Left held, 0 for
  neither or both. `velocity.x` is 0 while guarding, otherwise
  `direction * walkSpeed`. If not actionable and standing on a surface,
  `velocity.x *= 0.84`.
- Jump: if actionable, not guarding, and `bufferedJump` is set: if standing
  on a one-way surface and Down is held, drop through it (`dropSurface` is
  set to that surface's id, `surface` becomes null, `bufferedJump` is
  cleared). Otherwise, if standing on a surface or `jumpsLeft > 0`: if not
  standing on a surface, decrement `jumpsLeft`; `surface` becomes null;
  `velocity.y = -jumpSpeed`; `bufferedJump` is cleared; emit a `jump`
  event.
- Attack: if actionable, not guarding, a buffered move exists, and that
  slot's cooldown (if any) has expired (`(cooldowns[slot] ?? 0) <= tick`):
  start the move `{ slot, frame: 0, facing: current facing,
  connectedActions: [] }`; if the move has `chargeTicks`, add
  `charge: { held: 0, released: false }`; if it has `cooldownTicks`, set
  `cooldowns[slot] = tick + cooldownTicks`; clear `bufferedMove`; set
  `velocity.x = 0`; emit an `attack` event (tick, seat, slot).
- Guard regen: if not guarding and `stun === 0`, `guard = min(maxGuard,
  guard + guardRegen)`.

## moveFighter

If `respawn > 0` or `health === 0`, return. Save the previous position and
previous surface.

- `position.x += velocity.x`. Enforce the walls (see below). If the fighter
  stands on a surface whose x range no longer contains its x, `surface`
  becomes null. If the fighter stands on a surface, return (no gravity).
- `velocity.y = min(fallSpeed, velocity.y + gravity)`.
  `position.y += velocity.y`.
- If dropping through a surface and `previous.y > dropSurface.y + 2`,
  clear `dropSurface`.
- If `velocity.y < 0`, return (moving up, no landing).
- Landing: consider every surface that is not the drop surface, where
  `previous.y <= surface.y` and `position.y >= surface.y`. For each,
  `progress = (surface.y - previous.y) / (position.y - previous.y || 1)`,
  `crossingX = previous.x + (position.x - previous.x) * progress`. A
  surface is a candidate only if both `crossingX` and `position.x` lie
  within its x range. Pick the candidate with the smallest `y` (highest).
  If one is found: `position.y = surface.y`, `velocity.y = 0`,
  `surface = surface.id`, `dropSurface = null`, `jumpsLeft = airJumps`.
  If the previous surface differs from the new one, emit a `land` event.

Walls (`enforceWalls`): if the stage has no walls, do nothing. Take the
fighter's pushbox (or hurtbox if it has none) in world space. `left =
walls.left - box.x`; `right = walls.right - (box.x + box.width)`;
`correction = left > 0 ? left : min(0, right)`. `position.x += correction`.
If the correction is nonzero and `sign(velocity.x)` differs from
`sign(correction)`, `velocity.x` becomes 0.

## separateFighters

If either fighter is respawning or has 0 health, do nothing. Take both
pushboxes (or hurtboxes) in world space, now and at the previous positions.

- `priorDirection` is -1 if the first fighter's prior box was at or left of
  the second's, else 1.
- `gap(left, right) = right.x - (left.x + left.width)`.
- `initialGap` and `finalGap` are the gaps in the prior direction.
- `sweptContact` is true when `initialGap >= 0`, `finalGap < 0`, and the
  two boxes overlap vertically at the fraction
  `initialGap / (initialGap - finalGap)` along the move (vertical contact
  interpolates both boxes' y from prior to current by that fraction).
- If neither swept contact nor a plain overlap of the current boxes, do
  nothing.
- `direction` is `priorDirection` for a swept contact, otherwise -1 if the
  first box's x is at or left of the second's, else 1.
- `depth` is the overlap depth along the direction. Move the first fighter
  by `direction * depth / 2` in x and the second by the opposite. Enforce
  the walls on both. If a wall blocked part of the push, the missing amount
  is pushed onto the other fighter (the one that moved less than half the
  depth), then enforce the walls again. Clear any unsupported surface on
  both fighters.

## applyMoveVelocity

For each fighter with an active move whose charge is released (or which has
no charge): for each impulse action whose `frame` equals the move's current
frame, set the fighter's velocity to the action's velocity, scaled by the
charge ratio (see below) and multiplied by the move's facing for x. If the
resulting `velocity.y < 0`, the fighter leaves the surface (`surface`
becomes null).

Charge ratio: `move.charge && limit ? move.charge.held / limit : 0`.
Charged velocity: if the action has no `chargedVelocity`, use the base
velocity; otherwise each component is
`base + (charged - base) * ratio`.

## resolveCombat

Gather first, apply after, so both fighters can trade on the same tick.

- Hurtboxes in world space for both fighters. `vulnerable` is true when a
  fighter has health above 0, is not respawning, and is not invulnerable.
  `guard` is the fighters' `guarding` flags. `landed` is the set of seats
  that emitted a `land` event this tick.
- For each attacker (seat 0 then 1) with an active move whose charge is
  released (or which has no charge):
  - If the move has a scheduled followup whose `frame` equals the current
    move frame, and the target is vulnerable, and that action has a
    followup: add a contact with the followup's impact, then delete the
    followup from the move.
  - For each action in the move, in order:
    - Projectile action whose `frame` equals the move's current frame:
      spawn a projectile (see below), add it to the projectiles, and emit
      a `projectile` event (tick, seat, new id).
    - Hitbox action: skip unless the move frame lies in
      `[action.frame, action.frame + duration)`. If the action is
      `onLanding`, skip unless the attacker landed this tick and either
      `landedAt` is unset or it equals the current move frame; when it
      fires, set `landedAt` to the current move frame. If the action is
      not yet connected and the target is vulnerable and the action's box
      in world space overlaps the target's hurtbox, add a contact and
      record the action index in `connectedActions`.
- Projectiles: for each projectile, in order:
  - If it was already present at the start of this tick: decrement
    `remaining`; if it reaches 0, remove it. Otherwise move it (see
    moveProjectile).
  - Compute its current box. `age = lifetime - remaining`. If the target is
    not vulnerable, or `age < armTicks`, or the tick is before
    `nextHitTick`, keep it and skip the hit test.
  - Hit test: for an already-present projectile, use the swept test
    (`firstContact`, below) in the target's starting frame of reference;
    for a projectile spawned this tick, use a plain overlap of the current
    box with the target hurtbox. On contact, add a contact. If the
    projectile has no `rehitTicks`, remove it; otherwise set
    `nextHitTick = tick + rehitTicks` and keep it.
- Apply the contacts in the order collected:
  - `towardSource = sign(sourceOffsetX) || -facing`, where
    `sourceOffsetX` is the attacker's (or projectile's) centre x minus the
    target's position x.
  - Block: if the impact is blockable, the target is guarding, and the
    target's facing equals `towardSource`: `guard = max(0, guard -
    guardDamage)`; emit a `block` event (tick, attacker, target, slot,
    damage 0). If the target had guard above 0 and it reaches 0:
    `guarding` becomes false, `stun = max(36, stun)`, and a `guard-break`
    event is emitted.
  - Hit: under health rules, `health = max(0, health - damage)`; under
    percent rules, `damage += damage`. `multiplier` is 1 under health
    rules and `1 + damage / 100` under percent rules (after adding the
    damage). `velocity.x = knockback.x * (knockbackFromContact ?
    -towardSource : facing) * multiplier`;
    `velocity.y = knockback.y * multiplier`. If `velocity.y < 0`, the
    target leaves the surface. `stun = max(stun, hitstun)`.
    `pendingLaunchX = stun === 0 ? velocity.x : 0`. The target's move is
    cancelled (`move` becomes null), `guarding` becomes false. A scheduled
    followup is stored on the attacker's move. Emit a `hit` event (tick,
    attacker, target, slot, damage).

`firstContact` (swept test): if the boxes already overlap, return 0. For
each axis, compute the entry and exit fractions of the moving box against
the target box; if the travel on an axis is 0, the start must lie inside
the target's range on that axis or there is no contact. Return the entry
fraction if it is below the exit fraction, else null.

## Projectiles

`spawnProjectile`: the variant is chosen first (see below). The shape is
the action's projectile, or the chosen variant's. Velocity is the charged
velocity (see applyMoveVelocity). Position is the owner's position plus
`offset.x * facing` in x and `offset.y` in y. `remaining` is the shape's
lifetime. Ground motion: clamp x to the walls if any; find the highest
surface at or below the spawn point (`groundAt`: a surface whose x range
contains the x and whose y is at or below the given y, lowest y wins);
`ground` is that surface's id or null; if a surface is found, the y is set
so the projectile's box bottom rests on it and `velocity.y` becomes 0.
Orbit motion: the centre is the target's position plus
`offset.x * facing`, clamped so the orbit stays inside the walls or blast
zone; `orbitCenter.y` is the floor under the target (or the target's y) plus
`offset.y`; the position is the orbit position at age 0.

Variant choice (`chooseVariant`): if the action has no variants, return
undefined. Otherwise advance `randomState` once (`nextRandom`), compute
`total` as the sum of the variant weights, `pick = floor(randomState /
4294967296 * total)`, and return the first variant index where subtracting
its weight makes `pick` negative.

`moveProjectile`:
- Orbit: if `trackX` is set, move `orbitCenter.x` toward the target's
  clamped orbit centre by `trackX` of the remaining distance. The new
  position is the orbit position at the current age
  (`lifetime - remaining`); `velocity` is the position delta from the
  previous position.
- Ground: `position.x += velocity.x`. `bottom = box.y + box.height`. Find
  the floor under the projectile. If it is the same surface as `ground`,
  return. Otherwise `velocity.y = min(fallSpeed, velocity.y + (gravity ??
  stage.gravity))`, `ground` becomes null; if a floor exists and
  `position.y + bottom + velocity.y >= floor.y`, snap onto it
  (`position.y = floor.y - bottom`, `velocity.y = 0`, `ground = floor.id`);
  otherwise `position.y += velocity.y`.
- Plain: `velocity.y += gravity ?? 0`; `position.y += velocity.y`.

Orbit position: `angle = (age % period) / period * 2 * PI`;
`x = center.x + round(radius.x * cos(angle) * 1024) / 1024`;
`y = center.y + round(radius.y * sin(angle) * 1024) / 1024`.

## Rules

`compare(a, b)`: equal values give `'draw'`; `a > b` gives seat 0; else
seat 1. `isOutside(fighter, stage)`: false when the stage has no blast
zone or the fighter is respawning; otherwise true when the fighter's
position lies outside the blast zone box.

Health rules (`health-v1`): damage mode `health`, initial stocks 0, respawn
0 ticks, protection 0 ticks. Evaluate: take each fighter's health, or 0 if
it is outside the blast zone. If the round has not timed out and both are
above 0, return no decision. Otherwise the round winner is
`compare(firstHealth * fighters[1].maxHealth, secondHealth *
fighters[0].maxHealth)` (comparing health fractions; equal fractions
draw). If the winner is not a draw, that seat's win count (a local copy)
increments. The match winner is set when the highest win count reaches 2
or the round is 3: `compare(wins[0], wins[1])` (a draw if the wins are
equal).

Stock rules (`stock-v1`): damage mode `percent`, initial stocks 3, respawn
45 ticks, protection 75 ticks. Evaluate: for each seat with stocks above 0
outside the blast zone, decrement a local stock count and record a stock
loss. If the round has not timed out and both stock counts are above 0,
return only the stock losses. Otherwise the winner is `compare(stocks[0],
stocks[1])`; if that is a draw and stocks remain, compare accumulated
damage in reverse (`compare(secondDamage, firstDamage)`, lower damage
wins; a fighter that just lost a stock counts as 0 damage). Both
`roundWinner` and `matchWinner` are that winner.

A round win increments the winner's `roundWins` in the match (not in the
rule evaluation). A match ends when the rules name a match winner; a round
ends (with an intermission) when they name a round winner without a match
winner.

## Fighters

World boxes are relative to the fighter's feet position. A hitbox box is
relative to the attacker's position, flipped by the move's facing. All
speeds are units per tick; gravity is 0.66 and fall speed is 19 on both
stages; air jumps are 1 for both fighters; neither fighter has a separate
pushbox (the hurtbox is the pushbox); no move has charge or cooldown ticks.

### Forge (id `forge`, name `Forge`, role Bruiser)

- `maxHealth` 108, `maxGuard` 58, `guardRegen` 0.36, `walkSpeed` 4.4,
  `jumpSpeed` 13.2, `airJumps` 1.
- Hurtbox: `{ x: -25, y: -102, width: 50, height: 102 }`.
- Light, `Quick Jab`, startup 3, active 4, recovery 8. One hitbox action:
  frame 3, duration 4, box `{ x: 13, y: -84, width: 57, height: 48 }`,
  damage 12, guard damage 14, hitstun 13, knockback `{ x: 4, y: 0 }`.
- Heavy, `Rising Uppercut`, startup 9, active 5, recovery 17. One hitbox
  action: frame 9, duration 5, box `{ x: 13, y: -140, width: 52,
  height: 92 }`, damage 24, guard damage 28, hitstun 24, knockback
  `{ x: 6, y: -11 }`.
- Special, `Shoulder Charge`, startup 6, active 12, recovery 18. Impulse
  action frame 6, velocity `{ x: 25, y: 0 }`. Hitbox action frame 6,
  duration 12, box `{ x: 13, y: -84, width: 75, height: 48 }`, damage 26,
  guard damage 37, hitstun 25, knockback `{ x: 12, y: -7 }`.

### Relay (id `relay`, name `Relay`, role Zoner)

- `maxHealth` 92, `maxGuard` 50, `guardRegen` 0.43, `walkSpeed` 5.8,
  `jumpSpeed` 14.8, `airJumps` 1.
- Hurtbox: `{ x: -21, y: -94, width: 42, height: 94 }`.
- Light, `Palm Strike`, startup 3, active 4, recovery 8. One hitbox
  action: frame 3, duration 4, box `{ x: 13, y: -84, width: 49,
  height: 48 }`, damage 10, guard damage 12, hitstun 12, knockback
  `{ x: 3, y: 0 }`.
- Heavy, `Step Kick`, startup 8, active 5, recovery 14. Impulse action
  frame 8, velocity `{ x: 13, y: 0 }`. Hitbox action frame 8, duration 5,
  box `{ x: 13, y: -67, width: 63, height: 48 }`, damage 20, guard
  damage 26, hitstun 21, knockback `{ x: 8, y: -5 }`.
- Special, `Pulse Shot`, startup 9, active 1, recovery 16. One projectile
  action: frame 9, offset `{ x: 34, y: -60 }`, projectile box
  `{ x: -15, y: -10, width: 30, height: 20 }`, velocity `{ x: 15, y: 0 }`,
  lifetime 45, damage 18, guard damage 22, hitstun 17, knockback
  `{ x: 7, y: -2 }`.

## Stages

### Freight Terminal (id `freight`)

- Gravity 0.66, fall speed 19. Walls: left 44, right 916. No blast zone.
- Spawns: seat 0 `{ x: 380, y: 428 }`, seat 1 `{ x: 580, y: 428 }`.
- Surfaces: `floor` `{ x: 44, y: 428, width: 872, oneWay: false }`.

### Skyline Overpass (id `overpass`)

- Gravity 0.66, fall speed 19. Blast zone `{ x: -45, y: -85, width: 1050,
  height: 690 }`. No walls.
- Spawns: seat 0 `{ x: 380, y: 420 }`, seat 1 `{ x: 580, y: 420 }`.
- Surfaces: `deck` `{ x: 175, y: 420, width: 610, oneWay: false }`,
  `west` `{ x: 204, y: 316, width: 190, oneWay: true }`, `east`
  `{ x: 566, y: 316, width: 190, oneWay: true }`, `summit`
  `{ x: 401, y: 219, width: 158, oneWay: true }`.

## Match configuration

A match is defined by its two fighters, its stage, `seed`, `timeLimit`,
and `intermissionTicks`. Aftershift uses `timeLimit` 2700 ticks (45
seconds) for health rules and 6600 ticks (110 seconds) for stock rules,
and `intermissionTicks` 66. The input buffer is 6 ticks (the default;
unset in the definition). The training configuration moves the spawns
close together (446 and 514 on the freight stage, same y) and wraps the
rules so `timedOut` is always false (no timeout) and the rule id becomes
`training-<rule id>`.

## CPU opponent

The reference CPU (`createAftershiftCpu`) is deterministic given the
snapshot. It only acts while the phase is `playing` and `roundTick >= 18`,
and returns 0 while it or the player is respawning, while it is stunned or
in a move, or while the player is respawning. `dx` is the player's x minus
the CPU's x, `distance` is `|dx|`, `above` is the CPU's y minus the
player's y, `toward` is the direction of the player, `away` the opposite,
`bruiser` is true when the player's fighter is Forge.

- On a stage with a blast zone, if the CPU stands within 20 units of the
  lowest surface's left or right edge, it uses the fallback CPU (below).
- Every 11th tick (`tick % 11 === 0`): `roll = randomState % 100`. If the
  player is in a move, the distance is under 115, the CPU guard is above
  20, and `roll < 21`, guard. If bruiser and `30 < above < 90` and distance
  under 71, heavy. If `|above| < 34`: bruiser and `107 < distance <= 194`
  and `roll < 64`, special; not bruiser and `109 < distance < 275` and
  `roll < 70`, special; not bruiser and `55 < distance <= 125` and
  `roll < 66`, heavy; distance at most 69, heavy when bruiser and
  `roll >= 75`, otherwise light.
- If the CPU's previous input held Guard and `tick % 11 < 5`, keep
  guarding.
- If `above > 85`, distance under 110, and `tick % 13 === 0`, move toward
  and jump.
- If distance above 62, move toward. If not bruiser and distance under 49,
  move away. Otherwise 0.

The fallback CPU (`createCpu` with `seed` = the match seed,
`preferredRange` 65, reaction interval 12): it returns 0 while respawning
or while the phase is not playing. On a blast-zone stage without walls, if
the fighter stands within 24 units of the lowest surface's edge, it moves
toward the centre (and jumps if airborne, falling, with jumps left, and
Jump was not held last tick). `roll = nextRandom(seed ^ randomState ^
seat) % 100`. Every 12th tick (`tick % 12 === 0`): if the opponent is more
than 40 above and within 130, move toward and jump; if the opponent is in
a move, within 91, and `roll < 28`, guard; if within 117 and `roll < 80`,
light when `roll < 45`, heavy when `roll < 65`, else special. If the
previous input held Guard and `tick % 12 < 6`, keep guarding. If the
distance is above 65, move toward. Otherwise 0.

## Events

Events are emitted in tick order, in the order listed in the tick order
section. Types: `jump` (tick, seat), `land` (tick, seat), `guard-break`
(tick, seat), `respawn` (tick, seat), `stock-lost` (tick, seat), `attack`
(tick, seat, slot), `projectile` (tick, seat, id), `hit` (tick, attacker,
target, slot, damage), `block` (tick, attacker, target, slot, damage 0),
`round-start` (tick, round), `round-end` (tick, winner), `match-end`
(tick, winner). `winner` is 0, 1, or `'draw'`.

## World boxes and overlap

A box in world space: `x = position.x + (facing === 1 ? box.x : -box.x -
box.width)`, `y = position.y + box.y`, same width and height. Two boxes
overlap when `first.x < second.x + second.width && first.x + first.width >
second.x && first.y < second.y + second.height && first.y + first.height >
second.y` (strict inequalities).

## Recorded tapes

Seven cases, recorded from the original engine (Node 22+, seed as listed),
stored under `tapes/` as gzipped JSON. Each tape holds the config
(fighters, stage, rule id, seed, time limit, intermission ticks), the input
pair per tick, the canonical snapshot JSON per tick, its checksum, the
events per tick, and the final state. Two full recording runs produce
byte-identical tapes.

| Case | Config | Ticks | Inputs | States | Result |
|---|---|---|---|---|---|
| match-full | Forge vs Relay, freight, health, seed 42 | 916 | 916 | 916 | Relay wins 2-1, round 3 |
| cpu-match | Forge vs Relay CPU, freight, health, seed 42 | 994 | 994 | 994 | Relay wins 2-1, round 3 |
| special-projectile | Relay vs Forge, freight, health, seed 11 | 200 | 200 | 200 | Pulse Shot hits at tick 19 (18 dmg) |
| guard-break | Forge vs Relay, freight, health, seed 5 | 400 | 400 | 400 | Guard break at tick 130, Relay guard 0 |
| timeout | Forge vs Relay, freight, health, seed 9 | 5466 | 5466 | 5466 | Forge wins 2-0 on health at timeout |
| ko-training | Forge vs Relay, training, freight, health, seed 4 | 364 | 364 | 364 | Forge KOs twice, wins 2-0 |
| stock-overpass | Relay vs Forge CPU, overpass, stock, seed 7 | 2222 | 2222 | 2222 | Relay wins, 4 stock losses, 3 respawns |

Totals: 7 cases, 10562 inputs, 10562 states. All states verified identical
by the port (see `port/verify.mjs`).
