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
  assert.ok(units.x instanceof Float32Array);
  assert.ok(units.state instanceof Uint8Array);
  assert.equal(units.count, 12);
  assert.equal(countStates(units)[UNIT_STATE.CALM], 12);
  assert.equal(assertPopulationInvariant(units, 12).reduce((a, b) => a + b, 0), 12);
});

test('spatial grid separates humans and zombies and finds nearby units', () => {
  const units = createUnits(3);
  units.x.set([1, 2, 12]);
  units.y.set([1, 1, 1]);
  units.state.set([UNIT_STATE.CALM, UNIT_STATE.ZOMBIE, UNIT_STATE.CALM]);
  const grid = createSpatialGrid(32, 32);
  rebuildSpatialGrid(grid, units);
  const humans = [];
  const zombies = [];
  forEachNearby(grid, units, 1, 1, 5, i => humans.push(i), 'human');
  forEachNearby(grid, units, 1, 1, 5, i => zombies.push(i), 'zombie');
  assert.deepEqual(humans, [0]);
  assert.deepEqual(zombies, [1]);
});

test('path field routes around obstacles and marks unreachable cells', () => {
  const width = 5;
  const height = 5;
  const blocked = new Uint8Array(width * height);
  blocked[2] = 1;
  const field = createNavField(width, height);
  assert.equal(rebuildNavField(field, blocked, 4, 0), true);
  assert.equal(field.distance[0], 6);
  const next = nextCellOnField(field, 0, 0);
  assert.ok(next === 1 || next === 5);
  assert.equal(field.distance[next], field.distance[0] - 1);
  blocked.fill(1);
  assert.equal(rebuildNavField(field, blocked, 4, 0), false);
});

test('battle advances fixed 20 Hz ticks and is deterministic for the same seed', () => {
  const district = { width: 16, height: 16, blocked: new Uint8Array(256) };
  const a = createBattle(district, { count: 100 }, 12345);
  const b = createBattle(district, { count: 100 }, 12345);
  for (let i = 0; i < 20; i++) {
    a.step([{ type: 'test', value: i }]);
    b.step([{ type: 'test', value: i }]);
  }
  assert.equal(a.tick, 20);
  assert.equal(a.timeSeconds, 1);
  assert.equal(a.random(), b.random());
  assert.equal(a.rngState, b.rngState);
});

test('prototype allocates and indexes 6000 units', () => {
  const units = createUnits(6000, { x: 10, y: 10 });
  const grid = createSpatialGrid(128, 128);
  rebuildSpatialGrid(grid, units);
  let found = 0;
  forEachNearby(grid, units, 10, 10, 1, () => found++);
  assert.equal(found, 6000);
});

test('fixed clock uses 20 Hz and never runs more than four ticks in one frame', () => {
  const clock = createFixedClock();
  let calls = 0;
  assert.equal(clock.advance(1000, () => calls++), 4);
  assert.equal(calls, 4);
  assert.equal(clock.totalTicks, 4);
  assert.ok(clock.backlogMs >= 799 && clock.backlogMs <= 801);
  assert.equal(clock.advance(0, () => calls++), 4);
  assert.equal(calls, 8);
  clock.reset();
  assert.equal(clock.totalTicks, 0);
  assert.equal(clock.backlogMs, 0);
});

test('navigation directions always lead to a neighbour one step closer', () => {
  const width = 19;
  const height = 13;
  const blocked = new Uint8Array(width * height);
  for (let y = 2; y < 11; y++) blocked[y * width + 8] = 1;
  blocked[6 * width + 8] = 0;
  const field = createNavField(width, height);
  assert.equal(rebuildNavField(field, blocked, 17, 11), true);
  for (let cell = 0; cell < width * height; cell++) {
    if (field.distance[cell] <= 0) continue;
    const x = cell % width;
    const y = Math.floor(cell / width);
    const next = nextCellOnField(field, x, y);
    assert.notEqual(next, -1);
    assert.equal(field.distance[next], field.distance[cell] - 1);
  }
});
