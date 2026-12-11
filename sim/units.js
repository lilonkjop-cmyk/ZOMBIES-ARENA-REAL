import { COHORT, MAX_UNITS, UNIT_KIND, UNIT_STATE } from '../config/balance.js';

const FIELDS = [
  'x', 'y', 'prevX', 'prevY', 'state', 'kind', 'cohort', 'speed',
  'hp', 'timer', 'dirX', 'dirY', 'stuckTicks', 'group'
];

export function createUnits(count, options = {}) {
  if (!Number.isInteger(count) || count < 0 || count > MAX_UNITS) {
    throw new RangeError(`Unit count must be an integer from 0 to ${MAX_UNITS}`);
  }
  const units = {
    count,
    x: new Float32Array(count), y: new Float32Array(count),
    prevX: new Float32Array(count), prevY: new Float32Array(count),
    state: new Uint8Array(count), kind: new Uint8Array(count),
    cohort: new Uint8Array(count), speed: new Float32Array(count),
    hp: new Float32Array(count), timer: new Float32Array(count),
    dirX: new Int8Array(count), dirY: new Int8Array(count),
    stuckTicks: new Uint16Array(count), group: new Uint16Array(count)
  };
  const defaults = {
    x: 0, y: 0, state: UNIT_STATE.CALM, kind: UNIT_KIND.RESIDENT,
    cohort: COHORT.NEW_DISTRICT, speed: 0, hp: 30, timer: 0,
    dirX: 0, dirY: 0, stuckTicks: 0, group: 0
  };
  for (const field of FIELDS) units[field].fill(options[field] ?? defaults[field]);
  units.prevX.set(units.x);
  units.prevY.set(units.y);
  return units;
}

export function countStates(units) {
  const counts = new Uint32Array(7);
  for (let i = 0; i < units.count; i++) counts[units.state[i]]++;
  return counts;
}

export function assertPopulationInvariant(units, initialPopulation) {
  const counts = countStates(units);
  let total = 0;
  for (let i = 0; i < counts.length; i++) total += counts[i];
  if (total !== initialPopulation) throw new Error(`Population invariant failed: ${total} !== ${initialPopulation}`);
  return counts;
}
