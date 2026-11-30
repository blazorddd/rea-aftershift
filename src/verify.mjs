// Verify the Aftershift port against the recorded tapes.
// Replays every tape's inputs through the port engine and compares each
// tick's canonical snapshot JSON and events with the recording.
// Usage: node src/verify.mjs [case-id ...]
import { readFileSync, readdirSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { createMatch, serializeSnapshot } from './engine.mjs';
import { referenceConfig, referenceTrainingConfig } from './content.mjs';
import { createAftershiftCpu } from './cpu.mjs';

const TAPES = new URL('../../tapes/', import.meta.url).pathname;

function loadTape(id) {
  return JSON.parse(gunzipSync(readFileSync(`${TAPES}${id}.json.gz`)));
}

function firstDiff(a, b) {
  if (a === b) return null;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return { at: i, a: a.slice(Math.max(0, i - 40), i + 80), b: b.slice(Math.max(0, i - 40), i + 80) };
}

function verifyOne(id) {
  const tape = loadTape(id);
  const isTraining = tape.config.rule.startsWith('training-');
  const ruleId = tape.config.rule.replace(/^training-/, '');
  const ruleName = ruleId === 'health-v1' ? 'health' : 'stock';
  const cfg = isTraining
    ? referenceTrainingConfig(tape.config.fighters, tape.config.stage, ruleName, tape.config.seed)
    : referenceConfig(tape.config.fighters, tape.config.stage, ruleName, tape.config.seed);
  const match = createMatch(cfg.definition, cfg.rules);
  const cpu = (id === 'cpu-match' || id === 'stock-overpass') ? createAftershiftCpu(cfg.definition) : null;
  let stateMismatches = 0;
  let eventMismatches = 0;
  let firstStateDiff = null;
  let firstEventDiff = null;
  for (let i = 0; i < tape.inputs.length; i++) {
    let pair = tape.inputs[i];
    // The recorded inputs already include the CPU's choices (they were
    // recorded as the pair actually stepped). Replay them as-is.
    void cpu;
    const out = match.step(pair);
    const got = serializeSnapshot(out.snapshot);
    const want = tape.snapshots[i];
    if (got !== want) {
      stateMismatches++;
      if (!firstStateDiff) firstStateDiff = { tick: i + 1, diff: firstDiff(want, got) };
    }
    const gotEvents = JSON.stringify(out.events);
    const wantEvents = JSON.stringify(tape.events[i]);
    if (gotEvents !== wantEvents) {
      eventMismatches++;
      if (!firstEventDiff) firstEventDiff = { tick: i + 1, want: wantEvents, got: gotEvents };
    }
  }
  const finalSnap = match.snapshot();
  const finalOk = tape.final
    ? finalSnap.phase === tape.final.phase && finalSnap.winner === tape.final.winner
      && finalSnap.roundWins[0] === tape.final.roundWins[0]
      && finalSnap.roundWins[1] === tape.final.roundWins[1]
    : finalSnap.phase !== 'finished';
  const ok = stateMismatches === 0 && eventMismatches === 0 && finalOk;
  console.log(`${id}: ticks=${tape.inputs.length} states ${tape.inputs.length - stateMismatches}/${tape.inputs.length} match, events ${tape.inputs.length - eventMismatches}/${tape.inputs.length} match, final ${finalOk ? 'ok' : 'MISMATCH'} -> ${ok ? 'PASS' : 'FAIL'}`);
  if (firstStateDiff) console.log('  first state diff at tick', firstStateDiff.tick, JSON.stringify(firstStateDiff.diff));
  if (firstEventDiff) console.log('  first event diff at tick', firstEventDiff.tick, 'want', firstEventDiff.want, 'got', firstEventDiff.got);
  return ok;
}

const only = process.argv.slice(2);
const ids = only.length ? only : readdirSync(TAPES).filter((f) => f.endsWith('.json.gz')).map((f) => f.replace('.json.gz', '')).sort();
let allOk = true;
for (const id of ids) allOk = verifyOne(id) && allOk;
console.log(allOk ? 'ALL TAPES PASS' : 'SOME TAPES FAIL');
process.exit(allOk ? 0 : 1);
