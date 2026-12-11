import { TICK_RATE, TERRAIN } from '../config/balance.js';
import { createRng } from './rng.js';
import { createUnits } from './units.js';
import { createSpatialGrid, rebuildSpatialGrid } from './grid.js';
import { createNavField, rebuildNavField } from './nav.js';
import { createWalkableGrid, createResidentPopulation } from './population.js';
import { createMovementSystem } from './movement.js';

export function createBattle(district, plan = {}, seed = 1) {
  const { width, height } = district;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) throw new TypeError('District must provide positive integer width and height');

  let blocked, units;
  if (plan.units) {
    units = plan.units;
    blocked = plan.blocked ? new Uint8Array(plan.blocked) : createWalkableGrid(district);
  } else if (Number.isInteger(plan.residentCount) && plan.residentCount > 0) {
    const population = createResidentPopulation(district, plan.residentCount, seed);
    units = population.units;
    blocked = plan.blocked ? new Uint8Array(plan.blocked) : population.blocked;
  } else {
    units = createUnits(plan.count ?? 0, plan.unitDefaults ?? {});
    blocked = plan.blocked ? new Uint8Array(plan.blocked) : createWalkableGrid(district);
  }
  if (units.count > 6000) throw new RangeError('Battle exceeds the 6000-unit limit');
  if (blocked.length !== width * height) throw new RangeError('District blocked grid size mismatch');

  const grid = createSpatialGrid(width, height), nav = createNavField(width, height);
  const rng = createRng(seed), events = [];
  let tick = 0;
  if (plan.pathTarget) rebuildNavField(nav, blocked, plan.pathTarget.x, plan.pathTarget.y);
  const movement = createMovementSystem(district, units, blocked, plan.entries ?? district.entries ?? [], seed);
  rebuildSpatialGrid(grid, units);

  return {
    tickRate: TICK_RATE, district, plan, seed: seed >>> 0, units, grid, nav, movement, events,
    get tick() { return tick; },
    get timeSeconds() { return tick / TICK_RATE; },
    get rngState() { return rng.getState(); },
    step(commands = []) {
      if (!Array.isArray(commands)) throw new TypeError('Tick commands must be an array');
      for (let i = 0; i < units.count; i++) {
        units.prevX[i] = units.x[i];
        units.prevY[i] = units.y[i];
      }
      tick++;
      for (let i = 0; i < commands.length; i++) {
        const command = commands[i];
        if (command && typeof command.type === 'string') events.push({ tick, type: 'command', commandType: command.type, value: command.value ?? null });
      }
      rebuildSpatialGrid(grid, units);
      movement.update(tick, tick / TICK_RATE, grid);
      rebuildSpatialGrid(grid, units);
      return tick;
    },
    rebuildPath(targetX, targetY) { return rebuildNavField(nav, blocked, targetX, targetY); },
    random() { return rng.next(); },
    terrainAt(x, y) {
      if (x < 0 || y < 0 || x >= width || y >= height) return TERRAIN.BLOCKED;
      return blocked[Math.floor(y) * width + Math.floor(x)] ? TERRAIN.BLOCKED : TERRAIN.LAND;
    }
  };
}
