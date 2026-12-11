import { TICK_RATE, TERRAIN } from '../config/balance.js';
import { createRng } from './rng.js';
import { createUnits } from './units.js';
import { createSpatialGrid, rebuildSpatialGrid } from './grid.js';
import { createNavField, rebuildNavField } from './nav.js';

export function createBattle(district, plan = {}, seed = 1) {
  const { width, height } = district;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new TypeError('District must provide positive integer width and height');
  }
  const blocked = district.blocked ?? new Uint8Array(width * height);
  if (blocked.length !== width * height) throw new RangeError('District blocked grid size mismatch');
  const units = plan.units ?? createUnits(plan.count ?? 0, plan.unitDefaults ?? {});
  if (units.count > 6000) throw new RangeError('Battle exceeds the 6000-unit limit');
  const grid = createSpatialGrid(width, height);
  const nav = createNavField(width, height);
  const rng = createRng(seed);
  const events = [];
  let tick = 0;

  if (plan.pathTarget) rebuildNavField(nav, blocked, plan.pathTarget.x, plan.pathTarget.y);
  rebuildSpatialGrid(grid, units);

  return {
    tickRate: TICK_RATE, district, plan, seed: seed >>> 0, units, grid, nav, events,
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
        if (command && typeof command.type === 'string') {
          events.push({ tick, type: 'command', commandType: command.type, value: command.value ?? null });
        }
      }
      rebuildSpatialGrid(grid, units);
      return tick;
    },
    rebuildPath(targetX, targetY) {
      return rebuildNavField(nav, blocked, targetX, targetY);
    },
    random() { return rng.next(); },
    terrainAt(x, y) {
      if (x < 0 || y < 0 || x >= width || y >= height) return TERRAIN.BLOCKED;
      return blocked[Math.floor(y) * width + Math.floor(x)] ? TERRAIN.BLOCKED : TERRAIN.LAND;
    }
  };
}
