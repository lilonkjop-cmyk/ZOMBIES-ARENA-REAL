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

import { UNIT_KIND } from '../config/balance.js';
import { createResidentPopulation, createWalkableGrid } from '../sim/population.js';

test('resident placement creates one deterministic resident per slot and avoids buildings and water', () => {
  const width = 80, height = 80, terrain = new Uint8Array(width * height);
  terrain.fill(0);
  for (let y = 0; y < height; y++) terrain[y * width] = 1;
  const buildings = [{ cells: [10 * width + 10, 10 * width + 11, 11 * width + 10] }];
  const clusters = Array.from({ length: 8 }, (_, i) => ({
    id: 'park-' + i, x: 12 + i * 7, y: 12 + i * 6, areaCells: 100 - i
  }));
  const district = { width, height, terrain, buildings, clusters, entries: [{ cells: [{ x: 1, y: 40 }] }] };
  const blocked = createWalkableGrid(district);
  const a = createResidentPopulation(district, 1500, 77);
  const b = createResidentPopulation(district, 1500, 77);
  assert.equal(a.units.count, 1500);
  assert.deepEqual(a.units.x, b.units.x);
  assert.deepEqual(a.units.y, b.units.y);
  assert.ok(a.groupCount >= 8);
  for (let i = 0; i < a.units.count; i++) {
    const cell = Math.floor(a.units.y[i]) * width + Math.floor(a.units.x[i]);
    assert.equal(blocked[cell], 0);
    assert.equal(a.units.state[i], UNIT_STATE.CALM);
    assert.equal(a.units.kind[i], UNIT_KIND.RESIDENT);
  }
});

test('residents move toward road exits after 15 seconds and zombies navigate around obstacles', () => {
  const width = 24, height = 24, blocked = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) if (y !== 12) blocked[y * width + 12] = 1;
  const district = { width, height, blocked, entries: [{ cells: [{ x: 23, y: 12 }] }] };
  const units = createUnits(42);
  for (let i = 0; i < 40; i++) {
    units.x[i] = 4 + (i % 4);
    units.y[i] = 5 + Math.floor(i / 4);
    units.speed[i] = 1.2;
  }
  for (let i = 40; i < 42; i++) {
    units.x[i] = 19;
    units.y[i] = i === 40 ? 10 : 14;
    units.state[i] = UNIT_STATE.ZOMBIE;
    units.kind[i] = UNIT_KIND.NORMAL;
  }
  const battle = createBattle(district, { units }, 90210);
  const residentStart = units.x[0], zombieStart = units.x[40];
  for (let tick = 0; tick < 360; tick++) battle.step();
  assert.ok(units.x[0] > residentStart, 'calm residents should start walking toward the east road exit after the 15-second announcement');
  assert.ok(Math.hypot(units.x[40] - zombieStart, units.y[40] - 10) > 0.5, 'zombies should follow the shared field around the blocked wall');
  for (let i = 0; i < units.count; i++) {
    const x = Math.floor(units.x[i]), y = Math.floor(units.y[i]);
    assert.ok(x >= 0 && y >= 0 && x < width && y < height);
    assert.equal(blocked[y * width + x], 0, 'no unit may enter a blocked cell');
    assert.ok(units.stuckTicks[i] < 60, 'no unit should remain stalled for three seconds');
  }
});

test('100 deterministic movement runs finish without units trapped in blocked cells', () => {
  const width = 24, height = 24, blocked = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) if (y !== 12) blocked[y * width + 12] = 1;
  const entries = [{ cells: [{ x: 23, y: 12 }] }];
  for (let seed = 1; seed <= 100; seed++) {
    const units = createUnits(26);
    for (let i = 0; i < 24; i++) {
      units.x[i] = 3 + (i % 6);
      units.y[i] = 7 + Math.floor(i / 6);
    }
    for (let i = 24; i < 26; i++) {
      units.x[i] = 19;
      units.y[i] = i === 24 ? 10 : 14;
      units.state[i] = UNIT_STATE.ZOMBIE;
    }
    const battle = createBattle({ width, height, blocked, entries }, { units }, seed);
    for (let tick = 0; tick < 360; tick++) battle.step();
    for (let i = 0; i < units.count; i++) {
      const x = Math.floor(units.x[i]), y = Math.floor(units.y[i]);
      assert.ok(x >= 0 && y >= 0 && x < width && y < height, 'unit escaped district bounds');
      assert.equal(blocked[y * width + x], 0, 'unit entered an obstacle');
      assert.ok(units.stuckTicks[i] < 60, 'unit remained stalled for three seconds');
    }
  }
});

