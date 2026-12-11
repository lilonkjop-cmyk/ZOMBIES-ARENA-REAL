import test from 'node:test';
import assert from 'node:assert/strict';
import { createUnits, countStates, assertPopulationInvariant } from '../sim/units.js';
import { createSpatialGrid, rebuildSpatialGrid, forEachNearby } from '../sim/grid.js';
import { createNavField, rebuildNavField, nextCellOnField } from '../sim/nav.js';
import { createBattle } from '../sim/battle.js';
import { UNIT_STATE } from '../config/balance.js';
import { createFixedClock } from '../sim/clock.js';

test('unit storage uses typed arrays and preserves one slot per unit', () => {
  const units = createUnits(12, { state: UNIT_STATE.CALM, x: 2, y: 3 });
  assert.ok(units.x instanceof Float32Array); assert.ok(units.state instanceof Uint8Array); assert.equal(units.count, 12);
  assert.equal(countStates(units)[UNIT_STATE.CALM], 12);
  assert.equal(assertPopulationInvariant(units, 12).reduce((a, b) => a + b, 0), 12);
});
test('spatial grid separates humans and zombies and finds nearby units', () => {
  const units = createUnits(3); units.x.set([1, 2, 12]); units.y.set([1, 1, 1]); units.state.set([UNIT_STATE.CALM, UNIT_STATE.ZOMBIE, UNIT_STATE.CALM]);
  const grid = createSpatialGrid(32, 32); rebuildSpatialGrid(grid, units); const humans = [], zombies = [];
  forEachNearby(grid, units, 1, 1, 5, i => humans.push(i)); forEachNearby(grid, units, 1, 1, 5, i => zombies.push(i), 'zombie');
  assert.deepEqual(humans, [0]); assert.deepEqual(zombies, [1]);
});
test('spatial queries handle map edges and reject invalid radii', () => {
  const units = createUnits(1, { x: 0, y: 0 }), grid = createSpatialGrid(16, 16); rebuildSpatialGrid(grid, units); const found = [];
  forEachNearby(grid, units, -100, -100, 1, i => found.push(i)); forEachNearby(grid, units, 0, 0, 0, i => found.push(i));
  assert.deepEqual(found, [0]); assert.throws(() => forEachNearby(grid, units, 0, 0, -1, () => {}), RangeError);
});
test('path field routes around obstacles and marks unreachable cells', () => {
  const blocked = new Uint8Array(25); blocked[2] = 1; const field = createNavField(5, 5);
  assert.equal(rebuildNavField(field, blocked, 4, 0), true); assert.equal(field.distance[0], 6);
  const next = nextCellOnField(field, 0, 0); assert.ok(next === 1 || next === 5); assert.equal(field.distance[next], field.distance[0] - 1);
  blocked.fill(1); assert.equal(rebuildNavField(field, blocked, 4, 0), false); assert.equal(field.revision, 1);
});
test('battle advances fixed 20 Hz ticks and preserves previous positions', () => {
  const battle = createBattle({ width: 16, height: 16, blocked: new Uint8Array(256) }, { count: 2 }, 12345);
  battle.units.x.set([3, 4]); battle.units.y.set([5, 6]); battle.step([]);
  assert.equal(battle.tick, 1); assert.equal(battle.timeSeconds, 0.05); assert.deepEqual([...battle.units.prevX], [3, 4]); assert.deepEqual([...battle.units.prevY], [5, 6]);
});
test('same seed and command stream produce the same deterministic random stream', () => {
  const district = { width: 16, height: 16, blocked: new Uint8Array(256) }, a = createBattle(district, { count: 100 }, 12345), b = createBattle(district, { count: 100 }, 12345);
  for (let i = 0; i < 20; i++) { a.step([{ type: 'test', value: i }]); b.step([{ type: 'test', value: i }]); }
  assert.equal(a.random(), b.random()); assert.equal(a.rngState, b.rngState); assert.equal(a.events.length, b.events.length);
});
test('prototype allocates and indexes 6000 units', () => {
  const units = createUnits(6000, { x: 10, y: 10 }), grid = createSpatialGrid(128, 128); rebuildSpatialGrid(grid, units); let found = 0;
  forEachNearby(grid, units, 10, 10, 1, () => found++); assert.equal(found, 6000);
});
test('navigation field covers a 512 by 512 grid without queue overflow', () => {
  const width = 512, height = 512, blocked = new Uint8Array(width * height), field = createNavField(width, height);
  assert.equal(rebuildNavField(field, blocked, 511, 511), true); assert.equal(field.distance[0], 1022); assert.equal(field.distance[width * height - 1], 0);
});
test('fixed clock uses 20 Hz and never runs more than four ticks in one frame', () => {
  const clock = createFixedClock(); let calls = 0; assert.equal(clock.advance(1000, () => calls++), 4); assert.equal(calls, 4); assert.equal(clock.totalTicks, 4);
  assert.ok(clock.backlogMs >= 799 && clock.backlogMs <= 801); assert.equal(clock.advance(0, () => calls++), 4); assert.equal(calls, 8);
  clock.reset(); assert.equal(clock.totalTicks, 0); assert.equal(clock.backlogMs, 0);
});
test('navigation directions always lead to a neighbour one step closer', () => {
  const width = 19, height = 13, blocked = new Uint8Array(width * height);
  for (let y = 2; y < 11; y++) blocked[y * width + 8] = 1; blocked[6 * width + 8] = 0;
  const field = createNavField(width, height); assert.equal(rebuildNavField(field, blocked, 17, 11), true);
  for (let cell = 0; cell < width * height; cell++) { if (field.distance[cell] <= 0) continue; const next = nextCellOnField(field, cell % width, Math.floor(cell / width)); assert.notEqual(next, -1); assert.equal(field.distance[next], field.distance[cell] - 1); }
});
