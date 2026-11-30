# Aftershift — REA port

A clean-room rebuild of Aftershift, the two-player fighting game from the
2D Fighter Framework. Built from the behavior spec in `GAME.md`, not from
the original source. The simulation is a fixed 60 Hz tick with a seeded
random source, and it reproduces the original engine frame for frame.

## Play

Open `play.html` in a browser (serve this folder over HTTP; ES modules do
not load from `file:`). Forge is the orange bruiser, Relay the blue zoner.

- P1: A/D move, W jump, S down, R guard, F light, G heavy, H special.
- P2: arrows move/jump/down, Right Shift guard, J light, K heavy, L special.
- Buttons switch stage (Freight Terminal / Skyline Overpass), rules
  (Health best of 3 / Stock 3 stocks), and local 2P vs CPU mode. The
  "show hitboxes" box draws active hitboxes.

## Verify

`node src/verify.mjs` replays every recorded tape through the port engine
and compares each tick's snapshot and events with the recording.

```
cpu-match: ticks=994 states 994/994 match, events 994/994 match, final ok -> PASS
guard-break: ticks=400 states 400/400 match, events 400/400 match, final ok -> PASS
ko-training: ticks=364 states 364/364 match, events 364/364 match, final ok -> PASS
match-full: ticks=916 states 916/916 match, events 916/916 match, final ok -> PASS
special-projectile: ticks=200 states 200/200 match, events 200/200 match, final ok -> PASS
stock-overpass: ticks=2222 states 2222/2222 match, events 2222/2222 match, final ok -> PASS
timeout: ticks=5466 states 5466/5466 match, events 5466/5466 match, final ok -> PASS
ALL TAPES PASS
```

7 cases, 10562 inputs, 10562 states, all identical. Two deliberate breaks
were tested and caught: changing Forge's light damage 12 to 11 fails
verification at the first hit (tick 7, damage 11 vs 12), and changing the
freight gravity 0.66 to 0.67 fails at the first landing (tick 57, one tick
early). The tapes (7 gzipped files, 272 KB total) are kept in the work folder alongside the recorder; two full recording runs produce byte-identical tapes.

## Files

- `GAME.md` — the behavior spec (tick order, movement, combat, projectiles,
  rules, fighter and stage data, CPU, events, tapes).
- `src/engine.mjs` — the simulation (match, movement, combat, projectiles,
  rules), written from GAME.md.
- `src/data.mjs` — canonical JSON, FNV-1a fingerprint, xorshift PRNG.
- `src/content.mjs` — fighter and stage data, match configurations.
- `src/cpu.mjs` — the reference CPU opponent (deterministic given the
  snapshot).
- `src/verify.mjs` — tape replay and comparison.
- `src/play.mjs` — the browser play page logic (own rendering, simple
  shapes, no copied art).
- `play.html` — the play page.

## Clean-room note

No art, sound, names, or code were copied from the original. The fighter
ids and names (`forge`/`relay`) are kept as recorded in GAME.md because
they feed the configuration fingerprint, so the port reproduces the
snapshot bytes exactly. The rendering is original simple shapes.