import { readFileSync } from 'node:fs';
import { hydrateDistrict } from '../map/load.js';

test('the real central Saint Petersburg district can place and route all 1500 residents', () => {
  const raw = JSON.parse(readFileSync(new URL('../map/data/district-1.json', import.meta.url), 'utf8'));
  const district = hydrateDistrict(raw);
  const battle = createBattle(district, { residentCount: 1500 }, 20261211);
  assert.equal(battle.units.count, 1500);
  const field = battle.movement.residentField;
  for (let i = 0; i < battle.units.count; i++) {
    const cell = Math.floor(battle.units.y[i]) * district.width + Math.floor(battle.units.x[i]);
    assert.ok(cell >= 0 && cell < field.distance.length);
    assert.notEqual(field.distance[cell], -1, 'every resident spawn must have a route to a road exit');
  }
  const before = battle.units.x.slice();
  for (let tick = 0; tick < 310; tick++) battle.step();
  let moved = 0;
  for (let i = 0; i < battle.units.count; i++) {
    if (Math.abs(battle.units.x[i] - before[i]) + Math.abs(battle.units.y[i] - battle.units.prevY[i]) > 0.01) moved++;
  }
  assert.ok(moved > 0, 'residents should begin leaving after the 15-second announcement');
});

import { drawUnits } from '../render/units.js';

test('unit renderer batches residents and zombies with the documented colors and interpolation', () => {
  const units = createUnits(4);
  units.state.set([UNIT_STATE.CALM, UNIT_STATE.PANIC, UNIT_STATE.ZOMBIE, UNIT_STATE.DEAD]);
  units.x.set([1, 2, 3, 4]); units.y.fill(2);
  units.prevX.set([0, 1, 2, 3]); units.prevY.fill(2);
  const batches = [];
  let currentColor = '';
  const ctx = {
    save() {}, restore() {}, beginPath() {},
    set fillStyle(value) { currentColor = value; },
    rect(x, y, width, height) { batches.push({ color: currentColor, x, y, width, height }); },
    fill() {}
  };
  drawUnits(ctx, units, { x: 0, y: 0, zoom: 1 }, { cellPixels: 8, interpolation: 0.5 });
  assert.equal(batches.length, 3);
  assert.deepEqual(batches.map(item => item.color), ['#FFFFFF', '#FFFFFF', '#66E04A']);
  assert.equal(batches[0].x, 4 - 1.5);
  assert.equal(batches[2].x, 20 - 1.5);
});

test('at most four moving units may occupy the same cell in one tick', () => {
  const width = 16, height = 16, units = createUnits(10);
  units.state.fill(UNIT_STATE.PANIC);
  units.speed.fill(2);
  units.x.fill(5.2);
  units.y.fill(5.2);
  const battle = createBattle({ width, height, blocked: new Uint8Array(width * height),
    entries: [{ cells: [{ x: 10, y: 5 }] }] }, { units }, 44);
  battle.step();
  let moved = 0;
  for (let i = 0; i < units.count; i++) {
    if (units.x[i] !== units.prevX[i] || units.y[i] !== units.prevY[i]) moved++;
  }
  assert.equal(moved, 4);
});

test('a unit stalled for three seconds performs a deterministic recovery step', () => {
  const width = 12, height = 12, blocked = new Uint8Array(width * height);
  const units = createUnits(1);
  units.x[0] = 5.5; units.y[0] = 5.5;
  units.state[0] = UNIT_STATE.PANIC;
  units.stuckTicks[0] = 59;
  const battle = createBattle({ width, height, blocked, entries: [{ cells: [{ x: 10, y: 5 }] }] }, { units }, 123);
  const before = [units.x[0], units.y[0]];
  battle.step();
  assert.equal(units.stuckTicks[0], 0);
  assert.notDeepEqual([units.x[0], units.y[0]], before);
  const x = Math.floor(units.x[0]), y = Math.floor(units.y[0]);
  assert.equal(blocked[y * width + x], 0);
});
